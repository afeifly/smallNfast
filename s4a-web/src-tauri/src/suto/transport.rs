//! SUTO Transport Abstraction
//!
//! Defines the common transport interface. Transports (USB, Ethernet, RS485, BLE)
//! implement this trait so the protocol engine remains decoupled from the medium.

use super::logger::log_event;
use std::time::{Duration, Instant};

/// Inter-chunk quiet window used ONLY after at least 1 response byte has arrived
/// and no complete frame boundary was detected yet.
const INTER_CHUNK_IDLE_MS: u64 = 450;

/// Returns true if an error message indicates a hard transport/write failure
/// (e.g., USB bulk write timeout, disconnected handle, closed socket) where
/// continuing a multi-command scan will only stall or wedge the device further.
pub fn is_transport_write_error(err: &str) -> bool {
    let lower = err.to_lowercase();
    lower.contains("write timeout")
        || lower.contains("write pipe timeout")
        || lower.contains("bulk write error")
        || lower.contains("writefile error")
        || lower.contains("device not open")
        || lower.contains("handle not open")
        || lower.contains("connection closed")
        || lower.contains("no such device")
        || lower.contains("disconnected")
}

pub trait SutoTransport: Send + Sync {
    /// Check if transport handle is currently open and valid
    fn is_open(&self) -> bool;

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
        log_event(
            "INFO",
            "COMM_TX",
            &format!(">> Sending packet ({} bytes)", packet.len()),
            Some(packet),
        );

        let write_timeout = timeout_ms.min(2500).max(1500);
        self.write(packet, write_timeout)?;

        let start = Instant::now();
        let timeout = Duration::from_millis(timeout_ms as u64);
        let inter_chunk_idle = Duration::from_millis(INTER_CHUNK_IDLE_MS);
        let mut acc = Vec::new();
        let mut last_rx: Option<Instant> = None;

        while start.elapsed() < timeout {
            let remaining_ms = timeout
                .saturating_sub(start.elapsed())
                .as_millis()
                .max(1)
                .min(100) as u32;

            match self.read(8192, remaining_ms) {
                Ok(chunk) if !chunk.is_empty() => {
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
                    if acc.is_empty() {
                        log_event("WARN", "COMM_RX", &format!("Transport read error: {}", e), None);
                        return Err(e);
                    }
                    break;
                }
            }
        }

        let elapsed = start.elapsed().as_millis();
        if acc.is_empty() {
            let msg = format!(
                "Communication timeout: no response from device within {}ms",
                timeout_ms
            );
            log_event("WARN", "COMM_RX", &msg, None);
            Err(msg)
        } else {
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
            Ok(acc)
        }
    }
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
        // The final (or only) frame is strictly less than 192 bytes.
        if frame_len < 192 {
            return true;
        }
        offset = next_offset;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MockSlowTransport {
        empty_reads_before_reply: usize,
        read_calls: usize,
        reply: Vec<u8>,
        hard_read_err: Option<String>,
        write_err: Option<String>,
    }

    impl SutoTransport for MockSlowTransport {
        fn is_open(&self) -> bool {
            true
        }
        fn write(&mut self, data: &[u8], _timeout_ms: u32) -> Result<usize, String> {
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
        assert!(!is_transport_write_error("Communication timeout: no response from device within 2500ms"));
    }
}
