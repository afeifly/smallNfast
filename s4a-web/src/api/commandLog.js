import commandNames from './sutoCommandNames.json';

let commandSequence = 0;
const sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function formatLogTimestamp(date = new Date()) {
  const offset = date.getTimezoneOffset();
  const localTime = new Date(date.getTime() - offset * 60000).toISOString().slice(0, -1).replace('T', ' ');
  const minutes = Math.abs(offset);
  const hoursPart = String(Math.floor(minutes / 60)).padStart(2, '0');
  const minutesPart = String(minutes % 60).padStart(2, '0');
  return `${localTime} ${offset > 0 ? '-' : '+'}${hoursPart}:${minutesPart}`;
}

export function formatCommandBytes(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

export function createCommandLog(packet) {
  const payload = Array.from(packet).slice(2, -2);
  const key = payload.slice(0, 3).map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
  return {
    id: `web-${sessionId}-${++commandSequence}`,
    name: commandNames[key] || `UNKNOWN_COMMAND (${key.toUpperCase()})`,
    status: 'RUNNING',
    send_state: 'NOT_SENT',
    tx: Array.from(packet),
    rx: [],
    error: null,
  };
}

export function formatCommandLog(command) {
  const summary = `${command.name} ${command.status}`;
  if (command.status !== 'FAILED') return summary;
  const state = command.send_state === 'NOT_SENT'
    ? ' (Not sent)'
    : command.send_state === 'UNCONFIRMED' ? ' (Transmission not confirmed)' : '';
  return `${summary}\nTX: ${formatCommandBytes(command.tx)}${state}\nRX: ${formatCommandBytes(command.rx) || 'No response'}\nReason: ${command.error}`;
}
