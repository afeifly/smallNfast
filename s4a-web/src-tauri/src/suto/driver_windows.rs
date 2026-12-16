//! Windows Native USB Direct Driver (Thesycon / cscdc.sys)
//!
//! Direct implementation of tools/tauri-usb-plugin-spec.md using Win32 API.
//! Requires Windows OS and the cscdc.sys device driver installed.

#![cfg(target_os = "windows")]

use super::logger::log_event;
use super::transport::SutoTransport;
use super::usb_select::{
    build_usbio_set_configuration, parse_usbio_config_info, select_usbio_bulk_endpoints,
    USBIO_CONFIG_INFO_SIZE,
};
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInterfaces, SetupDiGetClassDevsW,
    SetupDiGetDeviceInterfaceDetailW, DIGCF_DEVICEINTERFACE, DIGCF_PRESENT, HDEVINFO,
    SP_DEVICE_INTERFACE_DATA, SP_DEVICE_INTERFACE_DETAIL_DATA_W,
};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_IO_PENDING, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, FILE_SHARE_READ, FILE_SHARE_WRITE,
    OPEN_EXISTING,
};
use windows_sys::Win32::System::IO::{
    CancelIo, DeviceIoControl, GetOverlappedResult, OVERLAPPED,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, WaitForSingleObject,
};

const GENERIC_READ: u32 = 0x8000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;

// Interface GUID: {325ddf96-938c-11d3-9e34-0080c82727f4}
const GUID_USBIO_IFACE: windows_sys::core::GUID = windows_sys::core::GUID {
    data1: 0x325ddf96,
    data2: 0x938c,
    data3: 0x11d3,
    data4: [0x9e, 0x34, 0x00, 0x80, 0xc8, 0x27, 0x27, 0xf4],
};

// Verified IOCTL codes from specification §3.1
const IOCTL_USBIO_INIT_DEVICE: u32 = 0x8094206C;
const IOCTL_USBIO_GET_DESCRIPTOR: u32 = 0x80942006;
const IOCTL_USBIO_SET_CONFIGURATION: u32 = 0x80942024;
const IOCTL_USBIO_GET_CONFIG_INFO: u32 = 0x80942050;
const IOCTL_USBIO_BIND_PIPE: u32 = 0x80942078;

const FALLBACK_BULK_OUT_ENDPOINTS: [u8; 3] = [0x03, 0x01, 0x02];
const FALLBACK_BULK_IN_ENDPOINTS: [u8; 3] = [0x81, 0x82, 0x83];

const GET_DESCRIPTOR_REQ: [u8; 8] = [0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00];
const GET_CONFIG_DESCRIPTOR_REQ: [u8; 8] = [0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00];

pub struct WindowsUsbTransport {
    main_handle: HANDLE,
    pipe_out: HANDLE,
    pipe_in: HANDLE,
    last_path: Option<String>,
}

unsafe impl Send for WindowsUsbTransport {}
unsafe impl Sync for WindowsUsbTransport {}

impl WindowsUsbTransport {
    pub fn new() -> Self {
        Self {
            main_handle: INVALID_HANDLE_VALUE,
            pipe_out: INVALID_HANDLE_VALUE,
            pipe_in: INVALID_HANDLE_VALUE,
            last_path: None,
        }
    }

    /// Enumerate USBIO device paths via SetupDi
    pub fn list_devices() -> Vec<String> {
        let mut paths = Vec::new();
        log_event(
            "INFO",
            "USB_ENUM",
            "Scanning SetupDi for SUTO USBIO devices {325ddf96-938c-11d3-9e34-0080c82727f4}...",
            None,
        );

        unsafe {
            let devs: HDEVINFO = SetupDiGetClassDevsW(
                &GUID_USBIO_IFACE,
                null(),
                null_mut(),
                DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
            );
            if devs == INVALID_HANDLE_VALUE as isize {
                let err = GetLastError();
                log_event(
                    "ERROR",
                    "USB_ENUM",
                    &format!("SetupDiGetClassDevsW failed, GetLastError={}", err),
                    None,
                );
                return paths;
            }

            let mut ifd: SP_DEVICE_INTERFACE_DATA = std::mem::zeroed();
            ifd.cbSize = std::mem::size_of::<SP_DEVICE_INTERFACE_DATA>() as u32;

            let mut idx = 0;
            while SetupDiEnumDeviceInterfaces(devs, null_mut(), &GUID_USBIO_IFACE, idx, &mut ifd) != 0 {
                let mut need = 0;
                SetupDiGetDeviceInterfaceDetailW(devs, &ifd, null_mut(), 0, &mut need, null_mut());
                if need > 0 {
                    let mut buffer: Vec<u8> = vec![0; need as usize];
                    let detail_ptr = buffer.as_mut_ptr() as *mut SP_DEVICE_INTERFACE_DETAIL_DATA_W;
                    (*detail_ptr).cbSize = std::mem::size_of::<SP_DEVICE_INTERFACE_DETAIL_DATA_W>() as u32;

                    if SetupDiGetDeviceInterfaceDetailW(devs, &ifd, detail_ptr, need, null_mut(), null_mut()) != 0 {
                        let path_slice = (*detail_ptr).DevicePath.as_ptr();
                        let mut len = 0;
                        while *path_slice.add(len) != 0 {
                            len += 1;
                        }
                        let path_u16 = std::slice::from_raw_parts(path_slice, len);
                        if let Ok(path_str) = String::from_utf16(path_u16) {
                            log_event(
                                "INFO",
                                "USB_ENUM",
                                &format!("Found device interface [{}]: {}", idx, path_str),
                                None,
                            );
                            paths.push(path_str);
                        }
                    }
                }
                idx += 1;
            }
            SetupDiDestroyDeviceInfoList(devs);
        }

        log_event(
            "INFO",
            "USB_ENUM",
            &format!("SetupDi enumeration complete. Total SUTO device(s): {}", paths.len()),
            None,
        );
        paths
    }

    fn open_handle(wide_path: &[u16]) -> Result<HANDLE, String> {
        let path_str = String::from_utf16_lossy(wide_path);
        log_event(
            "DEBUG",
            "USB_OPEN",
            &format!("CreateFileW on {}", path_str),
            None,
        );

        unsafe {
            let h = CreateFileW(
                wide_path.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED,
                null_mut(),
            );
            if h == INVALID_HANDLE_VALUE {
                let err = GetLastError();
                let msg = format!("CreateFileW failed on {}, error code: {}", path_str, err);
                log_event("ERROR", "USB_OPEN", &msg, None);
                return Err(msg);
            }

            // Init device ioctl (0x8094206C)
            let mut out = [0u8; 12];
            let mut ret = 0;
            let ok = DeviceIoControl(
                h,
                IOCTL_USBIO_INIT_DEVICE,
                null(),
                0,
                out.as_mut_ptr() as *mut c_void,
                12,
                &mut ret,
                null_mut(),
            );
            if ok == 0 {
                let err = GetLastError();
                CloseHandle(h);
                let msg = format!("IOCTL_USBIO_INIT_DEVICE (0x6C) failed, error code: {}", err);
                log_event("ERROR", "USB_INIT", &msg, None);
                return Err(msg);
            }

            log_event(
                "INFO",
                "USB_INIT",
                &format!("IOCTL_USBIO_INIT_DEVICE (0x6C) succeeded, returned {} bytes", ret),
                Some(&out[..ret as usize]),
            );

            Ok(h)
        }
    }

    pub fn open(&mut self, path: Option<&str>) -> Result<(), String> {
        self.close()?;

        log_event(
            "INFO",
            "USB_OPEN",
            &format!("Initiating SUTO USB connection (requested path: {:?})", path),
            None,
        );

        let target_path = match path {
            Some(p) => p.to_string(),
            None => {
                let devs = Self::list_devices();
                devs.into_iter().next().ok_or_else(|| {
                    let msg = "No SUTO USB device found with GUID {325ddf96-938c-11d3-9e34-0080c82727f4}".to_string();
                    log_event("WARN", "USB_OPEN", &msg, None);
                    msg
                })?
            }
        };

        log_event("INFO", "USB_OPEN", &format!("Target device path selected: {}", target_path), None);
        self.last_path = Some(target_path.clone());

        let wide_path: Vec<u16> = target_path.encode_utf16().chain(std::iter::once(0)).collect();

        unsafe {
            // 1. Open Main Handle
            log_event("INFO", "USB_OPEN", "Step 1/5: Opening Main Device Handle...", None);
            let main_h = Self::open_handle(&wide_path)?;

            // 2. GET_DESCRIPTOR (18 bytes)
            log_event("INFO", "USB_OPEN", "Step 2/5: IOCTL_USBIO_GET_DESCRIPTOR (0x80942006)...", None);
            let mut desc_out = [0u8; 18];
            let mut ret = 0;
            let ok = DeviceIoControl(
                main_h,
                IOCTL_USBIO_GET_DESCRIPTOR,
                GET_DESCRIPTOR_REQ.as_ptr() as *const c_void,
                GET_DESCRIPTOR_REQ.len() as u32,
                desc_out.as_mut_ptr() as *mut c_void,
                18,
                &mut ret,
                null_mut(),
            );
            if ok == 0 || desc_out[0] != 0x12 || desc_out[1] != 0x01 {
                let err = GetLastError();
                CloseHandle(main_h);
                let msg = format!("GET_DESCRIPTOR failed, ok={}, err={}, desc={:02X?}", ok, err, desc_out);
                log_event("ERROR", "USB_DESC", &msg, None);
                return Err(msg);
            }

            log_event(
                "INFO",
                "USB_DESC",
                &format!(
                    "Device Descriptor verified (18 bytes). bcdUSB={:02X}{:02X}, idVendor={:02X}{:02X}, idProduct={:02X}{:02X}",
                    desc_out[3], desc_out[2], desc_out[9], desc_out[8], desc_out[11], desc_out[10]
                ),
                Some(&desc_out[..ret as usize]),
            );

            // 2.5 Best-effort GET_DESCRIPTOR (Configuration Descriptor, 9 bytes) to learn bNumInterfaces
            let mut cfg_desc_out = [0u8; 9];
            let mut cfg_desc_ret = 0u32;
            let cfg_desc_ok = DeviceIoControl(
                main_h,
                IOCTL_USBIO_GET_DESCRIPTOR,
                GET_CONFIG_DESCRIPTOR_REQ.as_ptr() as *const c_void,
                GET_CONFIG_DESCRIPTOR_REQ.len() as u32,
                cfg_desc_out.as_mut_ptr() as *mut c_void,
                cfg_desc_out.len() as u32,
                &mut cfg_desc_ret,
                null_mut(),
            );
            let reported_ifaces: Option<u16> = if cfg_desc_ok != 0
                && cfg_desc_ret >= 9
                && cfg_desc_out[0] == 0x09
                && cfg_desc_out[1] == 0x02
                && cfg_desc_out[4] > 0
            {
                log_event(
                    "INFO",
                    "USB_DESC",
                    &format!(
                        "Configuration Descriptor verified: bNumInterfaces={}, bConfigurationValue={}",
                        cfg_desc_out[4], cfg_desc_out[5]
                    ),
                    Some(&cfg_desc_out[..cfg_desc_ret as usize]),
                );
                Some(cfg_desc_out[4] as u16)
            } else {
                None
            };

            // 3. SET_CONFIGURATION (260 bytes, trying reported interface count first, then 2/1/3 fallbacks)
            let mut iface_counts: Vec<u16> = Vec::new();
            if let Some(n) = reported_ifaces {
                iface_counts.push(n);
            }
            for fallback_n in [2u16, 1u16, 3u16] {
                if !iface_counts.contains(&fallback_n) {
                    iface_counts.push(fallback_n);
                }
            }

            for n_ifaces in iface_counts {
                let cfg_blob = build_usbio_set_configuration(n_ifaces);
                log_event(
                    "INFO",
                    "USB_OPEN",
                    &format!(
                        "Step 3/5: IOCTL_USBIO_SET_CONFIGURATION (0x80942024, NbOfInterfaces={})...",
                        n_ifaces
                    ),
                    None,
                );
                let cfg_ok = DeviceIoControl(
                    main_h,
                    IOCTL_USBIO_SET_CONFIGURATION,
                    cfg_blob.as_ptr() as *const c_void,
                    cfg_blob.len() as u32,
                    null_mut(),
                    0,
                    &mut ret,
                    null_mut(),
                );
                let cfg_err = if cfg_ok != 0 { 0 } else { GetLastError() };
                log_event(
                    if cfg_ok != 0 { "INFO" } else { "WARN" },
                    "USB_CFG",
                    &format!(
                        "IOCTL_USBIO_SET_CONFIGURATION (NbOfInterfaces={}) returned code={}, ret={}, last_err={} (0x{:08X})",
                        n_ifaces, cfg_ok, ret, cfg_err, cfg_err
                    ),
                    Some(&cfg_blob[..28]),
                );
                if cfg_ok != 0 {
                    break;
                }
            }

            // 3.1 GET_CONFIG_INFO (0x80942050, 776 bytes out) to discover actual Bulk IN/OUT endpoints
            let mut cfg_info = [0u8; USBIO_CONFIG_INFO_SIZE];
            let mut info_ret = 0u32;
            let info_ok = DeviceIoControl(
                main_h,
                IOCTL_USBIO_GET_CONFIG_INFO,
                null(),
                0,
                cfg_info.as_mut_ptr() as *mut c_void,
                cfg_info.len() as u32,
                &mut info_ret,
                null_mut(),
            );
            log_event(
                if info_ok != 0 { "INFO" } else { "WARN" },
                "USB_CFG",
                &format!("IOCTL_USBIO_GET_CONFIG_INFO returned code={}, ret={}", info_ok, info_ret),
                None,
            );

            let discovered_eps: Option<(u8, u8)> = if info_ok != 0 && (info_ret as usize) >= USBIO_CONFIG_INFO_SIZE {
                if let Some(parsed) = parse_usbio_config_info(&cfg_info) {
                    for iface in &parsed.interfaces {
                        log_event(
                            "INFO",
                            "USB_CFG",
                            &format!(
                                "  Interface {} alt={} class=0x{:02X} sub=0x{:02X} proto=0x{:02X} pipes={}",
                                iface.interface_number,
                                iface.alternate_setting,
                                iface.class,
                                iface.sub_class,
                                iface.protocol,
                                iface.number_of_pipes
                            ),
                            None,
                        );
                    }
                    for pipe in &parsed.pipes {
                        log_event(
                            "INFO",
                            "USB_CFG",
                            &format!(
                                "  Pipe ep=0x{:02X} type={} maxPkt={} maxXfer={} iface={}",
                                pipe.endpoint_address,
                                pipe.pipe_type,
                                pipe.maximum_packet_size,
                                pipe.maximum_transfer_size,
                                pipe.interface_number
                            ),
                            None,
                        );
                    }
                    let selected = select_usbio_bulk_endpoints(&parsed);
                    if let Some((ep_in, ep_out)) = selected {
                        log_event(
                            "INFO",
                            "USB_CFG",
                            &format!(
                                "Selected SUTO Bulk endpoints from GET_CONFIG_INFO: IN=0x{:02X}, OUT=0x{:02X}",
                                ep_in, ep_out
                            ),
                            None,
                        );
                    }
                    selected
                } else {
                    None
                }
            } else {
                None
            };

            let mut out_candidates: Vec<u8> = Vec::new();
            let mut in_candidates: Vec<u8> = Vec::new();
            if let Some((ep_in, ep_out)) = discovered_eps {
                in_candidates.push(ep_in);
                out_candidates.push(ep_out);
            }
            for ep in FALLBACK_BULK_OUT_ENDPOINTS {
                if !out_candidates.contains(&ep) {
                    out_candidates.push(ep);
                }
            }
            for ep in FALLBACK_BULK_IN_ENDPOINTS {
                if !in_candidates.contains(&ep) {
                    in_candidates.push(ep);
                }
            }

            // 4. Open OUT pipe (try discovered Bulk OUT endpoint first, then fallbacks)
            log_event(
                "INFO",
                "USB_OPEN",
                &format!("Step 4/5: Binding OUT Pipe (candidates: {:02X?})...", out_candidates),
                None,
            );
            let pipe_out_h = Self::open_handle(&wide_path)?;
            let mut bound_out: Option<u8> = None;
            let mut last_out_err: u32 = 0;
            for &ep_out in &out_candidates {
                let bind_out_ok = DeviceIoControl(
                    pipe_out_h,
                    IOCTL_USBIO_BIND_PIPE,
                    &ep_out as *const _ as *const c_void,
                    1,
                    null_mut(),
                    0,
                    &mut ret,
                    null_mut(),
                );
                if bind_out_ok != 0 {
                    bound_out = Some(ep_out);
                    break;
                }
                last_out_err = GetLastError();
                log_event(
                    "WARN",
                    "USB_PIPE",
                    &format!(
                        "BIND_PIPE (OUT endpoint 0x{:02X}) failed, error: {} (0x{:08X})",
                        ep_out, last_out_err, last_out_err
                    ),
                    None,
                );
            }
            let bound_out_ep = match bound_out {
                Some(ep) => {
                    log_event("INFO", "USB_PIPE", &format!("OUT Pipe (endpoint 0x{:02X}) successfully bound", ep), None);
                    ep
                }
                None => {
                    CloseHandle(pipe_out_h);
                    CloseHandle(main_h);
                    let msg = format!(
                        "BIND_PIPE (OUT endpoints {:02X?}) failed, last error: {} (0x{:08X})",
                        out_candidates, last_out_err, last_out_err
                    );
                    log_event("ERROR", "USB_PIPE", &msg, None);
                    return Err(msg);
                }
            };

            // 5. Open IN pipe (try discovered Bulk IN endpoint first, then fallbacks)
            log_event(
                "INFO",
                "USB_OPEN",
                &format!("Step 5/5: Binding IN Pipe (candidates: {:02X?})...", in_candidates),
                None,
            );
            let pipe_in_h = Self::open_handle(&wide_path)?;
            let mut bound_in: Option<u8> = None;
            let mut last_in_err: u32 = 0;
            for &ep_in in &in_candidates {
                let bind_in_ok = DeviceIoControl(
                    pipe_in_h,
                    IOCTL_USBIO_BIND_PIPE,
                    &ep_in as *const _ as *const c_void,
                    1,
                    null_mut(),
                    0,
                    &mut ret,
                    null_mut(),
                );
                if bind_in_ok != 0 {
                    bound_in = Some(ep_in);
                    break;
                }
                last_in_err = GetLastError();
                log_event(
                    "WARN",
                    "USB_PIPE",
                    &format!(
                        "BIND_PIPE (IN endpoint 0x{:02X}) failed, error: {} (0x{:08X})",
                        ep_in, last_in_err, last_in_err
                    ),
                    None,
                );
            }
            let bound_in_ep = match bound_in {
                Some(ep) => {
                    log_event("INFO", "USB_PIPE", &format!("IN Pipe (endpoint 0x{:02X}) successfully bound", ep), None);
                    ep
                }
                None => {
                    CloseHandle(pipe_in_h);
                    CloseHandle(pipe_out_h);
                    CloseHandle(main_h);
                    let msg = format!(
                        "BIND_PIPE (IN endpoints {:02X?}) failed, last error: {} (0x{:08X})",
                        in_candidates, last_in_err, last_in_err
                    );
                    log_event("ERROR", "USB_PIPE", &msg, None);
                    return Err(msg);
                }
            };

            self.main_handle = main_h;
            self.pipe_out = pipe_out_h;
            self.pipe_in = pipe_in_h;

            log_event(
                "INFO",
                "USB_OPEN",
                &format!(
                    "SUTO Direct USB Connection fully initialized and ready! (IN=0x{:02X}, OUT=0x{:02X})",
                    bound_in_ep, bound_out_ep
                ),
                None,
            );
            Ok(())
        }
    }
}

impl SutoTransport for WindowsUsbTransport {
    fn is_open(&self) -> bool {
        self.pipe_out != INVALID_HANDLE_VALUE && self.pipe_in != INVALID_HANDLE_VALUE
    }

    fn write(&mut self, data: &[u8], timeout_ms: u32) -> Result<usize, String> {
        if !self.is_open() {
            let msg = "Write failed: Device not open".to_string();
            log_event("ERROR", "USB_TX", &msg, None);
            return Err(msg);
        }

        log_event(
            "DEBUG",
            "USB_TX",
            &format!("Writing {} bytes to OUT pipe (timeout: {}ms)", data.len(), timeout_ms),
            Some(data),
        );

        unsafe {
            let mut ov: OVERLAPPED = std::mem::zeroed();
            ov.hEvent = CreateEventW(null(), 1, 0, null());
            if ov.hEvent.is_null() {
                let err = GetLastError();
                let msg = format!("CreateEventW failed: {}", err);
                log_event("ERROR", "USB_TX", &msg, None);
                return Err(msg);
            }

            let mut written = 0;
            let r = WriteFile(
                self.pipe_out,
                data.as_ptr(),
                data.len() as u32,
                null_mut(),
                &mut ov,
            );

            let res = if r == 0 && GetLastError() == ERROR_IO_PENDING {
                if WaitForSingleObject(ov.hEvent, timeout_ms) == WAIT_OBJECT_0 {
                    GetOverlappedResult(self.pipe_out, &mut ov, &mut written, 0);
                    log_event("DEBUG", "USB_TX", &format!("Overlapped write completed: {} bytes", written), None);
                    Ok(written as usize)
                } else {
                    CancelIo(self.pipe_out);
                    let mut dummy = 0;
                    GetOverlappedResult(self.pipe_out, &mut ov, &mut dummy, 1);
                    let msg = format!("Write pipe timeout ({}ms)", timeout_ms);
                    log_event("WARN", "USB_TX", &msg, None);
                    Err(msg)
                }
            } else if r != 0 {
                GetOverlappedResult(self.pipe_out, &mut ov, &mut written, 0);
                log_event("DEBUG", "USB_TX", &format!("Synchronous write completed: {} bytes", written), None);
                Ok(written as usize)
            } else {
                let err = GetLastError();
                let msg = format!("WriteFile error: {}", err);
                log_event("ERROR", "USB_TX", &msg, None);
                CloseHandle(ov.hEvent);
                let _ = self.close();
                return Err(msg);
            };

            CloseHandle(ov.hEvent);
            res
        }
    }

    fn read(&mut self, max_len: usize, timeout_ms: u32) -> Result<Vec<u8>, String> {
        if !self.is_open() {
            let msg = "Read failed: Device not open".to_string();
            log_event("ERROR", "USB_RX", &msg, None);
            return Err(msg);
        }

        unsafe {
            let mut ov: OVERLAPPED = std::mem::zeroed();
            ov.hEvent = CreateEventW(null(), 1, 0, null());
            if ov.hEvent.is_null() {
                let err = GetLastError();
                let msg = format!("CreateEventW failed: {}", err);
                log_event("ERROR", "USB_RX", &msg, None);
                return Err(msg);
            }

            let mut buf = vec![0u8; max_len];
            let mut read_bytes = 0;
            let r = ReadFile(
                self.pipe_in,
                buf.as_mut_ptr(),
                max_len as u32,
                null_mut(),
                &mut ov,
            );

            let res = if r == 0 && GetLastError() == ERROR_IO_PENDING {
                if WaitForSingleObject(ov.hEvent, timeout_ms) == WAIT_OBJECT_0 {
                    GetOverlappedResult(self.pipe_in, &mut ov, &mut read_bytes, 0);
                    buf.truncate(read_bytes as usize);
                    if read_bytes > 0 {
                        log_event(
                            "DEBUG",
                            "USB_RX",
                            &format!("Overlapped read completed: {} bytes", read_bytes),
                            Some(&buf),
                        );
                    }
                    Ok(buf)
                } else {
                    CancelIo(self.pipe_in);
                    let mut dummy = 0;
                    GetOverlappedResult(self.pipe_in, &mut ov, &mut dummy, 1);
                    Ok(Vec::new())
                }
            } else if r != 0 {
                GetOverlappedResult(self.pipe_in, &mut ov, &mut read_bytes, 0);
                buf.truncate(read_bytes as usize);
                if read_bytes > 0 {
                    log_event(
                        "DEBUG",
                        "USB_RX",
                        &format!("Synchronous read completed: {} bytes", read_bytes),
                        Some(&buf),
                    );
                }
                Ok(buf)
            } else {
                let err = GetLastError();
                let msg = format!("ReadFile error: {}", err);
                log_event("ERROR", "USB_RX", &msg, None);
                CloseHandle(ov.hEvent);
                let _ = self.close();
                return Err(msg);
            };

            CloseHandle(ov.hEvent);
            res
        }
    }

    fn close(&mut self) -> Result<(), String> {
        log_event("INFO", "USB_CLOSE", "Closing SUTO USB device handles...", None);
        unsafe {
            if self.pipe_in != INVALID_HANDLE_VALUE {
                CancelIo(self.pipe_in);
                CloseHandle(self.pipe_in);
                self.pipe_in = INVALID_HANDLE_VALUE;
            }
            if self.pipe_out != INVALID_HANDLE_VALUE {
                CancelIo(self.pipe_out);
                CloseHandle(self.pipe_out);
                self.pipe_out = INVALID_HANDLE_VALUE;
            }
            if self.main_handle != INVALID_HANDLE_VALUE {
                CancelIo(self.main_handle);
                CloseHandle(self.main_handle);
                self.main_handle = INVALID_HANDLE_VALUE;
            }
        }
        log_event("INFO", "USB_CLOSE", "Handles successfully closed", None);
        Ok(())
    }

    fn supports_reconnect(&self) -> bool {
        true
    }

    fn reconnect(&mut self, _log_errors: bool) -> Result<(), String> {
        let _ = self.close();
        let saved_path = self.last_path.clone();
        if let Some(ref p) = saved_path {
            if self.open(Some(p.as_str())).is_ok() {
                return Ok(());
            }
        }
        self.open(None)
    }
}
