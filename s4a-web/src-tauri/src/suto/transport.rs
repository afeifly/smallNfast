//! SUTO Transport Abstraction
//!
//! Defines the common transport interface. Transports (USB, Ethernet, RS485, BLE)
//! implement this trait so the protocol engine remains decoupled from the medium.

use super::logger::{log_event, log_command_event, CommandLog, CommandStatus, CommandSendState};
use super::protocol::calculate_checksum;
use std::time::{Duration, Instant};

/// Inter-chunk quiet window used ONLY after at least 1 response byte has arrived
/// and no complete frame boundary was detected yet.
const INTER_CHUNK_IDLE_MS: u64 = 450;
const MAX_POLL_SUCCESS_LOGS: u8 = 10;

#[derive(Debug, Default)]
pub struct PollCommandLogs {
    successes: u8,
}

impl PollCommandLogs {
    pub fn reset(&mut self) {
        self.successes = 0;
    }
}

pub struct BleCommandPacing {
    gap: Duration,
    last_finished: Option<Instant>,
    successes: u8,
}

impl Default for BleCommandPacing {
    fn default() -> Self {
        Self {
            gap: Duration::from_millis(50),
            last_finished: None,
            successes: 0,
        }
    }
}

enum CommandOutcome {
    ValidResponse,
    NoResponseTimeout,
    Other,
}

impl BleCommandPacing {
    fn remaining_delay(&self, now: Instant) -> Duration {
        self.last_finished
            .map(|last| self.gap.saturating_sub(now.duration_since(last)))
            .unwrap_or_default()
    }

    fn closely_spaced(&self, now: Instant) -> bool {
        self.last_finished
            .is_some_and(|last| now.duration_since(last) <= self.gap + Duration::from_millis(10))
    }

    fn finish(&mut self, now: Instant, closely_spaced: bool, outcome: CommandOutcome) {
        self.last_finished = Some(now);
        let next_gap = match outcome {
            CommandOutcome::ValidResponse if closely_spaced => {
                self.successes += 1;
                if self.successes < 10 {
                    return;
                }
                self.successes = 0;
                self.gap
                    .saturating_sub(Duration::from_millis(10))
                    .max(Duration::from_millis(50))
            }
            CommandOutcome::ValidResponse => return,
            CommandOutcome::NoResponseTimeout if closely_spaced => {
                self.successes = 0;
                (self.gap + Duration::from_millis(50)).min(Duration::from_millis(300))
            }
            _ => {
                self.successes = 0;
                return;
            }
        };
        if next_gap != self.gap {
            let reason = match outcome {
                CommandOutcome::NoResponseTimeout => "response timeout after a closely spaced command",
                _ => "10 valid closely spaced responses",
            };
            log_event(
                "INFO",
                "BLE_PACE",
                &format!(
                    "Adaptive BLE command gap: {}ms -> {}ms ({}; commands are not retried)",
                    self.gap.as_millis(),
                    next_gap.as_millis(),
                    reason
                ),
                None,
            );
            self.gap = next_gap;
        }
    }
}

/// Returns true if an error message indicates a hard transport/write failure
/// (e.g., USB bulk write timeout, disconnected handle, closed socket) where
/// continuing a multi-command scan will only stall or wedge the device further.
pub fn is_transport_write_error(err: &str) -> bool {
    let lower = err.to_lowercase();
    lower.contains("write timeout")
        || lower.contains("write pipe timeout")
        || lower.contains("ble write confirmation timeout")
        || lower.contains("bulk write error")
        || lower.contains("bulk read error")
        || lower.contains("writefile error")
        || lower.contains("readfile error")
        || lower.contains("device not open")
        || lower.contains("handle not open")
        || lower.contains("connection closed")
        || lower.contains("connection reset")
        || lower.contains("connection aborted")
        || lower.contains("broken pipe")
        || lower.contains("invalid argument")
        || lower.contains("os error 22")
        || lower.contains("not connected")
        || lower.contains("network is unreachable")
        || lower.contains("host is down")
        || lower.contains("host is unreachable")
        || lower.contains("tcp write error")
        || lower.contains("tcp flush error")
        || lower.contains("tcp read error")
        || lower.contains("tcp stream not open")
        || lower.contains("ble transport closed")
        || lower.contains("ble transport is not open")
        || lower.contains("ble write failed")
        || lower.contains("usb write failed")
        || lower.contains("usb read failed")
        || lower.contains("no such device")
        || lower.contains("nodevice")
        || lower.contains("disconnected")
}

pub trait SutoTransport: Send + Sync {
    /// Check if transport handle is currently open and valid
    fn is_open(&self) -> bool;

    fn ble_command_pacing(&mut self) -> Option<&mut BleCommandPacing> {
        None
    }

    /// Optional human-readable device hint from the transport (e.g. USB product string
    /// like "S403TCP" or "S463 SA") used as a fallback when discovery ID is 0x0000.
    fn device_hint(&self) -> Option<String> {
        None
    }

    /// Write raw bytes to the device
    fn write(&mut self, data: &[u8], timeout_ms: u32) -> Result<usize, String>;

    /// Read raw bytes from the device
    fn read(&mut self, max_len: usize, timeout_ms: u32) -> Result<Vec<u8>, String>;

    /// Close the transport handles
    fn close(&mut self) -> Result<(), String>;

    /// Attempt to re-establish the underlying transport after a disconnect or hard error.
    /// When `log_errors` is false, repeated reconnect failures are suppressed to avoid log spam.
    fn reconnect(&mut self, _log_errors: bool) -> Result<(), String> {
        Err("Reconnect not supported for this transport".into())
    }

    /// Whether this transport supports closing a stale handle and reconnecting automatically.
    fn supports_reconnect(&self) -> bool {
        false
    }

    /// Clone an independent handle sharing the same underlying connection if supported (e.g. TCP).
    fn try_clone_transport(&self) -> Option<Box<dyn SutoTransport>> {
        None
    }

    /// Best-effort drain of any stale/late bytes left in the transport RX buffer
    /// after a timeout so the next request/response pair stays synchronized.
    fn drain_rx(&mut self) {
        for _ in 0..4 {
            match self.read(8192, 20) {
                Ok(chunk) if !chunk.is_empty() => {
                    log_event(
                        "DEBUG",
                        "COMM_RX",
                        &format!("Drained {} stale byte(s) from RX buffer", chunk.len()),
                        Some(&chunk),
                    );
                }
                _ => break,
            }
        }
    }

    /// Write a command frame and accumulate reply bytes until complete or timed out.
    ///
    /// Respects the full `timeout_ms` while awaiting the first byte (never cutting off
    /// early via a fixed iteration counter), applies an inter-chunk idle cutoff only
    /// after bytes have started arriving, and fails fast on hard read/write errors.
    fn write_and_read(&mut self, packet: &[u8], timeout_ms: u32) -> Result<Vec<u8>, String> {
        if !self.is_open() && self.supports_reconnect() {
            let _ = self.reconnect(true);
        }
        self.write_and_read_with_logging(packet, timeout_ms, true, None)
    }

    /// Variant of `write_and_read` that allows callers (such as background polling
    /// after repeated failures or successes) to suppress per-attempt COMM/COMMAND logs.
    fn write_and_read_with_logging(
        &mut self,
        packet: &[u8],
        timeout_ms: u32,
        log_errors: bool,
        poll_logs: Option<&mut PollCommandLogs>,
    ) -> Result<Vec<u8>, String> {
        let log_success = poll_logs.as_ref().is_none_or(|logs| logs.successes < MAX_POLL_SUCCESS_LOGS);
        let log_comm = log_errors && log_success;
        let closely_spaced = if let Some(pacing) = self.ble_command_pacing() {
            let remaining = pacing.remaining_delay(Instant::now());
            if !remaining.is_zero() {
                std::thread::sleep(remaining);
            }
            pacing.closely_spaced(Instant::now())
        } else {
            false
        };
        let mut command = CommandLog::new(packet);
        if log_comm {
            log_command_event(&command);
        }
        let mut outcome = CommandOutcome::Other;
        let result = exchange(self, packet, timeout_ms, &mut outcome, &mut command, log_comm);
        let response_error = match &result {
            Ok(response) => validate_command_response(response).err(),
            Err(error) => Some(error.clone()),
        };
        command.error = command.error.or(response_error);
        command.status = if command.error.is_some() { CommandStatus::Failed } else { CommandStatus::Success };
        if let Some(logs) = poll_logs {
            if command.status == CommandStatus::Success {
                logs.successes = (logs.successes + 1).min(MAX_POLL_SUCCESS_LOGS);
            } else {
                logs.reset();
            }
        }
        if command.status == CommandStatus::Success {
            outcome = CommandOutcome::ValidResponse;
            command.tx.clear();
        } else if let Ok(response) = &result {
            command.rx = response.clone();
        }
        if let Some(pacing) = self.ble_command_pacing() {
            pacing.finish(Instant::now(), closely_spaced, outcome);
        }
        let log_result = if command.status == CommandStatus::Failed { log_errors } else { log_success };
        if log_result {
            log_command_event(&command);
        }
        result
    }
}

fn exchange<T: SutoTransport + ?Sized>(
    transport: &mut T,
    packet: &[u8],
    timeout_ms: u32,
    outcome: &mut CommandOutcome,
    command: &mut CommandLog,
    log_comm: bool,
) -> Result<Vec<u8>, String> {
    if log_comm {
        log_event(
            "INFO",
            "COMM_TX",
            &format!(">> Sending packet ({} bytes)", packet.len()),
            Some(packet),
        );
    }

    let write_timeout = timeout_ms.min(2500).max(1500);
    if transport.is_open() {
        command.send_state = CommandSendState::Unconfirmed;
    }
    let written = transport.write(packet, write_timeout)?;
    if written == packet.len() {
        command.send_state = CommandSendState::Sent;
    } else {
        command.error = Some(format!("Incomplete write: {} of {} bytes confirmed", written, packet.len()));
    }

    let start = Instant::now();
    let timeout = Duration::from_millis(timeout_ms as u64);
    let inter_chunk_idle = Duration::from_millis(INTER_CHUNK_IDLE_MS);
    let acc = &mut command.rx;
    let mut last_rx: Option<Instant> = None;

    while start.elapsed() < timeout {
        let remaining_ms = timeout
            .saturating_sub(start.elapsed())
            .as_millis()
            .max(1)
            .min(100) as u32;

        match transport.read(8192, remaining_ms) {
            Ok(chunk) if !chunk.is_empty() => {
                if log_comm {
                    log_event(
                        "DEBUG",
                        "COMM_RX",
                        &format!(
                            "Chunk received: {} bytes (total acc: {})",
                            chunk.len(),
                            acc.len() + chunk.len()
                        ),
                        Some(&chunk),
                    );
                }
                acc.extend_from_slice(&chunk);
                last_rx = Some(Instant::now());
                if is_response_complete(&acc) {
                    break;
                }
            }
            Ok(_) => {
                // Empty read slice (normal poll timeout).
                // Only cut off early if we already received partial data and the stream went quiet.
                if let Some(ts) = last_rx {
                    if ts.elapsed() >= inter_chunk_idle {
                        break;
                    }
                }
            }
            Err(e) => {
                command.error = Some(e.clone());
                if acc.is_empty() {
                    if log_comm {
                        log_event("WARN", "COMM_RX", &format!("Transport read error: {}", e), None);
                    }
                    return Err(e);
                }
                break;
            }
        }
    }

    let elapsed = start.elapsed().as_millis();
    if acc.is_empty() {
        *outcome = CommandOutcome::NoResponseTimeout;
        let msg = format!(
            "Communication timeout: no response from device within {}ms",
            timeout_ms
        );
        if log_comm {
            log_event("WARN", "COMM_RX", &msg, None);
        }
        Err(msg)
    } else {
        if !is_response_complete(acc) && start.elapsed() >= timeout {
            command.error = Some(format!("Response timeout after {}ms (partial response)", timeout_ms));
        }
        if log_comm {
            log_event(
                "INFO",
                "COMM_RX",
                &format!(
                    "<< Complete response received ({} bytes in {}ms)",
                    acc.len(),
                    elapsed
                ),
                Some(&acc),
            );
        }
        Ok(std::mem::take(acc))
    }
}

fn validate_command_response(raw: &[u8]) -> Result<(), String> {
    if !is_response_complete(raw) {
        return Err("Incomplete response".into());
    }
    let mut offset = 0;
    while offset < raw.len() {
        let Some(header) = raw.get(offset..offset + 2) else {
            return Err("Incomplete response header".into());
        };
        let length = header[1] as usize;
        if length < if offset == 0 { 5 } else { 4 } {
            return Err("Invalid response frame length".into());
        }
        let Some(frame) = raw.get(offset..offset + length) else {
            return Err("Truncated response frame".into());
        };
        if calculate_checksum(frame, length - 2) != frame[length - 2] {
            return Err(format!("Checksum mismatch in response frame at byte {}", offset));
        }
        if offset == 0 && frame[2] != 0x3e {
            return Err(format!("Device returned error status: 0x{:02X}", frame[2]));
        }
        offset += length;
    }
    Ok(())
}

/// Helper to determine if a single-frame or multi-frame CS-Bus / DS310 response is fully received.
fn is_response_complete(acc: &[u8]) -> bool {
    if acc.len() < 4 {
        return false;
    }
    let mut offset = 0;
    while offset < acc.len() {
        if offset + 2 > acc.len() {
            return false;
        }
        let frame_len = acc[offset + 1] as usize;
        if frame_len < 4 {
            return false;
        }
        let next_offset = offset + frame_len;
        if acc.len() < next_offset {
            return false;
        }
        // In the SUTO DS310 protocol, full intermediate frames are always 192 bytes (0xC0).
        // Any single-frame reply (including >192B replies like GET_IMG_FILE_INFO) or final
        // multi-frame chunk has frame_len != 192.
        if frame_len != 192 {
            return true;
        }
        offset = next_offset;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::super::protocol::{pack_frames, pack_packet};
    use super::*;

    #[derive(Default)]
    struct MockSlowTransport {
        empty_reads_before_reply: usize,
        read_calls: usize,
        reply: Vec<u8>,
        hard_read_err: Option<String>,
        write_err: Option<String>,
        pacing: Option<BleCommandPacing>,
        writes: Vec<(Instant, u32)>,
        after_reply_err: Option<String>,
        closed: bool,
    }

    impl SutoTransport for MockSlowTransport {
        fn is_open(&self) -> bool {
            !self.closed
        }
        fn ble_command_pacing(&mut self) -> Option<&mut BleCommandPacing> {
            self.pacing.as_mut()
        }
        fn write(&mut self, data: &[u8], timeout_ms: u32) -> Result<usize, String> {
            self.writes.push((Instant::now(), timeout_ms));
            if let Some(ref e) = self.write_err {
                return Err(e.clone());
            }
            Ok(data.len())
        }
        fn read(&mut self, _max_len: usize, _timeout_ms: u32) -> Result<Vec<u8>, String> {
            self.read_calls += 1;
            if let Some(ref e) = self.hard_read_err {
                return Err(e.clone());
            }
            if self.reply.is_empty() {
                if let Some(ref e) = self.after_reply_err {
                    return Err(e.clone());
                }
            }
            if self.read_calls <= self.empty_reads_before_reply {
                std::thread::sleep(Duration::from_millis(5));
                return Ok(Vec::new());
            }
            Ok(std::mem::take(&mut self.reply))
        }
        fn close(&mut self) -> Result<(), String> {
            Ok(())
        }
    }

    #[test]
    fn test_write_and_read_does_not_abort_after_15_empty_reads() {
        // Previously idle_count < 15 aborted after 15 empty reads even before timeout_ms elapsed.
        let mut t = MockSlowTransport {
            empty_reads_before_reply: 20,
            read_calls: 0,
            reply: vec![0x01, 0x06, 0x3E, 0x01, 0xBA, 0x00],
            hard_read_err: None,
            write_err: None,
            ..Default::default()
        };
        let res = t.write_and_read(&[0x00, 0x05, 0x41, 0xBA, 0x00], 2000);
        assert_eq!(res.unwrap(), vec![0x01, 0x06, 0x3E, 0x01, 0xBA, 0x00]);
        assert_eq!(t.read_calls, 21);
    }

    #[test]
    fn test_write_and_read_fails_fast_on_hard_read_error() {
        let mut t = MockSlowTransport {
            empty_reads_before_reply: 0,
            read_calls: 0,
            reply: Vec::new(),
            hard_read_err: Some("Connection closed by peer".into()),
            write_err: None,
            ..Default::default()
        };
        let err = t.write_and_read(&[0x00, 0x05, 0x41, 0xBA, 0x00], 2000).unwrap_err();
        assert!(err.contains("Connection closed"));
        assert_eq!(t.read_calls, 1);
    }

    #[test]
    fn test_is_transport_write_error_classification() {
        assert!(is_transport_write_error("macOS USB bulk write timeout (2500ms)"));
        assert!(is_transport_write_error("Write pipe timeout (2500ms)"));
        assert!(is_transport_write_error("Connection closed by peer"));
        assert!(is_transport_write_error("Invalid argument (os error 22)"));
        assert!(is_transport_write_error("TCP write error: Broken pipe (os error 32)"));
        assert!(is_transport_write_error("TCP read error: Connection reset by peer"));
        assert!(!is_transport_write_error("Communication timeout: no response from device within 2500ms"));
    }

    #[test]
    fn test_ble_pacing_backoff_and_recovery_bounds() {
        let now = Instant::now();
        let mut pacing = BleCommandPacing::default();
        for expected in [100, 150, 200, 250, 300, 300] {
            pacing.finish(now, true, CommandOutcome::NoResponseTimeout);
            assert_eq!(pacing.gap, Duration::from_millis(expected));
        }
        for _ in 0..9 {
            pacing.finish(now, true, CommandOutcome::ValidResponse);
            assert_eq!(pacing.gap, Duration::from_millis(300));
        }
        pacing.finish(now, true, CommandOutcome::ValidResponse);
        assert_eq!(pacing.gap, Duration::from_millis(290));
        for _ in 0..300 {
            pacing.finish(now, true, CommandOutcome::ValidResponse);
        }
        assert_eq!(pacing.gap, Duration::from_millis(50));
    }

    #[test]
    fn test_ble_pacing_only_trains_closely_spaced_transactions() {
        let now = Instant::now();
        let mut pacing = BleCommandPacing {
            gap: Duration::from_millis(150),
            last_finished: Some(now),
            successes: 0,
        };
        assert_eq!(
            pacing.remaining_delay(now + Duration::from_millis(20)),
            Duration::from_millis(130)
        );
        assert!(pacing.closely_spaced(now + Duration::from_millis(150)));
        assert!(!pacing.closely_spaced(now + Duration::from_millis(161)));
        assert_eq!(
            pacing.remaining_delay(now + Duration::from_secs(1)),
            Duration::ZERO
        );
        for _ in 0..10 {
            pacing.finish(now, false, CommandOutcome::ValidResponse);
        }
        assert_eq!(pacing.successes, 0);
        pacing.finish(now, false, CommandOutcome::NoResponseTimeout);
        assert_eq!(pacing.gap, Duration::from_millis(150));
        for _ in 0..9 {
            pacing.finish(now, true, CommandOutcome::ValidResponse);
        }
        pacing.finish(now, true, CommandOutcome::Other);
        pacing.finish(now, true, CommandOutcome::ValidResponse);
        assert_eq!(pacing.gap, Duration::from_millis(150));
        assert_eq!(pacing.successes, 1);
    }

    #[test]
    fn test_ble_command_gap_is_outside_response_timeout_without_retries() {
        let response = pack_packet(1, &[0x3e, 1]);
        let mut transport = MockSlowTransport {
            reply: response.clone(),
            pacing: Some(BleCommandPacing::default()),
            ..Default::default()
        };
        assert_eq!(transport.write_and_read(&[1], 20).unwrap(), response);
        let finished = transport.pacing.as_ref().unwrap().last_finished.unwrap();
        transport.reply = response.clone();
        assert_eq!(transport.write_and_read(&[2], 20).unwrap(), response);
        assert!(transport.writes[1].0.duration_since(finished) >= Duration::from_millis(50));
        assert_eq!(transport.writes[1].1, 1500);
        let error = transport.write_and_read(&[3], 1).unwrap_err();
        assert_eq!(
            error,
            "Communication timeout: no response from device within 1ms"
        );
        assert_eq!(transport.writes.len(), 3);
    }

    #[test]
    fn test_invalid_ble_responses_do_not_train_recovery() {
        let mut bad_checksum = pack_packet(1, &[0x3e, 1]);
        bad_checksum[4] ^= 1;
        let truncated = vec![1, 8, 0x3e, 1];
        for response in [
            bad_checksum,
            pack_packet(1, &[0x3f]),
            truncated,
            vec![1, 4, 0x3e, 0],
        ] {
            let mut transport = MockSlowTransport {
                reply: response.clone(),
                pacing: Some(BleCommandPacing {
                    gap: Duration::from_millis(150),
                    successes: 9,
                    last_finished: None,
                }),
                ..Default::default()
            };
            assert_eq!(transport.write_and_read(&[1], 10).unwrap(), response);
            let pacing = transport.pacing.unwrap();
            assert_eq!(pacing.gap, Duration::from_millis(150));
            assert_eq!(pacing.successes, 0);
        }
    }

    #[test]
    fn test_ble_transport_errors_are_not_response_timeouts() {
        for write_error in [true, false] {
            let mut transport = MockSlowTransport {
                write_err: write_error.then(|| "BLE write confirmation timeout".into()),
                hard_read_err: (!write_error).then(|| "BLE disconnected".into()),
                ..Default::default()
            };
            let mut outcome = CommandOutcome::Other;
            assert!(exchange(&mut transport, &[1], 20, &mut outcome, &mut CommandLog::new(&[1]), true).is_err());
            assert!(matches!(outcome, CommandOutcome::Other));
            assert_eq!(transport.writes.len(), 1);
        }
        let mut transport = MockSlowTransport::default();
        let mut outcome = CommandOutcome::Other;
        assert!(exchange(&mut transport, &[1], 1, &mut outcome, &mut CommandLog::new(&[1]), true).is_err());
        assert!(matches!(outcome, CommandOutcome::NoResponseTimeout));
        assert_eq!(transport.writes.len(), 1);
    }

    #[test]
    fn test_ble_pacing_validates_every_response_frame() {
        let response = pack_frames(1, &[7; 220]);
        assert!(validate_command_response(&response).is_ok());
        let mut corrupt = response.clone();
        corrupt[195] ^= 1;
        assert!(validate_command_response(&corrupt).is_err());
        assert!(validate_command_response(&response[..192]).is_err());
        let mut trailing = response;
        trailing.push(1);
        assert!(validate_command_response(&trailing).is_err());

        // Single-frame responses larger than 192 bytes (e.g. GET_IMG_FILE_INFO 241B)
        let large_single = pack_packet(1, &[0x3E; 237]);
        assert_eq!(large_single.len(), 241);
        assert!(is_response_complete(&large_single));
        assert!(validate_command_response(&large_single).is_ok());
    }

    fn captured_command_events(packet: &[u8]) -> Vec<CommandLog> {
        let logs = super::super::logger::get_logs(0);
        let id = &logs.iter().rev().filter_map(|entry| entry.command.as_ref())
            .find(|command| command.tx == packet && command.status == CommandStatus::Running)
            .expect("command start must be logged").id;
        logs.iter().filter_map(|entry| entry.command.as_ref())
            .filter(|command| &command.id == id).cloned().collect()
    }

    #[test]
    fn test_command_results_preserve_exact_failure_frames() {
        let mut payload = vec![1, 0xff, 3];
        payload.extend_from_slice(&[0x5a; 80]);
        let packet = pack_packet(0x71, &payload);
        let valid = pack_frames(0x71, &[0x5a; 100]);
        let mut bad_checksum = valid.clone();
        let checksum_index = bad_checksum.len() - 2;
        bad_checksum[checksum_index] ^= 1;
        for (response, reason) in [
            (valid, None),
            (bad_checksum, Some("Checksum mismatch")),
            (pack_packet(0x71, &[0x3f]), Some("error status")),
            (vec![0x71, 9, 0x3e, 1], Some("partial response")),
            (Vec::new(), Some("Communication timeout")),
        ] {
            let mut transport = MockSlowTransport { reply: response.clone(), ..Default::default() };
            let _result = transport.write_and_read(&packet, 5);
            let events = captured_command_events(&packet);
            assert_eq!(events.len(), 2);
            assert_eq!(events[0].status, CommandStatus::Running);
            assert_eq!(events[0].name, "GET_SERIAL_NUMBER");
            let finished = &events[1];
            assert_eq!(finished.send_state, CommandSendState::Sent);
            if let Some(reason) = reason {
                assert_eq!(finished.status, CommandStatus::Failed);
                assert!(finished.error.as_ref().unwrap().contains(reason));
                assert_eq!(finished.tx, packet);
                assert_eq!(finished.rx, response);
                assert_eq!(serde_json::to_value(finished).unwrap()["status"], "FAILED");
            } else {
                assert_eq!(finished.status, CommandStatus::Success);
                assert!(finished.tx.is_empty());
                assert!(finished.rx.is_empty());
            }
        }
    }

    #[test]
    fn test_command_failures_distinguish_partial_rx_and_unconfirmed_writes() {
        let packet = pack_packet(0x72, &[0xaa, 0xbb, 0xcc]);
        let partial = vec![0x72, 9, 0x3e];
        let mut transport = MockSlowTransport {
            reply: partial.clone(),
            after_reply_err: Some("BLE disconnected".into()),
            ..Default::default()
        };
        assert_eq!(transport.write_and_read(&packet, 100).unwrap(), partial);
        let events = captured_command_events(&packet);
        let finished = &events[1];
        assert_eq!(finished.status, CommandStatus::Failed);
        assert_eq!(finished.rx, partial);
        assert_eq!(finished.error.as_deref(), Some("BLE disconnected"));
        assert_eq!(finished.name, "UNKNOWN_COMMAND (AA BB CC)");

        for closed in [false, true] {
            let mut transport = MockSlowTransport {
                closed,
                write_err: Some("Write failed".into()),
                ..Default::default()
            };
            assert!(transport.write_and_read(&packet, 5).is_err());
            let events = captured_command_events(&packet);
            assert_eq!(events.len(), 2);
            assert_eq!(events[1].status, CommandStatus::Failed);
            assert_eq!(events[1].tx, packet);
            assert!(events[1].rx.is_empty());
            assert_eq!(events[1].send_state, if closed { CommandSendState::NotSent } else { CommandSendState::Unconfirmed });
            assert_eq!(transport.writes.len(), 1);
        }
    }
}
