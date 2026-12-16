//! macOS Native USB Transport for SUTO hardware via rusb / IOKit
//!
//! Provides direct low-level USB bulk communication without requiring kernel drivers.

#![cfg(target_os = "macos")]

use super::logger::log_event;
use super::transport::SutoTransport;
use super::usb_select::{
    pick_preferred_bulk_in, pick_preferred_bulk_out, select_suto_bulk_interface, UsbBulkCandidate,
    SUTO_DEFAULT_BULK_IN, SUTO_LEGACY_BULK_OUT,
};
use rusb::{Device, DeviceDescriptor, DeviceHandle, Direction, GlobalContext, TransferType};
use std::time::Duration;

pub const SUTO_VID: u16 = 0x16C0;
pub const DEFAULT_BULK_OUT: u8 = SUTO_LEGACY_BULK_OUT;
pub const DEFAULT_BULK_IN: u8 = SUTO_DEFAULT_BULK_IN;

pub struct MacUsbTransport {
    handle: Option<DeviceHandle<GlobalContext>>,
    interface_num: u8,
    ep_out: u8,
    ep_in: u8,
    product_name: Option<String>,
    last_path: Option<String>,
    is_open: bool,
}

impl MacUsbTransport {
    pub fn new() -> Self {
        Self {
            handle: None,
            interface_num: 0,
            ep_out: DEFAULT_BULK_OUT,
            ep_in: DEFAULT_BULK_IN,
            product_name: None,
            last_path: None,
            is_open: false,
        }
    }

    pub fn list_devices() -> Vec<String> {
        let mut results = Vec::new();
        let devices = match rusb::devices() {
            Ok(d) => d,
            Err(e) => {
                log_event("WARN", "USB_LIST", &format!("Failed to enumerate USB devices on macOS: {:?}", e), None);
                return results;
            }
        };

        for dev in devices.iter() {
            if let Ok(desc) = dev.device_descriptor() {
                let vid = desc.vendor_id();
                let pid = desc.product_id();
                let is_suto = vid == SUTO_VID;

                let product_name = if let Ok(h) = dev.open() {
                    h.read_product_string_ascii(&desc).unwrap_or_default()
                } else {
                    String::new()
                };

                let label = if !product_name.is_empty() {
                    product_name
                } else if is_suto {
                    "SUTO Sensor".to_string()
                } else {
                    "USB Device".to_string()
                };

                let entry = format!(
                    "Bus {:03} Device {:03} | VID:0x{:04X} PID:0x{:04X} ({})",
                    dev.bus_number(),
                    dev.address(),
                    vid,
                    pid,
                    label
                );

                if is_suto {
                    results.insert(0, entry); // Prioritize SUTO devices at the top
                } else {
                    results.push(entry);
                }
            }
        }

        log_event("INFO", "USB_LIST", &format!("Discovered {} USB devices on macOS", results.len()), None);
        results
    }

    pub fn open(&mut self, path: Option<&str>) -> Result<(), String> {
        log_event("INFO", "USB_OPEN", &format!("Attempting to open USB device on macOS (target: {:?})", path), None);

        let devices = rusb::devices().map_err(|e| format!("Failed to enumerate USB devices: {:?}", e))?;

        let mut target_device: Option<Device<GlobalContext>> = None;
        let mut target_desc: Option<DeviceDescriptor> = None;

        // 1. Search for device (prefer exact Bus/Device match when provided)
        if let Some(p) = path {
            for dev in devices.iter() {
                if let Ok(desc) = dev.device_descriptor() {
                    let bus_str = format!("Bus {:03} Device {:03}", dev.bus_number(), dev.address());
                    if p.contains(&bus_str) {
                        target_device = Some(dev);
                        target_desc = Some(desc);
                        break;
                    }
                }
            }
        }

        if target_device.is_none() {
            for dev in devices.iter() {
                if let Ok(desc) = dev.device_descriptor() {
                    let matches_path = if let Some(p) = path {
                        let id_str = format!("VID:0x{:04X}", desc.vendor_id());
                        let id_str_lower = format!("vid:0x{:04x}", desc.vendor_id());
                        p.contains(&id_str) || p.contains(&id_str_lower)
                    } else {
                        false
                    };

                    if matches_path || (path.is_none() && desc.vendor_id() == SUTO_VID) {
                        target_device = Some(dev);
                        target_desc = Some(desc);
                        break;
                    }
                }
            }
        }

        // Helper to verify a device actually has bulk IN and OUT endpoints (avoids picking up keyboards/hubs)
        fn has_bulk_endpoints(dev: &Device<GlobalContext>) -> bool {
            if let Ok(config_desc) = dev.active_config_descriptor().or_else(|_| dev.config_descriptor(0)) {
                for iface in config_desc.interfaces() {
                    for iface_desc in iface.descriptors() {
                        let mut has_in = false;
                        let mut has_out = false;
                        for ep in iface_desc.endpoint_descriptors() {
                            if ep.transfer_type() == TransferType::Bulk {
                                if ep.direction() == Direction::In { has_in = true; }
                                if ep.direction() == Direction::Out { has_out = true; }
                            }
                        }
                        if has_in && has_out {
                            return true;
                        }
                    }
                }
            }
            false
        }

        // Fallback: If no explicit match and no SUTO VID found, look for any non-Apple device with valid bulk endpoints
        if target_device.is_none() && path.is_none() {
            for dev in devices.iter() {
                if let Ok(desc) = dev.device_descriptor() {
                    // Skip root hubs, Apple devices, and devices without bulk endpoints
                    if desc.vendor_id() != 0x05ac && desc.vendor_id() != 0x0000 && has_bulk_endpoints(&dev) {
                        target_device = Some(dev);
                        target_desc = Some(desc);
                        break;
                    }
                }
            }
        }

        let dev = target_device.ok_or_else(|| {
            "No SUTO USB bulk device (VID: 0x16C0) detected. If your sensor is connected via a USB-to-RS485 cable/adapter (e.g. CH340 / FTDI), please connect via the 'Modbus RTU' tab instead.".to_string()
        })?;
        let desc = target_desc.unwrap();

        log_event(
            "INFO",
            "USB_OPEN",
            &format!("Found target USB device VID:0x{:04X} PID:0x{:04X}", desc.vendor_id(), desc.product_id()),
            None,
        );

        let handle = dev.open().map_err(|e| format!("Failed to open USB device: {:?}. Please check permissions.", e))?;
        let product_name = handle
            .read_product_string_ascii(&desc)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if let Some(ref pname) = product_name {
            log_event("INFO", "USB_OPEN", &format!("USB product string: '{}'", pname), None);
        }

        // 2. Locate configuration and interface with Bulk IN and Bulk OUT endpoints
        let config_desc = dev.active_config_descriptor()
            .or_else(|_| dev.config_descriptor(0))
            .map_err(|e| format!("Failed to read USB config descriptor: {:?}", e))?;

        let mut candidates: Vec<UsbBulkCandidate> = Vec::new();

        for iface in config_desc.interfaces() {
            for iface_desc in iface.descriptors() {
                let mut bulk_ins: Vec<u8> = Vec::new();
                let mut bulk_outs: Vec<u8> = Vec::new();
                let mut ep_summary: Vec<String> = Vec::new();

                for ep in iface_desc.endpoint_descriptors() {
                    ep_summary.push(format!(
                        "0x{:02X}({:?}/{:?})",
                        ep.address(),
                        ep.direction(),
                        ep.transfer_type()
                    ));
                    if ep.transfer_type() == TransferType::Bulk {
                        match ep.direction() {
                            Direction::In => bulk_ins.push(ep.address()),
                            Direction::Out => bulk_outs.push(ep.address()),
                        }
                    }
                }

                log_event(
                    "INFO",
                    "USB_OPEN",
                    &format!(
                        "Interface {} alt {} class=0x{:02X} sub=0x{:02X} proto=0x{:02X} endpoints=[{}]",
                        iface_desc.interface_number(),
                        iface_desc.setting_number(),
                        iface_desc.class_code(),
                        iface_desc.sub_class_code(),
                        iface_desc.protocol_code(),
                        ep_summary.join(", ")
                    ),
                    None,
                );

                if let (Some(ep_i), Some(ep_o)) = (
                    pick_preferred_bulk_in(&bulk_ins),
                    pick_preferred_bulk_out(&bulk_outs),
                ) {
                    candidates.push(UsbBulkCandidate {
                        interface_number: iface_desc.interface_number(),
                        alternate_setting: iface_desc.setting_number(),
                        interface_class: iface_desc.class_code(),
                        ep_in: ep_i,
                        ep_out: ep_o,
                    });
                }
            }
        }

        let chosen = select_suto_bulk_interface(&candidates).ok_or_else(|| {
            "Could not find valid Bulk IN/OUT endpoints on USB device.".to_string()
        })?;
        let iface_num = chosen.interface_number;
        let selected_ep_in = chosen.ep_in;
        let selected_ep_out = chosen.ep_out;

        // 3. Detach kernel driver if active on macOS
        if let Ok(active) = handle.kernel_driver_active(iface_num) {
            if active {
                log_event("INFO", "USB_OPEN", &format!("Detaching active kernel driver on interface {}", iface_num), None);
                let _ = handle.detach_kernel_driver(iface_num);
            }
        }

        // 4. Claim the interface
        handle.claim_interface(iface_num)
            .map_err(|e| format!("Failed to claim USB interface {}: {:?}", iface_num, e))?;

        if chosen.alternate_setting != 0 {
            handle.set_alternate_setting(iface_num, chosen.alternate_setting)
                .map_err(|e| format!("Failed to set alt setting {} on USB interface {}: {:?}", chosen.alternate_setting, iface_num, e))?;
        }

        log_event(
            "INFO",
            "USB_OPEN",
            &format!(
                "Successfully claimed USB interface {} (class=0x{:02X}, IN=0x{:02X}, OUT=0x{:02X})",
                iface_num, chosen.interface_class, selected_ep_in, selected_ep_out
            ),
            None,
        );

        self.handle = Some(handle);
        self.interface_num = iface_num;
        self.ep_out = selected_ep_out;
        self.ep_in = selected_ep_in;
        self.product_name = product_name;
        if path.is_some() {
            self.last_path = path.map(|s| s.to_string());
        }
        self.is_open = true;

        Ok(())
    }

    fn drop_dead_handle(&mut self) {
        if let Some(handle) = self.handle.take() {
            let _ = handle.release_interface(self.interface_num);
        }
        self.is_open = false;
    }
}

impl SutoTransport for MacUsbTransport {
    fn is_open(&self) -> bool {
        self.is_open && self.handle.is_some()
    }

    fn device_hint(&self) -> Option<String> {
        self.product_name.clone()
    }

    fn write(&mut self, data: &[u8], timeout_ms: u32) -> Result<usize, String> {
        let timeout = Duration::from_millis(timeout_ms as u64);
        let res = {
            let handle = self.handle.as_mut().ok_or("USB handle not open")?;
            handle.write_bulk(self.ep_out, data, timeout)
        };

        match res {
            Ok(n) => Ok(n),
            Err(rusb::Error::Timeout) => Err(format!("macOS USB bulk write timeout ({}ms)", timeout_ms)),
            Err(e) => {
                self.drop_dead_handle();
                Err(format!("macOS USB bulk write error: {:?}", e))
            }
        }
    }

    fn read(&mut self, max_len: usize, timeout_ms: u32) -> Result<Vec<u8>, String> {
        let timeout = Duration::from_millis(timeout_ms as u64);
        let mut buf = vec![0u8; max_len];
        let res = {
            let handle = self.handle.as_mut().ok_or("USB handle not open")?;
            handle.read_bulk(self.ep_in, &mut buf, timeout)
        };

        match res {
            Ok(n) => {
                buf.truncate(n);
                Ok(buf)
            }
            Err(rusb::Error::Timeout) => Ok(Vec::new()),
            Err(e) => {
                self.drop_dead_handle();
                Err(format!("macOS USB bulk read error: {:?}", e))
            }
        }
    }

    fn close(&mut self) -> Result<(), String> {
        if let Some(handle) = self.handle.take() {
            let _ = handle.release_interface(self.interface_num);
            log_event("INFO", "USB_CLOSE", &format!("Released USB interface {}", self.interface_num), None);
        }
        self.is_open = false;
        Ok(())
    }

    fn supports_reconnect(&self) -> bool {
        true
    }

    fn reconnect(&mut self, _log_errors: bool) -> Result<(), String> {
        self.drop_dead_handle();
        let saved_path = self.last_path.clone();
        if let Some(ref p) = saved_path {
            if self.open(Some(p.as_str())).is_ok() {
                return Ok(());
            }
        }
        // Replugging a USB device on macOS often assigns a new Bus/Device address,
        // so fall back to auto-discovering the SUTO VID device.
        self.open(None)
    }
}
