//! SUTO Command Definitions & Struct Parsers
//!
//! Port of suto_lib/lib/communication/commands.dart and
//! tools/s4a_online/server/server.js DS310 protocol definitions.

use serde::{Deserialize, Serialize};

// ---- SUTO Category Constants (from suto_lib commands.dart) ----
pub const CTY_SYS_INFO: u8 = 0x01;
pub const CTY_COMM_CONFIG: u8 = 0x02;
pub const CTY_LOGGER: u8 = 0x03;
pub const CTY_MEASUREMENT: u8 = 0x04;
pub const CTY_ALARM: u8 = 0x06;
pub const CTY_DEVICE_RELATED: u8 = 0x09;
pub const CTY_S461: u8 = 0x0F;

// ---- Subcategories ----
pub const SUB_NONE: u8 = 0xFF;
pub const SCTY_COMMON: u8 = 0x01;
pub const SCTY_LOG: u8 = 0x01;
pub const SCTY_LOG_RTC: u8 = 0x02;
pub const SCTY_MEA_COMMON: u8 = 0x01;
pub const SCTY_VA_PRIVATE: u8 = 0x03;
pub const SCTY_COLOR_DISPLAY_PRIVATE: u8 = 0x08;

// ---- Device-Related Actions (Screenshots & Images) ----
pub const ACT_GET_IMG_FILE_COUNT: u8 = 0x0D;
pub const ACT_GET_IMG_FILE_INFO: u8 = 0x0E;
pub const ACT_READ_IMG_FILE: u8 = 0x0F;
pub const ACT_CLOSE_IMG_FILE: u8 = 0x11;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenshotEntry {
    pub name: String,
    pub size: u32,
    pub index: u32,
}

// ---- System Actions ----
pub const ACT_GET_SERIAL_NUMBER: u8 = 0x03;
pub const ACT_GET_DEVICE_ID: u8 = 0x07;
pub const ACT_GET_HW_VERSION_OPT: u8 = 0x08;
pub const ACT_GET_HW_VERSION: u8 = 0x09;
pub const ACT_GET_CALI_DATE: u8 = 0x0B;
pub const ACT_GET_DEVICE_INFO: u8 = 0x1C;
pub const ACT_GET_ITEM_NUM: u8 = 0x24;
pub const ACT_GET_PRODUCTION_DATE: u8 = 0x26;
pub const ACT_GET_FIRMWARE_VERSION: u8 = 0x39;
pub const ACT_GET_DEVICE_NAME: u8 = 0x51;

// ---- Measurement Actions ----
pub const ACT_GET_MEASUREMENT_VALUE: u8 = 0x01;
pub const ACT_GET_ANALYZED_MEASUREMENT_VALUE: u8 = 0x01;

// ---- Logger Actions ----
pub const ACT_GSET_LOG_EN: u8 = 0x01;
pub const ACT_GET_LOG_RECORDED_NUM: u8 = 0x02;
pub const ACT_GET_LOG_START_END_TIME: u8 = 0x03;
pub const ACT_LOGGER_REQUEST_ACCESS_CODE: u8 = 0x04;
pub const ACT_GET_LOG_CONTINUALLY: u8 = 0x05;
pub const ACT_LOGGER_GET_FILE_LIST: u8 = 0x07;
pub const ACT_LOGGER_READING_FINISHED: u8 = 0x0C;
pub const ACT_GET_LOG_PACKAGES_INTERVAL: u8 = 0x0C;
pub const ACT_LOGGER_GET_FILE_NUMBER: u8 = 0x12;
pub const ACT_LOGGER_GET_CSD_FILE_NUMBER: u8 = 0x24;
pub const ACT_GET_CSD_FILE_INFO: u8 = 0x25;
pub const ACT_CSD_TO_REPORT: u8 = 0x26;
pub const ACT_CSD_TO_REPORT_STATUS: u8 = 0x27;
pub const ACT_CSD_TO_REPORT_INFO: u8 = 0x28;
pub const ACT_CSD_TO_REPORT_FILE: u8 = 0x29;
pub const ACT_CSD_FILE_REPAIR: u8 = 0x30;
pub const ACT_RTC_GET_TIME: u8 = 0x02;

// S418 / S461 Specific Logger Actions
pub const ACT_S418_SET_LOG_CONTINUALLY_START_LINE: u8 = 0x04;
pub const ACT_S418_TIME_POSITION: u8 = 0x08;
pub const ACT_S418_TIMESTAMP_COMPENSATION: u8 = 0x09;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct S461ReadoutResult {
    pub csv_text: String,
    pub row_count: usize,
    pub filename: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoggerFileInfo {
    pub file_name: String,
    pub start_time: String,
    pub end_time: String,
    pub channels_count: u32,
    pub samples_per_channel: u32,
    pub sample_rate: u32,
    pub description: String,
    pub status: u32,
    pub is_recording: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct S600CsdEntry {
    pub id: u32,
    pub name: String,
    pub size: u32,
    pub date: u32,
    pub date_str: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct S600ReportDownloadResult {
    pub file_name: String,
    pub file_size: u32,
    pub file_date: u32,
    pub pdf_bytes: Vec<u8>,
}

// ---- DS310 New Protocol Command Bytes ----
pub const CMD_DISCOVERY_ASCII: u8 = 0x41; // 'A'
pub const CMD_GET_CH_COUNT: [u8; 3] = [0x04, 0x02, 0x03];
pub const CMD_GET_CH_SETTING_PREFIX: [u8; 3] = [0x04, 0x02, 0x02];
pub const CMD_GET_CH_SETTING_TRANSF_PREFIX: [u8; 3] = [0x04, 0x02, 0x0B];
pub const CMD_GET_ONLINE_VAL_PREFIX: [u8; 3] = [0x04, 0x01, 0x01];
// System-Info "get max channel count" (`Commands.commandGetMaxChannelCount`).
pub const CMD_GET_MAX_CHANNELS: [u8; 3] = [0x01, 0xFF, 0x23];

// Device identifications (Mirrors CSLib & modbusProtocol.js)
pub const DEVICE_TYPE_S330: u16 = 0x1064;
pub const DEVICE_TYPE_S331: u16 = 0x1065;
pub const DEVICE_TYPE_S551: u16 = 0x1066;
pub const DEVICE_TYPE_S551_P6: u16 = 0x1067;
pub const DEVICE_TYPE_S600: u16 = 0x1068;
pub const DEVICE_TYPE_DS350: u16 = 0x1055;
pub const DEVICE_TYPE_DS320: u16 = 0x1052;
pub const DEVICE_TYPE_DS330: u16 = 0x1053;
pub const DEVICE_TYPE_S550_P2: u16 = 0x1060;
pub const DEVICE_TYPE_S550_P4: u16 = 0x1061;
pub const DEVICE_TYPE_S550_P6: u16 = 0x1062;

// Standalone Sensors
pub const DEVICE_TYPE_S453: u16 = 0x1014;
pub const DEVICE_TYPE_S401: u16 = 0x1049;
pub const DEVICE_TYPE_S421: u16 = 0x1203;
pub const DEVICE_TYPE_S120: u16 = 0x104B;
pub const DEVICE_TYPE_S505_DP500: u16 = 0x1080;
pub const DEVICE_TYPE_S505_DP520: u16 = 0x1082;
pub const DEVICE_TYPE_S418_MIN: u16 = 0x120E;
pub const DEVICE_TYPE_S418_MAX: u16 = 0x122E;
pub const DEVICE_TYPE_S403: u16 = 0x1230;
pub const DEVICE_TYPE_S423: u16 = 0x1231;
pub const DEVICE_TYPE_S403_V: u16 = 0x1232;
pub const DEVICE_TYPE_S423_V: u16 = 0x1233;
pub const DEVICE_TYPE_S461: u16 = 0x1300;
pub const DEVICE_TYPE_S463: u16 = 0x1302;

pub const METADATA_ONLY_DEVICE_IDS: [u16; 4] = [450, 451, 453, DEVICE_TYPE_S453];

pub fn is_metadata_only_device(id: u16) -> bool {
    METADATA_ONLY_DEVICE_IDS.contains(&id)
}

/// Check whether a device identification represents an S403 / S423 thermal mass flow meter
pub fn is_s403_family(id: u16) -> bool {
    matches!(
        id,
        DEVICE_TYPE_S403 | DEVICE_TYPE_S423 | DEVICE_TYPE_S403_V | DEVICE_TYPE_S423_V
    )
}

/// Check whether a device identification represents an S461 or S463 clamp-on ultrasonic meter
pub fn is_s461_family(id: u16) -> bool {
    matches!(id, DEVICE_TYPE_S461 | DEVICE_TYPE_S463)
}

/// Check whether a device identification represents a multi-channel acquisition hub/display
pub fn is_hub_device(id: u16) -> bool {
    matches!(
        id,
        DEVICE_TYPE_S330
            | DEVICE_TYPE_S331
            | DEVICE_TYPE_S551
            | DEVICE_TYPE_S551_P6
            | DEVICE_TYPE_S600
            | DEVICE_TYPE_DS350
            | DEVICE_TYPE_DS320
            | DEVICE_TYPE_DS330
            | DEVICE_TYPE_S550_P2
            | DEVICE_TYPE_S550_P4
            | DEVICE_TYPE_S550_P6
    )
}

pub fn is_display_device(id: u16) -> bool {
    is_hub_device(id)
        || matches!(
            id,
            DEVICE_TYPE_S120 | 0x1069..=0x106f | 0x1071 | 0x1073 | 0x107e
                | 0x109a | 0x109b | 0x121e..=0x1224
                | DEVICE_TYPE_S505_DP500 | DEVICE_TYPE_S505_DP520
        )
}

/// Check whether a device is a standalone flow/dewpoint sensor (e.g. S403/S423,
/// S461/S463, S418/S415/S419, S401/S421, S120) that does NOT support Color Display
/// screenshots (0x09/0x08/0x0D) or S331/S600 hub session file lists (0x03/0xFF/0x04,0x12,0x24).
pub fn is_standalone_flow_meter(id: u16, name_hint: Option<&str>) -> bool {
    // Never classify hubs or portable display analyzers (S600-1/AC, S605, S606, DP500/520) as standalone flow meters.
    if is_hub_device(id)
        || matches!(
            id,
            0x1069
                | 0x106F
                | 0x121E
                | 0x121F
                | 0x1220
                | 0x1221
                | DEVICE_TYPE_S505_DP500
                | DEVICE_TYPE_S505_DP520
        )
    {
        return false;
    }

    if is_s403_family(id)
        || is_s461_family(id)
        || matches!(id, DEVICE_TYPE_S401 | DEVICE_TYPE_S421 | DEVICE_TYPE_S453 | DEVICE_TYPE_S120 | 403 | 421 | 423 | 461 | 463 | 418)
        || (id >= DEVICE_TYPE_S418_MIN && id <= DEVICE_TYPE_S418_MAX)
    {
        return true;
    }

    if let Some(name) = name_hint {
        let lower = name.to_lowercase();
        if lower.contains("s403")
            || lower.contains("s423")
            || lower.contains("s461")
            || lower.contains("s463")
            || lower.contains("s418")
            || lower.contains("s415")
            || lower.contains("s419")
            || lower.contains("s401")
            || lower.contains("s421")
            || lower.contains("s 421")
        {
            return true;
        }
    }

    false
}

/// Device identity with optional discovery metadata.
/// Full discovery mirrors CSLib `CSCOMM_DEVICE_ID` (8-byte struct).
#[derive(Debug, Clone, Copy, Default)]
pub struct DeviceInfo {
    pub bus_version: u8,
    pub identification: u16,
    pub software_version: u8,
    pub serial_number: u32,
    /// Only GET_DEVICE_ID has been read; serial and firmware are not populated.
    pub identification_only: bool,
}

impl DeviceInfo {
    pub fn uses_sensor_metadata_queries(&self, name_hint: Option<&str>) -> bool {
        if is_display_device(self.identification) {
            return false;
        }
        matches!(
            self.identification,
            DEVICE_TYPE_S401 | DEVICE_TYPE_S421 | DEVICE_TYPE_S453
                | 401 | 403 | 421 | 423 | 450 | 451 | 453 | 461 | 463 | 418
                | 0x120e..=0x1219 | 0x122b..=0x122e | 0x1230..=0x1235
                | DEVICE_TYPE_S461 | DEVICE_TYPE_S463
        ) || is_standalone_flow_meter(0, name_hint)
            || name_hint.is_some_and(|name| {
                let normalized = name.to_lowercase().replace(' ', "");
                ["s450", "s451", "s453"].iter().any(|model| normalized.contains(model))
            })
    }

    pub fn system_info(&self) -> SystemInfo {
        SystemInfo {
            serial_number: (!self.identification_only).then(|| format!("{:08}", self.serial_number)),
            device_id: Some(self.identification),
            firmware_version: (!self.identification_only).then(|| format!("{:.2}", self.software_version_f32())),
            device_name: device_model_name(self.identification).map(str::to_string),
            ..Default::default()
        }
    }

    /// Firmware version encoded as `raw / 100` (e.g. 0xCD -> 2.05).
    pub fn software_version_f32(&self) -> f32 {
        self.software_version as f32 / 100.0
    }

    /// Whether this device needs the transformed (0x0B) channel-settings
    /// command: S330/S331 with firmware >= 1.54.
    pub fn uses_transformed_channel_settings(&self) -> bool {
        matches!(self.identification, DEVICE_TYPE_S330 | DEVICE_TYPE_S331)
            && self.software_version_f32() >= 1.54
    }
}

/// Parse the raw `'A'` (0x41) device-info reply frame:
/// `[addr][len][status][bus_version][ident_lo][ident_hi][sw][serial(4)][cksum][0]`.
pub fn parse_device_info(frame: &[u8]) -> Option<DeviceInfo> {
    if frame.len() < 13 || frame[1] < 13 || frame[1] as usize > frame.len() {
        return None;
    }
    let payload = super::protocol::parse_single_frame(frame).ok()?;
    if payload.len() < 8 {
        return None;
    }
    let p = &payload;
    Some(DeviceInfo {
        bus_version: p[0],
        identification: u16::from_le_bytes([p[1], p[2]]),
        software_version: p[3],
        serial_number: u32::from_le_bytes([p[4], p[5], p[6], p[7]]),
        identification_only: false,
    })
}

pub fn parse_sensor_firmware(payload: &[u8]) -> Result<String, String> {
    if payload.len() > 1 {
        if let Ok(text) = std::str::from_utf8(payload) {
            let version = text.trim_end_matches('\0').trim();
            if version.len() > 1 && version.bytes().all(|byte| byte.is_ascii_graphic() || byte == b' ') {
                return Ok(version.to_string());
            }
        }
    }
    let version = match payload {
        [version] => *version as u32,
        [a, b, c, d] => u32::from_le_bytes([*a, *b, *c, *d]),
        _ => return Err(format!("Invalid sensor firmware payload ({} bytes)", payload.len())),
    };
    Ok(format!("{}.{:02}", version / 100, version % 100))
}

pub fn device_model_name(id: u16) -> Option<&'static str> {
    match id {
        0x1068 => Some("SUTO S600"),
        0x1069 => Some("SUTO S600-1"),
        0x106f => Some("SUTO S600-AC"),
        0x1049 => Some("SUTO S132"),
        DEVICE_TYPE_S120 => Some("SUTO S120"),
        DEVICE_TYPE_S421 => Some("SUTO S421"),
        450 => Some("SUTO S450"),
        451 => Some("SUTO S451"),
        DEVICE_TYPE_S453 | 453 => Some("SUTO S453"),
        0x121e => Some("SUTO S605I"),
        0x121f => Some("SUTO S605C"),
        0x1220 => Some("SUTO S606I"),
        0x1221 => Some("SUTO S606C"),
        DEVICE_TYPE_S330 => Some("SUTO S330"),
        DEVICE_TYPE_S331 => Some("SUTO S331"),
        0x1066 => Some("SUTO S551-P4"),
        0x1067 => Some("SUTO S551-P6"),
        DEVICE_TYPE_S403 | 403 => Some("SUTO S403"),
        DEVICE_TYPE_S423 => Some("SUTO S423"),
        DEVICE_TYPE_S403_V => Some("SUTO S403-V"),
        DEVICE_TYPE_S423_V => Some("SUTO S423-V"),
        DEVICE_TYPE_S461 => Some("SUTO S461"),
        DEVICE_TYPE_S463 => Some("SUTO S463"),
        _ => None,
    }
}

// ---- Unit lookup table ----
// Mirrors CSLib `CommConst.UNIT_STRING` exactly: index 0 is the *custom* unit
// (use the ASCII provided by the device), index 1 is °C, etc.
pub const CUSTOM_UNIT_INDEX: u8 = 0;

// Consumption / counter channels store their value as an integer, not a float
// (CSLib `CommConst.CSCOMM_CONSUMPTION_UNIT_INDEX`).
pub const CONSUMPTION_UNIT_INDEX: [u8; 6] = [24, 25, 26, 27, 28, 47];

pub fn is_consumption_unit(unit_index: u8) -> bool {
    CONSUMPTION_UNIT_INDEX.contains(&unit_index)
}

fn custom_unit_fallback(unit_index: u8, ascii_custom: &str) -> String {
    let trimmed = ascii_custom.trim();
    if !trimmed.is_empty() {
        trimmed.to_string()
    } else {
        format!("u{}", unit_index)
    }
}

pub fn lookup_unit(unit_index: u8, ascii_custom: &str) -> String {
    match unit_index {
        0 => ascii_custom.trim().to_string(), // custom unit supplied as ASCII
        1 => "°C".into(),
        2 => "°F".into(),
        3 => "%RH".into(),
        4 => "°Ctd".into(),
        5 => "°Ftd".into(),
        6 => "mg/Kg".into(),
        7 => "mg/m³".into(),
        8 => "g/Kg".into(),
        9 => "g/m³".into(),
        10 => "m/s".into(),
        11 => "ft/min".into(),
        12 => "Nm/s".into(),
        13 => "Nft/min".into(),
        14 => "m³/h".into(),
        15 => "m³/min".into(),
        16 => "l/min".into(),
        17 => "l/s".into(),
        18 => "cfm".into(),
        19 => "Nm³/h".into(),
        20 => "Nm³/min".into(),
        21 => "Nl/min".into(),
        22 => "Nl/s".into(),
        23 => "Ncfm".into(),
        24 => "m³".into(),
        25 => "l".into(),
        26 => "cf".into(),
        27 => "Nm³".into(),
        28 => "Nl".into(),
        29 => "Ncf".into(),
        30 => "ppm[v]".into(),
        31 => "°Ctd atm".into(),
        32 => "°Ftd atm".into(),
        33 => "Pa".into(),
        34 => "hPa".into(),
        35 => "KPa".into(),
        36 => "MPa".into(),
        37 => "mbar".into(),
        38 => "bar".into(),
        39 => "PSI".into(),
        40 => "mV".into(),
        41 => "V".into(),
        42 => "uV".into(),
        43 => "KV".into(),
        44 => "mA".into(),
        45 => "A".into(),
        46 => "kg/s".into(),
        47 => "kg".into(),
        48 => "m³/h av".into(),
        49 => "l/h av".into(),
        50 => "kg/h av".into(),
        51 => "cf/h av".into(),
        52 => "kg/h".into(),
        53 => "kg/min".into(),
        54 => "g/m³ atm".into(),
        55 => "mg/m³ atm".into(),
        60 => "m³/d".into(),
        61 => "m³/h".into(),
        62 => "m³/min".into(),
        63 => "m³/s".into(),
        64 => "l/d".into(),
        65 => "l/h".into(),
        66 => "l/min".into(),
        67 => "l/s".into(),
        68 => "gal/d".into(),
        69 => "gal/h".into(),
        70 => "gal/min".into(),
        71 => "gal/s".into(),
        80 => "cf/d".into(),
        81 => "cf/h".into(),
        82 => "cf/min".into(),
        83 => "cfs".into(),
        92 => "m³".into(),
        93 => "l".into(),
        94 => "gal".into(),
        97 => "cf".into(),
        100 => "A".into(),
        101 => "V".into(),
        102 => "kW".into(),
        103 => "kvar".into(),
        104 => "Hz".into(),
        105 => "kWh".into(),
        106 => "kvarh".into(),
        107 => "kVA".into(),
        109 => "%".into(),
        110 => "ppm".into(),
        121 => "MW".into(),
        122 => "MWh".into(),
        123 => "kBTU".into(),
        124 => "MBTU".into(),
        133 => "GJ/h".into(),
        134 => "kcal/h".into(),
        135 => "Mbtu/h".into(),
        136 => "kJ/h".into(),
        137 => "Btu/h".into(),
        138 => "GJ".into(),
        139 => "kcal".into(),
        140 => "Mbtu".into(),
        141 => "KJ".into(),
        142 => "Btu".into(),
        143 => "USG/min".into(),
        144 => "IG/min".into(),
        145 => "bbl/min".into(),
        146 => "UG".into(),
        147 => "bbl".into(),
        148 => "IG".into(),
        149 => "°Ctd (PDP)".into(),
        150 => "°Ctd (ADP)".into(),
        151 => "ml/m³".into(),
        152 => "°Ftd (PDP)".into(),
        153 => "°Ftd (ADP)".into(),
        _ => custom_unit_fallback(unit_index, ascii_custom),
    }
}

/// Fallback standard display decimal places for SUTO units matching CSLib & S4ABase.java.
pub fn default_unit_resolution(unit_index: u8, unit: &str) -> u8 {
    if is_consumption_unit(unit_index) {
        return 0;
    }
    match unit_index {
        36 => 3, // MPa
        10 | 12 | 15 | 17 | 20 | 22 | 37 | 38 => 2, // m/s, m³/min, l/s, Nm³/min, Nl/s, mbar, bar
        1 | 2 | 3 | 4 | 5 | 14 | 16 | 18 | 19 | 21 | 23 | 31 | 32 | 35 | 39 | 41 | 44 => 1, // °C, °F, %RH, °Ctd, °Ftd, m³/h, l/min, cfm, Nm³/h, Nl/min, Ncfm, °Ctd atm, °Ftd atm, KPa, PSI, V, mA
        11 | 13 | 33 | 34 => 0, // ft/min, Nft/min, Pa, hPa
        _ => {
            let u = unit.to_lowercase();
            if u.contains("°c") || u.contains("°f") || u.contains("ctd") || u.contains("ftd") {
                1
            } else if u.contains("bar") || u.contains("m/s") {
                2
            } else if u.contains("mpa") {
                3
            } else if u.contains("m³") || u.contains("m3") || u.contains("cfm") || u.contains("l/min") {
                1
            } else {
                2
            }
        }
    }
}

// ---- Data Models ----

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ChannelInfo {
    pub id: u8,
    pub description: String,
    pub unit: String,
    pub unit_index: u8,
    pub resolution: u8,
    pub device_desc: String,
    pub sensor_desc: String,
    pub mb_output_value_type: u8,
    // Sensor / channel identity. Multiple channels can share one `sensor_id`
    // (they belong to the same physical sensor). Mirrors the CSLib channel
    // struct fields used by cs_monitor to group channels into sensors.
    pub device_id: i32,
    pub sub_device_id: i32,
    pub sensor_id: i32,
    pub channel_id: i32,
    pub slaver_type: u8,
    pub slaver_addr: u8,
    pub ch_optional_config: u8,
    /// CSLib sensor grouping key: `SlaverType&SlaverAddr&SubDeviceID&SensorID`.
    pub sensor_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeasurementValue {
    pub id: u8,
    pub value: Option<f64>,
    pub unit: String,
    pub unit_index: u8,
    pub resolution: u8,
    pub status: String, // "normal", "invalid", "overrange"
    #[serde(default)]
    pub device: Option<String>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub serial_number: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SystemInfo {
    pub serial_number: Option<String>,
    pub device_id: Option<u16>,
    pub firmware_version: Option<String>,
    pub hardware_version: Option<String>,
    pub device_name: Option<String>,
    pub calibration_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LoggerStatus {
    pub enabled: bool,
    pub recorded_count: u32,
    pub start_time: Option<u32>,
    pub end_time: Option<u32>,
    pub package_interval: Option<u32>,
    pub rtc_time: Option<String>,
}

// ---- Struct Parsers ----

/// Decode a NUL-terminated description field as UTF-8, matching CSLib
/// `CSCOMMExtend.byteArrayToUTFStringStopAt0` (`new String(tmp, "UTF-8")`).
fn extract_utf8_string(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).trim().to_string()
}

/// Parse 204-byte DS310 Channel Structs.
/// Specification §5.4:
/// - s[0]: logical channel number (0 or 0xFF -> invalid, skip)
/// - s[1..22]: device description
/// - s[22..43]: sub-device description
/// - s[43..64]: sensor description
/// - s[64..85]: channel description
/// - s[85]: resolution (u8)
/// - s[86]: unit index (u8)
/// - s[87..99]: unit ASCII (custom)
/// - s[138]: mb_output_value_type (u8)
///
/// Scans every 204-byte record in `payload` and returns the valid channels.
/// Structs whose logical channel number is 0 or 0xFF are rejected (and skipped),
/// mirroring CSLib `CSCOMM_DS310_CHANNEL_SETTING.parseByteArray` /
/// `getStructChannel`, which keeps reading past empty slots.
pub fn parse_channel_settings(payload: &[u8]) -> Vec<ChannelInfo> {
    const STRUCT_SIZE: usize = 204;
    let mut channels = Vec::new();

    let num_structs = payload.len() / STRUCT_SIZE;
    for i in 0..num_structs {
        let off = i * STRUCT_SIZE;
        let s = &payload[off..off + STRUCT_SIZE];

        let logical_channel_no = s[0];
        // Reject unconfigured/empty structs (logical channel 0 or 0xFF).
        if logical_channel_no == 0 || logical_channel_no == 0xFF {
            continue;
        }
        let ch_id = logical_channel_no;

        let dev_desc = extract_utf8_string(&s[1..22]);
        let sensor_desc = extract_utf8_string(&s[43..64]);
        let ch_desc = extract_utf8_string(&s[64..85]);
        let resolution = s[85];
        let unit_index = s[86];
        let unit_ascii = extract_utf8_string(&s[87..99]);
        let mb_type = s[138];

        // Sensor / channel identity fields (little-endian i32).
        let device_id = i32::from_le_bytes([s[99], s[100], s[101], s[102]]);
        let sub_device_id = i32::from_le_bytes([s[103], s[104], s[105], s[106]]);
        let sensor_id = i32::from_le_bytes([s[107], s[108], s[109], s[110]]);
        let channel_id = i32::from_le_bytes([s[111], s[112], s[113], s[114]]);
        let slaver_type = s[115];
        let slaver_addr = s[116];
        let ch_optional_config = s[196];

        // Channels with bit 3 of ChOptionalConfig set are hidden/disabled
        // (cs_monitor `CommonValue.intVailableChannels`: `& 0x08`).
        if ch_optional_config & 0x08 == 0x08 {
            continue;
        }

        let unit = lookup_unit(unit_index, &unit_ascii);
        let default_res = default_unit_resolution(unit_index, &unit);
        let final_resolution = if resolution > 0 {
            resolution
        } else if resolution == 0 && default_res == 0 {
            0
        } else {
            default_res
        };

        let display_desc = if !ch_desc.is_empty() {
            ch_desc
        } else if !sensor_desc.is_empty() {
            sensor_desc.clone()
        } else if !dev_desc.is_empty() {
            format!("{} CH{}", dev_desc, ch_id)
        } else {
            format!("CH{}", ch_id)
        };

        // CSLib sensor grouping key (`refreshChannelInformation`):
        // `SlaverType&SlaverAddr&SubDeviceID&SensorID`.
        let sensor_key = format!("{}&{}&{}&{}", slaver_type, slaver_addr, sub_device_id, sensor_id);

        channels.push(ChannelInfo {
            id: ch_id,
            description: display_desc,
            unit,
            unit_index,
            resolution: final_resolution,
            device_desc: dev_desc,
            sensor_desc,
            mb_output_value_type: mb_type,
            device_id,
            sub_device_id,
            sensor_id,
            channel_id,
            slaver_type,
            slaver_addr,
            ch_optional_config,
            sensor_key,
        });
    }

    channels
}

/// Parse 7-byte DS310 Online Value Structs.
/// Specification §5.5:
/// - bytes 0..4: value depending on `mb_output_value_type` (4 -> i32, 6 -> u32, else -> f32)
/// - byte 4: resolution (u8)
/// - byte 5: unit index (u8)
/// - byte 6: status (0x04 invalid, 0x08 overrange)
///
/// The 4 value bytes are *not* always a float: consumption/counter channels
/// (unit indices 24,25,26,27,28,47) and MODBUS integer output types (4/6) are
/// stored as integers. Mirrors CSLib `CSCOMM_MEASUREMENT_VALUE.parseByteArray`.
/// `channels[i]` describes the i-th requested channel (ordered by id).
pub fn parse_measurement_values(payload: &[u8], channels: &[ChannelInfo]) -> Vec<MeasurementValue> {
    const VALUE_SIZE: usize = 7;
    let mut values = Vec::new();

    let n_vals = payload.len() / VALUE_SIZE;
    for i in 0..n_vals {
        let off = i * VALUE_SIZE;
        if off + VALUE_SIZE > payload.len() {
            break;
        }
        let v = &payload[off..off + VALUE_SIZE];

        let raw_val_bytes = [v[0], v[1], v[2], v[3]];
        let resolution = v[4];
        let unit_index = v[5];
        let status_byte = v[6];

        let ch = channels.get(i);
        let mb_type = ch.map(|c| c.mb_output_value_type).unwrap_or(0);

        let numeric = if is_consumption_unit(unit_index) {
            u32::from_le_bytes(raw_val_bytes) as f64
        } else {
            match mb_type {
                4 => i32::from_le_bytes(raw_val_bytes) as f64,
                6 => u32::from_le_bytes(raw_val_bytes) as f64,
                _ => f32::from_le_bytes(raw_val_bytes) as f64,
            }
        };

        let is_invalid = (status_byte & 0x04) != 0;
        let is_overrange = (status_byte & 0x08) != 0;

        let status_str = if is_invalid {
            "invalid".to_string()
        } else if is_overrange {
            "overrange".to_string()
        } else {
            "normal".to_string()
        };

        let ch_id = ch.map(|c| c.id).unwrap_or((i + 1) as u8);
        let unit = ch
            .map(|c| c.unit.clone())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| lookup_unit(unit_index, ""));

        let final_resolution = if resolution > 0 {
            resolution
        } else {
            ch.map(|c| c.resolution)
                .unwrap_or_else(|| default_unit_resolution(unit_index, &unit))
        };

        values.push(MeasurementValue {
            id: ch_id,
            value: if is_invalid { None } else { Some(numeric) },
            unit,
            unit_index,
            resolution: final_resolution,
            status: status_str,
            device: None,
            device_id: None,
            serial_number: None,
            port: None,
        });
    }

    values
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_metadata_preserves_serial_and_firmware_and_rejects_bad_frames() {
        let frame = super::super::protocol::pack_packet(
            1, &[0x3e, 1, 0x65, 0x10, 205, 0x4e, 0x61, 0xbc, 0],
        );
        let device = parse_device_info(&frame).unwrap();
        let info = device.system_info();
        assert_eq!(info.device_id, Some(DEVICE_TYPE_S331));
        assert_eq!(info.serial_number.as_deref(), Some("12345678"));
        assert_eq!(info.firmware_version.as_deref(), Some("2.05"));
        assert_eq!(info.device_name.as_deref(), Some("SUTO S331"));
        assert!(device.uses_transformed_channel_settings());
        assert!(parse_device_info(&frame[..11]).is_none());
        for invalid_length in [0, 4, 12, 14] {
            let mut invalid = frame.clone();
            invalid[1] = invalid_length;
            assert!(parse_device_info(&invalid).is_none());
        }
        let mut corrupt = frame;
        corrupt[4] ^= 1;
        assert!(parse_device_info(&corrupt).is_none());
    }

    #[test]
    fn metadata_queries_are_sensor_only_with_display_default() {
        for id in [DEVICE_TYPE_S330, DEVICE_TYPE_S331, DEVICE_TYPE_S600, DEVICE_TYPE_S120, 0x1069, 0x106f, 0, 0xabcd] {
            let device = DeviceInfo { identification: id, ..Default::default() };
            assert!(!device.uses_sensor_metadata_queries(None), "id={id:x}");
        }
        for id in [DEVICE_TYPE_S401, DEVICE_TYPE_S421, DEVICE_TYPE_S403, DEVICE_TYPE_S423,
            DEVICE_TYPE_S461, DEVICE_TYPE_S463, DEVICE_TYPE_S453, 0x1218, 450, 451, 453] {
            let device = DeviceInfo { identification: id, ..Default::default() };
            assert!(device.uses_sensor_metadata_queries(None), "id={id:x}");
        }
        assert!(DeviceInfo::default().uses_sensor_metadata_queries(Some("S 421 - 35188554")));
        assert!(!DeviceInfo { identification: DEVICE_TYPE_S331, ..Default::default() }
            .uses_sensor_metadata_queries(Some("S401")));
        assert!(!DeviceInfo { identification: DEVICE_TYPE_S120, ..Default::default() }
            .uses_sensor_metadata_queries(Some("S401")));
    }

    #[test]
    fn test_is_standalone_flow_meter_classification() {
        // Standalone flow meters (by ID or USB product name hint)
        assert!(is_standalone_flow_meter(DEVICE_TYPE_S403, None));
        assert!(is_standalone_flow_meter(DEVICE_TYPE_S423, None));
        assert!(is_standalone_flow_meter(DEVICE_TYPE_S461, None));
        assert!(is_standalone_flow_meter(DEVICE_TYPE_S463, None));
        assert!(is_standalone_flow_meter(DEVICE_TYPE_S421, None));
        assert!(is_standalone_flow_meter(DEVICE_TYPE_S453, None));
        assert!(is_standalone_flow_meter(421, None));
        assert!(is_standalone_flow_meter(0x1218, None)); // S418-DN32
        assert!(is_standalone_flow_meter(0x0000, Some("S403TCP")));
        assert!(is_standalone_flow_meter(0x0000, Some("S463 SA")));
        assert!(is_standalone_flow_meter(0x0000, Some("S421")));
        assert!(is_standalone_flow_meter(0x0000, Some("S 421 - 35188554")));

        // Hubs & Color Displays must NOT be treated as standalone flow meters
        assert!(!is_standalone_flow_meter(DEVICE_TYPE_S331, None));
        assert!(!is_standalone_flow_meter(DEVICE_TYPE_S600, None));
        assert!(!is_standalone_flow_meter(0x121E, None)); // S605I
        assert!(!is_standalone_flow_meter(0x1220, None)); // S606I
        assert!(!is_standalone_flow_meter(DEVICE_TYPE_S505_DP500, None));
        assert!(!is_standalone_flow_meter(0x0000, Some("Color Display")));
    }
}
