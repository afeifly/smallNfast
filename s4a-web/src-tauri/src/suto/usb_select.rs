//! Shared USB interface & endpoint selection helpers for SUTO direct USB drivers
//! (macOS `rusb` and Windows Thesycon USBIO / `cscdc.sys`).
//!
//! Kept platform-independent so both macOS and Windows descriptor parsing and
//! endpoint ranking are exercised by `cargo test` on every host OS.

pub const USB_CLASS_VENDOR_SPECIFIC: u8 = 0xFF;
pub const USB_CLASS_MASS_STORAGE: u8 = 0x08;
pub const USB_CLASS_CDC_DATA: u8 = 0x0A;

pub const SUTO_DEFAULT_BULK_IN: u8 = 0x81;
pub const SUTO_ALT_BULK_OUT: u8 = 0x01;
pub const SUTO_LEGACY_BULK_OUT: u8 = 0x03;

/// Thesycon USBIO `USBIO_PIPE_TYPE::PipeTypeBulk`
pub const USBIO_PIPE_TYPE_BULK: u32 = 2;

/// A USB interface setting that exposes both a Bulk IN and a Bulk OUT endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UsbBulkCandidate {
    pub interface_number: u8,
    pub alternate_setting: u8,
    pub interface_class: u8,
    pub ep_in: u8,
    pub ep_out: u8,
}

/// Rank a bulk interface candidate (lower tuple = higher preference).
///
/// Composite SUTO devices (e.g. Color Display / S331 VID 0x16C0 PID 0x0646) expose:
///   - Interface 0: Vendor-Specific (class 0xFF), Bulk IN=0x81, Bulk OUT=0x01  <-- CS-Bus protocol
///   - Interface 1: CDC ACM Control (class 0x02), Interrupt IN=0x83
///   - Interface 2: CDC ACM Data    (class 0x0A), Bulk IN=0x82, Bulk OUT=0x02
///
/// Older SUTO devices may expose Bulk IN=0x81, Bulk OUT=0x03 on Interface 0 or 1.
/// Always prefer Vendor-Specific (0xFF) over CDC Data (0x0A) or Mass Storage (0x08),
/// and never let a later non-vendor interface overwrite a valid Vendor-Specific match.
fn candidate_rank(c: &UsbBulkCandidate) -> (u8, u8, u8, u8) {
    let class_rank = match c.interface_class {
        USB_CLASS_VENDOR_SPECIFIC => 0,
        USB_CLASS_MASS_STORAGE | USB_CLASS_CDC_DATA => 2,
        _ => 1,
    };

    let ep_rank = match (c.ep_in, c.ep_out) {
        (SUTO_DEFAULT_BULK_IN, SUTO_LEGACY_BULK_OUT)
        | (SUTO_DEFAULT_BULK_IN, SUTO_ALT_BULK_OUT) => 0,
        (SUTO_DEFAULT_BULK_IN, _) => 1,
        _ => 2,
    };

    (class_rank, ep_rank, c.interface_number, c.alternate_setting)
}

/// Pick the best Bulk IN/OUT interface candidate for SUTO CS-Bus communication.
pub fn select_suto_bulk_interface(candidates: &[UsbBulkCandidate]) -> Option<UsbBulkCandidate> {
    candidates.iter().copied().min_by_key(candidate_rank)
}

/// Pick the preferred Bulk IN endpoint from an interface's Bulk IN endpoint list.
pub fn pick_preferred_bulk_in(eps: &[u8]) -> Option<u8> {
    if eps.contains(&SUTO_DEFAULT_BULK_IN) {
        return Some(SUTO_DEFAULT_BULK_IN);
    }
    eps.iter().copied().min()
}

/// Pick the preferred Bulk OUT endpoint from an interface's Bulk OUT endpoint list.
pub fn pick_preferred_bulk_out(eps: &[u8]) -> Option<u8> {
    if eps.contains(&SUTO_LEGACY_BULK_OUT) {
        return Some(SUTO_LEGACY_BULK_OUT);
    }
    if eps.contains(&SUTO_ALT_BULK_OUT) {
        return Some(SUTO_ALT_BULK_OUT);
    }
    eps.iter().copied().min()
}

// ---- Windows Thesycon USBIO (`cscdc.sys`) binary layout helpers ----

pub const USBIO_MAX_INTERFACES: usize = 32;
pub const USBIO_MAX_PIPES: usize = 32;
pub const USBIO_CONFIG_INFO_SIZE: usize = 776;
pub const USBIO_SET_CONFIG_SIZE: usize = 260;

/// Build a 260-byte `USBIO_SET_CONFIGURATION` payload for `IOCTL_USBIO_SET_CONFIGURATION`.
///
/// Layout:
/// - `[0..2]`: `ConfigurationIndex` (u16 LE) = 0
/// - `[2..4]`: `NbOfInterfaces` (u16 LE)
/// - `[4..260]`: `InterfaceList[32]` of 8-byte `USBIO_INTERFACE_SETTING`:
///   - `InterfaceIndex` (u16 LE) = 0..NbOfInterfaces
///   - `AlternateSettingIndex` (u16 LE) = 0
///   - `MaximumTransferSize` (u32 LE) = 0x00010000 (65536)
pub fn build_usbio_set_configuration(num_interfaces: u16) -> [u8; USBIO_SET_CONFIG_SIZE] {
    let count = num_interfaces.clamp(1, USBIO_MAX_INTERFACES as u16);
    let mut b = [0u8; USBIO_SET_CONFIG_SIZE];
    // ConfigurationIndex = 0 (bytes 0..2 already zero)
    let count_bytes = count.to_le_bytes();
    b[2] = count_bytes[0];
    b[3] = count_bytes[1];

    let max_transfer = 0x0001_0000u32.to_le_bytes();
    for i in 0..count as usize {
        let off = 4 + i * 8;
        let idx_bytes = (i as u16).to_le_bytes();
        b[off] = idx_bytes[0];
        b[off + 1] = idx_bytes[1];
        // AlternateSettingIndex = 0 (off + 2..off + 4 already zero)
        b[off + 4..off + 8].copy_from_slice(&max_transfer);
    }
    b
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UsbioInterfaceInfo {
    pub interface_number: u8,
    pub alternate_setting: u8,
    pub class: u8,
    pub sub_class: u8,
    pub protocol: u8,
    pub number_of_pipes: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UsbioPipeInfo {
    pub pipe_type: u32,
    pub maximum_transfer_size: u32,
    pub maximum_packet_size: u16,
    pub endpoint_address: u8,
    pub interval: u8,
    pub interface_number: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbioConfigInfo {
    pub interfaces: Vec<UsbioInterfaceInfo>,
    pub pipes: Vec<UsbioPipeInfo>,
}

/// Parse the 776-byte `USBIO_CONFIGURATION_INFO` buffer returned by
/// `IOCTL_USBIO_GET_CONFIG_INFO` (`0x80942050`).
pub fn parse_usbio_config_info(buf: &[u8]) -> Option<UsbioConfigInfo> {
    if buf.len() < USBIO_CONFIG_INFO_SIZE {
        return None;
    }

    let nb_ifaces = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
    let nb_pipes = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;

    let iface_count = nb_ifaces.min(USBIO_MAX_INTERFACES);
    let pipe_count = nb_pipes.min(USBIO_MAX_PIPES);

    let mut interfaces = Vec::with_capacity(iface_count);
    for i in 0..iface_count {
        let off = 8 + i * 8;
        interfaces.push(UsbioInterfaceInfo {
            interface_number: buf[off],
            alternate_setting: buf[off + 1],
            class: buf[off + 2],
            sub_class: buf[off + 3],
            protocol: buf[off + 4],
            number_of_pipes: buf[off + 5],
        });
    }

    let mut pipes = Vec::with_capacity(pipe_count);
    for i in 0..pipe_count {
        let off = 264 + i * 16;
        pipes.push(UsbioPipeInfo {
            pipe_type: u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]),
            maximum_transfer_size: u32::from_le_bytes([
                buf[off + 4],
                buf[off + 5],
                buf[off + 6],
                buf[off + 7],
            ]),
            maximum_packet_size: u16::from_le_bytes([buf[off + 8], buf[off + 9]]),
            endpoint_address: buf[off + 10],
            interval: buf[off + 11],
            interface_number: buf[off + 12],
        });
    }

    Some(UsbioConfigInfo { interfaces, pipes })
}

/// Select the best `(ep_in, ep_out)` Bulk endpoint pair from a parsed
/// `USBIO_CONFIGURATION_INFO` response.
pub fn select_usbio_bulk_endpoints(info: &UsbioConfigInfo) -> Option<(u8, u8)> {
    let mut candidates = Vec::new();

    for iface in &info.interfaces {
        let mut bulk_ins = Vec::new();
        let mut bulk_outs = Vec::new();
        for pipe in &info.pipes {
            if pipe.interface_number == iface.interface_number
                && pipe.pipe_type == USBIO_PIPE_TYPE_BULK
            {
                if (pipe.endpoint_address & 0x80) != 0 {
                    bulk_ins.push(pipe.endpoint_address);
                } else if pipe.endpoint_address != 0 {
                    bulk_outs.push(pipe.endpoint_address);
                }
            }
        }
        if let (Some(ep_in), Some(ep_out)) = (
            pick_preferred_bulk_in(&bulk_ins),
            pick_preferred_bulk_out(&bulk_outs),
        ) {
            candidates.push(UsbBulkCandidate {
                interface_number: iface.interface_number,
                alternate_setting: iface.alternate_setting,
                interface_class: iface.class,
                ep_in,
                ep_out,
            });
        }
    }

    if let Some(best) = select_suto_bulk_interface(&candidates) {
        return Some((best.ep_in, best.ep_out));
    }

    // Fallback: pair bulk IN and bulk OUT pipes across all interfaces if they
    // were split across interface records.
    let mut all_ins = Vec::new();
    let mut all_outs = Vec::new();
    for pipe in &info.pipes {
        if pipe.pipe_type == USBIO_PIPE_TYPE_BULK {
            if (pipe.endpoint_address & 0x80) != 0 {
                all_ins.push(pipe.endpoint_address);
            } else if pipe.endpoint_address != 0 {
                all_outs.push(pipe.endpoint_address);
            }
        }
    }
    match (
        pick_preferred_bulk_in(&all_ins),
        pick_preferred_bulk_out(&all_outs),
    ) {
        (Some(ep_in), Some(ep_out)) => Some((ep_in, ep_out)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_select_s331_color_display_prefers_vendor_iface0_over_cdc_iface2() {
        // Real descriptor layout from VID:0x16C0 PID:0x0646 (CS-iTEC Color Display / S331):
        //   Iface 0: class=0xFF, IN=0x81, OUT=0x01
        //   Iface 2: class=0x0A, IN=0x82, OUT=0x02
        let candidates = vec![
            UsbBulkCandidate {
                interface_number: 0,
                alternate_setting: 0,
                interface_class: 0xFF,
                ep_in: 0x81,
                ep_out: 0x01,
            },
            UsbBulkCandidate {
                interface_number: 2,
                alternate_setting: 0,
                interface_class: 0x0A,
                ep_in: 0x82,
                ep_out: 0x02,
            },
        ];

        let chosen = select_suto_bulk_interface(&candidates).expect("should pick a candidate");
        assert_eq!(chosen.interface_number, 0);
        assert_eq!(chosen.ep_in, 0x81);
        assert_eq!(chosen.ep_out, 0x01);
    }

    #[test]
    fn test_select_vendor_iface_even_if_cdc_or_msc_appears_first() {
        let candidates = vec![
            UsbBulkCandidate {
                interface_number: 0,
                alternate_setting: 0,
                interface_class: 0x08, // Mass Storage
                ep_in: 0x81,
                ep_out: 0x01,
            },
            UsbBulkCandidate {
                interface_number: 1,
                alternate_setting: 0,
                interface_class: 0xFF, // Vendor-Specific
                ep_in: 0x82,
                ep_out: 0x02,
            },
        ];

        let chosen = select_suto_bulk_interface(&candidates).expect("should pick vendor iface");
        assert_eq!(chosen.interface_number, 1);
        assert_eq!(chosen.ep_in, 0x82);
        assert_eq!(chosen.ep_out, 0x02);
    }

    #[test]
    fn test_select_legacy_suto_0x81_0x03() {
        let candidates = vec![UsbBulkCandidate {
            interface_number: 1,
            alternate_setting: 0,
            interface_class: 0x0A,
            ep_in: 0x81,
            ep_out: 0x03,
        }];

        let chosen = select_suto_bulk_interface(&candidates).expect("should pick legacy iface");
        assert_eq!(chosen.interface_number, 1);
        assert_eq!(chosen.ep_in, 0x81);
        assert_eq!(chosen.ep_out, 0x03);
    }

    #[test]
    fn test_build_usbio_set_configuration_matches_legacy_2_interface_blob() {
        let blob = build_usbio_set_configuration(2);
        assert_eq!(blob.len(), 260);
        assert_eq!(blob[0..4], [0x00, 0x00, 0x02, 0x00]);
        assert_eq!(blob[4..12], [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]);
        assert_eq!(blob[12..20], [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]);
        assert_eq!(blob[20], 0x00);
        assert_eq!(blob[259], 0x00);

        let blob3 = build_usbio_set_configuration(3);
        assert_eq!(blob3[0..4], [0x00, 0x00, 0x03, 0x00]);
        assert_eq!(blob3[20..28], [0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]);
    }

    #[test]
    fn test_parse_and_select_usbio_config_info_for_s331() {
        let mut buf = [0u8; USBIO_CONFIG_INFO_SIZE];
        // NbOfInterfaces = 3, NbOfPipes = 5
        buf[0..4].copy_from_slice(&3u32.to_le_bytes());
        buf[4..8].copy_from_slice(&5u32.to_le_bytes());

        // Interface 0: class 0xFF, 2 pipes
        buf[8..14].copy_from_slice(&[0, 0, 0xFF, 0x00, 0x00, 2]);
        // Interface 1: class 0x02 (CDC Control), 1 pipe
        buf[16..22].copy_from_slice(&[1, 0, 0x02, 0x02, 0x01, 1]);
        // Interface 2: class 0x0A (CDC Data), 2 pipes
        buf[24..30].copy_from_slice(&[2, 0, 0x0A, 0x00, 0x00, 2]);

        let write_pipe = |buf: &mut [u8], idx: usize, ptype: u32, ep: u8, iface: u8| {
            let off = 264 + idx * 16;
            buf[off..off + 4].copy_from_slice(&ptype.to_le_bytes());
            buf[off + 4..off + 8].copy_from_slice(&65536u32.to_le_bytes());
            buf[off + 8..off + 10].copy_from_slice(&512u16.to_le_bytes());
            buf[off + 10] = ep;
            buf[off + 11] = 0;
            buf[off + 12] = iface;
        };

        write_pipe(&mut buf, 0, USBIO_PIPE_TYPE_BULK, 0x81, 0);
        write_pipe(&mut buf, 1, USBIO_PIPE_TYPE_BULK, 0x01, 0);
        write_pipe(&mut buf, 2, 3, 0x83, 1); // Interrupt
        write_pipe(&mut buf, 3, USBIO_PIPE_TYPE_BULK, 0x82, 2);
        write_pipe(&mut buf, 4, USBIO_PIPE_TYPE_BULK, 0x02, 2);

        let parsed = parse_usbio_config_info(&buf).expect("should parse");
        assert_eq!(parsed.interfaces.len(), 3);
        assert_eq!(parsed.pipes.len(), 5);

        let (ep_in, ep_out) =
            select_usbio_bulk_endpoints(&parsed).expect("should select bulk endpoints");
        assert_eq!(ep_in, 0x81);
        assert_eq!(ep_out, 0x01);
    }
}
