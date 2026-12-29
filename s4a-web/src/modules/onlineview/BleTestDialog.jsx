import React, { useEffect, useMemo, useRef, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import Slider from '@mui/material/Slider';
import Switch from '@mui/material/Switch';
import TauriSutoAPI from '../../api/TauriSutoAPI';
import { formatCommandBytes, formatLogTimestamp } from '../../api/commandLog';
import './BleTestDialog.css';

export const BLE_TEST_PRESETS = [
  { id: 'get_device_id', name: 'GET_DEVICE_ID', cty: 0x01, scty: 0xff, act: 0x07, data: [], enabled: true },
  { id: 'get_serial_number', name: 'GET_SERIAL_NUMBER', cty: 0x01, scty: 0xff, act: 0x03, data: [], enabled: true },
  { id: 'get_firmware_version', name: 'GET_FIRMWARE_VERSION', cty: 0x01, scty: 0xff, act: 0x39, data: [], enabled: true },
  { id: 'get_online_values', name: 'GET_ONLINE_VALUES', cty: 0x04, scty: 0x01, act: 0x01, data: [], enabled: true },
  { id: 'get_channel_count', name: 'GET_CHANNEL_COUNT', cty: 0x04, scty: 0x02, act: 0x03, data: [], enabled: false },
  { id: 'get_ch1_config', name: 'GET_CHANNEL_CONFIGURATION (Ch1)', cty: 0x04, scty: 0x02, act: 0x02, data: [0x01], enabled: false },
];

const MAX_RETRIES = 5;
const MAX_CONSECUTIVE_RECONNECTS = 3;

function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseHexCommand(input) {
  const tokens = String(input || '')
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (tokens.length < 3) return null;
  const bytes = tokens.map((tok) => (/^[0-9a-fA-F]{1,2}$/.test(tok) ? parseInt(tok, 16) : NaN));
  if (bytes.some((b) => Number.isNaN(b) || b < 0 || b > 255)) return null;
  return {
    cty: bytes[0],
    scty: bytes[1],
    act: bytes[2],
    data: bytes.slice(3),
  };
}

function formatCmdHex(cmd) {
  return formatCommandBytes([cmd.cty, cmd.scty, cmd.act, ...(cmd.data || [])]);
}

function formatRxPayload(res) {
  if (res == null) return 'Empty';
  if (Array.isArray(res) || ArrayBuffer.isView(res)) {
    return formatCommandBytes(res) || 'OK (0 bytes)';
  }
  if (typeof res === 'object') {
    if (Array.isArray(res.data) || ArrayBuffer.isView(res.data)) {
      return formatCommandBytes(res.data) || JSON.stringify(res);
    }
    return JSON.stringify(res);
  }
  return String(res);
}

/**
 * Desktop-only BLE Command Stress & Diagnostic Test Dialog.
 * Runs selected commands sequentially in a loop with configurable inter-command gap (100-1000ms),
 * captures per-command RSSI & latency, retries failed commands up to 5 times, and attempts
 * BLE reconnect recovery if all retries fail.
 */
export default function BleTestDialog({ onClose, deviceInfo }) {
  const [commands, setCommands] = useState(() => BLE_TEST_PRESETS.map((c) => ({ ...c })));
  const [customHex, setCustomHex] = useState('');
  const [customError, setCustomError] = useState('');
  const [gapMs, setGapMs] = useState(200);
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState([]);
  const [stats, setStats] = useState({
    cycles: 0,
    sent: 0,
    passed: 0,
    failed: 0,
    retries: 0,
    reconnects: 0,
    totalLatencyMs: 0,
    lastRssi: null,
  });

  const abortRef = useRef(null);
  const runningRef = useRef(false);
  const logBoxRef = useRef(null);

  const selectedCommands = useMemo(() => commands.filter((c) => c.enabled), [commands]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [logs]);

  useEffect(() => {
    return () => {
      runningRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const appendLog = (entry) => {
    const row = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: formatLogTimestamp(new Date()),
      ...entry,
    };
    setLogs((prev) => [...prev.slice(-499), row]);
  };

  const handleToggleCommand = (id) => {
    if (running) return;
    setCommands((prev) => prev.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c)));
  };

  const handleAddCustomCommand = () => {
    const parsed = parseHexCommand(customHex);
    if (!parsed) {
      setCustomError('Enter at least 3 hex bytes (cty scty act [data...]), e.g. 01 FF 07');
      return;
    }
    setCustomError('');
    const hexLabel = formatCmdHex(parsed);
    setCommands((prev) => [
      ...prev,
      {
        id: `custom-${Date.now()}`,
        name: `CUSTOM (${hexLabel})`,
        ...parsed,
        enabled: true,
      },
    ]);
    setCustomHex('');
  };

  const handleGapChange = (value) => {
    const num = Math.max(100, Math.min(1000, Number(value) || 100));
    setGapMs(num);
  };

  const handleStop = () => {
    runningRef.current = false;
    abortRef.current?.abort();
    setRunning(false);
  };

  const handleStart = async () => {
    if (runningRef.current || selectedCommands.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    runningRef.current = true;
    setRunning(true);

    const queue = selectedCommands.map((c) => ({ ...c }));
    const effectiveGap = Math.max(100, Math.min(1000, Number(gapMs) || 200));
    let consecutiveReconnectFails = 0;

    appendLog({
      level: 'info',
      message: `Started BLE test: ${queue.length} command(s), gap ${effectiveGap} ms, max retries ${MAX_RETRIES}, auto-reconnect ${autoReconnect ? 'ON' : 'OFF'}`,
    });
    TauriSutoAPI.logClientEvent?.('INFO', 'BLE_TEST', `Started BLE command stress test (${queue.length} commands, gap=${effectiveGap}ms)`);

    try {
      let cycle = 0;
      while (runningRef.current && !controller.signal.aborted) {
        cycle += 1;
        setStats((s) => ({ ...s, cycles: cycle }));

        for (let idx = 0; idx < queue.length; idx++) {
          if (!runningRef.current || controller.signal.aborted) break;
          const cmd = queue[idx];
          let cmdSucceeded = false;

          for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
            if (!runningRef.current || controller.signal.aborted) break;

            const rssi = await (TauriSutoAPI.getBleRssi ? TauriSutoAPI.getBleRssi() : Promise.resolve(null));
            const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
            try {
              const res = await TauriSutoAPI.sendCommand(
                cmd.cty,
                cmd.scty,
                cmd.act,
                cmd.data && cmd.data.length > 0 ? cmd.data : null
              );
              const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
              const rxText = formatRxPayload(res);

              setStats((s) => ({
                ...s,
                sent: s.sent + 1,
                passed: s.passed + 1,
                totalLatencyMs: s.totalLatencyMs + latencyMs,
                lastRssi: rssi !== null ? rssi : s.lastRssi,
              }));
              appendLog({
                level: 'pass',
                cycle,
                command: cmd.name,
                tx: formatCmdHex(cmd),
                rx: rxText,
                attempt,
                latencyMs,
                rssi,
                message: `[C${cycle}] ${cmd.name} PASS (try ${attempt}/${MAX_RETRIES}, ${latencyMs}ms, RSSI: ${rssi !== null ? `${rssi} dBm` : 'N/A'}) -> RX: ${rxText}`,
              });
              cmdSucceeded = true;
              consecutiveReconnectFails = 0;
              break;
            } catch (err) {
              const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
              const errMsg = err?.message || String(err);
              const isLastAttempt = attempt === MAX_RETRIES;
              setStats((s) => ({
                ...s,
                sent: s.sent + 1,
                failed: s.failed + (isLastAttempt ? 1 : 0),
                retries: s.retries + (isLastAttempt ? 0 : 1),
                totalLatencyMs: s.totalLatencyMs + latencyMs,
                lastRssi: rssi !== null ? rssi : s.lastRssi,
              }));
              appendLog({
                level: isLastAttempt ? 'fail' : 'retry',
                cycle,
                command: cmd.name,
                tx: formatCmdHex(cmd),
                rx: '',
                attempt,
                latencyMs,
                rssi,
                error: errMsg,
                message: `[C${cycle}] ${cmd.name} ${isLastAttempt ? 'FAILED' : 'RETRY'} (${attempt}/${MAX_RETRIES}, ${latencyMs}ms, RSSI: ${rssi !== null ? `${rssi} dBm` : 'N/A'}) -> ${errMsg}`,
              });
              TauriSutoAPI.logClientEvent?.('WARN', 'BLE_TEST', `${cmd.name} attempt ${attempt}/${MAX_RETRIES} failed: ${errMsg}`);

              if (!isLastAttempt && runningRef.current && !controller.signal.aborted) {
                await sleepWithAbort(Math.min(effectiveGap, 300), controller.signal);
              }
            }
          }

          if (!cmdSucceeded && runningRef.current && !controller.signal.aborted && autoReconnect) {
            appendLog({
              level: 'info',
              message: `[C${cycle}] All ${MAX_RETRIES} attempts failed for ${cmd.name}. Attempting BLE reconnect recovery...`,
            });
            TauriSutoAPI.logClientEvent?.('WARN', 'BLE_TEST', `All ${MAX_RETRIES} attempts failed for ${cmd.name}; triggering BLE reconnect`);
            setStats((s) => ({ ...s, reconnects: s.reconnects + 1 }));

            try {
              await TauriSutoAPI.disconnect();
              await sleepWithAbort(400, controller.signal);
              await TauriSutoAPI.resumeBleConnection({
                deviceId: deviceInfo?.bleDeviceId || deviceInfo?.deviceId,
                name: deviceInfo?.name || deviceInfo?.device,
              });
              consecutiveReconnectFails = 0;
              appendLog({
                level: 'info',
                message: `[C${cycle}] BLE reconnect succeeded. Resuming command sequence.`,
              });
              TauriSutoAPI.logClientEvent?.('INFO', 'BLE_TEST', 'BLE reconnect recovery succeeded');
            } catch (recErr) {
              consecutiveReconnectFails += 1;
              const recMsg = recErr?.message || String(recErr);
              appendLog({
                level: 'fail',
                message: `[C${cycle}] BLE reconnect failed (${consecutiveReconnectFails}/${MAX_CONSECUTIVE_RECONNECTS}): ${recMsg}`,
              });
              TauriSutoAPI.logClientEvent?.('ERROR', 'BLE_TEST', `BLE reconnect failed: ${recMsg}`);
              if (consecutiveReconnectFails >= MAX_CONSECUTIVE_RECONNECTS) {
                appendLog({
                  level: 'fail',
                  message: `Stopped test after ${MAX_CONSECUTIVE_RECONNECTS} consecutive reconnect failures.`,
                });
                runningRef.current = false;
                break;
              }
            }
          }

          if (runningRef.current && !controller.signal.aborted) {
            await sleepWithAbort(effectiveGap, controller.signal);
          }
        }
      }
    } catch (err) {
      if (err?.message !== 'Aborted') {
        appendLog({ level: 'fail', message: `Test loop aborted: ${err?.message || String(err)}` });
      }
    } finally {
      runningRef.current = false;
      setRunning(false);
      appendLog({ level: 'info', message: 'BLE command test stopped.' });
      TauriSutoAPI.logClientEvent?.('INFO', 'BLE_TEST', 'BLE command stress test stopped');
    }
  };

  const handleCopyLogs = async () => {
    const text = logs.map((l) => `${l.timestamp} ${l.message}`).join('\n');
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleExportCsv = () => {
    const header = 'Timestamp,Level,Cycle,Command,Attempt,LatencyMs,RssiDbm,TX,RX,Message\n';
    const escape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = logs.map((l) =>
      [l.timestamp, l.level, l.cycle ?? '', l.command ?? '', l.attempt ?? '', l.latencyMs ?? '', l.rssi ?? '', l.tx ?? '', l.rx ?? '', l.message]
        .map(escape)
        .join(',')
    );
    const blob = new Blob([header + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ble_command_test_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const avgLatency = stats.sent > 0 ? Math.round(stats.totalLatencyMs / stats.sent) : 0;
  const passRate = stats.sent > 0 ? ((stats.passed / stats.sent) * 100).toFixed(1) : '0.0';

  return (
    <Dialog
      open
      maxWidth="md"
      fullWidth
      sx={{ zIndex: 10100 }}
      disableEscapeKeyDown={running}
      onClose={(_, reason) => {
        if (running || reason === 'backdropClick') return;
        onClose();
      }}
      PaperProps={{ className: 'ble-test-dialog-paper' }}
    >
      <DialogTitle className="ble-test-title">
        <span>BLE Command Stress &amp; Signal Test</span>
        <span className="ble-test-badge">DESKTOP BLE</span>
      </DialogTitle>

      <DialogContent className="ble-test-content">
        <div className="ble-test-controls-grid">
          <div className="ble-test-panel">
            <div className="ble-test-panel-title">Command Sequence (Round-Robin)</div>
            <div className="ble-test-cmd-list">
              {commands.map((cmd) => (
                <div key={cmd.id} className="ble-test-cmd-item">
                  <label>
                    <input
                      type="checkbox"
                      checked={cmd.enabled}
                      disabled={running}
                      onChange={() => handleToggleCommand(cmd.id)}
                    />
                    <span>{cmd.name}</span>
                  </label>
                  <span className="ble-test-hex">{formatCmdHex(cmd)}</span>
                </div>
              ))}
            </div>
            <div className="ble-test-custom-row">
              <input
                type="text"
                className="ble-test-custom-input"
                placeholder="Custom hex: cty scty act [data...]"
                value={customHex}
                disabled={running}
                onChange={(e) => setCustomHex(e.target.value)}
              />
              <Button size="small" variant="outlined" disabled={running} onClick={handleAddCustomCommand}>
                Add
              </Button>
            </div>
            {customError && <div style={{ color: '#dc2626', fontSize: '0.75rem', marginTop: 4 }}>{customError}</div>}
          </div>

          <div className="ble-test-panel">
            <div className="ble-test-panel-title">Timing &amp; Recovery Settings</div>
            <div className="ble-test-param-row">
              <div className="ble-test-param-line">
                <span>Command Gap (100–1000 ms)</span>
                <input
                  type="number"
                  min={100}
                  max={1000}
                  step={50}
                  value={gapMs}
                  disabled={running}
                  onChange={(e) => handleGapChange(e.target.value)}
                  className="ble-test-number-input"
                  aria-label="Command Gap ms"
                />
              </div>
              <Slider
                min={100}
                max={1000}
                step={50}
                value={gapMs}
                disabled={running}
                onChange={(_, val) => handleGapChange(val)}
                sx={{ color: '#00ac86' }}
              />
              <div className="ble-test-param-line">
                <span>Retries per failed command</span>
                <strong>{MAX_RETRIES}</strong>
              </div>
              <div className="ble-test-param-line">
                <span>Auto-reconnect after {MAX_RETRIES} fails</span>
                <Switch
                  checked={autoReconnect}
                  disabled={running}
                  onChange={(e) => setAutoReconnect(e.target.checked)}
                  size="small"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="ble-test-stats">
          <div className="ble-test-stat-card">
            <div className="ble-test-stat-label">Cycles / Sent</div>
            <div className="ble-test-stat-value">{stats.cycles} / {stats.sent}</div>
          </div>
          <div className="ble-test-stat-card">
            <div className="ble-test-stat-label">Pass Rate</div>
            <div className="ble-test-stat-value">{passRate}% ({stats.passed})</div>
          </div>
          <div className="ble-test-stat-card">
            <div className="ble-test-stat-label">Retries / Reconnects</div>
            <div className="ble-test-stat-value">{stats.retries} / {stats.reconnects}</div>
          </div>
          <div className="ble-test-stat-card">
            <div className="ble-test-stat-label">Avg Latency / RSSI</div>
            <div className="ble-test-stat-value">
              {avgLatency}ms / {stats.lastRssi !== null ? `${stats.lastRssi} dBm` : 'N/A'}
            </div>
          </div>
        </div>

        <div className="ble-test-log-box" ref={logBoxRef} data-testid="ble-test-log-box">
          {logs.length === 0 ? (
            <div style={{ color: '#94a3b8' }}>Select commands and click Start Test to begin sequential BLE polling...</div>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} className={`ble-test-log-row ble-test-log-${entry.level || 'info'}`}>
                <span>[{entry.timestamp}]</span>
                <span>{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </DialogContent>

      <DialogActions className="ble-test-actions">
        <div className="ble-test-actions-group">
          <Button size="small" onClick={() => setLogs([])} disabled={running || logs.length === 0}>
            Clear Logs
          </Button>
          <Button size="small" onClick={handleCopyLogs} disabled={logs.length === 0}>
            Copy Logs
          </Button>
          <Button size="small" onClick={handleExportCsv} disabled={logs.length === 0}>
            Export CSV
          </Button>
        </div>
        <div className="ble-test-actions-group">
          {running ? (
            <Button variant="contained" color="error" onClick={handleStop}>
              Stop Test
            </Button>
          ) : (
            <Button
              variant="contained"
              onClick={handleStart}
              disabled={selectedCommands.length === 0}
              sx={{ backgroundColor: '#00ac86', '&:hover': { backgroundColor: '#008f70' } }}
            >
              Start Test
            </Button>
          )}
          <Button onClick={onClose} disabled={running}>
            Close
          </Button>
        </div>
      </DialogActions>
    </Dialog>
  );
}
