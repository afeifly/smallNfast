//! SUTO Unified Communication Engine for Tauri
//!
//! Provides the state manager and Tauri IPC commands for SUTO device operations,
//! including USB direct communication, DS310 new protocol, System, Measurement, and Logger commands.

pub mod commands;
pub mod logger;
pub mod protocol;
pub mod transport;
pub mod usb_select;

pub mod driver_tcp;
pub mod driver_ble;
pub mod files;
pub mod modbus;
pub mod tray_service;
pub mod webserver;

pub use modbus::suto_read_modbus_registers;
pub use files::{
    suto_add_recent_file, suto_get_file_stats, suto_get_recent_files, suto_pick_file,
    suto_read_file, suto_read_file_slice, suto_remove_recent_file, suto_save_binary_file,
    suto_pick_folder, suto_save_file_to_path, RecentFileEntry,
};
pub use tray_service::*;
pub use webserver::*;

#[cfg(target_os = "windows")]
pub mod driver_windows;

#[cfg(target_os = "android")]
pub mod driver_android_usb;

#[cfg(target_os = "macos")]
pub mod driver_macos;

#[cfg(all(not(target_os = "windows"), not(target_os = "android"), not(target_os = "macos")))]
pub mod driver_stub;

use std::sync::Mutex;
use tauri::{Emitter, State};

use commands::*;
use logger::{log_event, SutoLogEntry};
use protocol::*;
use transport::{is_transport_write_error, SutoTransport};

#[cfg(target_os = "windows")]
type NativeUsb = driver_windows::WindowsUsbTransport;

#[cfg(target_os = "android")]
type NativeUsb = driver_android_usb::AndroidUsbTransport;

#[cfg(target_os = "macos")]
type NativeUsb = driver_macos::MacUsbTransport;

#[cfg(all(not(target_os = "windows"), not(target_os = "android"), not(target_os = "macos")))]
type NativeUsb = driver_stub::StubUsbTransport;

const MAX_CONSECUTIVE_POLL_ERROR_LOGS: u32 = 10;
const RECONNECT_MIN_INTERVAL_MS: u64 = 3000;
const RECONNECT_MAX_INTERVAL_MS: u64 = 5000;
const TIMEOUT_SENTINEL_VALUE: f64 = -9999.0;

#[derive(Debug, Default)]
pub struct PollHealthState {
    pub consecutive_errors: u32,
    value_command_logs: transport::PollCommandLogs,
    pub last_reconnect_attempt: Option<std::time::Instant>,
}

impl PollHealthState {
    fn should_log_error(&self) -> bool {
        self.consecutive_errors < MAX_CONSECUTIVE_POLL_ERROR_LOGS
    }

    fn reconnect_backoff(&self) -> std::time::Duration {
        let ms = if self.consecutive_errors < 3 {
            RECONNECT_MIN_INTERVAL_MS
        } else {
            RECONNECT_MAX_INTERVAL_MS
        };
        std::time::Duration::from_millis(ms)
    }

    fn can_attempt_reconnect(&self) -> bool {
        match self.last_reconnect_attempt {
            None => true,
            Some(ts) => ts.elapsed() >= self.reconnect_backoff(),
        }
    }

    fn record_error(&mut self, detail: &str) {
        self.consecutive_errors = self.consecutive_errors.saturating_add(1);
        if self.consecutive_errors <= MAX_CONSECUTIVE_POLL_ERROR_LOGS {
            log_event(
                "WARN",
                "SUTO_VAL",
                &format!(
                    "Poll failed ({}/{}): {}",
                    self.consecutive_errors, MAX_CONSECUTIVE_POLL_ERROR_LOGS, detail
                ),
                None,
            );
            if self.consecutive_errors == MAX_CONSECUTIVE_POLL_ERROR_LOGS {
                log_event(
                    "WARN",
                    "SUTO_VAL",
                    "Reached 10 consecutive poll errors; suppressing further repeated poll error logs until connection recovers.",
                    None,
                );
            }
        }
    }

    fn record_success(&mut self) {
        if self.consecutive_errors > 0 {
            log_event(
                "INFO",
                "SUTO_VAL",
                &format!(
                    "Connection restored after {} failed poll(s); live measurements resumed.",
                    self.consecutive_errors
                ),
                None,
            );
            self.consecutive_errors = 0;
            self.last_reconnect_attempt = None;
        }
    }
}

pub struct TcpDeviceSession {
    pub endpoint: String,
    pub host: String,
    pub port: u16,
    pub transport: Box<dyn SutoTransport>,
    pub dev_addr: u8,
    pub device_info: Option<DeviceInfo>,
    pub channels: Vec<ChannelInfo>,
    pub serial_number: Option<String>,
    pub device_name: Option<String>,
    pub poll_health: PollHealthState,
}

pub struct SutoState {
    pub transport: Mutex<Option<Box<dyn SutoTransport>>>,
    pub dev_addr: Mutex<u8>,
    pub cached_channels: Mutex<Vec<ChannelInfo>>,
    pub device_info: Mutex<Option<DeviceInfo>>,
    pub system_info: Mutex<Option<SystemInfo>>,
    pub tcp_devices: Mutex<std::collections::HashMap<String, TcpDeviceSession>>,
    pub last_values_cache: Mutex<Option<(std::time::Instant, Vec<MeasurementValue>)>>,
    pub single_poll_health: Mutex<PollHealthState>,
    pub bus_io_lock: Mutex<()>,
    pub readout_cancelled: std::sync::atomic::AtomicBool,
    pub last_logger_access_code: Mutex<Option<[u8; 2]>>,
    pub last_logger_finished_at: Mutex<Option<std::time::Instant>>,
    pub last_ble_device_id: Mutex<Option<String>>,
}

impl SutoState {
    pub fn new() -> Self {
        Self {
            transport: Mutex::new(None),
            dev_addr: Mutex::new(1),
            cached_channels: Mutex::new(Vec::new()),
            device_info: Mutex::new(None),
            system_info: Mutex::new(None),
            tcp_devices: Mutex::new(std::collections::HashMap::new()),
            last_values_cache: Mutex::new(None),
            single_poll_health: Mutex::new(PollHealthState::default()),
            bus_io_lock: Mutex::new(()),
            readout_cancelled: std::sync::atomic::AtomicBool::new(false),
            last_logger_access_code: Mutex::new(None),
            last_logger_finished_at: Mutex::new(None),
            last_ble_device_id: Mutex::new(None),
        }
    }
}

#[tauri::command]
pub fn suto_cancel_readout(cancelled: bool, state: State<'_, SutoState>) {
    state
        .readout_cancelled
        .store(cancelled, std::sync::atomic::Ordering::Relaxed);
}

// ---- Tauri Commands ----

#[tauri::command]
pub fn suto_list_usb_devices() -> Result<Vec<String>, String> {
    log_event("INFO", "SUTO_IPC", "suto_list_usb_devices invoked", None);
    Ok(NativeUsb::list_devices())
}

#[tauri::command]
pub async fn suto_connect_usb(
    path: Option<String>,
    state: State<'_, SutoState>,
) -> Result<u8, String> {
    log_event("INFO", "SUTO_IPC", &format!("suto_connect_usb called with path: {:?}", path), None);

    let mut native = NativeUsb::new();
    native.open(path.as_deref())?;

    // Perform discovery by sending 'A' with address 0
    log_event("INFO", "SUTO_DISC", "Sending Address 0 Discovery Query (command 'A' / 0x41)...", None);
    let disc_pkt = pack_packet(0, &[CMD_DISCOVERY_ASCII]);
    let reply = native.write_and_read(&disc_pkt, 2000)?;

    // As per specification §5.1:
    // "Send ASCII 'A' framed with address 0 (broadcast).
    // The reply's byte 0 is the device's real address (observed: 1).
    // All subsequent commands use that address."
    let active_addr = if !reply.is_empty() && reply[0] != 0 {
        reply[0]
    } else {
        1
    };

    log_event(
        "INFO",
        "SUTO_DISC",
        &format!("Discovery successful! Device assigned active RS485/Bus address: {} (0x{:02X})", active_addr, active_addr),
        None,
    );

    {
        let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
        *t_lock = Some(Box::new(native));

        let mut addr_lock = state.dev_addr.lock().unwrap_or_else(|p| p.into_inner());
        *addr_lock = active_addr;

        let mut info_lock = state.device_info.lock().unwrap_or_else(|p| p.into_inner());
        *info_lock = parse_device_info(&reply);

        let mut sys_lock = state.system_info.lock().unwrap_or_else(|p| p.into_inner());
        *sys_lock = None;

        let mut health_lock = state.single_poll_health.lock().unwrap_or_else(|p| p.into_inner());
        *health_lock = PollHealthState::default();
    }

    Ok(active_addr)
}

#[tauri::command]
pub async fn suto_discover_ethernet_broadcast(
    timeout_ms: Option<u64>,
    subnet_broadcast: Option<String>,
) -> Result<Vec<driver_tcp::DiscoveredEthernetDevice>, String> {
    log_event("INFO", "SUTO_IPC", "suto_discover_ethernet_broadcast called (CSLib protocol)", None);
    let duration = timeout_ms.unwrap_or(1500);
    tokio::task::spawn_blocking(move || {
        driver_tcp::discover_ethernet_broadcast(duration, subnet_broadcast)
    })
    .await
    .map_err(|e| format!("Broadcast discovery task error: {}", e))?
}

#[tauri::command]
pub async fn suto_connect_tcp(
    host: String,
    port: u16,
    state: State<'_, SutoState>,
) -> Result<u8, String> {
    log_event("INFO", "SUTO_IPC", &format!("suto_connect_tcp called with {}:{}", host, port), None);

    let endpoint = format!("{}:{}", host, port);
    let reused_session = {
        let tcp_map = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(existing) = tcp_map.get(&endpoint) {
            if existing.transport.is_open() && !existing.channels.is_empty() {
                Some((
                    existing.dev_addr,
                    existing.channels.len(),
                    existing.transport.try_clone_transport(),
                ))
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some((dev_addr, channel_len, cloned_transport)) = reused_session {
        if let Some(cloned) = cloned_transport {
            let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
            if t_lock.as_ref().is_none_or(|t| !t.is_open()) {
                *t_lock = Some(cloned);
            }
        }
        log_event(
            "INFO",
            "SUTO_IPC",
            &format!(
                "TCP session for {} already active with {} channels, reusing existing connection",
                endpoint, channel_len
            ),
            None,
        );
        return Ok(dev_addr);
    }

    let mut tcp = driver_tcp::TcpTransport::new();
    tcp.connect(&host, port)?;

    // Perform discovery by sending 'A' with address 0
    log_event("INFO", "SUTO_DISC", "Sending Address 0 Discovery Query over Ethernet...", None);
    let disc_pkt = pack_packet(0, &[CMD_DISCOVERY_ASCII]);
    let reply = tcp.write_and_read(&disc_pkt, 2500)?;

    let active_addr = if !reply.is_empty() && reply[0] != 0 {
        reply[0]
    } else {
        1
    };

    log_event(
        "INFO",
        "SUTO_DISC",
        &format!("Ethernet discovery successful! Device assigned active RS485/Bus address: {} (0x{:02X})", active_addr, active_addr),
        None,
    );

    let parsed_info = parse_device_info(&reply);

    let discovery_info = parsed_info.map(|device| device.system_info()).unwrap_or_default();
    let mut sn = discovery_info.serial_number;
    let mut dev_name = discovery_info.device_name;
    if parsed_info.unwrap_or_default().uses_sensor_metadata_queries(tcp.device_hint().as_deref()) {
        let cmd_sn = [CTY_SYS_INFO, SUB_NONE, ACT_GET_SERIAL_NUMBER];
        if let Ok(sn_raw) = tcp.write_and_read(&pack_packet(active_addr, &cmd_sn), 1500) {
            if let Ok(deframed) = deframe_multi_frame(&sn_raw) {
                if deframed.len() >= 4 {
                    let n = u32::from_le_bytes([deframed[0], deframed[1], deframed[2], deframed[3]]);
                    sn = Some(n.to_string());
                }
            }
        }
        if !parsed_info.is_some_and(|device| matches!(device.identification, DEVICE_TYPE_S461 | DEVICE_TYPE_S463 | 461 | 463)) {
            let cmd_name = [CTY_SYS_INFO, SUB_NONE, ACT_GET_DEVICE_NAME];
            if let Ok(name_raw) = tcp.write_and_read(&pack_packet(active_addr, &cmd_name), 1500) {
                if let Ok(deframed) = deframe_multi_frame(&name_raw) {
                    let n = String::from_utf8_lossy(&deframed).trim().to_string();
                    if !n.is_empty() {
                        dev_name = Some(n);
                    }
                }
            }
        }
    }

    let endpoint = format!("{}:{}", host, port);
    let prev_channels = {
        let tcp_map = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(dev) = tcp_map.get(&endpoint) {
            if !dev.channels.is_empty() {
                dev.channels.clone()
            } else {
                state.cached_channels.lock().unwrap_or_else(|p| p.into_inner()).clone()
            }
        } else {
            state.cached_channels.lock().unwrap_or_else(|p| p.into_inner()).clone()
        }
    };
    let chs: Vec<ChannelInfo> = prev_channels;
    let cloned_tcp = tcp.try_clone().ok();

    {
        let mut tcp_map = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
        tcp_map.insert(
            endpoint.clone(),
            TcpDeviceSession {
                endpoint,
                host: host.clone(),
                port,
                transport: Box::new(tcp),
                dev_addr: active_addr,
                device_info: parsed_info,
                channels: chs.clone(),
                serial_number: sn,
                device_name: dev_name,
                poll_health: PollHealthState::default(),
            },
        );
    }

    {
        if let Some(c_tcp) = cloned_tcp {
            let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
            *t_lock = Some(Box::new(c_tcp));
        }

        let mut addr_lock = state.dev_addr.lock().unwrap_or_else(|p| p.into_inner());
        *addr_lock = active_addr;

        let mut info_lock = state.device_info.lock().unwrap_or_else(|p| p.into_inner());
        *info_lock = parsed_info;

        if !chs.is_empty() {
            let mut ch_lock = state.cached_channels.lock().unwrap_or_else(|p| p.into_inner());
            *ch_lock = chs;
        }
    }

    Ok(active_addr)
}

#[tauri::command]
pub async fn suto_list_ble_devices(
    timeout_ms: Option<u64>,
    suto_only: Option<bool>,
) -> Result<Vec<driver_ble::BleDeviceInfo>, String> {
    log_event("INFO", "SUTO_IPC", "suto_list_ble_devices called", None);
    let scan_duration = timeout_ms.unwrap_or(3000).max(1000).min(10000);
    let filter = suto_only.unwrap_or(false);
    tauri::async_runtime::spawn(async move {
        driver_ble::BleTransport::list_devices(scan_duration, filter).await
    })
    .await
    .map_err(|e| format!("BLE scan task error: {}", e))?
}

#[tauri::command]
pub async fn suto_connect_ble(
    device_id: String,
    state: State<'_, SutoState>,
) -> Result<u8, String> {
    log_event("INFO", "SUTO_IPC", &format!("suto_connect_ble called with device_id: {}", device_id), None);

    let dev_id_clone = device_id.clone();
    let mut ble = tauri::async_runtime::spawn(async move {
        driver_ble::BleTransport::connect(&dev_id_clone).await
    })
    .await
    .map_err(|e| format!("BLE connect task error: {}", e))??;
    let dev_name = ble.device_name().to_string();

    let (active_addr, identified) = match identify_ble_device(&mut ble) {
        Ok(result) => result,
        Err(error) => {
            if let Err(close_error) = ble.close() {
                log_event("WARN", "SUTO_DISC", &format!("Failed to close unidentified BLE connection: {}", close_error), None);
            }
            return Err(error);
        }
    };

    log_event(
        "INFO",
        "SUTO_DISC",
        &format!("BLE discovery successful! Device '{}' assigned active address: {} (0x{:02X})", dev_name, active_addr, active_addr),
        None,
    );

    let parsed_info = Some(identified);

    {
        let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
        *t_lock = Some(Box::new(ble));

        let mut addr_lock = state.dev_addr.lock().unwrap_or_else(|p| p.into_inner());
        *addr_lock = active_addr;

        let mut info_lock = state.device_info.lock().unwrap_or_else(|p| p.into_inner());
        *info_lock = parsed_info;

        let mut sys_lock = state.system_info.lock().unwrap_or_else(|p| p.into_inner());
        *sys_lock = None;

        let mut health_lock = state.single_poll_health.lock().unwrap_or_else(|p| p.into_inner());
        *health_lock = PollHealthState::default();

        let mut ble_id_lock = state.last_ble_device_id.lock().unwrap_or_else(|p| p.into_inner());
        *ble_id_lock = Some(device_id);
    }

    Ok(active_addr)
}

#[tauri::command]
pub async fn suto_ble_get_rssi(state: State<'_, SutoState>) -> Result<Option<i16>, String> {
    let device_id = {
        let ble_id_lock = state.last_ble_device_id.lock().unwrap_or_else(|p| p.into_inner());
        ble_id_lock.clone()
    };
    let Some(id) = device_id else {
        return Ok(None);
    };
    driver_ble::get_peripheral_rssi(&id).await
}

fn identify_ble_device(transport: &mut dyn SutoTransport) -> Result<(u8, DeviceInfo), String> {
    let id_result = transport
        .write_and_read(&pack_packet(1, &[CTY_SYS_INFO, SUB_NONE, ACT_GET_DEVICE_ID]), 1500)
        .and_then(|raw| deframe_multi_frame(&raw))
        .and_then(|payload| {
            if payload.len() < 2 {
                return Err("Incomplete GET_DEVICE_ID response".into());
            }
            Ok(DeviceInfo {
                identification: u16::from_le_bytes([payload[0], payload[1]]),
                identification_only: true,
                ..Default::default()
            })
        });
    let device = id_result.map_err(|error| {
        log_event("ERROR", "SUTO_DISC", &format!("GET_DEVICE_ID failed: {}", error), None);
        error
    })?;
    if !is_display_device(device.identification) {
        return Ok((1, device));
    }

    for addr in [1, 0] {
        match transport.write_and_read(&pack_packet(addr, &[CMD_DISCOVERY_ASCII]), 2000)
            .and_then(|raw| {
                let info = parse_device_info(&raw).ok_or("Invalid device discovery response")?;
                Ok((if raw[0] == 0 { 1 } else { raw[0] }, info))
            })
        {
            Ok(result) => return Ok(result),
            Err(error) => {
                log_event("WARN", "SUTO_DISC", &format!("Discovery at address {} failed: {}", addr, error), None);
                if addr == 0 || is_transport_write_error(&error) {
                    return Err(error);
                }
                transport.drain_rx();
            }
        }
    }
    unreachable!()
}

fn channel_scan_limit(
    transport: &mut dyn SutoTransport,
    addr: u8,
    dev_info: Option<DeviceInfo>,
) -> Result<usize, String> {
    if !dev_info.is_some_and(|device| is_display_device(device.identification)) {
        return Ok(10);
    }
    match transport.write_and_read(&pack_packet(addr, &CMD_GET_MAX_CHANNELS), 1500)
        .and_then(|raw| deframe_multi_frame(&raw))
        .and_then(|payload| payload.first().copied().filter(|count| *count > 0)
            .ok_or_else(|| "Invalid max channel count".to_string()))
    {
        Ok(count) => Ok((count as usize).min(100)),
        Err(error) if is_transport_write_error(&error) => Err(error),
        Err(error) => {
            log_event("WARN", "SUTO_CH", &format!("Max channel query failed; scanning display channels 1..32: {}", error), None);
            transport.drain_rx();
            Ok(32)
        }
    }
}

#[tauri::command]
pub async fn suto_disconnect(state: State<'_, SutoState>) -> Result<(), String> {
    log_event("INFO", "SUTO_IPC", "suto_disconnect called", None);
    let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(mut t) = t_lock.take() {
        let _ = t.close();
    }
    let mut tcp_map = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
    for (_, mut dev) in tcp_map.drain() {
        let _ = dev.transport.close();
    }
    modbus::close_all_modbus_tcp_connections();
    let mut ch_lock = state.cached_channels.lock().unwrap_or_else(|p| p.into_inner());
    ch_lock.clear();
    let mut info_lock = state.device_info.lock().unwrap_or_else(|p| p.into_inner());
    *info_lock = None;
    let mut sys_lock = state.system_info.lock().unwrap_or_else(|p| p.into_inner());
    *sys_lock = None;
    let mut cache_lock = state.last_values_cache.lock().unwrap_or_else(|p| p.into_inner());
    *cache_lock = None;
    let mut health_lock = state.single_poll_health.lock().unwrap_or_else(|p| p.into_inner());
    *health_lock = PollHealthState::default();
    let mut ble_id_lock = state.last_ble_device_id.lock().unwrap_or_else(|p| p.into_inner());
    *ble_id_lock = None;
    log_event("INFO", "SUTO_IPC", "Device disconnected successfully", None);
    Ok(())
}

#[tauri::command]
pub async fn suto_get_channels(
    state: State<'_, SutoState>,
) -> Result<Vec<ChannelInfo>, String> {
    read_device_channels(&state)
}

fn read_device_channels(state: &SutoState) -> Result<Vec<ChannelInfo>, String> {
    let dev_info = { *state.device_info.lock().map_err(|e| e.to_string())? };
    if dev_info.is_some_and(|device| is_metadata_only_device(device.identification)) {
        state.cached_channels.lock().map_err(|e| e.to_string())?.clear();
        *state.last_values_cache.lock().map_err(|e| e.to_string())? = None;
        let mut tcp_devices = state.tcp_devices.lock().map_err(|e| e.to_string())?;
        for device in tcp_devices.values_mut() {
            if device.device_info.is_some_and(|info| is_metadata_only_device(info.identification)) {
                device.channels.clear();
            }
        }
        log_event("INFO", "SUTO_CH", "Metadata-only device; skipping channel discovery", None);
        return Ok(Vec::new());
    }
    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };
    log_event("INFO", "SUTO_CH", &format!("Querying channels for device address {}", addr), None);

    // CSLib `getStructChannel` requests channels in batches and scans every
    // record, skipping empty slots (logical channel 0 / 0xFF) instead of
    // stopping at the first gap. Ethernet uses a smaller batch (5).
    const BATCH: usize = 5;

    let (channels, scanned_to, use_transf) = {
        let use_transf = dev_info.map(|d| d.uses_transformed_channel_settings()).unwrap_or(false);
        let prefix = if use_transf {
            CMD_GET_CH_SETTING_TRANSF_PREFIX
        } else {
            CMD_GET_CH_SETTING_PREFIX
        };
        if let Some(d) = dev_info {
            log_event(
                "INFO",
                "SUTO_CH",
                &format!(
                    "Device id=0x{:04X}, bus=v{}, fw={:.2} -> {} channel settings",
                    d.identification,
                    d.bus_version,
                    d.software_version_f32(),
                    if use_transf { "transformed (0x0B)" } else { "standard (0x02)" }
                ),
                None,
            );
        }

        let _io_guard = state.bus_io_lock.lock().map_err(|e| e.to_string())?;
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;

        let is_hub = dev_info.is_some_and(|device| is_display_device(device.identification));
        let max_count = channel_scan_limit(transport.as_mut(), addr, dev_info)?;
        log_event("INFO", "SUTO_CH", &format!("Reported/effective max channel count: {} (is_hub={})", max_count, is_hub), None);

        // 2. Scan channels in batches, collecting valid descriptors keyed by id.
        let mut channels: Vec<ChannelInfo> = Vec::new();
        let mut start = 1usize;
        let mut batch_size = BATCH;
        let mut consecutive_empty = 0usize;
        while start <= max_count {
            let cnt = batch_size.min(max_count - start + 1);
            let mut cmd = Vec::from(prefix);
            cmd.push(start as u8);
            cmd.push(cnt as u8);
            match transport.write_and_read(&pack_packet(addr, &cmd), 2500) {
                Ok(reply) => match deframe_multi_frame(&reply) {
                    Ok(deframed) => {
                        let parsed = parse_channel_settings(&deframed);
                        let mut added_new = 0usize;
                        let all_before_start =
                            !parsed.is_empty() && parsed.iter().all(|ch| (ch.id as usize) < start);
                        for ch in parsed {
                            if !channels.iter().any(|c| c.id == ch.id) {
                                channels.push(ch);
                                added_new += 1;
                            }
                        }

                        if added_new == 0 {
                            consecutive_empty += 1;
                            // Standalone sensors (e.g. S463) ignore `start` and re-send their full
                            // channel table on every request; stop immediately once no new IDs arrive.
                            if all_before_start || (!is_hub && !channels.is_empty()) {
                                log_event(
                                    "INFO",
                                    "SUTO_CH",
                                    &format!(
                                        "Stopping channel scan at start={}: no new channel IDs returned (total={})",
                                        start,
                                        channels.len()
                                    ),
                                    None,
                                );
                                break;
                            }
                        } else {
                            consecutive_empty = 0;
                        }
                    }
                    Err(e) => {
                        log_event("WARN", "SUTO_CH", &format!("Deframe failed at start={}: {}", start, e), None);
                        consecutive_empty += 1;
                    }
                },
                Err(e) => {
                    log_event("WARN", "SUTO_CH", &format!("Channel batch start={} failed: {}", start, e), None);
                    if is_transport_write_error(&e) {
                        log_event(
                            "WARN",
                            "SUTO_CH",
                            "Stopping channel scan immediately after hard transport/write failure",
                            None,
                        );
                        break;
                    }
                    transport.drain_rx();

                    // Some sensors only accept single-channel requests.
                    if !is_hub && start == 1 && batch_size > 1 {
                        let mut single_cmd = Vec::from(prefix);
                        single_cmd.push(1);
                        single_cmd.push(1);
                        match transport.write_and_read(&pack_packet(addr, &single_cmd), 2500) {
                            Ok(reply1) => {
                                if let Ok(deframed1) = deframe_multi_frame(&reply1) {
                                    for ch in parse_channel_settings(&deframed1) {
                                        if !channels.iter().any(|c| c.id == ch.id) {
                                            channels.push(ch);
                                        }
                                    }
                                    batch_size = 1;
                                    start = 2;
                                    continue;
                                }
                            }
                            Err(e1) => {
                                log_event(
                                    "WARN",
                                    "SUTO_CH",
                                    &format!("Single-channel fallback at start=1 also failed ({}); stopping scan", e1),
                                    None,
                                );
                                break;
                            }
                        }
                    }

                    consecutive_empty += 1;
                }
            }
            if channels.len() >= max_count {
                break;
            }
            // Once we have discovered channels, if two consecutive batches beyond channel 10 return empty/error, stop early
            if !channels.is_empty() && consecutive_empty >= 2 && start >= 11 {
                break;
            }
            start += cnt;
        }

        channels.sort_by_key(|c| c.id);
        (channels, max_count, use_transf)
    };

    log_event(
        "INFO",
        "SUTO_CH",
        &format!(
            "Parsed {} channel descriptors (scanned 1..{} via {}):",
            channels.len(),
            scanned_to,
            if use_transf { "0x0B" } else { "0x02" }
        ),
        None,
    );
    for ch in &channels {
        log_event(
            "INFO",
            "SUTO_CH",
            &format!("  Ch #{}: desc='{}', unit='{}'", ch.id, ch.description, ch.unit),
            None,
        );
    }

    // Cache channels for value parsing
    {
        let mut ch_lock = state.cached_channels.lock().unwrap_or_else(|p| p.into_inner());
        *ch_lock = channels.clone();

        let mut tcp_map = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
        for dev in tcp_map.values_mut() {
            if dev.dev_addr == addr && dev.channels.is_empty() {
                dev.channels = channels.clone();
            }
        }
    }

    Ok(channels)
}

fn make_timeout_value(ch: &ChannelInfo) -> MeasurementValue {
    MeasurementValue {
        id: ch.id,
        value: Some(TIMEOUT_SENTINEL_VALUE),
        unit: ch.unit.clone(),
        unit_index: ch.unit_index,
        resolution: ch.resolution,
        status: "timeout".to_string(),
        device: None,
        device_id: None,
        serial_number: None,
        port: None,
    }
}

fn timeout_values_for_channels(channels: &[ChannelInfo]) -> Vec<MeasurementValue> {
    channels.iter().map(make_timeout_value).collect()
}

fn poll_device_channels_values(
    transport: &mut Box<dyn SutoTransport>,
    addr: u8,
    channels: &[ChannelInfo],
    dev_info: Option<DeviceInfo>,
    health: &mut PollHealthState,
) -> Vec<MeasurementValue> {
    if dev_info.is_some_and(|device| is_metadata_only_device(device.identification)) {
        return Vec::new();
    }
    let should_log = health.should_log_error();

    // If transport was dropped on a previous hard error, attempt periodic auto-reconnect.
    if !transport.is_open() {
        health.value_command_logs.reset();
        if transport.supports_reconnect() && health.can_attempt_reconnect() {
            health.last_reconnect_attempt = Some(std::time::Instant::now());
            if let Err(e) = transport.reconnect(should_log) {
                health.record_error(&format!("Reconnect failed: {}", e));
                return timeout_values_for_channels(channels);
            }
        } else {
            if !transport.supports_reconnect() {
                health.record_error("Transport is not open");
            }
            return timeout_values_for_channels(channels);
        }
    }

    let mut detected_count = 0u8;
    let is_sensor = !dev_info.is_some_and(|device| is_display_device(device.identification));
    if channels.is_empty() && !is_sensor {
        match transport.write_and_read_with_logging(&pack_packet(addr, &CMD_GET_CH_COUNT), 1500, should_log, None) {
            Ok(reply) => {
                if let Ok(deframed) = deframe_multi_frame(&reply) {
                    if let Some(c) = deframed.first() {
                        if *c > 0 && *c <= 128 {
                            detected_count = *c;
                        }
                    }
                }
            }
            Err(e) if is_transport_write_error(&e) => {
                health.record_error(&format!("Aborting value poll on write error: {}", e));
                return Vec::new();
            }
            Err(_) => {}
        }
        if detected_count == 0 {
            match transport.write_and_read_with_logging(&pack_packet(addr, &CMD_GET_MAX_CHANNELS), 1500, should_log, None) {
                Ok(reply) => {
                    if let Ok(deframed) = deframe_multi_frame(&reply) {
                        if let Some(c) = deframed.first() {
                            if *c > 0 && *c <= 128 {
                                detected_count = *c;
                            }
                        }
                    }
                }
                Err(e) if is_transport_write_error(&e) => {
                    health.record_error(&format!("Aborting value poll on write error: {}", e));
                    return Vec::new();
                }
                Err(_) => {}
            }
        }
    }

    let ranges: Vec<(u8, u8)> = if channels.is_empty() {
        let count = if is_sensor { 10 } else if detected_count > 0 { detected_count } else { 16u8 };
        vec![(1u8, count)]
    } else {
        let mut list: Vec<(u8, u8)> = Vec::new();
        let mut r_start = channels[0].id;
        let mut r_end = channels[0].id;

        for ch in channels.iter().skip(1) {
            if ch.id <= r_end.saturating_add(3) {
                r_end = ch.id;
            } else {
                list.push((r_start, r_end - r_start + 1));
                r_start = ch.id;
                r_end = ch.id;
            }
        }
        list.push((r_start, r_end - r_start + 1));
        list
    };

    let mut vals = Vec::new();
    const MAX_BATCH: u8 = 16;
    let mut had_error = false;
    let mut first_error_detail: Option<String> = None;
    let mut hard_aborted = false;

    'range_loop: for (range_start, total_count) in ranges {
        let mut s = range_start;
        let mut remaining = total_count;

        while remaining > 0 {
            let count = remaining.min(MAX_BATCH);
            let ordered: Vec<ChannelInfo> = (s..s + count)
                .map(|id| {
                    channels
                        .iter()
                        .find(|c| c.id == id)
                        .cloned()
                        .unwrap_or(ChannelInfo {
                            id,
                            ..Default::default()
                        })
                })
                .collect();

            let mut get_val_cmd = Vec::from(CMD_GET_ONLINE_VAL_PREFIX);
            get_val_cmd.push(s);
            get_val_cmd.push(count);

            let pkt = pack_packet(addr, &get_val_cmd);
            match transport.write_and_read_with_logging(
                &pkt, 2500, should_log,
                Some(&mut health.value_command_logs),
            ) {
                Ok(reply) => {
                    if let Ok(deframed) = deframe_multi_frame(&reply) {
                        let mut chunk = parse_measurement_values(&deframed, &ordered);
                        vals.append(&mut chunk);
                    } else {
                        had_error = true;
                        if first_error_detail.is_none() {
                            first_error_detail = Some(format!(
                                "Failed to deframe reply for channel range {}..={}",
                                s,
                                s + count - 1
                            ));
                        }
                        for ch in channels.iter().filter(|c| c.id >= s && c.id < s + count) {
                            vals.push(make_timeout_value(ch));
                        }
                    }
                }
                Err(e) => {
                    had_error = true;
                    if first_error_detail.is_none() {
                        first_error_detail = Some(format!(
                            "channel range {}..={}: {}",
                            s,
                            s + count - 1,
                            e
                        ));
                    }
                    for ch in channels.iter().filter(|c| c.id >= s && c.id < s + count) {
                        vals.push(make_timeout_value(ch));
                    }
                    if is_transport_write_error(&e) {
                        hard_aborted = true;
                        break 'range_loop;
                    }
                    transport.drain_rx();
                }
            }

            s = s.saturating_add(count);
            remaining -= count;
        }
    }

    if !channels.is_empty() {
        vals.retain(|v| channels.iter().any(|c| c.id == v.id));
        // Ensure every configured channel has a -9999.0 timeout entry if aborted or missing on error
        if had_error || hard_aborted {
            for ch in channels {
                if !vals.iter().any(|v| v.id == ch.id) {
                    vals.push(make_timeout_value(ch));
                }
            }
            vals.sort_by_key(|v| v.id);
        }
    }

    if had_error {
        let detail = first_error_detail.unwrap_or_else(|| "Communication timeout".to_string());
        health.record_error(&detail);
        // After 2 consecutive silent read timeouts on a reconnectable transport (e.g. half-open TCP
        // after cable pull), drop the stale socket so the next poll cycle reconnects cleanly.
        if health.consecutive_errors >= 2 && transport.is_open() && transport.supports_reconnect() {
            let _ = transport.close();
        }
    } else if !vals.is_empty() {
        health.record_success();
    }

    vals
}

pub fn poll_native_values_blocking(state: &SutoState) -> Result<Vec<MeasurementValue>, String> {
    let metadata_only = {
        let devices = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
        if devices.is_empty() {
            state.device_info.lock().unwrap_or_else(|p| p.into_inner())
                .is_some_and(|device| is_metadata_only_device(device.identification))
        } else {
            devices.values().all(|device| device.device_info
                .is_some_and(|info| is_metadata_only_device(info.identification)))
        }
    };
    if metadata_only {
        return Ok(Vec::new());
    }
    // 0. Check 400ms shared cache so concurrent desktop + LAN web clients don't overload USB/RS485 bus
    {
        let cache = state.last_values_cache.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((ts, ref cached_vals)) = *cache {
            if ts.elapsed() < std::time::Duration::from_millis(400) && !cached_vals.is_empty() {
                return Ok(cached_vals.clone());
            }
        }
    }

    // 1. If another command (e.g. logger/screenshot readout) owns the bus, skip this poll tick
    // instead of colliding on the TCP socket or queueing behind a long transfer.
    let _io_guard = match state.bus_io_lock.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::WouldBlock) => {
            let cache = state.last_values_cache.lock().unwrap_or_else(|p| p.into_inner());
            return Ok(cache
                .as_ref()
                .map(|(_, vals)| vals.clone())
                .unwrap_or_default());
        }
        Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
    };
    let has_tcp_devices = {
        let tcp_map = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
        !tcp_map.is_empty()
    };

    if has_tcp_devices {
        let mut all_values = Vec::new();
        let mut reconnected_transport: Option<Box<dyn SutoTransport>> = None;
        {
            let mut tcp_map = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
            for (_endpoint, dev) in tcp_map.iter_mut() {
                let was_open = dev.transport.is_open();
                let mut dev_vals = poll_device_channels_values(
                    &mut dev.transport,
                    dev.dev_addr,
                    &dev.channels,
                    dev.device_info,
                    &mut dev.poll_health,
                );
                if !was_open && dev.transport.is_open() {
                    if let Some(cloned) = dev.transport.try_clone_transport() {
                        reconnected_transport = Some(cloned);
                    }
                }
                let dev_id_str = dev.serial_number.as_ref()
                    .map(|sn| format!("dev_tcp_sn_{}", sn))
                    .unwrap_or_else(|| format!("dev_tcp_{}_{}", dev.host.replace('.', "_"), dev.port));
                for v in dev_vals.iter_mut() {
                    v.device = dev.device_name.clone();
                    v.device_id = Some(dev_id_str.clone());
                    v.serial_number = dev.serial_number.clone();
                    v.port = Some(dev.port);
                }
                all_values.append(&mut dev_vals);
            }
        }
        if let Some(cloned) = reconnected_transport {
            let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
            *t_lock = Some(cloned);
        } else {
            let needs_sync = {
                let t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
                t_lock.as_ref().is_none_or(|t| !t.is_open())
            };
            if needs_sync {
                let fallback_clone = {
                    let tcp_map = state.tcp_devices.lock().unwrap_or_else(|p| p.into_inner());
                    tcp_map
                        .values()
                        .find(|dev| dev.transport.is_open())
                        .and_then(|dev| dev.transport.try_clone_transport())
                };
                if let Some(cloned) = fallback_clone {
                    let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
                    *t_lock = Some(cloned);
                }
            }
        }
        let has_live_value = all_values.iter().any(|v| v.status != "timeout");
        if !all_values.is_empty() && has_live_value {
            let mut cache = state.last_values_cache.lock().unwrap_or_else(|p| p.into_inner());
            *cache = Some((std::time::Instant::now(), all_values.clone()));
        } else {
            let mut cache = state.last_values_cache.lock().unwrap_or_else(|p| p.into_inner());
            *cache = None;
        }
        return Ok(all_values);
    }

    // 2. Fallback to single transport (USB / BLE / single active connection)
    let (addr, channels) = {
        let addr = *state.dev_addr.lock().unwrap_or_else(|p| p.into_inner());
        let ch_lock = state.cached_channels.lock().unwrap_or_else(|p| p.into_inner());
        let mut chans = ch_lock.clone();
        chans.sort_by_key(|c| c.id);
        (addr, chans)
    };

    let dev_info = { *state.device_info.lock().unwrap_or_else(|p| p.into_inner()) };
    let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
    let transport = t_lock.as_mut().ok_or("Device not connected")?;
    let mut health_lock = state.single_poll_health.lock().unwrap_or_else(|p| p.into_inner());
    let mut all_values = poll_device_channels_values(transport, addr, &channels, dev_info, &mut health_lock);
    let log_debug = health_lock.should_log_error();
    drop(health_lock);

    let sys_info = { state.system_info.lock().unwrap_or_else(|p| p.into_inner()).clone() };
    for v in all_values.iter_mut() {
        if v.serial_number.is_none() {
            v.serial_number = sys_info.as_ref().and_then(|s| s.serial_number.clone());
        }
        if v.device.is_none() {
            v.device = sys_info.as_ref().and_then(|s| s.device_name.clone());
        }
        if v.device_id.is_none() {
            v.device_id = v.serial_number.as_ref()
                .map(|sn| format!("dev_single_sn_{}", sn))
                .or_else(|| dev_info.as_ref().map(|d| format!("dev_single_{}", d.identification)));
        }
    }

    if log_debug {
        log_event(
            "DEBUG",
            "SUTO_VAL",
            &format!(
                "Poll returned {} values: {:?}",
                all_values.len(),
                all_values.iter().map(|v| (v.id, v.value)).collect::<Vec<_>>()
            ),
            None,
        );
    }
    let has_live_value = all_values.iter().any(|v| v.status != "timeout");
    if !all_values.is_empty() && has_live_value {
        let mut cache = state.last_values_cache.lock().unwrap_or_else(|p| p.into_inner());
        *cache = Some((std::time::Instant::now(), all_values.clone()));
    } else {
        let mut cache = state.last_values_cache.lock().unwrap_or_else(|p| p.into_inner());
        *cache = None;
    }
    Ok(all_values)
}

#[tauri::command]
pub async fn suto_get_values(
    state: State<'_, SutoState>,
) -> Result<Vec<MeasurementValue>, String> {
    poll_native_values_blocking(&state)
}

#[tauri::command]
pub async fn suto_get_system_info(
    state: State<'_, SutoState>,
) -> Result<SystemInfo, String> {
    let addr = { *state.dev_addr.lock().unwrap_or_else(|p| p.into_inner()) };
    let dev_info = { *state.device_info.lock().unwrap_or_else(|p| p.into_inner()) };
    let info = {
        let mut t_lock = state.transport.lock().unwrap_or_else(|p| p.into_inner());
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        read_system_info(transport.as_mut(), addr, dev_info)
    };
    *state.system_info.lock().unwrap_or_else(|p| p.into_inner()) = Some(info.clone());
    Ok(info)
}

fn read_system_info(
    transport: &mut dyn SutoTransport,
    addr: u8,
    dev_info: Option<DeviceInfo>,
) -> SystemInfo {
    let mut info = dev_info.map(|device| device.system_info()).unwrap_or_default();
    if dev_info.is_none() || dev_info.is_some_and(|device| is_display_device(device.identification)) {
        log_event(
            if dev_info.is_some() { "INFO" } else { "WARN" },
            "SUTO_DISC",
            if dev_info.is_some() {
                "Using display-style discovery metadata; skipping sensor system-info queries"
            } else {
                "Device identity unavailable; skipping system-info queries"
            },
            None,
        );
        return info;
    }

    let mut send_sys_cmd = |act: u8| -> Result<Vec<u8>, String> {
        let cmd = [CTY_SYS_INFO, SUB_NONE, act];
        let pkt = pack_packet(addr, &cmd);
        let raw = transport.write_and_read(&pkt, 1000)?;
        deframe_multi_frame(&raw)
    };

    let serial = send_sys_cmd(ACT_GET_SERIAL_NUMBER);
    let continue_queries = serial.is_ok()
        || dev_info.is_some_and(|device| is_metadata_only_device(device.identification));
    if let Ok(res) = serial {
        if res.len() >= 4 {
            let sn = u32::from_le_bytes([res[0], res[1], res[2], res[3]]);
            info.serial_number = Some(sn.to_string());
        }
    }

    if continue_queries {
        if !dev_info.is_some_and(|device| device.identification_only) {
            if let Ok(res) = send_sys_cmd(ACT_GET_DEVICE_ID) {
                if res.len() >= 2 {
                    info.device_id = Some(u16::from_le_bytes([res[0], res[1]]));
                }
            }
        }

        // Firmware version
        if let Ok(res) = send_sys_cmd(ACT_GET_FIRMWARE_VERSION) {
            match parse_sensor_firmware(&res) {
                Ok(version) => info.firmware_version = Some(version),
                Err(error) => log_event("WARN", "SUTO_DISC", &format!("Could not decode sensor firmware: {}", error), None),
            }
        }

        if dev_info.is_some_and(|device| !device.uses_sensor_metadata_queries(None)
            || matches!(device.identification, DEVICE_TYPE_S461 | DEVICE_TYPE_S463 | 461 | 463)) {
            return info;
        }

        // Device Name
        if let Ok(res) = send_sys_cmd(ACT_GET_DEVICE_NAME) {
            let name = String::from_utf8_lossy(&res).trim().to_string();
            if !name.is_empty() {
                info.device_name = Some(name);
            }
        }

        // Calibration date
        if !dev_info.is_some_and(|device| is_metadata_only_device(device.identification)) {
            if let Ok(res) = send_sys_cmd(ACT_GET_CALI_DATE) {
                let cali = String::from_utf8_lossy(&res).trim().to_string();
                if !cali.is_empty() {
                    info.calibration_date = Some(cali);
                }
            }
        }
    }

    if info.device_name.is_none() {
        if let Some(id) = info.device_id {
            info.device_name = device_model_name(id).map(str::to_string);
        }
    }

    info
}

#[tauri::command]
pub async fn suto_get_logger_status(
    state: State<'_, SutoState>,
) -> Result<LoggerStatus, String> {
    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };
    let dev_ident = {
        let info = state.device_info.lock().map_err(|e| e.to_string())?;
        info.map(|i| i.identification).unwrap_or(0)
    };
    let is_s403 = is_s403_family(dev_ident) || dev_ident == 403 || dev_ident == 423;
    let mut status = LoggerStatus::default();

    let send_raw_cmd = |cmd: &[u8]| -> Result<Vec<u8>, String> {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let pkt = pack_packet(addr, cmd);
        let raw = transport.write_and_read(&pkt, 2000)?;
        deframe_multi_frame(&raw)
    };

    let send_log_cmd = |act: u8| -> Result<Vec<u8>, String> {
        send_raw_cmd(&[CTY_LOGGER, SCTY_LOG, act])
    };

    // Log enable: S403/S423 uses 5-byte [0x03, 0x01, 0x01, 0x00, 0x00] (suto_lib Commands.getLogStatus)
    let log_en_res = if is_s403 {
        send_raw_cmd(&[CTY_LOGGER, SCTY_LOG, ACT_GSET_LOG_EN, 0x00, 0x00])
            .or_else(|_| send_log_cmd(ACT_GSET_LOG_EN))
    } else {
        send_log_cmd(ACT_GSET_LOG_EN)
            .or_else(|_| send_raw_cmd(&[CTY_LOGGER, SCTY_LOG, ACT_GSET_LOG_EN, 0x00, 0x00]))
    };
    if let Ok(res) = log_en_res {
        if !res.is_empty() {
            status.enabled = res[0] == 1;
        }
    }

    // Log recorded count
    if let Ok(res) = send_log_cmd(ACT_GET_LOG_RECORDED_NUM) {
        if res.len() >= 4 {
            status.recorded_count = u32::from_le_bytes([res[0], res[1], res[2], res[3]]);
        }
    }

    // Log start and end time
    if let Ok(res) = send_log_cmd(ACT_GET_LOG_START_END_TIME) {
        if res.len() >= 8 {
            status.start_time = Some(u32::from_le_bytes([res[0], res[1], res[2], res[3]]));
            status.end_time = Some(u32::from_le_bytes([res[4], res[5], res[6], res[7]]));
        }
    }

    // Log sample rate / package interval
    // S403/S423 uses [0x03, 0x02, 0x04] (Commands.getLogSampleRate)
    let interval_res = if is_s403 {
        send_raw_cmd(&[CTY_LOGGER, SCTY_LOG_RTC, 0x04])
    } else {
        send_log_cmd(ACT_GET_LOG_PACKAGES_INTERVAL)
    };
    if let Ok(res) = interval_res {
        if res.len() >= 4 {
            status.package_interval = Some(u32::from_le_bytes([res[0], res[1], res[2], res[3]]));
        }
    }

    Ok(status)
}

fn format_unix_time_str(sec: i64) -> String {
    if sec <= 0 {
        return "---".to_string();
    }
    let s = sec as u64;
    let days = s / 86400;
    let rem_sec = s % 86400;
    let hours = rem_sec / 3600;
    let mins = (rem_sec % 3600) / 60;
    let secs = rem_sec % 60;

    let mut year = 1970u32;
    let mut d = days;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
        let days_in_year = if leap { 366 } else { 365 };
        if d < days_in_year {
            break;
        }
        d -= days_in_year;
        year += 1;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let days_in_month = [
        31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
    ];
    let mut month = 1u32;
    for &dim in &days_in_month {
        if d < dim {
            break;
        }
        d -= dim;
        month += 1;
    }
    let day = d + 1;

    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", year, month, day, hours, mins, secs)
}

/// Check if the currently connected device is a standalone flow meter (S403/S423,
/// S461/S463, S418/S415/S419, S401/S421, S120) so hub/display-only commands are skipped.
fn active_standalone_flow_meter_info(state: &SutoState) -> Option<(u16, Option<String>)> {
    let dev_id = state
        .device_info
        .lock()
        .ok()
        .and_then(|g| g.map(|d| d.identification))
        .unwrap_or(0);
    let sys_name = state
        .system_info
        .lock()
        .ok()
        .and_then(|g| g.as_ref().and_then(|s| s.device_name.clone()));
    let transport_hint = state
        .transport
        .lock()
        .ok()
        .and_then(|g| g.as_ref().and_then(|t| t.device_hint()));

    let hint = sys_name.or(transport_hint);
    if is_standalone_flow_meter(dev_id, hint.as_deref()) {
        Some((dev_id, hint))
    } else {
        None
    }
}

#[tauri::command]
pub async fn suto_get_logger_files(
    state: State<'_, SutoState>,
) -> Result<Vec<LoggerFileInfo>, String> {
    if let Some((dev_id, hint)) = active_standalone_flow_meter_info(&state) {
        log_event(
            "INFO",
            "SUTO_LOGGER",
            &format!(
                "Skipping hub logger file list (0x03/0xFF) for standalone flow meter (id=0x{:04X}, hint={:?})",
                dev_id, hint
            ),
            None,
        );
        return Ok(Vec::new());
    }

    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };

    log_event("INFO", "SUTO_LOGGER", "Querying device recorded logger files...", None);
    state
        .readout_cancelled
        .store(false, std::sync::atomic::Ordering::Relaxed);

    // S331 firmware enforces a ~5s cooldown after ACT_LOGGER_READING_FINISHED (03 FF 0C) before
    // granting a new access code (03 FF 04). Wait before acquiring bus_io_lock so live polling
    // continues uninterrupted and leaving the Readout page cancels immediately.
    const LOGGER_SESSION_COOLDOWN_MS: u64 = 5200;
    loop {
        if state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
            return Ok(Vec::new());
        }
        let remaining = {
            let last_at = state
                .last_logger_finished_at
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            last_at.and_then(|ts| {
                let target = std::time::Duration::from_millis(LOGGER_SESSION_COOLDOWN_MS);
                target.checked_sub(ts.elapsed())
            })
        };
        match remaining {
            Some(rem) if !rem.is_zero() => {
                std::thread::sleep(rem.min(std::time::Duration::from_millis(100)));
            }
            _ => break,
        }
    }

    let _io_guard = state.bus_io_lock.lock().map_err(|e| e.to_string())?;
    if state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
        return Ok(Vec::new());
    }

    // Give the S331 firmware a brief settle gap after any preceding poll/screenshot command
    std::thread::sleep(std::time::Duration::from_millis(100));

    // Release any leftover access code from a previously interrupted session before requesting a new one
    if let Some(prev_code) = state.last_logger_access_code.lock().unwrap_or_else(|p| p.into_inner()).take() {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        if let Some(transport) = t_lock.as_mut() {
            let cmd = [CTY_LOGGER, 0xFF, ACT_LOGGER_READING_FINISHED, prev_code[0], prev_code[1]];
            let _ = transport.write_and_read(&pack_packet(addr, &cmd), 1000);
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }

    // 1. Request access code (CTY_LOGGER=0x03, SUB=0xFF, ACT_LOGGER_REQUEST_ACCESS_CODE=0x04)
    // Retry once after 150ms if the device was still transitioning out of a previous command.
    let (access_code, has_access_lock): ([u8; 2], bool) = {
        let mut result = ([0, 0], false);
        for attempt in 0..2 {
            if state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
                return Ok(Vec::new());
            }
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let cmd = [CTY_LOGGER, 0xFF, ACT_LOGGER_REQUEST_ACCESS_CODE];
            let pkt = pack_packet(addr, &cmd);
            match transport.write_and_read(&pkt, 2500) {
                Ok(raw) => {
                    let deframed = deframe_multi_frame(&raw).unwrap_or_default();
                    if deframed.len() >= 2 {
                        let code = [deframed[0], deframed[1]];
                        *state.last_logger_access_code.lock().unwrap_or_else(|p| p.into_inner()) = Some(code);
                        result = (code, true);
                        break;
                    }
                }
                Err(e) => {
                    log_event("WARN", "SUTO_LOGGER", &format!("Request access code warning: {}", e), None);
                    if is_transport_write_error(&e) {
                        return Err(e);
                    }
                    transport.drain_rx();
                }
            }
            if attempt == 0 {
                drop(t_lock);
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
        result
    };

    let finish_logger_session = |state: &State<'_, SutoState>| {
        if has_access_lock {
            if let Ok(mut t_lock) = state.transport.lock() {
                if let Some(transport) = t_lock.as_mut() {
                    let cmd = [CTY_LOGGER, 0xFF, ACT_LOGGER_READING_FINISHED, access_code[0], access_code[1]];
                    let _ = transport.write_and_read(&pack_packet(addr, &cmd), 1500);
                }
            }
            *state.last_logger_access_code.lock().unwrap_or_else(|p| p.into_inner()) = None;
            *state.last_logger_finished_at.lock().unwrap_or_else(|p| p.into_inner()) =
                Some(std::time::Instant::now());
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    };

    if state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
        finish_logger_session(&state);
        return Ok(Vec::new());
    }

    // 2. Query file count:
    // First try ACT_LOGGER_GET_FILE_NUMBER (0x03, 0xFF, 0x12) for DS310 / S330 / S331
    let mut file_count = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let cmd = [CTY_LOGGER, 0xFF, ACT_LOGGER_GET_FILE_NUMBER];
        let pkt = pack_packet(addr, &cmd);
        match transport.write_and_read(&pkt, 3000) {
            Ok(raw) => {
                let deframed = deframe_multi_frame(&raw).unwrap_or_default();
                if deframed.len() >= 4 {
                    u32::from_le_bytes([deframed[0], deframed[1], deframed[2], deframed[3]])
                } else if deframed.len() >= 2 {
                    u16::from_le_bytes([deframed[0], deframed[1]]) as u32
                } else {
                    0
                }
            }
            Err(e) if is_transport_write_error(&e) => {
                log_event("WARN", "SUTO_LOGGER", &format!("Aborting logger file count on write error: {}", e), None);
                drop(t_lock);
                finish_logger_session(&state);
                return Err(e);
            }
            Err(_) => {
                transport.drain_rx();
                0
            }
        }
    };

    // Fallback: If 0 or error, also check S600 ACT_LOGGER_GET_CSD_FILE_NUMBER (0x03, 0xFF, 0x24)
    if file_count == 0 && !state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        if let Some(transport) = t_lock.as_mut() {
            let cmd = [CTY_LOGGER, 0xFF, ACT_LOGGER_GET_CSD_FILE_NUMBER];
            let pkt = pack_packet(addr, &cmd);
            if let Ok(raw) = transport.write_and_read(&pkt, 2500) {
                if let Ok(deframed) = deframe_multi_frame(&raw) {
                    if deframed.len() >= 4 {
                        file_count = u32::from_le_bytes([deframed[0], deframed[1], deframed[2], deframed[3]]);
                    } else if deframed.len() >= 2 {
                        file_count = u16::from_le_bytes([deframed[0], deframed[1]]) as u32;
                    }
                }
            }
        }
    }

    log_event("INFO", "SUTO_LOGGER", &format!("Device reported {} logger session file(s)", file_count), None);

    if file_count == 0 || state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
        finish_logger_session(&state);
        return Ok(Vec::new());
    }

    // 3. Query file info entries
    let mut list: Vec<LoggerFileInfo> = Vec::new();
    let mut current_idx = 0u32;
    let batch_size = 10u32;

    while current_idx < file_count {
        if state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
            break;
        }
        let batch_num = (file_count - current_idx).min(batch_size);
        let control = if current_idx == 0 { 0u8 } else { 1u8 };
        let length = (161 * batch_num + 1) as u16;
        let len_bytes = length.to_le_bytes();

        let info_res = {
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let cmd = [
                CTY_LOGGER, 0xFF, ACT_LOGGER_GET_FILE_LIST,
                len_bytes[0], len_bytes[1],
                control,
                access_code[0], access_code[1],
            ];
            let pkt = pack_packet(addr, &cmd);
            match transport.write_and_read(&pkt, 5000).and_then(|raw| deframe_multi_frame(&raw)) {
                Ok(data) => data,
                Err(e) => {
                    drop(t_lock);
                    finish_logger_session(&state);
                    return Err(e);
                }
            }
        };

        if info_res.is_empty() {
            break;
        }

        let resp_num_of_files = info_res[0] as usize;
        let one_len = 161usize;
        let mut offset = 1usize;
        let count_to_read = resp_num_of_files.min(batch_num as usize);

        for _ in 0..count_to_read {
            if offset + one_len > info_res.len() {
                break;
            }
            let chunk = &info_res[offset..offset + one_len];

            // fileName: bytes 0..12
            let name_raw = &chunk[0..12];
            let zero_pos = name_raw.iter().position(|&b| b == 0).unwrap_or(name_raw.len());
            let file_name = String::from_utf8_lossy(&name_raw[..zero_pos]).trim().to_string();

            // timeFirstSample: bytes 12..20 (i64, little endian)
            let time_first_sample = i64::from_le_bytes([
                chunk[12], chunk[13], chunk[14], chunk[15],
                chunk[16], chunk[17], chunk[18], chunk[19],
            ]);

            // numOfSample: bytes 20..24 (u32, little endian)
            let num_of_sample = u32::from_le_bytes([chunk[20], chunk[21], chunk[22], chunk[23]]);

            // numOfChannel: byte 24 (u8)
            let num_of_channel = chunk[24] as u32;

            // status: bytes 25..29 (u32, little endian)
            let status_val = u32::from_le_bytes([chunk[25], chunk[26], chunk[27], chunk[28]]);
            let is_recording = (status_val & 1) != 0;

            // sampleRate: bytes 29..33 (u32, little endian)
            let sample_rate = u32::from_le_bytes([chunk[29], chunk[30], chunk[31], chunk[32]]);

            // description: bytes 33..161 (128 bytes)
            let desc_raw = &chunk[33..161];
            let desc_zero = desc_raw.iter().position(|&b| b == 0).unwrap_or(desc_raw.len());
            let description = String::from_utf8_lossy(&desc_raw[..desc_zero]).trim().to_string();

            // Calculate formatted start and end time
            let start_sec = if time_first_sample > 1_000_000_000_000 {
                time_first_sample / 1000
            } else {
                time_first_sample
            };
            let rate_sec = if sample_rate == 0 { 1 } else { sample_rate as i64 };
            let total_dur = (num_of_sample.saturating_sub(1) as i64) * rate_sec;
            let end_sec = start_sec + total_dur;

            let start_time_str = format_unix_time_str(start_sec);
            let end_time_str = format_unix_time_str(end_sec);

            if !file_name.is_empty() {
                let entry = LoggerFileInfo {
                    file_name: file_name.clone(),
                    start_time: start_time_str,
                    end_time: end_time_str,
                    channels_count: num_of_channel,
                    samples_per_channel: num_of_sample,
                    sample_rate,
                    description,
                    status: status_val,
                    is_recording,
                };

                if let Some(existing) = list.iter_mut().find(|f| f.file_name == file_name) {
                    if entry.samples_per_channel >= existing.samples_per_channel {
                        *existing = entry;
                    }
                } else {
                    list.push(entry);
                }
            }

            offset += one_len;
        }

        if count_to_read == 0 {
            break;
        }
        current_idx += count_to_read as u32;
    }

    // 4. Release access right / finish reading
    finish_logger_session(&state);

    // Sort by start_time descending (latest time on top)
    list.sort_by(|a, b| b.start_time.cmp(&a.start_time));

    log_event("INFO", "SUTO_LOGGER", &format!("Successfully parsed {} logger file(s) from device", list.len()), None);
    Ok(list)
}

fn format_s4a_time_str(sec: i64) -> String {
    if sec <= 0 {
        return "01-01-1970 00:00:00".to_string();
    }
    let s = sec as u64;
    let days = s / 86400;
    let rem_sec = s % 86400;
    let hours = rem_sec / 3600;
    let mins = (rem_sec % 3600) / 60;
    let secs = rem_sec % 60;

    let mut year = 1970u32;
    let mut d = days;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
        let days_in_year = if leap { 366 } else { 365 };
        if d < days_in_year {
            break;
        }
        d -= days_in_year;
        year += 1;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let days_in_month = [
        31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
    ];
    let mut month = 1u32;
    for &dim in &days_in_month {
        if d < dim {
            break;
        }
        d -= dim;
        month += 1;
    }
    let day = d + 1;

    format!("{:02}-{:02}-{:04} {:02}:{:02}:{:02}", day, month, year, hours, mins, secs)
}

#[tauri::command]
pub async fn suto_read_s461_log(
    app: tauri::AppHandle,
    state: State<'_, SutoState>,
    start_time: u32,
    stop_time: u32,
) -> Result<S461ReadoutResult, String> {
    let emit_prog = |percent: u32, current: usize, total: usize| {
        let _ = app.emit(
            "suto-readout-progress",
            serde_json::json!({
                "percent": percent.min(100),
                "current": current,
                "total": total,
            }),
        );
    };
    emit_prog(5, 0, 0);

    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };
    let dev_ident = {
        let info = state.device_info.lock().map_err(|e| e.to_string())?;
        info.map(|i| i.identification).unwrap_or(DEVICE_TYPE_S461)
    };
    let sys_name_lower = {
        let sys = state.system_info.lock().map_err(|e| e.to_string())?;
        sys.as_ref()
            .and_then(|s| s.device_name.as_ref())
            .map(|n| n.to_lowercase())
            .unwrap_or_default()
    };
    if is_s403_family(dev_ident)
        || dev_ident == 403
        || dev_ident == 423
        || sys_name_lower.contains("403")
        || sys_name_lower.contains("423")
    {
        return suto_read_s403_log(app, state, start_time, stop_time).await;
    }
    let model_label = if dev_ident == DEVICE_TYPE_S463 { "S463" } else { "S461" };
    let dev_name = format!("SUTO_{:04X}", dev_ident);

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!("Querying {} log position for range: {} .. {}", model_label, start_time, stop_time),
        None,
    );

    // 1. Get Log Time Position
    let (start_pos, end_pos) = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_S418_TIME_POSITION];
        cmd.extend_from_slice(&start_time.to_le_bytes());
        cmd.extend_from_slice(&stop_time.to_le_bytes());

        let pkt = pack_packet(addr, &cmd);
        let raw = transport.write_and_read(&pkt, 3000)?;
        let payload = deframe_multi_frame(&raw)?;
        if payload.len() < 8 {
            return Err("Invalid time position response from S461/S463 device".into());
        }
        let p_start = i32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
        let p_end = i32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
        (p_start, p_end)
    };

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!("{} log positions: start = {}, end = {}", model_label, start_pos, end_pos),
        None,
    );

    if end_pos <= start_pos || start_pos < 0 {
        return Err("No recorded log data found in the selected time range on the device.".into());
    }

    let size_to_read = (end_pos - start_pos) as usize;
    emit_prog(12, 0, size_to_read);

    // 2. Timestamp compensation
    let now_sec = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as u32;
    {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        if let Some(transport) = t_lock.as_mut() {
            let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_S418_TIMESTAMP_COMPENSATION, 0x01];
            cmd.extend_from_slice(&now_sec.to_le_bytes());
            let pkt = pack_packet(addr, &cmd);
            let _ = transport.write_and_read(&pkt, 1500);
        }
    }

    // 3. Set Continually Start Line
    {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_S418_SET_LOG_CONTINUALLY_START_LINE];
        cmd.extend_from_slice(&(start_pos as u32).to_le_bytes());
        let pkt = pack_packet(addr, &cmd);
        let _ = transport.write_and_read(&pkt, 2000)?;
    }

    // Helper to read a 1-byte S461/S463 setting command (`[0x0F, scty, act, 0x00]`)
    let query_s46x_byte = |scty: u8, act: u8| -> Option<u8> {
        let mut t_lock = state.transport.lock().ok()?;
        let transport = t_lock.as_mut()?;
        let cmd = [CTY_S461, scty, act, 0x00];
        let pkt = pack_packet(addr, &cmd);
        let raw = transport.write_and_read(&pkt, 1200).ok()?;
        let payload = deframe_multi_frame(&raw).ok()?;
        payload.first().copied()
    };

    // 4. Query Meter Type (0 = Flow meter, 1 = Energy meter)
    let meter_type = query_s46x_byte(0x00, 0x00).unwrap_or(0);
    let is_flow_meter = meter_type == 0;

    // For Energy meter, S463 ALWAYS uses the 44-byte AddConsumption record format;
    // S461 uses 44-byte AddConsumption when [0x0F, 0x03, 0x0B, 0x00] returns 1.
    let read_add_consumption = if is_flow_meter {
        false
    } else if dev_ident == DEVICE_TYPE_S463 {
        true
    } else {
        query_s46x_byte(0x03, 0x0B).unwrap_or(0) == 1
    };

    // 5. Query Units (matching S461FlowMeterLogReader & S461EnergyMeterLogReader)
    let mut flow_unit_idx = query_s46x_byte(0x00, 0x08).unwrap_or(0);
    if flow_unit_idx < 1 || flow_unit_idx == 255 {
        flow_unit_idx = 14; // m³/h
    }
    let mut velocity_unit_idx = query_s46x_byte(0x01, 0x1F).unwrap_or(0);
    if velocity_unit_idx < 1 || velocity_unit_idx == 255 {
        velocity_unit_idx = 10; // m/s
    }
    let mut consumption_unit_idx = query_s46x_byte(0x00, 0x0B).unwrap_or(0);
    if consumption_unit_idx < 1 || consumption_unit_idx == 255 {
        consumption_unit_idx = 24; // m³
    }
    let mut energy_flow_unit_idx = query_s46x_byte(0x01, 0x1A).unwrap_or(0);
    if energy_flow_unit_idx < 1 || energy_flow_unit_idx == 255 {
        energy_flow_unit_idx = 133; // GJ/h
    }
    let mut energy_unit_idx = query_s46x_byte(0x01, 0x1D).unwrap_or(0);
    if energy_unit_idx < 1 || energy_unit_idx == 255 {
        energy_unit_idx = 138; // GJ
    }
    let mut temp_unit_idx = query_s46x_byte(0x01, 0x23).unwrap_or(0);
    if temp_unit_idx < 1 || temp_unit_idx == 255 {
        temp_unit_idx = 1; // °C
    }

    let flow_unit = lookup_unit(flow_unit_idx, "");
    let velocity_unit = lookup_unit(velocity_unit_idx, "");
    let consumption_unit = lookup_unit(consumption_unit_idx, "");
    let energy_flow_unit = lookup_unit(energy_flow_unit_idx, "");
    let energy_unit = lookup_unit(energy_unit_idx, "");
    let temp_unit = lookup_unit(temp_unit_idx, "");

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!(
            "{} readout mode: meter_type={}, add_consumption={}, flow_u={}, vel_u={}, cons_u={}, eflow_u={}, energy_u={}, temp_u={}",
            model_label, meter_type, read_add_consumption, flow_unit, velocity_unit, consumption_unit, energy_flow_unit, energy_unit, temp_unit
        ),
        None,
    );

    // 6. Continually read records
    let record_len: usize = if is_flow_meter {
        20
    } else if read_add_consumption {
        44
    } else {
        28
    };
    let batch_size: usize = if read_add_consumption { 44 } else { 50 };

    struct S46xRecord {
        timestamp: u32,
        flow: f32,
        velocity: f32,
        consumption: f32,
        rev_consumption: f32,
        energy_flow: f32,
        delta: f32,
        heat_energy: f32,
        cold_energy: f32,
        temp_inlet: f32,
        temp_outlet: f32,
    }

    let sanitize = |v: f32| -> f32 {
        if v.is_nan() || !v.is_finite() || v <= -8000.0 {
            -9999.0
        } else {
            v
        }
    };

    let mut records: Vec<S46xRecord> = Vec::with_capacity(size_to_read);
    let mut offset = 0usize;

    while offset < size_to_read {
        let chunk_size = (size_to_read - offset).min(batch_size);
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_GET_LOG_CONTINUALLY];
        cmd.extend_from_slice(&(chunk_size as u32).to_le_bytes());

        let raw = {
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let pkt = pack_packet(addr, &cmd);
            transport.write_and_read(&pkt, 4000)?
        };

        let payload = deframe_multi_frame(&raw)?;
        if payload.len() < record_len {
            log_event(
                "WARN",
                "SUTO_LOGGER",
                &format!("Received short payload during {} readout: {} bytes (expected {})", model_label, payload.len(), record_len),
                None,
            );
            break;
        }

        let chunk_count = payload.len() / record_len;
        let read_f32 = |slice: &[u8], off: usize| -> f32 {
            sanitize(f32::from_le_bytes([slice[off], slice[off + 1], slice[off + 2], slice[off + 3]]))
        };

        for item in payload.chunks_exact(record_len) {
            let ts = u32::from_le_bytes([item[0], item[1], item[2], item[3]]);
            if is_flow_meter {
                // CSCOMM_S461_LOG_VALUE_FLOW_METER (20 bytes)
                records.push(S46xRecord {
                    timestamp: ts,
                    flow: read_f32(item, 4),
                    velocity: read_f32(item, 8),
                    consumption: read_f32(item, 12),
                    rev_consumption: read_f32(item, 16),
                    energy_flow: -9999.0,
                    delta: -9999.0,
                    heat_energy: -9999.0,
                    cold_energy: -9999.0,
                    temp_inlet: -9999.0,
                    temp_outlet: -9999.0,
                });
            } else if read_add_consumption {
                // CSCOMM_S461_LOG_VALUE_ENERGY_METER_ADD_CONSUMPTION (44 bytes)
                records.push(S46xRecord {
                    timestamp: ts,
                    flow: read_f32(item, 4),
                    velocity: read_f32(item, 8),
                    consumption: read_f32(item, 12),
                    rev_consumption: read_f32(item, 16),
                    energy_flow: read_f32(item, 20),
                    delta: read_f32(item, 24),
                    heat_energy: read_f32(item, 28),
                    cold_energy: read_f32(item, 32),
                    temp_inlet: read_f32(item, 36),
                    temp_outlet: read_f32(item, 40),
                });
            } else {
                // CSCOMM_S461_LOG_VALUE_ENERGY_METER (28 bytes)
                records.push(S46xRecord {
                    timestamp: ts,
                    flow: read_f32(item, 4),
                    velocity: read_f32(item, 8),
                    consumption: -9999.0,
                    rev_consumption: -9999.0,
                    energy_flow: read_f32(item, 12),
                    delta: read_f32(item, 16),
                    heat_energy: read_f32(item, 20),
                    cold_energy: read_f32(item, 24),
                    temp_inlet: -9999.0,
                    temp_outlet: -9999.0,
                });
            }
        }

        offset += chunk_count;
        let pct = 15 + ((offset as f64 / size_to_read.max(1) as f64) * 80.0).round() as u32;
        emit_prog(pct.min(95), offset.min(size_to_read), size_to_read);
        tokio::task::yield_now().await;
        if chunk_count < chunk_size {
            break;
        }
    }

    if records.is_empty() {
        return Err("No logger records retrieved from device".into());
    }

    // Helper unit conversion functions (exact mirror of S461FlowMeterLogReader & S461EnergyMeterLogReader)
    let is_valid = |x: f32| -> bool { !x.is_nan() && x.is_finite() && x > -8000.0 };

    let convert_flow = |v: f32| -> f64 {
        if !is_valid(v) { return -9999.0; }
        let x = v as f64;
        match flow_unit_idx {
            15 => x / 60.0,
            16 => 1000.0 * (x / 60.0),
            18 => 35.3146667 * (x / 60.0),
            83 => 35.3146667 * (x / 3600.0),
            143 => 264.1720524 * (x / 60.0),
            144 => 219.9692483 * (x / 60.0),
            145 => 6.2898108 * (x / 60.0),
            _ => x,
        }
    };
    let convert_velocity = |v: f32| -> f64 {
        if !is_valid(v) { return -9999.0; }
        let x = v as f64;
        match velocity_unit_idx {
            11 => 3.2808399 * 60.0 * x,
            _ => x,
        }
    };
    let convert_consumption = |v: f32| -> f64 {
        if !is_valid(v) { return -9999.0; }
        let x = v as f64;
        match consumption_unit_idx {
            25 => 1000.0 * x,
            26 => 35.3146667 * x,
            146 => 264.1720524 * x,
            147 => (264.1720524 / 42.0) * x,
            148 => 219.9692483 * x,
            _ => x,
        }
    };
    let convert_energy_flow = |v: f32| -> f64 {
        if !is_valid(v) { return -9999.0; }
        let x = v as f64;
        match energy_flow_unit_idx {
            134 => 238845.897 * x,
            135 => 947.817 * x,
            136 => 1000000.0 * x,
            137 => 947817.0 * x,
            102 => 277.8 * x,
            121 => 0.2778 * x,
            _ => x,
        }
    };
    let convert_energy = |v: f32| -> f64 {
        if !is_valid(v) { return -9999.0; }
        let x = v as f64;
        match energy_unit_idx {
            139 => 238845.897 * x,
            140 => 947.817 * x,
            141 => 1000000.0 * x,
            142 => 947817.0 * x,
            105 => 277.8 * x,
            122 => 0.2778 * x,
            _ => x,
        }
    };
    let convert_delta = |v: f32| -> f64 {
        if !is_valid(v) { return -9999.0; }
        let x = v as f64;
        if temp_unit_idx == 2 {
            (x * 1.8 * 10.0 + 0.5).floor() / 10.0
        } else {
            x
        }
    };
    let convert_temp = |v: f32| -> f64 {
        if !is_valid(v) { return -9999.0; }
        let x = v as f64;
        if temp_unit_idx == 2 {
            1.8 * x + 32.0
        } else {
            x
        }
    };

    let flow_prec: usize = if flow_unit_idx == 18 { 2 } else { 1 };
    let vel_prec: usize = if velocity_unit_idx == 11 { 0 } else { 2 };
    let cons_prec: usize = if consumption_unit_idx == 25 { 0 } else { 1 };
    let eflow_prec: usize = match energy_flow_unit_idx {
        134 | 136 | 137 => 0,
        133 | 135 => 2,
        102 => 1,
        121 => 3,
        _ => 2,
    };
    let fmt_val = |val: f64, prec: usize| -> String {
        if val <= -8000.0 {
            "-9999.0".to_string()
        } else {
            format!("{:.*}", prec, val)
        }
    };
    let step_str = |prec: usize| -> &'static str {
        match prec {
            0 => "1",
            1 => "0.1",
            2 => "0.01",
            _ => "0.001",
        }
    };

    // 7. Format CSV in standard S4A format
    let first_ts = records.first().map(|r| r.timestamp as i64).unwrap_or(start_time as i64);
    let last_ts = records.last().map(|r| r.timestamp as i64).unwrap_or(stop_time as i64);
    let interval = if records.len() > 1 {
        let diff = records[1].timestamp.saturating_sub(records[0].timestamp);
        if diff > 0 { diff } else { 1 }
    } else {
        1
    };

    let start_date_str = format_s4a_time_str(first_ts);
    let end_date_str = format_s4a_time_str(last_ts);

    let mut csv_lines = Vec::new();
    csv_lines.push(format!("{} Raw Data", dev_name));
    csv_lines.push("".to_string());
    csv_lines.push(format!("Start Date Time,{}", start_date_str));
    csv_lines.push(format!("End Date Time,{}", end_date_str));
    csv_lines.push(format!("Sample Rate(sec),{}", interval));

    if is_flow_meter {
        csv_lines.push("NO.Of Channels,4".to_string());
        csv_lines.push(format!("NO.Of Records,{}", records.len()));
        csv_lines.push("".to_string());
        csv_lines.push("No.,Channel,Sensor,Unit,Resolution,Location/Measurement Point".to_string());
        csv_lines.push(format!("1,Flow,{},{},{},Location 1/Flow", model_label, flow_unit, step_str(flow_prec)));
        csv_lines.push(format!("2,Velocity,{},{},{},Location 1/Velocity", model_label, velocity_unit, step_str(vel_prec)));
        csv_lines.push(format!("3,Consumption,{},{},{},Location 1/Consumption", model_label, consumption_unit, step_str(cons_prec)));
        csv_lines.push(format!("4,Consumption Reverse,{},{},{},Location 1/Consumption Reverse", model_label, consumption_unit, step_str(cons_prec)));
        csv_lines.push("".to_string());
        csv_lines.push(format!("Date Time,Flow - {},Velocity - {},Consumption - {},Consumption Reverse - {}", flow_unit, velocity_unit, consumption_unit, consumption_unit));

        for r in &records {
            let dt = format_s4a_time_str(r.timestamp as i64);
            let s1 = fmt_val(convert_flow(r.flow), flow_prec);
            let s2 = fmt_val(convert_velocity(r.velocity), vel_prec);
            let s3 = fmt_val(convert_consumption(r.consumption), cons_prec);
            let s4 = fmt_val(convert_consumption(r.rev_consumption), cons_prec);
            csv_lines.push(format!("{},{},{},{},{}", dt, s1, s2, s3, s4));
        }
    } else if read_add_consumption {
        csv_lines.push("NO.Of Channels,10".to_string());
        csv_lines.push(format!("NO.Of Records,{}", records.len()));
        csv_lines.push("".to_string());
        csv_lines.push("No.,Channel,Sensor,Unit,Resolution,Location/Measurement Point".to_string());
        csv_lines.push(format!("1,Energy Flow,{},{},{},Location 1/Energy Flow", model_label, energy_flow_unit, step_str(eflow_prec)));
        csv_lines.push(format!("2,Heat Total,{},{},0.1,Location 1/Heat Total", model_label, energy_unit));
        csv_lines.push(format!("3,Cold Total,{},{},0.1,Location 1/Cold Total", model_label, energy_unit));
        csv_lines.push(format!("4,Delta T,{},{},0.1,Location 1/Delta T", model_label, temp_unit));
        csv_lines.push(format!("5,Flow,{},{},{},Location 1/Flow", model_label, flow_unit, step_str(flow_prec)));
        csv_lines.push(format!("6,Velocity,{},{},{},Location 1/Velocity", model_label, velocity_unit, step_str(vel_prec)));
        csv_lines.push(format!("7,Consumption(F),{},{},{},Location 1/Consumption(F)", model_label, consumption_unit, step_str(cons_prec)));
        csv_lines.push(format!("8,Consumption(R),{},{},{},Location 1/Consumption(R)", model_label, consumption_unit, step_str(cons_prec)));
        csv_lines.push(format!("9,Temperature Inlet,{},{},0.1,Location 1/Temperature Inlet", model_label, temp_unit));
        csv_lines.push(format!("10,Temperature Outlet,{},{},0.1,Location 1/Temperature Outlet", model_label, temp_unit));
        csv_lines.push("".to_string());
        csv_lines.push(format!(
            "Date Time,Energy Flow - {},Heat Total - {},Cold Total - {},Delta T - {},Flow - {},Velocity - {},Consumption(F) - {},Consumption(R) - {},Temperature Inlet - {},Temperature Outlet - {}",
            energy_flow_unit, energy_unit, energy_unit, temp_unit, flow_unit, velocity_unit, consumption_unit, consumption_unit, temp_unit, temp_unit
        ));

        for r in &records {
            let dt = format_s4a_time_str(r.timestamp as i64);
            let s1 = fmt_val(convert_energy_flow(r.energy_flow), eflow_prec);
            let s2 = fmt_val(convert_energy(r.heat_energy), 1);
            let s3 = fmt_val(convert_energy(r.cold_energy), 1);
            let s4 = fmt_val(convert_delta(r.delta), 1);
            let s5 = fmt_val(convert_flow(r.flow), flow_prec);
            let s6 = fmt_val(convert_velocity(r.velocity), vel_prec);
            let s7 = fmt_val(convert_consumption(r.consumption), cons_prec);
            let s8 = fmt_val(convert_consumption(r.rev_consumption), cons_prec);
            let s9 = fmt_val(convert_temp(r.temp_inlet), 1);
            let s10 = fmt_val(convert_temp(r.temp_outlet), 1);
            csv_lines.push(format!("{},{},{},{},{},{},{},{},{},{},{}", dt, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10));
        }
    } else {
        csv_lines.push("NO.Of Channels,6".to_string());
        csv_lines.push(format!("NO.Of Records,{}", records.len()));
        csv_lines.push("".to_string());
        csv_lines.push("No.,Channel,Sensor,Unit,Resolution,Location/Measurement Point".to_string());
        csv_lines.push(format!("1,Energy Flow,{},{},{},Location 1/Energy Flow", model_label, energy_flow_unit, step_str(eflow_prec)));
        csv_lines.push(format!("2,Heat Total,{},{},0.1,Location 1/Heat Total", model_label, energy_unit));
        csv_lines.push(format!("3,Cold Total,{},{},0.1,Location 1/Cold Total", model_label, energy_unit));
        csv_lines.push(format!("4,Delta T,{},{},0.1,Location 1/Delta T", model_label, temp_unit));
        csv_lines.push(format!("5,Flow,{},{},{},Location 1/Flow", model_label, flow_unit, step_str(flow_prec)));
        csv_lines.push(format!("6,Velocity,{},{},{},Location 1/Velocity", model_label, velocity_unit, step_str(vel_prec)));
        csv_lines.push("".to_string());
        csv_lines.push(format!(
            "Date Time,Energy Flow - {},Heat Total - {},Cold Total - {},Delta T - {},Flow - {},Velocity - {}",
            energy_flow_unit, energy_unit, energy_unit, temp_unit, flow_unit, velocity_unit
        ));

        for r in &records {
            let dt = format_s4a_time_str(r.timestamp as i64);
            let s1 = fmt_val(convert_energy_flow(r.energy_flow), eflow_prec);
            let s2 = fmt_val(convert_energy(r.heat_energy), 1);
            let s3 = fmt_val(convert_energy(r.cold_energy), 1);
            let s4 = fmt_val(convert_delta(r.delta), 1);
            let s5 = fmt_val(convert_flow(r.flow), flow_prec);
            let s6 = fmt_val(convert_velocity(r.velocity), vel_prec);
            csv_lines.push(format!("{},{},{},{},{},{},{}", dt, s1, s2, s3, s4, s5, s6));
        }
    }

    let csv_text = csv_lines.join("\r\n") + "\r\n";
    let safe_dev = dev_name.replace(|c: char| !c.is_alphanumeric() && c != '_' && c != '-', "_");
    let filename = format!("{}_Logger_Data.csv", safe_dev);

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!("Successfully extracted {} real records from {} logger", records.len(), model_label),
        None,
    );

    emit_prog(100, records.len(), size_to_read);

    Ok(S461ReadoutResult {
        csv_text,
        row_count: records.len(),
        filename,
    })
}

/// Read logger records from S403 / S423 thermal mass flow meters (including Vacuum variants).
///
/// Protocol verified against `reference/suto_flutter_series/suto_lib` & `s4c_app`:
/// 1. `[0x03, 0x01, 0x08, start(4B LE), stop(4B LE)]` -> `[start_pos(4B), end_pos(4B)]`
/// 2. `[0x03, 0x01, 0x04, start_pos(4B LE)]` -> set continual read start line
/// 3. Units & bidirectional queries via `CTY_DEVICE_RELATED (0x09), SCTY_VA_PRIVATE (0x03)`:
///    - `0x09` Flow unit, `0x65` Velocity unit, `0x67` Consumption unit,
///      `0x0B` Pressure unit, `0x69` Temperature unit, `0x11` Bidirectional flag
/// 4. `[0x03, 0x01, 0x05, count(4B LE)]` -> `LoggerDataModel`:
///    - `uiLoggerData` (28 bytes): ts(u32) + flow(f32) + vel(f32) + cons(f64) + press(f32) + temp(f32)
///    - `biLoggerData` (44 bytes): ts(u32) + flow(f32) + vel(f32) + cons(f64) + flow_rev(f32) + vel_rev(f32) + cons_rev(f64) + press(f32) + temp(f32)
#[tauri::command]
pub async fn suto_read_s403_log(
    app: tauri::AppHandle,
    state: State<'_, SutoState>,
    start_time: u32,
    stop_time: u32,
) -> Result<S461ReadoutResult, String> {
    let emit_prog = |percent: u32, current: usize, total: usize| {
        let _ = app.emit(
            "suto-readout-progress",
            serde_json::json!({
                "percent": percent.min(100),
                "current": current,
                "total": total,
            }),
        );
    };
    emit_prog(5, 0, 0);

    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };
    let dev_ident = {
        let info = state.device_info.lock().map_err(|e| e.to_string())?;
        info.map(|i| i.identification).unwrap_or(DEVICE_TYPE_S403)
    };
    let model_label = match dev_ident {
        DEVICE_TYPE_S423 => "S423",
        DEVICE_TYPE_S403_V => "S403-V",
        DEVICE_TYPE_S423_V => "S423-V",
        423 => "S423",
        _ => "S403",
    };
    let dev_name = format!("SUTO_{}", model_label.replace('-', "_"));

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!(
            "Querying {} log position for range: {} .. {}",
            model_label, start_time, stop_time
        ),
        None,
    );

    // 1. Get Log Time Position ([0x03, 0x01, 0x08, start, stop])
    let (start_pos, end_pos) = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_S418_TIME_POSITION];
        cmd.extend_from_slice(&start_time.to_le_bytes());
        cmd.extend_from_slice(&stop_time.to_le_bytes());

        let pkt = pack_packet(addr, &cmd);
        let raw = transport.write_and_read(&pkt, 3000)?;
        let payload = deframe_multi_frame(&raw)?;
        if payload.len() < 8 {
            return Err(format!(
                "Invalid time position response from {} device",
                model_label
            ));
        }
        let p_start = i32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
        let p_end = i32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
        (p_start, p_end)
    };

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!(
            "{} log positions: start = {}, end = {}",
            model_label, start_pos, end_pos
        ),
        None,
    );

    if end_pos <= start_pos || start_pos < 0 {
        return Err("No recorded log data found in the selected time range on the device.".into());
    }

    let size_to_read = (end_pos - start_pos) as usize;
    emit_prog(12, 0, size_to_read);

    // 2. Set Continually Start Line ([0x03, 0x01, 0x04, start_pos])
    {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_S418_SET_LOG_CONTINUALLY_START_LINE];
        cmd.extend_from_slice(&(start_pos as u32).to_le_bytes());
        let pkt = pack_packet(addr, &cmd);
        let _ = transport.write_and_read(&pkt, 2000)?;
    }

    // 3. Query S403/S423 units & bidirectional flag (CTY_DEVICE_RELATED 0x09, SCTY_VA_PRIVATE 0x03)
    let query_va_cmd = |act: u8| -> Option<Vec<u8>> {
        let mut t_lock = state.transport.lock().ok()?;
        let transport = t_lock.as_mut()?;
        let pkt = pack_packet(addr, &[CTY_DEVICE_RELATED, SCTY_VA_PRIVATE, act]);
        let raw = transport.write_and_read(&pkt, 1200).ok()?;
        deframe_multi_frame(&raw).ok()
    };

    let flow_unit_idx = query_va_cmd(0x09)
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(14);
    let velocity_unit_idx = query_va_cmd(0x65)
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(10);
    let cons_unit_idx = query_va_cmd(0x67)
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(24);
    let press_unit_idx = query_va_cmd(0x0B)
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(35);
    let temp_unit_idx = query_va_cmd(0x69)
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(1);
    let supports_bi = query_va_cmd(0x11)
        .and_then(|p| p.first().copied())
        .map(|b| (b & 0x01) != 0)
        .unwrap_or(false);

    let flow_unit_str = lookup_unit(flow_unit_idx, "");
    let velocity_unit_str = lookup_unit(velocity_unit_idx, "");
    let cons_unit_str = lookup_unit(cons_unit_idx, "");
    let press_unit_str = lookup_unit(press_unit_idx, "");
    let temp_unit_str = lookup_unit(temp_unit_idx, "");

    // 4. Continually read records (28-byte uiLoggerData or 44-byte biLoggerData)
    const UI_LEN: usize = 28;
    const BI_LEN: usize = 44;
    let batch_size: usize = if supports_bi { 25 } else { 35 };

    struct S403Record {
        timestamp: u32,
        flow: f32,
        velocity: f32,
        consumption: f64,
        flow_rev: f32,
        velocity_rev: f32,
        cons_rev: f64,
        pressure: f32,
        temperature: f32,
    }

    let mut records: Vec<S403Record> = Vec::with_capacity(size_to_read);
    let mut offset = 0usize;
    let mut detected_bi: Option<bool> = None;

    while offset < size_to_read {
        let chunk_size = (size_to_read - offset).min(batch_size);
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_GET_LOG_CONTINUALLY];
        cmd.extend_from_slice(&(chunk_size as u32).to_le_bytes());

        let raw = {
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let pkt = pack_packet(addr, &cmd);
            transport.write_and_read(&pkt, 4000)?
        };

        let payload = deframe_multi_frame(&raw)?;
        let use_bi = match detected_bi {
            Some(b) => b,
            None => {
                let b = supports_bi
                    && payload.len() >= BI_LEN
                    && payload.len() % BI_LEN == 0
                    && (payload.len() == chunk_size * BI_LEN || payload.len() % UI_LEN != 0);
                detected_bi = Some(b);
                b
            }
        };
        let record_len = if use_bi { BI_LEN } else { UI_LEN };

        if payload.len() < record_len {
            log_event(
                "WARN",
                "SUTO_LOGGER",
                &format!(
                    "Received short payload during {} readout: {} bytes (expected {})",
                    model_label,
                    payload.len(),
                    record_len
                ),
                None,
            );
            break;
        }

        let chunk_count = payload.len() / record_len;
        for item in payload.chunks_exact(record_len) {
            let ts = u32::from_le_bytes([item[0], item[1], item[2], item[3]]);
            let flow = f32::from_le_bytes([item[4], item[5], item[6], item[7]]);
            let velocity = f32::from_le_bytes([item[8], item[9], item[10], item[11]]);
            let cons = f64::from_le_bytes([
                item[12], item[13], item[14], item[15],
                item[16], item[17], item[18], item[19],
            ]);
            if use_bi {
                let flow_rev = f32::from_le_bytes([item[20], item[21], item[22], item[23]]);
                let velocity_rev = f32::from_le_bytes([item[24], item[25], item[26], item[27]]);
                let cons_rev = f64::from_le_bytes([
                    item[28], item[29], item[30], item[31],
                    item[32], item[33], item[34], item[35],
                ]);
                let press = f32::from_le_bytes([item[36], item[37], item[38], item[39]]);
                let temp = f32::from_le_bytes([item[40], item[41], item[42], item[43]]);
                records.push(S403Record {
                    timestamp: ts,
                    flow,
                    velocity,
                    consumption: cons,
                    flow_rev,
                    velocity_rev,
                    cons_rev,
                    pressure: press,
                    temperature: temp,
                });
            } else {
                let press = f32::from_le_bytes([item[20], item[21], item[22], item[23]]);
                let temp = f32::from_le_bytes([item[24], item[25], item[26], item[27]]);
                records.push(S403Record {
                    timestamp: ts,
                    flow,
                    velocity,
                    consumption: cons,
                    flow_rev: -9999.0,
                    velocity_rev: -9999.0,
                    cons_rev: -9999.0,
                    pressure: press,
                    temperature: temp,
                });
            }
        }

        offset += chunk_count;
        let pct = 15 + ((offset as f64 / size_to_read.max(1) as f64) * 80.0).round() as u32;
        emit_prog(pct.min(95), offset.min(size_to_read), size_to_read);
        tokio::task::yield_now().await;
        if chunk_count < chunk_size {
            break;
        }
    }

    if records.is_empty() {
        return Err("No logger records retrieved from device".into());
    }

    let is_bi_output = detected_bi.unwrap_or(false);
    let first_ts = records.first().map(|r| r.timestamp as i64).unwrap_or(start_time as i64);
    let last_ts = records.last().map(|r| r.timestamp as i64).unwrap_or(stop_time as i64);
    let interval = if records.len() > 1 {
        let diff = records[1].timestamp.saturating_sub(records[0].timestamp);
        if diff > 0 { diff } else { 1 }
    } else {
        1
    };

    let mut csv_lines = Vec::new();
    csv_lines.push(format!("{} Raw Data", dev_name));
    csv_lines.push("".to_string());
    csv_lines.push(format!("Start Date Time,{}", format_s4a_time_str(first_ts)));
    csv_lines.push(format!("End Date Time,{}", format_s4a_time_str(last_ts)));
    csv_lines.push(format!("Sample Rate(sec),{}", interval));
    csv_lines.push(format!("NO.Of Channels,{}", if is_bi_output { 8 } else { 5 }));
    csv_lines.push(format!("NO.Of Records,{}", records.len()));
    csv_lines.push("".to_string());
    csv_lines.push("No.,Channel,Sensor,Unit,Resolution,Location/Measurement Point".to_string());
    csv_lines.push(format!("1,Flow,{},{},0.1,Location 1/Flow", model_label, flow_unit_str));
    csv_lines.push(format!("2,Velocity,{},{},0.01,Location 1/Velocity", model_label, velocity_unit_str));
    csv_lines.push(format!("3,Consumption,{},{},1,Location 1/Consumption", model_label, cons_unit_str));
    csv_lines.push(format!("4,Pressure,{},{},0.01,Location 1/Pressure", model_label, press_unit_str));
    csv_lines.push(format!("5,Temperature,{},{},0.1,Location 1/Temperature", model_label, temp_unit_str));
    if is_bi_output {
        csv_lines.push(format!("6,Flow Reverse,{},{},0.1,Location 1/Flow Reverse", model_label, flow_unit_str));
        csv_lines.push(format!("7,Velocity Reverse,{},{},0.01,Location 1/Velocity Reverse", model_label, velocity_unit_str));
        csv_lines.push(format!("8,Consumption Reverse,{},{},1,Location 1/Consumption Reverse", model_label, cons_unit_str));
    }
    csv_lines.push("".to_string());
    if is_bi_output {
        csv_lines.push(format!(
            "Date Time,Flow - {},Velocity - {},Consumption - {},Pressure - {},Temperature - {},Flow Reverse - {},Velocity Reverse - {},Consumption Reverse - {}",
            flow_unit_str, velocity_unit_str, cons_unit_str, press_unit_str, temp_unit_str, flow_unit_str, velocity_unit_str, cons_unit_str
        ));
    } else {
        csv_lines.push(format!(
            "Date Time,Flow - {},Velocity - {},Consumption - {},Pressure - {},Temperature - {}",
            flow_unit_str, velocity_unit_str, cons_unit_str, press_unit_str, temp_unit_str
        ));
    }

    let fmt_f32 = |v: f32, dec: usize| -> String {
        if v.is_nan() || !v.is_finite() || v <= -8000.0 {
            "-9999.0".to_string()
        } else {
            format!("{:.1$}", v, dec)
        }
    };
    let fmt_f64 = |v: f64| -> String {
        if v.is_nan() || !v.is_finite() || v <= -8000.0 {
            "-9999.0".to_string()
        } else {
            format!("{:.0}", v)
        }
    };

    for r in &records {
        let dt = format_s4a_time_str(r.timestamp as i64);
        if is_bi_output {
            csv_lines.push(format!(
                "{},{},{},{},{},{},{},{},{}",
                dt,
                fmt_f32(r.flow, 1),
                fmt_f32(r.velocity, 2),
                fmt_f64(r.consumption),
                fmt_f32(r.pressure, 2),
                fmt_f32(r.temperature, 1),
                fmt_f32(r.flow_rev, 1),
                fmt_f32(r.velocity_rev, 2),
                fmt_f64(r.cons_rev),
            ));
        } else {
            csv_lines.push(format!(
                "{},{},{},{},{},{}",
                dt,
                fmt_f32(r.flow, 1),
                fmt_f32(r.velocity, 2),
                fmt_f64(r.consumption),
                fmt_f32(r.pressure, 2),
                fmt_f32(r.temperature, 1),
            ));
        }
    }

    let csv_text = csv_lines.join("\r\n") + "\r\n";
    let safe_dev = dev_name.replace(|c: char| !c.is_alphanumeric() && c != '_' && c != '-', "_");
    let filename = format!("{}_Logger_Data.csv", safe_dev);

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!("Successfully extracted {} real records from {} logger", records.len(), model_label),
        None,
    );

    emit_prog(100, records.len(), size_to_read);

    Ok(S461ReadoutResult {
        csv_text,
        row_count: records.len(),
        filename,
    })
}

#[tauri::command]
pub async fn suto_read_s418_log(
    app: tauri::AppHandle,
    state: State<'_, SutoState>,
    start_time: u32,
    stop_time: u32,
) -> Result<S461ReadoutResult, String> {
    let emit_prog = |percent: u32, current: usize, total: usize| {
        let _ = app.emit(
            "suto-readout-progress",
            serde_json::json!({
                "percent": percent.min(100),
                "current": current,
                "total": total,
            }),
        );
    };
    emit_prog(5, 0, 0);

    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };
    let dev_ident = {
        let info = state.device_info.lock().map_err(|e| e.to_string())?;
        info.map(|i| i.identification).unwrap_or(DEVICE_TYPE_S418_MIN)
    };
    let model_label = if matches!(dev_ident, 0x1212 | 0x1213 | 0x1214 | 0x1215 | 0x1219) {
        "S419"
    } else {
        "S418"
    };
    let dev_name = format!("SUTO_{:04X}", dev_ident);

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!("Querying {} log position for range: {} .. {}", model_label, start_time, stop_time),
        None,
    );

    // 1. Get Log Time Position
    let (start_pos, end_pos) = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_S418_TIME_POSITION];
        cmd.extend_from_slice(&start_time.to_le_bytes());
        cmd.extend_from_slice(&stop_time.to_le_bytes());

        let pkt = pack_packet(addr, &cmd);
        let raw = transport.write_and_read(&pkt, 3000)?;
        let payload = deframe_multi_frame(&raw)?;
        if payload.len() < 8 {
            return Err("Invalid time position response from S418 device".into());
        }
        let p_start = i32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
        let p_end = i32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
        (p_start, p_end)
    };

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!("{} log positions: start = {}, end = {}", model_label, start_pos, end_pos),
        None,
    );

    if end_pos <= start_pos || start_pos < 0 {
        return Err("No recorded log data found in the selected time range on the device.".into());
    }

    let size_to_read = (end_pos - start_pos) as usize;
    emit_prog(12, 0, size_to_read);

    // 2. Timestamp compensation
    let now_sec = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as u32;
    {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        if let Some(transport) = t_lock.as_mut() {
            let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_S418_TIMESTAMP_COMPENSATION, 0x01];
            cmd.extend_from_slice(&now_sec.to_le_bytes());
            let pkt = pack_packet(addr, &cmd);
            let _ = transport.write_and_read(&pkt, 1500);
        }
    }

    // 3. Set Continually Start Line
    {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_S418_SET_LOG_CONTINUALLY_START_LINE];
        cmd.extend_from_slice(&(start_pos as u32).to_le_bytes());
        let pkt = pack_packet(addr, &cmd);
        let _ = transport.write_and_read(&pkt, 2000)?;
    }

    // 4. Query S418 units & gas density (matching S418LogReader.java & Commands.java)
    let query_s418_cmd = |cmd: &[u8]| -> Option<Vec<u8>> {
        let mut t_lock = state.transport.lock().ok()?;
        let transport = t_lock.as_mut()?;
        let pkt = pack_packet(addr, cmd);
        let raw = transport.write_and_read(&pkt, 1200).ok()?;
        deframe_multi_frame(&raw).ok()
    };

    let flow_unit_idx = query_s418_cmd(&[0x09, 0x03, 0x09])
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(14);
    let cons_unit_idx = query_s418_cmd(&[0x09, 0x03, 0x67, 0x00])
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(24);
    let press_unit_idx = query_s418_cmd(&[0x09, 0x03, 0x0B, 0x00])
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(38);
    let temp_unit_idx = query_s418_cmd(&[0x09, 0x03, 0x69, 0x00])
        .and_then(|p| p.first().copied())
        .filter(|&u| u != 0 && u != 255)
        .unwrap_or(1);

    let gas_density = query_s418_cmd(&[0x09, 0x03, 0xA0])
        .and_then(|p| {
            if p.len() >= 4 {
                let d = f32::from_le_bytes([p[0], p[1], p[2], p[3]]);
                if !d.is_nan() && d.is_finite() && d > 0.0 {
                    Some(d as f64)
                } else {
                    None
                }
            } else {
                None
            }
        })
        .unwrap_or(1.293);

    // 5. Continually read 24-byte records (CSCOMM_S418_LOG_VALUE)
    const RECORD_LEN: usize = 24;
    const BATCH_SIZE: usize = 60;

    struct S418Record {
        timestamp: u32,
        flow: f32,
        consumption: f64,
        pressure: f32,
        temperature: f32,
    }

    let mut records: Vec<S418Record> = Vec::with_capacity(size_to_read);
    let mut offset = 0usize;

    while offset < size_to_read {
        let chunk_size = (size_to_read - offset).min(BATCH_SIZE);
        let mut cmd = vec![CTY_LOGGER, SCTY_LOG, ACT_GET_LOG_CONTINUALLY];
        cmd.extend_from_slice(&(chunk_size as u32).to_le_bytes());

        let raw = {
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let pkt = pack_packet(addr, &cmd);
            transport.write_and_read(&pkt, 4000)?
        };

        let payload = deframe_multi_frame(&raw)?;
        if payload.len() < RECORD_LEN {
            log_event(
                "WARN",
                "SUTO_LOGGER",
                &format!("Received short payload during {} readout: {} bytes", model_label, payload.len()),
                None,
            );
            break;
        }

        let chunk_count = payload.len() / RECORD_LEN;
        for item in payload.chunks_exact(RECORD_LEN) {
            let ts = u32::from_le_bytes([item[0], item[1], item[2], item[3]]);
            let flow = f32::from_le_bytes([item[4], item[5], item[6], item[7]]);
            let cons = f64::from_le_bytes([
                item[8], item[9], item[10], item[11],
                item[12], item[13], item[14], item[15],
            ]);
            let press = f32::from_le_bytes([item[16], item[17], item[18], item[19]]);
            let temp = f32::from_le_bytes([item[20], item[21], item[22], item[23]]);

            records.push(S418Record {
                timestamp: ts,
                flow,
                consumption: cons,
                pressure: press,
                temperature: temp,
            });
        }

        offset += chunk_count;
        let pct = 15 + ((offset as f64 / size_to_read.max(1) as f64) * 80.0).round() as u32;
        emit_prog(pct.min(95), offset.min(size_to_read), size_to_read);
        tokio::task::yield_now().await;
        if chunk_count < chunk_size {
            break;
        }
    }

    if records.is_empty() {
        return Err("No logger records retrieved from device".into());
    }

    // 6. Format CSV with S418 unit conversions (matching S418LogReader.java)
    let flow_unit_str = match flow_unit_idx {
        16 => "l/min",
        18 => "cfm",
        52 => "kg/h",
        _ => "m³/h",
    };
    let cons_unit_str = match cons_unit_idx {
        25 => "l",
        26 => "cf",
        47 => "kg",
        _ => "m³",
    };
    let press_unit_str = match press_unit_idx {
        39 => "PSI",
        36 => "MPa",
        _ => "bar",
    };
    let temp_unit_str = if temp_unit_idx == 2 { "°F" } else { "°C" };

    let first_ts = records.first().map(|r| r.timestamp as i64).unwrap_or(start_time as i64);
    let last_ts = records.last().map(|r| r.timestamp as i64).unwrap_or(stop_time as i64);
    let interval = if records.len() > 1 {
        let diff = records[1].timestamp.saturating_sub(records[0].timestamp);
        if diff > 0 { diff } else { 1 }
    } else {
        1
    };

    let mut csv_lines = Vec::new();
    csv_lines.push(format!("{} Raw Data", dev_name));
    csv_lines.push("".to_string());
    csv_lines.push(format!("Start Date Time,{}", format_s4a_time_str(first_ts)));
    csv_lines.push(format!("End Date Time,{}", format_s4a_time_str(last_ts)));
    csv_lines.push(format!("Sample Rate(sec),{}", interval));
    csv_lines.push("NO.Of Channels,4".to_string());
    csv_lines.push(format!("NO.Of Records,{}", records.len()));
    csv_lines.push("".to_string());
    csv_lines.push("No.,Channel,Sensor,Unit,Resolution,Location/Measurement Point".to_string());
    csv_lines.push(format!("1,Flow,{},{},0.1,Location 1/Flow", model_label, flow_unit_str));
    csv_lines.push(format!("2,Consumption,{},{},1,Location 1/Consumption", model_label, cons_unit_str));
    csv_lines.push(format!("3,Pressure,{},{},0.1,Location 1/Pressure", model_label, press_unit_str));
    csv_lines.push(format!("4,Temperature,{},{},0.1,Location 1/Temperature", model_label, temp_unit_str));
    csv_lines.push("".to_string());
    csv_lines.push(format!(
        "Date Time,Flow - {},Consumption - {},Pressure - {},Temperature - {}",
        flow_unit_str, cons_unit_str, press_unit_str, temp_unit_str
    ));

    let is_valid_f32 = |v: f32| -> bool { !v.is_nan() && v.is_finite() && v > -8000.0 };
    let is_valid_f64 = |v: f64| -> bool { !v.is_nan() && v.is_finite() && v > -8000.0 };

    for r in &records {
        let dt = format_s4a_time_str(r.timestamp as i64);

        let f_str = if !is_valid_f32(r.flow) {
            "-9999.0".to_string()
        } else {
            let mut v = r.flow as f64;
            match flow_unit_idx {
                16 => v *= 16.666667,
                18 => v *= 0.588578,
                52 => v *= gas_density,
                _ => {}
            }
            format!("{:.1}", v)
        };

        let c_str = if !is_valid_f64(r.consumption) {
            "-9999.0".to_string()
        } else {
            let mut v = r.consumption;
            match cons_unit_idx {
                25 => v *= 1000.0,
                26 => v *= 35.314667,
                47 => v *= gas_density,
                _ => {}
            }
            format!("{:.0}", v)
        };

        let p_str = if !is_valid_f32(r.pressure) {
            "-9999.0".to_string()
        } else {
            let mut v = r.pressure as f64;
            match press_unit_idx {
                39 => v *= 14.5037744,
                36 => v *= 0.1,
                _ => {}
            }
            format!("{:.1}", v)
        };

        let t_str = if !is_valid_f32(r.temperature) {
            "-9999.0".to_string()
        } else {
            let mut v = r.temperature as f64;
            if temp_unit_idx == 2 {
                v = v * 1.8 + 32.0;
            }
            format!("{:.1}", v)
        };

        csv_lines.push(format!("{},{},{},{},{}", dt, f_str, c_str, p_str, t_str));
    }

    let csv_text = csv_lines.join("\r\n") + "\r\n";
    let safe_dev = dev_name.replace(|c: char| !c.is_alphanumeric() && c != '_' && c != '-', "_");
    let filename = format!("{}_Logger_Data.csv", safe_dev);

    log_event(
        "INFO",
        "SUTO_LOGGER",
        &format!("Successfully extracted {} real records from {} logger", records.len(), model_label),
        None,
    );

    emit_prog(100, records.len(), size_to_read);

    Ok(S461ReadoutResult {
        csv_text,
        row_count: records.len(),
        filename,
    })
}

#[tauri::command]
pub async fn suto_get_screenshots(
    state: State<'_, SutoState>,
) -> Result<Vec<ScreenshotEntry>, String> {
    if let Some((dev_id, hint)) = active_standalone_flow_meter_info(&state) {
        log_event(
            "INFO",
            "SUTO_SCREENSHOT",
            &format!(
                "Skipping Color Display screenshot query (0x09/0x08/0x0D) for standalone flow meter (id=0x{:04X}, hint={:?})",
                dev_id, hint
            ),
            None,
        );
        return Ok(Vec::new());
    }

    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };

    log_event("INFO", "SUTO_SCREENSHOT", "Querying device screenshot count (0x09/0x08/0x0D)...", None);
    state
        .readout_cancelled
        .store(false, std::sync::atomic::Ordering::Relaxed);

    let _io_guard = state.bus_io_lock.lock().map_err(|e| e.to_string())?;
    if state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
        return Ok(Vec::new());
    }
    std::thread::sleep(std::time::Duration::from_millis(50));

    // 1. Get image file count
    let count_res = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let cmd = [CTY_DEVICE_RELATED, SCTY_COLOR_DISPLAY_PRIVATE, ACT_GET_IMG_FILE_COUNT];
        let pkt = pack_packet(addr, &cmd);
        let raw = transport.write_and_read(&pkt, 3000)?;
        deframe_multi_frame(&raw)?
    };

    if count_res.len() < 4 {
        log_event("WARN", "SUTO_SCREENSHOT", &format!("Unexpected screenshot count response length: {} bytes", count_res.len()), None);
        return Ok(Vec::new());
    }

    let count = u32::from_le_bytes([count_res[0], count_res[1], count_res[2], count_res[3]]);
    log_event("INFO", "SUTO_SCREENSHOT", &format!("Device reported {} screenshot file(s)", count), None);
    if count == 0 {
        return Ok(Vec::new());
    }

    // 2. Query file info list (start=0, count=count, in batches of at most 10)
    let mut list = Vec::new();
    let mut current_idx = 0u32;

    while current_idx < count {
        if state.readout_cancelled.load(std::sync::atomic::Ordering::Relaxed) {
            break;
        }
        let batch_num = (count - current_idx).min(10);
        let info_res = {
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let mut cmd = vec![CTY_DEVICE_RELATED, SCTY_COLOR_DISPLAY_PRIVATE, ACT_GET_IMG_FILE_INFO];
            cmd.extend_from_slice(&current_idx.to_le_bytes());
            cmd.extend_from_slice(&batch_num.to_le_bytes());
            let pkt = pack_packet(addr, &cmd);
            let raw = transport.write_and_read(&pkt, 4000)?;
            deframe_multi_frame(&raw)?
        };

        let one_len = 59usize; // 4 bytes size + 55 bytes name
        let mut offset = 0;
        let mut i = 0u32;
        while offset + one_len <= info_res.len() && i < batch_num {
            let chunk = &info_res[offset..offset + one_len];
            let size = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            let name_raw = &chunk[4..59];
            let zero_pos = name_raw.iter().position(|&b| b == 0).unwrap_or(name_raw.len());
            let mut name = String::from_utf8_lossy(&name_raw[..zero_pos]).trim().to_string();
            if name.to_lowercase().ends_with(".png.bmp") {
                name.truncate(name.len() - 4);
            }
            if !name.is_empty() {
                list.push(ScreenshotEntry {
                    name,
                    size,
                    index: current_idx + i,
                });
            }
            i += 1;
            offset += one_len;
        }

        current_idx += batch_num;
    }

    log_event("INFO", "SUTO_SCREENSHOT", &format!("Successfully parsed {} screenshot entries from device", list.len()), None);
    Ok(list)
}

pub fn read_screenshot_bytes(
    name: String,
    size: u32,
    state: &SutoState,
) -> Result<Vec<u8>, String> {
    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };

    log_event("INFO", "SUTO_SCREENSHOT", &format!("Reading screenshot '{}' (size: {} bytes)...", name, size), None);

    let data_res = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let mut cmd = vec![CTY_DEVICE_RELATED, SCTY_COLOR_DISPLAY_PRIVATE, ACT_READ_IMG_FILE];
        cmd.extend_from_slice(&0u32.to_le_bytes()); // offset = 0
        cmd.extend_from_slice(&size.to_le_bytes()); // file size

        let mut name_bytes = [0u8; 55];
        let bytes = name.as_bytes();
        let copy_len = bytes.len().min(55);
        name_bytes[..copy_len].copy_from_slice(&bytes[..copy_len]);
        cmd.extend_from_slice(&name_bytes);

        let pkt = pack_packet(addr, &cmd);
        let timeout = (size / 80).max(10000);
        let raw = transport.write_and_read(&pkt, timeout)?;
        deframe_multi_frame(&raw)?
    };

    log_event("INFO", "SUTO_SCREENSHOT", &format!("Screenshot '{}' downloaded ({} bytes payload)", name, data_res.len()), None);

    // Optional close notification
    if let Ok(mut t_lock) = state.transport.lock() {
        if let Some(transport) = t_lock.as_mut() {
            let cmd = [CTY_DEVICE_RELATED, SCTY_COLOR_DISPLAY_PRIVATE, ACT_CLOSE_IMG_FILE];
            let pkt = pack_packet(addr, &cmd);
            let _ = transport.write_and_read(&pkt, 1500);
        }
    }

    Ok(data_res)
}

#[tauri::command]
pub async fn suto_read_screenshot(
    name: String,
    size: u32,
    state: State<'_, SutoState>,
) -> Result<tauri::ipc::Response, String> {
    let data_res = read_screenshot_bytes(name, size, &state)?;
    Ok(tauri::ipc::Response::new(data_res))
}

#[tauri::command]
pub async fn suto_send_command(
    addr: Option<u8>,
    cty: u8,
    scty: u8,
    act: u8,
    data: Option<Vec<u8>>,
    state: State<'_, SutoState>,
) -> Result<Vec<u8>, String> {
    let target_addr = match addr {
        Some(a) => a,
        None => *state.dev_addr.lock().map_err(|e| e.to_string())?,
    };

    let mut payload = vec![cty, scty, act];
    if let Some(extra) = data {
        payload.extend_from_slice(&extra);
    }

    let pkt = pack_packet(target_addr, &payload);

    let reply = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        transport.write_and_read(&pkt, 4000)?
    };

    deframe_multi_frame(&reply)
}

#[tauri::command]
pub async fn suto_send_raw(
    addr: u8,
    data: Vec<u8>,
    state: State<'_, SutoState>,
) -> Result<Vec<u8>, String> {
    let pkt = pack_packet(addr, &data);

    let reply = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        transport.write_and_read(&pkt, 4000)?
    };

    deframe_multi_frame(&reply)
}

#[tauri::command]
pub fn suto_get_logs(since_id: Option<u64>) -> Result<Vec<SutoLogEntry>, String> {
    Ok(logger::get_logs(since_id.unwrap_or(0)))
}

#[tauri::command]
pub fn suto_clear_logs() -> Result<(), String> {
    logger::clear_logs();
    Ok(())
}

#[tauri::command]
pub fn suto_get_log_file_path() -> Result<String, String> {
    Ok(logger::get_log_file_path())
}

#[tauri::command]
pub fn suto_log_client_event(
    level: String,
    tag: String,
    message: String,
    command: Option<logger::CommandLog>,
) -> Result<(), String> {
    if let Some(command) = command {
        logger::log_command_event(&command);
    } else {
        logger::log_event(&level, &tag, &message, None);
    }
    Ok(())
}

#[tauri::command]
pub async fn suto_get_600_csd_files(
    state: State<'_, SutoState>,
) -> Result<Vec<S600CsdEntry>, String> {
    if let Some((dev_id, hint)) = active_standalone_flow_meter_info(&state) {
        log_event(
            "INFO",
            "SUTO_S600",
            &format!(
                "Skipping S600 CSD file query for standalone flow meter (id=0x{:04X}, hint={:?})",
                dev_id, hint
            ),
            None,
        );
        return Ok(Vec::new());
    }

    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };
    log_event("INFO", "SUTO_S600", "Querying S600 CSD sessions for report generation...", None);

    let file_count = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let cmd = [CTY_LOGGER, 0xFF, ACT_LOGGER_GET_CSD_FILE_NUMBER];
        let pkt = pack_packet(addr, &cmd);
        match transport.write_and_read(&pkt, 3000) {
            Ok(raw) => {
                let deframed = deframe_multi_frame(&raw).unwrap_or_default();
                if deframed.len() >= 4 {
                    u32::from_le_bytes([deframed[0], deframed[1], deframed[2], deframed[3]])
                } else if deframed.len() >= 2 {
                    u16::from_le_bytes([deframed[0], deframed[1]]) as u32
                } else {
                    0
                }
            }
            Err(e) if is_transport_write_error(&e) => {
                log_event("WARN", "SUTO_LOGGER", &format!("Aborting logger file count on write error: {}", e), None);
                return Err(e);
            }
            Err(_) => {
                transport.drain_rx();
                0
            }
        }
    };

    if file_count == 0 {
        return Ok(Vec::new());
    }

    let mut list = Vec::new();
    let mut current_idx = 0u32;
    let batch_size = 10u32;

    while current_idx < file_count {
        let batch_num = (file_count - current_idx).min(batch_size);
        let mut cmd = vec![CTY_LOGGER, 0xFF, ACT_GET_CSD_FILE_INFO];
        cmd.extend_from_slice(&current_idx.to_le_bytes());
        cmd.extend_from_slice(&batch_num.to_le_bytes());

        let res = {
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let pkt = pack_packet(addr, &cmd);
            let raw = transport.write_and_read(&pkt, 4000)?;
            deframe_multi_frame(&raw)?
        };

        let one_len = 42usize;
        let mut offset = 0usize;
        let mut i = 0u32;
        while offset + one_len <= res.len() && i < batch_num {
            let chunk = &res[offset..offset + one_len];
            let id = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            let name_raw = &chunk[4..34];
            let zero_pos = name_raw.iter().position(|&b| b == 0).unwrap_or(name_raw.len());
            let name = String::from_utf8_lossy(&name_raw[..zero_pos]).trim().to_string();
            let size = u32::from_le_bytes([chunk[34], chunk[35], chunk[36], chunk[37]]);
            let date = u32::from_le_bytes([chunk[38], chunk[39], chunk[40], chunk[41]]);
            let date_str = format_unix_time_str(date as i64);

            if !name.is_empty() {
                list.push(S600CsdEntry {
                    id,
                    name,
                    size,
                    date,
                    date_str,
                });
            }
            i += 1;
            offset += one_len;
        }

        current_idx += batch_num;
    }

    log_event("INFO", "SUTO_S600", &format!("Retrieved {} S600 CSD session files for report", list.len()), None);
    Ok(list)
}

#[tauri::command]
pub async fn suto_generate_600_report(
    id: u32,
    name: String,
    size: u32,
    date: u32,
    state: State<'_, SutoState>,
) -> Result<S600ReportDownloadResult, String> {
    let addr = { *state.dev_addr.lock().map_err(|e| e.to_string())? };
    log_event("INFO", "SUTO_S600", &format!("Triggering S600 report generation for file '{}' (ID: {})...", name, id), None);

    // Build 42-byte CSCOMM_600CSD_FILE_INFO struct
    let mut csd_struct = Vec::with_capacity(42);
    csd_struct.extend_from_slice(&id.to_le_bytes());
    let mut name_buf = [0u8; 30];
    let nb = name.as_bytes();
    let copy_len = nb.len().min(30);
    name_buf[..copy_len].copy_from_slice(&nb[..copy_len]);
    csd_struct.extend_from_slice(&name_buf);
    csd_struct.extend_from_slice(&size.to_le_bytes());
    csd_struct.extend_from_slice(&date.to_le_bytes());

    // 1. Send ACT_CSD_TO_REPORT (0x03, 0xFF, 0x26)
    let reply = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let mut cmd = vec![CTY_LOGGER, 0xFF, ACT_CSD_TO_REPORT];
        cmd.extend_from_slice(&csd_struct);
        let pkt = pack_packet(addr, &cmd);
        let raw = transport.write_and_read(&pkt, 4000)?;
        let deframed = deframe_multi_frame(&raw)?;
        if deframed.len() >= 4 {
            i32::from_le_bytes([deframed[0], deframed[1], deframed[2], deframed[3]])
        } else {
            0
        }
    };

    if reply < 0 {
        if reply == -100663362 {
            log_event("WARN", "SUTO_S600", "Device reported CSD repair needed (-100663362). Attempting repair...", None);
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let mut cmd = vec![CTY_LOGGER, 0xFF, ACT_CSD_FILE_REPAIR];
            cmd.extend_from_slice(&csd_struct);
            let pkt = pack_packet(addr, &cmd);
            let _ = transport.write_and_read(&pkt, 4000);

            // Retry generate after repair
            let mut cmd_retry = vec![CTY_LOGGER, 0xFF, ACT_CSD_TO_REPORT];
            cmd_retry.extend_from_slice(&csd_struct);
            let pkt_retry = pack_packet(addr, &cmd_retry);
            let raw = transport.write_and_read(&pkt_retry, 4000)?;
            let deframed = deframe_multi_frame(&raw)?;
            let rep2 = if deframed.len() >= 4 {
                i32::from_le_bytes([deframed[0], deframed[1], deframed[2], deframed[3]])
            } else {
                0
            };
            if rep2 < 0 {
                return Err(format!("Report generation failed after repair (code {})", rep2));
            }
        } else {
            return Err(format!("Report generation failed (code {})", reply));
        }
    }

    // 2. Poll ACT_CSD_TO_REPORT_STATUS (0x03, 0xFF, 0x27) until status == 0
    let mut finished = false;
    for attempt in 1..=45 {
        std::thread::sleep(std::time::Duration::from_millis(1000));
        let status = {
            let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
            let transport = t_lock.as_mut().ok_or("Device not connected")?;
            let cmd = [CTY_LOGGER, 0xFF, ACT_CSD_TO_REPORT_STATUS];
            let pkt = pack_packet(addr, &cmd);
            match transport.write_and_read(&pkt, 3000) {
                Ok(raw) => {
                    let deframed = deframe_multi_frame(&raw).unwrap_or_default();
                    if deframed.len() >= 4 {
                        i32::from_le_bytes([deframed[0], deframed[1], deframed[2], deframed[3]])
                    } else {
                        1
                    }
                }
                Err(_) => 1,
            }
        };

        log_event("INFO", "SUTO_S600", &format!("Polling S600 report status (attempt {}/45): {}", attempt, status), None);
        if status == 0 {
            finished = true;
            break;
        }
    }

    if !finished {
        return Err("Report generation timed out on device after 45 seconds.".into());
    }

    // 3. Query report info ACT_CSD_TO_REPORT_INFO (0x03, 0xFF, 0x28)
    let (rep_name, rep_size, rep_date) = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let cmd = [CTY_LOGGER, 0xFF, ACT_CSD_TO_REPORT_INFO];
        let pkt = pack_packet(addr, &cmd);
        let raw = transport.write_and_read(&pkt, 3000)?;
        let deframed = deframe_multi_frame(&raw)?;
        if deframed.len() < 58 {
            return Err("Invalid report info received from device".into());
        }
        let name_raw = &deframed[0..50];
        let zero_pos = name_raw.iter().position(|&b| b == 0).unwrap_or(name_raw.len());
        let name_str = String::from_utf8_lossy(&name_raw[..zero_pos]).trim().to_string();
        let f_size = u32::from_le_bytes([deframed[50], deframed[51], deframed[52], deframed[53]]);
        let f_date = u32::from_le_bytes([deframed[54], deframed[55], deframed[56], deframed[57]]);
        (name_str, f_size, f_date)
    };

    log_event("INFO", "SUTO_S600", &format!("Report generated: '{}' (size: {} bytes). Downloading...", rep_name, rep_size), None);

    // 4. Download report file ACT_CSD_TO_REPORT_FILE (0x03, 0xFF, 0x29)
    let pdf_bytes = {
        let mut t_lock = state.transport.lock().map_err(|e| e.to_string())?;
        let transport = t_lock.as_mut().ok_or("Device not connected")?;
        let cmd = [CTY_LOGGER, 0xFF, ACT_CSD_TO_REPORT_FILE];
        let pkt = pack_packet(addr, &cmd);
        let timeout = (rep_size / 80).max(15000);
        let raw = transport.write_and_read(&pkt, timeout)?;
        deframe_multi_frame(&raw)?
    };

    let final_name = if rep_name.is_empty() {
        format!("{}_Audit_Report.pdf", name.replace(".csd", "").replace(".CSD", ""))
    } else if !rep_name.to_lowercase().ends_with(".pdf") {
        format!("{}.pdf", rep_name)
    } else {
        rep_name
    };

    log_event("INFO", "SUTO_S600", &format!("Report PDF downloaded successfully ({} bytes payload)", pdf_bytes.len()), None);

    Ok(S600ReportDownloadResult {
        file_name: final_name,
        file_size: pdf_bytes.len() as u32,
        file_date: rep_date,
        pdf_bytes,
    })
}

#[cfg(test)]
mod system_info_tests {
    use super::*;

    #[derive(Default)]
    struct MetadataTransport {
        requests: Vec<Vec<u8>>,
        reject: bool,
        replies: std::collections::VecDeque<Result<Vec<u8>, String>>,
    }

    impl SutoTransport for MetadataTransport {
        fn is_open(&self) -> bool { true }
        fn write(&mut self, _: &[u8], _: u32) -> Result<usize, String> {
            panic!("test uses transaction override")
        }
        fn read(&mut self, _: usize, _: u32) -> Result<Vec<u8>, String> {
            panic!("test uses transaction override")
        }
        fn close(&mut self) -> Result<(), String> { Ok(()) }
        fn drain_rx(&mut self) {}
        fn write_and_read(&mut self, packet: &[u8], _: u32) -> Result<Vec<u8>, String> {
            self.requests.push(packet[2..packet.len() - 2].to_vec());
            if let Some(reply) = self.replies.pop_front() {
                return reply;
            }
            if self.reject { return Err("unsupported".into()); }
            let data = match packet[4] {
                ACT_GET_SERIAL_NUMBER => 12345678u32.to_le_bytes().to_vec(),
                ACT_GET_DEVICE_ID => DEVICE_TYPE_S421.to_le_bytes().to_vec(),
                ACT_GET_FIRMWARE_VERSION => b"sensor-fw".to_vec(),
                ACT_GET_DEVICE_NAME => b"S421".to_vec(),
                ACT_GET_CALI_DATE => b"2026-12-01".to_vec(),
                _ => panic!("unexpected command"),
            };
            Ok(pack_packet(1, &[vec![0x3e], data].concat()))
        }
    }

    #[test]
    fn ble_sensors_and_unknown_ids_skip_discovery_and_channel_count_queries() {
        for id in [DEVICE_TYPE_S461, DEVICE_TYPE_S463, DEVICE_TYPE_S421, DEVICE_TYPE_S403,
            DEVICE_TYPE_S453, 450, 451, 453, 0xabcd, 0] {
            let mut transport = MetadataTransport::default();
            transport.replies.push_back(Ok(pack_frames(1, &id.to_le_bytes())));
            let (addr, device) = identify_ble_device(&mut transport).unwrap();
            assert_eq!(addr, 1);
            assert_eq!(device.identification, id);
            if id == DEVICE_TYPE_S453 {
                assert_eq!(device.system_info().device_name.as_deref(), Some("SUTO S453"));
            }
            assert!(device.system_info().serial_number.is_none());
            assert!(device.system_info().firmware_version.is_none());
            assert_eq!(channel_scan_limit(&mut transport, addr, Some(device)).unwrap(), 10);
            assert_eq!(channel_scan_limit(&mut transport, addr, None).unwrap(), 10);
            assert_eq!(transport.requests, vec![vec![CTY_SYS_INFO, SUB_NONE, ACT_GET_DEVICE_ID]]);
            let info = read_system_info(&mut transport, addr, Some(device));
            let mut expected = vec![ACT_GET_DEVICE_ID, ACT_GET_SERIAL_NUMBER, ACT_GET_FIRMWARE_VERSION];
            if device.uses_sensor_metadata_queries(None) && !matches!(id, DEVICE_TYPE_S461 | DEVICE_TYPE_S463) {
                expected.push(ACT_GET_DEVICE_NAME);
                if !is_metadata_only_device(id) {
                    expected.push(ACT_GET_CALI_DATE);
                }
            } else {
                assert!(info.calibration_date.is_none());
                assert_eq!(info.device_name.as_deref(), device_model_name(id));
            }
            assert_eq!(transport.requests.iter().map(|request| request[2]).collect::<Vec<_>>(), expected);
        }
    }

    #[test]
    fn sensor_firmware_decodes_numeric_replies_and_preserves_text_versions() {
        let device = DeviceInfo {
            identification: DEVICE_TYPE_S463, identification_only: true, ..Default::default()
        };
        for (payload, expected) in [
            (vec![0x64, 0, 0, 0], "1.00"),
            (vec![0xcd, 0, 0, 0], "2.05"),
            (vec![0x5e, 1, 0, 0], "3.50"),
            (vec![0x64], "1.00"),
            (b"2.05".to_vec(), "2.05"),
            (b"v2.05\0".to_vec(), "v2.05"),
        ] {
            let mut transport = MetadataTransport::default();
            transport.replies.extend([
                Ok(pack_frames(1, &12345678u32.to_le_bytes())),
                Ok(pack_frames(1, &payload)),
            ]);
            let info = read_system_info(&mut transport, 1, Some(device));
            assert_eq!(info.firmware_version.as_deref(), Some(expected));
            assert_eq!(transport.requests, vec![
                vec![CTY_SYS_INFO, SUB_NONE, ACT_GET_SERIAL_NUMBER],
                vec![CTY_SYS_INFO, SUB_NONE, ACT_GET_FIRMWARE_VERSION],
            ]);
        }
        for payload in [vec![], vec![1, 2]] {
            let mut transport = MetadataTransport::default();
            transport.replies.extend([
                Ok(pack_frames(1, &12345678u32.to_le_bytes())),
                Ok(pack_frames(1, &payload)),
            ]);
            let info = read_system_info(&mut transport, 1, Some(device));
            assert!(info.firmware_version.is_none());
        }
    }

    #[test]
    fn metadata_only_refresh_reads_name_and_firmware_even_if_serial_is_unsupported() {
        let device = DeviceInfo {
            identification: DEVICE_TYPE_S453, identification_only: true, ..Default::default()
        };
        let mut transport = MetadataTransport::default();
        transport.replies.extend([
            Err("Serial number unsupported".into()),
            Ok(pack_frames(1, b"2.05")),
            Ok(pack_frames(1, b"S453")),
        ]);
        let info = read_system_info(&mut transport, 1, Some(device));
        assert_eq!(info.device_id, Some(DEVICE_TYPE_S453));
        assert_eq!(info.device_name.as_deref(), Some("S453"));
        assert_eq!(info.firmware_version.as_deref(), Some("2.05"));
        assert!(info.serial_number.is_none());
        assert_eq!(transport.requests, vec![
            vec![CTY_SYS_INFO, SUB_NONE, ACT_GET_SERIAL_NUMBER],
            vec![CTY_SYS_INFO, SUB_NONE, ACT_GET_FIRMWARE_VERSION],
            vec![CTY_SYS_INFO, SUB_NONE, ACT_GET_DEVICE_NAME],
        ]);
    }

    #[test]
    fn ble_known_displays_keep_discovery_and_reported_channel_limit() {
        for id in [DEVICE_TYPE_S331, DEVICE_TYPE_S120, 0x106a, 0x1071, 0x109a, 0x1222, 0x1224] {
            let mut transport = MetadataTransport::default();
            transport.replies.extend([
                Ok(pack_frames(1, &id.to_le_bytes())),
                Ok(pack_frames(1, &[1, id as u8, (id >> 8) as u8, 205, 0x4e, 0x61, 0xbc, 0])),
                Ok(pack_frames(1, &[48])),
            ]);
            let (addr, device) = identify_ble_device(&mut transport).unwrap();
            assert_eq!(device.system_info().serial_number.as_deref(), Some("12345678"));
            assert_eq!(channel_scan_limit(&mut transport, addr, Some(device)).unwrap(), 48);
            assert_eq!(transport.requests, vec![
                vec![CTY_SYS_INFO, SUB_NONE, ACT_GET_DEVICE_ID],
                vec![CMD_DISCOVERY_ASCII], CMD_GET_MAX_CHANNELS.to_vec(),
            ]);
        }
    }

    #[test]
    fn ble_display_discovery_validates_reply_and_tries_broadcast() {
        let mut transport = MetadataTransport::default();
        transport.replies.extend([
            Ok(pack_frames(1, &[0x65, 0x10])),
            Ok(pack_frames(1, &[1, 0x65])),
            Ok(pack_frames(1, &[1, 0x65, 0x10, 205, 0x4e, 0x61, 0xbc, 0])),
        ]);
        assert_eq!(identify_ble_device(&mut transport).unwrap().1.identification, DEVICE_TYPE_S331);
        assert_eq!(transport.requests[1..], [vec![CMD_DISCOVERY_ASCII], vec![CMD_DISCOVERY_ASCII]]);
        transport.reject = true;
        assert!(identify_ble_device(&mut transport).is_err());
    }

    #[test]
    fn failed_ble_id_query_does_not_guess_a_display_profile() {
        for reply in [
            Err("timeout".into()),
            Ok(pack_frames(1, &[0x14])),
            Ok(pack_packet(1, &[0x3f, 1, 0, 0, 0])),
        ] {
            let mut transport = MetadataTransport::default();
            transport.replies.push_back(reply);
            assert!(identify_ble_device(&mut transport).is_err());
            assert_eq!(transport.requests, vec![vec![CTY_SYS_INFO, SUB_NONE, ACT_GET_DEVICE_ID]]);
        }
    }

    #[test]
    fn displays_do_not_send_sensor_queries_on_refresh() {
        for id in [DEVICE_TYPE_S330, DEVICE_TYPE_S331, DEVICE_TYPE_S600, DEVICE_TYPE_S120] {
            let device = DeviceInfo {
                identification: id, software_version: 205, serial_number: 12345678,
                ..Default::default()
            };
            let mut transport = MetadataTransport::default();
            for _ in 0..2 {
                let info = read_system_info(&mut transport, 1, Some(device));
                assert_eq!(info.device_id, Some(id));
                assert_eq!(info.serial_number.as_deref(), Some("12345678"));
                assert_eq!(info.firmware_version.as_deref(), Some("2.05"));
                if id == DEVICE_TYPE_S331 {
                    assert_eq!(info.device_name.as_deref(), Some("SUTO S331"));
                }
                if id == DEVICE_TYPE_S120 {
                    assert_eq!(info.device_name.as_deref(), Some("SUTO S120"));
                }
            }
            assert!(transport.requests.is_empty());
        }
        let mut transport = MetadataTransport::default();
        let info = read_system_info(&mut transport, 1, None);
        assert!(info.device_id.is_none());
        assert!(info.firmware_version.is_none());
        assert!(transport.requests.is_empty());
    }

    #[test]
    fn sensors_keep_existing_queries_and_discovery_fallback() {
        let device = DeviceInfo {
            identification: DEVICE_TYPE_S421, software_version: 154, serial_number: 12345678,
            ..Default::default()
        };
        let mut transport = MetadataTransport::default();
        let info = read_system_info(&mut transport, 1, Some(device));
        assert_eq!(info.device_name.as_deref(), Some("S421"));
        assert_eq!(info.firmware_version.as_deref(), Some("sensor-fw"));
        assert_eq!(transport.requests.iter().map(|request| request[2]).collect::<Vec<_>>(),
            vec![ACT_GET_SERIAL_NUMBER, ACT_GET_DEVICE_ID, ACT_GET_FIRMWARE_VERSION, ACT_GET_DEVICE_NAME, ACT_GET_CALI_DATE]);
        transport.reject = true;
        transport.requests.clear();
        let info = read_system_info(&mut transport, 1, Some(device));
        assert_eq!(info.device_name.as_deref(), Some("SUTO S421"));
        assert_eq!(info.firmware_version.as_deref(), Some("1.54"));
        assert_eq!(transport.requests.len(), 1);
    }
}

#[cfg(test)]
mod poll_recovery_tests {
    use super::*;
    use crate::suto::logger::{clear_logs, get_logs};

    struct PollProbeTransport {
        requests: std::sync::Arc<Mutex<Vec<Vec<u8>>>>,
    }

    impl SutoTransport for PollProbeTransport {
        fn is_open(&self) -> bool { true }
        fn write(&mut self, _: &[u8], _: u32) -> Result<usize, String> {
            panic!("test uses transaction override")
        }
        fn read(&mut self, _: usize, _: u32) -> Result<Vec<u8>, String> {
            panic!("test uses transaction override")
        }
        fn close(&mut self) -> Result<(), String> { Ok(()) }
        fn write_and_read_with_logging(&mut self, packet: &[u8], _: u32, _: bool, _: Option<&mut transport::PollCommandLogs>) -> Result<Vec<u8>, String> {
            let command = &packet[2..packet.len() - 2];
            self.requests.lock().unwrap().push(command.to_vec());
            let payload = if command == CMD_GET_CH_COUNT {
                vec![0]
            } else if command == CMD_GET_MAX_CHANNELS {
                vec![12]
            } else {
                assert_eq!(&command[..3], &CMD_GET_ONLINE_VAL_PREFIX);
                let mut values = Vec::new();
                for id in command[3]..command[3] + command[4] {
                    values.extend_from_slice(&(id as f32).to_le_bytes());
                    values.extend_from_slice(&[2, 14, 0]);
                }
                values
            };
            Ok(pack_frames(1, &payload))
        }
    }

    #[test]
    fn empty_channel_poll_uses_sensor_limit_without_count_probes_for_single_and_tcp() {
        for id in [DEVICE_TYPE_S461, DEVICE_TYPE_S463, DEVICE_TYPE_S421,
            DEVICE_TYPE_S403, DEVICE_TYPE_S423, DEVICE_TYPE_S403_V, DEVICE_TYPE_S423_V,
            403, 423, 0xabcd, 0, DEVICE_TYPE_S331] {
            for via_tcp in [false, true] {
                let state = SutoState::new();
                let requests = std::sync::Arc::new(Mutex::new(Vec::new()));
                let transport: Box<dyn SutoTransport> = Box::new(PollProbeTransport {
                    requests: requests.clone(),
                });
                let device = DeviceInfo { identification: id, ..Default::default() };
                if via_tcp {
                    state.tcp_devices.lock().unwrap().insert("test:502".into(), TcpDeviceSession {
                        endpoint: "test:502".into(), host: "test".into(), port: 502,
                        transport, dev_addr: 1, device_info: Some(device), channels: Vec::new(),
                        serial_number: None, device_name: None, poll_health: PollHealthState::default(),
                    });
                } else {
                    *state.transport.lock().unwrap() = Some(transport);
                    *state.device_info.lock().unwrap() = Some(device);
                }
                let is_display = id == DEVICE_TYPE_S331;
                let count = if is_display { 12 } else { 10 };
                for _ in 0..2 {
                    *state.last_values_cache.lock().unwrap() = None;
                    let values = poll_native_values_blocking(&state).unwrap();
                    assert_eq!(values.len(), count as usize);
                    assert_eq!(values.first().unwrap().id, 1);
                    assert_eq!(values.last().unwrap().id, count);
                    assert_eq!(values.last().unwrap().value, Some(count as f64));
                }
                let mut expected = Vec::new();
                for _ in 0..2 {
                    if is_display {
                        expected.extend([CMD_GET_CH_COUNT.to_vec(), CMD_GET_MAX_CHANNELS.to_vec()]);
                    }
                    expected.push(vec![0x04, 0x01, 0x01, 1, count]);
                }
                assert_eq!(*requests.lock().unwrap(), expected, "id={id:x}, tcp={via_tcp}");
            }
        }
    }

    #[test]
    fn metadata_only_devices_skip_channels_and_values_even_with_stale_caches() {
        for id in METADATA_ONLY_DEVICE_IDS {
            for via_tcp in [false, true] {
                let state = SutoState::new();
                let requests = std::sync::Arc::new(Mutex::new(Vec::new()));
                let transport: Box<dyn SutoTransport> = Box::new(PollProbeTransport {
                    requests: requests.clone(),
                });
                let device = DeviceInfo { identification: id, ..Default::default() };
                let channels = vec![ChannelInfo { id: 1, ..Default::default() }];
                *state.device_info.lock().unwrap() = Some(device);
                *state.cached_channels.lock().unwrap() = channels.clone();
                let mut value = make_timeout_value(&channels[0]);
                value.status = "normal".into();
                value.value = Some(42.0);
                *state.last_values_cache.lock().unwrap() = Some((std::time::Instant::now(), vec![value]));
                if via_tcp {
                    state.tcp_devices.lock().unwrap().insert("test:502".into(), TcpDeviceSession {
                        endpoint: "test:502".into(), host: "test".into(), port: 502,
                        transport, dev_addr: 1, device_info: Some(device), channels: channels.clone(),
                        serial_number: None, device_name: None, poll_health: PollHealthState::default(),
                    });
                } else {
                    *state.transport.lock().unwrap() = Some(transport);
                }
                assert!(poll_native_values_blocking(&state).unwrap().is_empty());
                assert!(read_device_channels(&state).unwrap().is_empty());
                assert!(state.cached_channels.lock().unwrap().is_empty());
                assert!(poll_native_values_blocking(&state).unwrap().is_empty());
                if via_tcp {
                    let mut devices = state.tcp_devices.lock().unwrap();
                    let session = devices.get_mut("test:502").unwrap();
                    assert!(session.channels.is_empty());
                    assert!(poll_device_channels_values(
                        &mut session.transport, 1, &channels, Some(device), &mut session.poll_health
                    ).is_empty());
                }
                assert!(requests.lock().unwrap().is_empty(), "id={id:x}, tcp={via_tcp}");
            }
        }
    }

    struct FlakyReconnectTransport {
        open: bool,
        fail_writes: bool,
        reconnect_should_succeed: bool,
        reconnect_calls: usize,
        reply_value: f32,
    }

    impl SutoTransport for FlakyReconnectTransport {
        fn is_open(&self) -> bool {
            self.open
        }

        fn supports_reconnect(&self) -> bool {
            true
        }

        fn try_clone_transport(&self) -> Option<Box<dyn SutoTransport>> {
            if !self.open {
                return None;
            }
            Some(Box::new(FlakyReconnectTransport {
                open: self.open,
                fail_writes: self.fail_writes,
                reconnect_should_succeed: self.reconnect_should_succeed,
                reconnect_calls: self.reconnect_calls,
                reply_value: self.reply_value,
            }))
        }

        fn write(&mut self, data: &[u8], _timeout_ms: u32) -> Result<usize, String> {
            if !self.open {
                return Err("TCP stream not open".into());
            }
            if self.fail_writes {
                self.open = false;
                return Err("TCP write error: Invalid argument (os error 22)".into());
            }
            Ok(data.len())
        }

        fn read(&mut self, _max_len: usize, _timeout_ms: u32) -> Result<Vec<u8>, String> {
            if !self.open {
                return Err("TCP stream not open".into());
            }
            // Build a 1-channel valid 7-byte measurement response:
            // [f32 LE (4 bytes), resolution (1 byte), unit_index (1 byte), status (1 byte)]
            let mut payload = vec![0x3E]; // OK status byte
            payload.extend_from_slice(&self.reply_value.to_le_bytes());
            payload.push(2); // resolution
            payload.push(0); // unit_index
            payload.push(0); // status = normal
            Ok(pack_packet(1, &payload))
        }

        fn close(&mut self) -> Result<(), String> {
            self.open = false;
            Ok(())
        }

        fn reconnect(&mut self, _log_errors: bool) -> Result<(), String> {
            self.reconnect_calls += 1;
            if self.reconnect_should_succeed {
                self.open = true;
                self.fail_writes = false;
                Ok(())
            } else {
                Err("Failed to connect to 192.168.1.100:502: Network is unreachable".into())
            }
        }
    }

    #[test]
    fn test_poll_returns_minus_9999_caps_logs_at_10_and_recovers() {
        clear_logs();
        let channels = vec![ChannelInfo {
            id: 1,
            unit: "m³/h".to_string(),
            resolution: 2,
            ..Default::default()
        }];

        let addr = 0x79;
        let packet = pack_packet(addr, &[4, 1, 1, 1, 1]);
        let count_starts = || get_logs(0).iter().filter(|entry| entry.command.as_ref()
            .is_some_and(|command| command.tx == packet && command.status == logger::CommandStatus::Running)).count();
        let mut health = PollHealthState::default();
        let mut healthy_transport: Box<dyn SutoTransport> = Box::new(FlakyReconnectTransport {
            open: true,
            fail_writes: false,
            reconnect_should_succeed: true,
            reconnect_calls: 0,
            reply_value: 42.5,
        });
        for _ in 0..15 {
            let values = poll_device_channels_values(&mut healthy_transport, addr, &channels, None, &mut health);
            assert_eq!(values[0].value, Some(42.5));
        }
        assert_eq!(count_starts(), 10);

        let mut transport: Box<dyn SutoTransport> = Box::new(FlakyReconnectTransport {
            open: true,
            fail_writes: true,
            reconnect_should_succeed: false,
            reconnect_calls: 0,
            reply_value: 42.5,
        });

        // Simulate 15 consecutive failed polls (clearing backoff so each poll records an error)
        for _ in 0..15 {
            health.last_reconnect_attempt = None;
            let vals = poll_device_channels_values(&mut transport, addr, &channels, None, &mut health);
            assert_eq!(vals.len(), 1);
            assert_eq!(vals[0].id, 1);
            assert_eq!(vals[0].value, Some(-9999.0));
            assert_eq!(vals[0].status, "timeout");
        }

        assert_eq!(health.consecutive_errors, 15);
        let logs = get_logs(0);
        assert!(logs.iter().any(|entry| entry.command.as_ref().is_some_and(|command|
            command.tx == packet && command.status == logger::CommandStatus::Failed
                && command.error.as_ref().is_some_and(|error| error.contains("TCP write error")))));
        let warn_poll_logs: Vec<_> = logs
            .iter()
            .filter(|l| l.tag == "SUTO_VAL" && l.message.starts_with("Poll failed ("))
            .collect();
        // Strictly capped at 10 error logs!
        assert_eq!(warn_poll_logs.len(), 10);
        // Suppression summary emitted once on the 10th error
        let suppress_logs: Vec<_> = logs
            .iter()
            .filter(|l| l.tag == "SUTO_VAL" && l.message.contains("suppressing further repeated poll error logs"))
            .collect();
        assert_eq!(suppress_logs.len(), 1);

        // Now simulate network coming back: swap in a transport that reconnects successfully
        let mut recovered_transport: Box<dyn SutoTransport> = Box::new(FlakyReconnectTransport {
            open: false,
            fail_writes: false,
            reconnect_should_succeed: true,
            reconnect_calls: 0,
            reply_value: 42.5,
        });
        health.last_reconnect_attempt = None;

        let recovered_vals = poll_device_channels_values(&mut recovered_transport, addr, &channels, None, &mut health);
        assert_eq!(recovered_vals.len(), 1);
        assert_eq!(recovered_vals[0].id, 1);
        assert_eq!(recovered_vals[0].status, "normal");
        assert!((recovered_vals[0].value.unwrap() - 42.5).abs() < 1e-3);
        assert_eq!(health.consecutive_errors, 0);

        for _ in 0..14 {
            let values = poll_device_channels_values(&mut recovered_transport, addr, &channels, None, &mut health);
            assert_eq!(values[0].value, Some(42.5));
        }
        assert_eq!(count_starts(), 19);

        let logs_after = get_logs(0);
        assert!(logs_after
            .iter()
            .any(|l| l.tag == "SUTO_VAL" && l.message.contains("Connection restored after 15 failed poll(s)")));
    }

    #[test]
    fn test_tcp_reconnect_syncs_primary_state_transport() {
        let state = SutoState::new();
        let channels = vec![ChannelInfo {
            id: 1,
            unit: "m³/h".to_string(),
            resolution: 2,
            ..Default::default()
        }];

        state.tcp_devices.lock().unwrap().insert(
            "192.168.1.100:502".into(),
            TcpDeviceSession {
                endpoint: "192.168.1.100:502".into(),
                host: "192.168.1.100".into(),
                port: 502,
                transport: Box::new(FlakyReconnectTransport {
                    open: false,
                    fail_writes: false,
                    reconnect_should_succeed: true,
                    reconnect_calls: 0,
                    reply_value: 12.34,
                }),
                dev_addr: 1,
                device_info: None,
                channels,
                serial_number: None,
                device_name: None,
                poll_health: PollHealthState::default(),
            },
        );

        *state.transport.lock().unwrap() = Some(Box::new(FlakyReconnectTransport {
            open: false,
            fail_writes: false,
            reconnect_should_succeed: false,
            reconnect_calls: 0,
            reply_value: 0.0,
        }));

        let values = poll_native_values_blocking(&state).unwrap();
        assert_eq!(values.len(), 1);
        assert_eq!(values[0].status, "normal");
        assert!(state.transport.lock().unwrap().as_ref().is_some_and(|t| t.is_open()));
    }

    #[test]
    fn test_write_and_read_reconnects_closed_transport() {
        let mut transport = FlakyReconnectTransport {
            open: false,
            fail_writes: false,
            reconnect_should_succeed: true,
            reconnect_calls: 0,
            reply_value: 7.5,
        };
        let pkt = pack_packet(1, &[0x03, 0xFF, 0x04]);
        let res = transport.write_and_read(&pkt, 500);
        assert!(res.is_ok());
        assert!(transport.is_open());
        assert_eq!(transport.reconnect_calls, 1);
    }
}

