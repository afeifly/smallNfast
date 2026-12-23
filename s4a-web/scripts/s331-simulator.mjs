#!/usr/bin/env node
/**
 * SUTO Multi-Device Simulator — SUTO CS-Bus over TCP (Ethernet)
 *
 * Emulates one or more SUTO display/data-loggers (S331, S330, S551, S600, DP500, ...)
 * over Ethernet TCP so the s4a-web desktop app can connect to multiple hardware
 * devices simultaneously across different ports.
 *
 * Default Devices (when run with no device flags):
 *   - Device 1 (Port 502): SUTO S331 (SN 12344321, 8 Channels: Flow, Velocity,
 *                          Consumption, Temp, Pressure, Current A·B·C)
 *   - Device 2 (Port 503): SUTO S331 #2 (SN 12344322, 3 Channels: Flow, Temp, Pressure)
 *   - Device 3 (Port 504): SUTO S331 #3 (SN 12344323, 5 Channels: Flow, Velocity,
 *                          Temp, Pressure, Dew Point)
 *
 * Usage:
 *   node scripts/s331-simulator.mjs                              # Default 3 S331 devices on 502..504
 *   node scripts/s331-simulator.mjs --port 1502 --count 5        # 5 devices on 1502..1506
 *   node scripts/s331-simulator.mjs --single                     # Only Device 1 on 502
 *   node scripts/s331-simulator.mjs --port 1502 \
 *     --device "type=S330,serial=88001122,name=Main-Header" \
 *     --device "type=S551-P4,serial=99002233,channels=5,port=1600"
 *   node scripts/s331-simulator.mjs --config ./sim-fleet.json    # Load fleet from JSON
 *   node scripts/s331-simulator.mjs --selftest                   # Built-in protocol verification
 *   node scripts/s331-simulator.mjs --help                       # Show full CLI options & models
 *
 * Zero dependencies. Compatible with macOS, Linux, and Windows.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Supported Device Types (aligned with src/util/platform.js SUTO_MODEL_TYPES)
// ---------------------------------------------------------------------------

export const DEVICE_TYPES = {
  S132: 0x1049,
  S120: 0x104b,
  DS320: 0x1052,
  DS330: 0x1053,
  DS350: 0x1055,
  'DS350-P2': 0x1060,
  'DS350-P4': 0x1061,
  'DS350-P6': 0x1062,
  S330: 0x1064,
  S331: 0x1065,
  'S551-P4': 0x1066,
  'S551-P6': 0x1067,
  S600: 0x1068,
  'S600-1': 0x1069,
  'S600-AC': 0x106f,
  DP500: 0x1080,
  DP520: 0x1082,
  'S418-DN8': 0x120e,
  'S418-DN15': 0x120f,
  'S418-DN20': 0x1210,
  'S418-DN25': 0x1211,
  'S415-DN32': 0x1217,
  'S418-DN32': 0x1218,
  'S419-DN32': 0x1219,
  S403: 0x1230,
  S423: 0x1231,
  S461: 0x1300,
  S463: 0x1302,
};

const DEVICE_TYPE_ALIASES = {
  S551: 'S551-P4',
  S505: 'DP500',
  S415: 'S415-DN32',
  S418: 'S418-DN32',
};

const ID_TO_MODEL = Object.fromEntries(
  Object.entries(DEVICE_TYPES).map(([label, id]) => [id, label])
);

export function resolveDeviceType(input) {
  if (input === undefined || input === null || input === '') {
    return { identification: DEVICE_TYPES.S331, model: 'S331' };
  }
  if (typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= 0xffff) {
    return {
      identification: input,
      model: ID_TO_MODEL[input] || `0x${input.toString(16).padStart(4, '0')}`,
    };
  }
  const raw = String(input).trim();
  const upper = raw.toUpperCase();
  const aliased = DEVICE_TYPE_ALIASES[upper] || upper;
  if (DEVICE_TYPES[aliased] !== undefined) {
    return { identification: DEVICE_TYPES[aliased], model: aliased };
  }
  // Accept hex (0x1064) or decimal (4196)
  if (/^0x[0-9a-f]+$/i.test(raw) || /^\d+$/.test(raw)) {
    const id = raw.toLowerCase().startsWith('0x') ? parseInt(raw, 16) : parseInt(raw, 10);
    if (Number.isInteger(id) && id >= 0 && id <= 0xffff) {
      return {
        identification: id,
        model: ID_TO_MODEL[id] || `0x${id.toString(16).padStart(4, '0')}`,
      };
    }
  }
  const known = Object.keys(DEVICE_TYPES).join(', ');
  throw new Error(`Unknown device type "${input}". Use a hex/decimal ID (e.g. 0x1064) or one of: ${known}`);
}

export function parseFirmware(fwInput) {
  if (fwInput === undefined || fwInput === null || fwInput === '') {
    return { fwString: '1.80', fwByte: 0xb4 };
  }
  const fwString = String(fwInput).trim();
  const num = Number.parseFloat(fwString);
  if (!Number.isFinite(num) || num < 0 || num > 2.55) {
    throw new Error(`Invalid firmware version "${fwInput}". Expected a value between 0.00 and 2.55 (e.g. 1.80 or 1.50).`);
  }
  const fwByte = Math.round(num * 100) & 0xff;
  return { fwString, fwByte };
}

// ---------------------------------------------------------------------------
// CS-Bus framing (mirror of src-tauri/src/suto/protocol.rs)
// ---------------------------------------------------------------------------

const COMM_SUCCESSFUL_CHAR = 0x3e; // '>'
const COMM_CHECKSUM_ERROR_BYTE = 0x01;
const COMM_INVALID_COMMAND_BYTE = 0x3f; // '?'
const COMM_FRAME_MAX_LEN = 192;

function checksum(data, length = data.length) {
  let total = 0;
  for (let i = 0; i < Math.min(length, data.length); i++) {
    total = (total + data[i]) & 0xff;
  }
  return ((total ^ 0xff) + 1) & 0xff;
}

/** Single frame: [addr][len][payload...][cksum][0x00] */
function packPacket(addr, payload) {
  const totalLen = payload.length + 4;
  const pkt = Buffer.alloc(totalLen);
  pkt[0] = addr;
  pkt[1] = totalLen;
  payload.copy(pkt, 2);
  pkt[totalLen - 2] = checksum(pkt, totalLen - 2);
  pkt[totalLen - 1] = 0x00;
  return pkt;
}

/**
 * Multi-frame reply: guarantees final frame < 192 bytes so client completes fast.
 */
function packFrames(addr, payload) {
  const out = [];
  let idx = 0;
  let first = true;
  for (;;) {
    const cap = COMM_FRAME_MAX_LEN - 4 - (first ? 1 : 0);
    const remaining = payload.length - idx;
    let take = Math.min(remaining, cap);
    if (remaining - take === 0 && take === cap && take > 1) take -= 1; // force small final frame
    const frameLen = 4 + take + (first ? 1 : 0);
    const frame = Buffer.alloc(frameLen);
    frame[0] = addr;
    frame[1] = frameLen;
    if (first) frame[2] = COMM_SUCCESSFUL_CHAR;
    payload.copy(frame, first ? 3 : 2, idx, idx + take);
    frame[frameLen - 2] = checksum(frame, frameLen - 2);
    frame[frameLen - 1] = 0x00;
    out.push(frame);
    first = false;
    idx += take;
    if (idx >= payload.length) break;
  }
  return Buffer.concat(out);
}

/** Extract complete request frames from a byte buffer. Returns [frames, rest]. */
function extractFrames(buf) {
  const frames = [];
  let off = 0;
  while (off + 4 <= buf.length) {
    const len = buf[off + 1];
    if (len < 4) throw new Error(`bad frame length ${len} at offset ${off}`);
    if (off + len > buf.length) break;
    frames.push({ addr: buf[off], payload: buf.subarray(off + 2, off + len - 2), raw: buf.subarray(off, off + len) });
    off += len;
  }
  return [frames, buf.subarray(off)];
}

// ---------------------------------------------------------------------------
// Constants & Channel Profiles
// ---------------------------------------------------------------------------

const DAY = 86400;
const LOG_INTERVAL = 60; // seconds per sample
const SESSION_SAMPLES = (7 * DAY) / LOG_INTERVAL; // 10080
const CONSUMPTION_UNITS = new Set([24, 25, 26, 27, 28, 47]);

const CTY_SYS = 0x01;
const CTY_LOGGER = 0x03;
const CTY_MEAS = 0x04;
const CTY_DEVICE = 0x09;
const SUB_NONE = 0xff;
const SCTY_LOG = 0x01;
const ACCESS_CODE = [0x5a, 0xa5];

const str = (s) => Buffer.from(s, 'utf8');
const u32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
};

function putStr(buf, off, len, strVal) {
  const b = Buffer.from(strVal, 'utf8');
  b.copy(buf, off, 0, Math.min(len - 1, b.length));
}

function tsName(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.png`;
}

export const CHANNEL_PROFILES = {
  full: [
    { no: 1, desc: 'Flow', unitIdx: 14, unit: 'm³/h', resolution: 1, sensor: 'SUTO standard' },
    { no: 2, desc: 'Velocity', unitIdx: 10, unit: 'm/s', resolution: 2, sensor: 'SUTO standard' },
    { no: 3, desc: 'Consumption', unitIdx: 24, unit: 'm³', resolution: 0, sensor: 'SUTO standard' },
    { no: 4, desc: 'Temperature', unitIdx: 1, unit: '°C', resolution: 1, sensor: 'SUTO standard' },
    { no: 5, desc: 'Pressure', unitIdx: 38, unit: 'bar', resolution: 2, sensor: 'SUTO standard' },
    { no: 6, desc: 'Current A', unitIdx: 45, unit: 'A', resolution: 1, sensor: 'SUTO SC3' },
    { no: 7, desc: 'Current B', unitIdx: 45, unit: 'A', resolution: 1, sensor: 'SUTO SC3' },
    { no: 8, desc: 'Current C', unitIdx: 45, unit: 'A', resolution: 1, sensor: 'SUTO SC3' },
  ],
  basic: [
    { no: 1, desc: 'Flow', unitIdx: 14, unit: 'm³/h', resolution: 1, sensor: 'SUTO S401' },
    { no: 2, desc: 'Temperature', unitIdx: 1, unit: '°C', resolution: 1, sensor: 'SUTO ST550' },
    { no: 3, desc: 'Pressure', unitIdx: 38, unit: 'bar', resolution: 2, sensor: 'SUTO SP560' },
  ],
  dewpoint: [
    { no: 1, desc: 'Flow', unitIdx: 14, unit: 'm³/h', resolution: 1, sensor: 'SUTO S520' },
    { no: 2, desc: 'Velocity', unitIdx: 10, unit: 'm/s', resolution: 2, sensor: 'SUTO S520' },
    { no: 3, desc: 'Temperature', unitIdx: 1, unit: '°C', resolution: 1, sensor: 'SUTO ST550' },
    { no: 4, desc: 'Pressure', unitIdx: 38, unit: 'bar', resolution: 2, sensor: 'SUTO SP560' },
    { no: 5, desc: 'Dew Point', unitIdx: 2, unit: '°Ctd', resolution: 1, sensor: 'SUTO S220' },
  ],
  power: [
    { no: 1, desc: 'Flow', unitIdx: 14, unit: 'm³/h', resolution: 1, sensor: 'SUTO SFAB' },
    { no: 2, desc: 'Current A', unitIdx: 45, unit: 'A', resolution: 1, sensor: 'SUTO SC3' },
    { no: 3, desc: 'Current B', unitIdx: 45, unit: 'A', resolution: 1, sensor: 'SUTO SC3' },
    { no: 4, desc: 'Current C', unitIdx: 45, unit: 'A', resolution: 1, sensor: 'SUTO SC3' },
  ],
};

const PROFILE_CYCLE = ['full', 'basic', 'dewpoint'];

export function resolveChannels(spec, fallbackProfile = 'full') {
  if (Array.isArray(spec)) {
    if (spec.length === 0) throw new Error('Custom channels array cannot be empty.');
    return spec.map((ch, idx) => ({
      no: Number(ch.no ?? idx + 1),
      desc: String(ch.desc ?? `Channel ${idx + 1}`),
      unitIdx: Number(ch.unitIdx ?? 14),
      unit: String(ch.unit ?? 'm³/h'),
      resolution: Number(ch.resolution ?? 1),
      sensor: String(ch.sensor ?? 'SUTO Sensor'),
    }));
  }
  if (spec === undefined || spec === null || spec === '') {
    return CHANNEL_PROFILES[fallbackProfile].map((c) => ({ ...c }));
  }
  const key = String(spec).trim().toLowerCase();
  if (key === 'flow') return CHANNEL_PROFILES.basic.map((c) => ({ ...c }));
  if (CHANNEL_PROFILES[key]) return CHANNEL_PROFILES[key].map((c) => ({ ...c }));

  if (/^\d+$/.test(key)) {
    const count = parseInt(key, 10);
    if (count < 1 || count > 32) {
      throw new Error(`Invalid channel count "${spec}". Expected 1..32 or preset (full, basic, flow, dewpoint, power).`);
    }
    if (count === 3) return CHANNEL_PROFILES.basic.map((c) => ({ ...c }));
    if (count === 5) return CHANNEL_PROFILES.dewpoint.map((c) => ({ ...c }));
    if (count === 8) return CHANNEL_PROFILES.full.map((c) => ({ ...c }));
    const base = CHANNEL_PROFILES.full;
    return Array.from({ length: count }, (_, idx) => {
      const tpl = base[idx % base.length];
      return { ...tpl, no: idx + 1 };
    });
  }

  throw new Error(`Unknown channels spec "${spec}". Expected 1..32 or preset (full, basic, flow, dewpoint, power).`);
}

// --- Virtual screenshots (24-bit BMP, 240x160) -------------------------------

const IMG_W = 240;
const IMG_H = 160;
const TRACE_COLORS = [
  [0x4f, 0xc3, 0xf7], // flow (BGR)
  [0x84, 0xc7, 0x81], // velocity
  [0x54, 0xd5, 0xff], // consumption
  [0x65, 0xff, 0xff], // temperature
  [0xc8, 0x68, 0xba], // pressure
  [0x7c, 0xa5, 0xff], // current A / dew point
  [0xd6, 0xa5, 0xa7], // current B
  [0x4f, 0xb7, 0xff], // current C
];

function makeBmp(seed, channels) {
  const rowSize = IMG_W * 3; // 720, 4-byte aligned
  const imgSize = rowSize * IMG_H;
  const buf = Buffer.alloc(54 + imgSize);

  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(54 + imgSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(IMG_W, 18);
  buf.writeInt32LE(IMG_H, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(imgSize, 34);
  buf.writeInt32LE(2835, 38);
  buf.writeInt32LE(2835, 42);

  const px = (x, y, [b, g, r]) => {
    if (x < 0 || x >= IMG_W || y < 0 || y >= IMG_H) return;
    const off = 54 + (IMG_H - 1 - y) * rowSize + x * 3;
    buf[off] = b;
    buf[off + 1] = g;
    buf[off + 2] = r;
  };

  for (let y = 0; y < IMG_H; y++) {
    for (let x = 0; x < IMG_W; x++) {
      px(x, y, y < 18 ? [0x2a, 0x35, 0x1b] : [0x14, 0x1b, 0x22]);
    }
  }
  for (let y = 18; y < IMG_H; y += 24) for (let x = 0; x < IMG_W; x += 2) px(x, y, [0x33, 0x3d, 0x45]);
  for (let x = 0; x < IMG_W; x += 30) for (let y = 18; y < IMG_H; y += 2) px(x, y, [0x33, 0x3d, 0x45]);

  channels.forEach((ch, i) => {
    const color = TRACE_COLORS[i % TRACE_COLORS.length];
    for (let x = 0; x < IMG_W; x++) {
      const p = x / IMG_W;
      const v = Math.sin(p * Math.PI * 4 + seed + i * 1.1) * 0.5 + Math.sin(p * Math.PI * 17 + seed * 2) * 0.15;
      const y = Math.round(88 + v * 52);
      px(x, y, color);
      if (x % 3 === 0) px(x, y + 1, color);
    }
  });
  return buf;
}

// ---------------------------------------------------------------------------
// Default Device Definitions (preserved for backward compatibility)
// ---------------------------------------------------------------------------

export const DEVICE_CONFIGS = [
  // Device 1: SUTO S331 (Port 502, 8 Channels)
  {
    portOffset: 0,
    serial: 12344321,
    name: 'SUTO S331',
    identification: DEVICE_TYPES.S331,
    model: 'S331',
    fwString: '1.80',
    fwByte: 0xb4,
    hwVersion: '1.0',
    caliDate: '2025-06-15',
    seed: 0,
    channels: CHANNEL_PROFILES.full.map((c) => ({ ...c })),
  },
  // Device 2: SUTO S331 #2 (Port 503, 3 Channels)
  {
    portOffset: 1,
    serial: 12344322,
    name: 'SUTO S331 #2',
    identification: DEVICE_TYPES.S331,
    model: 'S331',
    fwString: '1.80',
    fwByte: 0xb4,
    hwVersion: '1.0',
    caliDate: '2025-06-15',
    seed: 2.5,
    channels: CHANNEL_PROFILES.basic.map((c) => ({ ...c })),
  },
  // Device 3: SUTO S331 #3 (Port 504, 5 Channels)
  {
    portOffset: 2,
    serial: 12344323,
    name: 'SUTO S331 #3',
    identification: DEVICE_TYPES.S331,
    model: 'S331',
    fwString: '1.80',
    fwByte: 0xb4,
    hwVersion: '1.0',
    caliDate: '2025-06-15',
    seed: 5.1,
    channels: CHANNEL_PROFILES.dewpoint.map((c) => ({ ...c })),
  },
];

// Export DEV object matching Device 1 for test backward compatibility
export const DEV = {
  addr: 1,
  busVersion: 2,
  identification: 0x1065,
  fwByte: 0xb4,
  fwString: '1.80',
  hwVersion: '1.0',
  serial: DEVICE_CONFIGS[0].serial,
  name: DEVICE_CONFIGS[0].name,
  caliDate: '2025-06-15',
};

// ---------------------------------------------------------------------------
// CLI Argument & Config File Parsing
// ---------------------------------------------------------------------------

export function parseDeviceSpec(specStr) {
  const out = {};
  const parts = String(specStr).split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) {
    throw new Error('Empty --device specification. Expected key=value pairs like "type=S330,serial=88001122".');
  }
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) {
      throw new Error(`Invalid --device token "${part}". Expected key=value format.`);
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    switch (key) {
      case 'type':
      case 'model':
      case 'id':
        out.type = val;
        break;
      case 'serial':
      case 'sn':
        out.serial = Number(val);
        break;
      case 'name':
        out.name = val;
        break;
      case 'port':
        out.port = Number(val);
        break;
      case 'channels':
      case 'ch':
        out.channels = val;
        break;
      case 'fw':
      case 'firmware':
        out.fw = val;
        break;
      case 'hw':
        out.hwVersion = val;
        break;
      case 'cali':
      case 'calidate':
        out.caliDate = val;
        break;
      default:
        throw new Error(`Unknown --device key "${key}". Supported: type, serial, name, port, channels, fw, hw, cali.`);
    }
  }
  return out;
}

export function parseCliArgs(argv) {
  const opts = {
    host: undefined,
    port: undefined,
    count: undefined,
    single: false,
    selftest: false,
    help: false,
    defaultType: undefined,
    serialStart: undefined,
    defaultFw: undefined,
    configPath: undefined,
    devices: [],
  };

  const requireVal = (flag, idx) => {
    const v = argv[idx + 1];
    if (v === undefined || v.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return v;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--single') {
      opts.single = true;
    } else if (arg === '--selftest') {
      opts.selftest = true;
    } else if (arg === '--port' || arg === '-p') {
      opts.port = Number(requireVal(arg, i));
      i++;
    } else if (arg === '--host') {
      opts.host = requireVal(arg, i);
      i++;
    } else if (arg === '--count' || arg === '-n') {
      opts.count = Number(requireVal(arg, i));
      i++;
    } else if (arg === '--type' || arg === '-t') {
      opts.defaultType = requireVal(arg, i);
      i++;
    } else if (arg === '--serial-start') {
      opts.serialStart = Number(requireVal(arg, i));
      i++;
    } else if (arg === '--fw') {
      opts.defaultFw = requireVal(arg, i);
      i++;
    } else if (arg === '--device' || arg === '-d') {
      opts.devices.push(parseDeviceSpec(requireVal(arg, i)));
      i++;
    } else if (arg === '--config' || arg === '-c') {
      opts.configPath = requireVal(arg, i);
      i++;
    } else {
      throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
    }
  }
  return opts;
}

function validatePort(port, label) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${port}" for ${label}. Expected integer 1..65535.`);
  }
}

function validateSerial(serial, label) {
  if (!Number.isInteger(serial) || serial < 0 || serial > 0xffffffff) {
    throw new Error(`Invalid serial "${serial}" for ${label}. Expected uint32 (0..4294967295).`);
  }
}

export function buildDevicePlan(cliOpts, env = process.env) {
  let fileCfg = {};
  if (cliOpts.configPath) {
    const resolved = path.resolve(cliOpts.configPath);
    const raw = fs.readFileSync(resolved, 'utf8');
    fileCfg = JSON.parse(raw);
    if (!fileCfg || typeof fileCfg !== 'object') {
      throw new Error(`Config file ${resolved} must export a JSON object.`);
    }
  }

  const host = cliOpts.host ?? fileCfg.host ?? '0.0.0.0';
  const basePort = cliOpts.port ?? fileCfg.basePort ?? fileCfg.port ?? Number(env.S331_PORT || 502);
  validatePort(basePort, 'base --port');

  const defaultTypeStr = cliOpts.defaultType ?? fileCfg.defaultType ?? fileCfg.type;
  const defaultType = resolveDeviceType(defaultTypeStr);
  const serialStart = cliOpts.serialStart ?? fileCfg.serialStart ?? 12344321;
  validateSerial(serialStart, '--serial-start');
  const defaultFw = parseFirmware(cliOpts.defaultFw ?? fileCfg.defaultFw ?? fileCfg.fw);

  const explicitSpecs = [
    ...(Array.isArray(fileCfg.devices) ? fileCfg.devices : []),
    ...(cliOpts.devices || []),
  ];

  const requestedCount = cliOpts.single
    ? 1
    : (cliOpts.count ?? fileCfg.count);

  if (requestedCount !== undefined && (!Number.isInteger(requestedCount) || requestedCount < 1)) {
    throw new Error(`Invalid --count "${requestedCount}". Expected a positive integer.`);
  }

  const hasCustomFlags = Boolean(
    explicitSpecs.length > 0 ||
    requestedCount !== undefined ||
    defaultTypeStr !== undefined ||
    cliOpts.serialStart !== undefined ||
    fileCfg.serialStart !== undefined ||
    cliOpts.defaultFw !== undefined ||
    fileCfg.defaultFw !== undefined ||
    fileCfg.fw !== undefined
  );

  // Pure default: preserve exact original 3-device configuration
  if (!hasCustomFlags) {
    return {
      host,
      basePort,
      devices: DEVICE_CONFIGS.map((cfg) => ({
        ...cfg,
        port: basePort + cfg.portOffset,
        channels: cfg.channels.map((c) => ({ ...c })),
      })),
    };
  }

  // Reserve explicitly requested ports & serials so auto-allocation never collides
  const usedPorts = new Set();
  const usedSerials = new Set();
  for (const spec of explicitSpecs) {
    if (spec.port !== undefined) {
      validatePort(spec.port, spec.name || 'device');
      if (usedPorts.has(spec.port)) {
        throw new Error(`Duplicate port ${spec.port} specified across devices.`);
      }
      usedPorts.add(spec.port);
    }
    if (spec.serial !== undefined) {
      validateSerial(spec.serial, spec.name || 'device');
      usedSerials.add(spec.serial);
    }
  }

  let nextPort = basePort;
  const allocPort = () => {
    while (usedPorts.has(nextPort)) nextPort++;
    validatePort(nextPort, 'auto-allocated device');
    usedPorts.add(nextPort);
    return nextPort++;
  };

  let nextSerial = serialStart;
  const allocSerial = () => {
    while (usedSerials.has(nextSerial)) nextSerial++;
    validateSerial(nextSerial, 'auto-allocated device');
    usedSerials.add(nextSerial);
    return nextSerial++;
  };

  const totalCount = explicitSpecs.length > 0
    ? Math.max(explicitSpecs.length, requestedCount ?? explicitSpecs.length)
    : (requestedCount ?? 3);

  const devices = [];

  for (let i = 0; i < totalCount; i++) {
    const spec = explicitSpecs[i] || {};
    const typeInfo = spec.type !== undefined || spec.identification !== undefined
      ? resolveDeviceType(spec.type ?? spec.identification)
      : defaultType;
    const fwInfo = spec.fw !== undefined || spec.fwString !== undefined
      ? parseFirmware(spec.fw ?? spec.fwString)
      : defaultFw;
    const port = spec.port !== undefined ? spec.port : allocPort();
    const serial = spec.serial !== undefined ? spec.serial : allocSerial();
    const fallbackProfile = PROFILE_CYCLE[i % PROFILE_CYCLE.length];
    const channels = resolveChannels(spec.channels, fallbackProfile);
    const defaultName = i === 0
      ? `SUTO ${typeInfo.model}`
      : `SUTO ${typeInfo.model} #${i + 1}`;
    const name = spec.name || defaultName;
    const seed = spec.seed !== undefined ? Number(spec.seed) : Number((i * 2.55).toFixed(2));

    devices.push({
      port,
      portOffset: port - basePort,
      serial,
      name,
      identification: typeInfo.identification,
      model: typeInfo.model,
      fwString: fwInfo.fwString,
      fwByte: fwInfo.fwByte,
      hwVersion: spec.hwVersion || '1.0',
      caliDate: spec.caliDate || '2025-06-15',
      seed,
      channels,
    });
  }

  return { host, basePort, devices };
}

function printHelp() {
  const models = Object.entries(DEVICE_TYPES)
    .map(([name, id]) => `${name} (0x${id.toString(16)})`)
    .join(', ');

  console.log(`
SUTO Multi-Device Simulator (CS-Bus over Ethernet TCP)

Usage:
  npm run sim:s331 -- [options]
  node scripts/s331-simulator.mjs [options]

Options:
  -p, --port <num>          Base TCP port (default: 502, env: S331_PORT)
      --host <addr>         Bind host address (default: 0.0.0.0)
  -n, --count <num>         Number of devices to launch (default: 3)
      --single              Shortcut for --count 1 (Device 1 only)
  -t, --type <model|hex>    Default device type for auto-generated devices (default: S331)
      --serial-start <num>  Starting serial number for auto-generated devices (default: 12344321)
      --fw <ver>            Default firmware version, e.g. 1.80 or 1.50 (default: 1.80)
  -d, --device <spec>       Define a specific device (repeatable). Format: key=value,...
                            Keys: type, serial, name, port, channels, fw, hw, cali
                            channels: 1..32 or preset (full, basic, flow, dewpoint, power)
  -c, --config <path.json>  Load device fleet from a JSON config file
      --selftest            Run built-in protocol & CLI verification and exit
  -h, --help                Show this help message

Examples:
  # Default 3 S331 devices on ports 502, 503, 504
  npm run sim:s331

  # Launch 6 devices on ports 1502..1507
  npm run sim:s331 -- --port 1502 --count 6

  # Launch 5 S330 devices starting at serial 20260001
  npm run sim:s331 -- --port 1502 --count 5 --type S330 --serial-start 20260001

  # Mix custom devices + auto-generated filler devices up to --count 4
  npm run sim:s331 -- --port 1502 --count 4 \\
    --device "type=S330,serial=88001122,name=Main-Header" \\
    --device "type=S551-P4,serial=99002233,channels=5,port=1600"

  # Launch ONLY explicitly defined devices (omit --count)
  npm run sim:s331 -- --port 1502 \\
    --device "type=S331,serial=50199615,channels=full" \\
    --device "type=DP500,serial=50199616,name=Dryer-1,channels=dewpoint"

  # Load a reusable JSON fleet config
  npm run sim:s331 -- --config ./sim-fleet.json

Supported Device Types (or pass any hex/decimal ID like 0x1064):
  ${models}
`);
}

// ---------------------------------------------------------------------------
// Device Simulator Instance Factory
// ---------------------------------------------------------------------------

function buildChannelStruct(ch, devName) {
  const s = Buffer.alloc(204);
  s[0] = ch.no; // logical channel number
  putStr(s, 1, 21, devName); // device description
  putStr(s, 22, 21, 'MP001'); // sub-device description
  putStr(s, 43, 21, ch.sensor); // sensor description
  putStr(s, 64, 21, ch.desc); // channel description
  s[85] = ch.resolution;
  s[86] = ch.unitIdx;
  s.write('', 87);
  s.writeInt32LE(1, 99); // device id
  s.writeInt32LE(1, 103); // sub device id
  const sensorId = ch.sensor === 'SUTO standard' ? 1
    : ch.desc === 'Temperature' ? 2
    : ch.desc === 'Pressure' ? 3
    : ch.desc === 'Dew Point' ? 5
    : ch.desc.startsWith('Current') ? 4
    : 1;
  s.writeInt32LE(sensorId, 107);
  s.writeInt32LE(ch.no, 111);
  s[115] = 1;
  s[116] = 1;
  s[138] = 0;
  s[196] = 0;
  return s;
}

function buildSessions(channelsCount) {
  const now = Math.floor(Date.now() / 1000);
  return [
    {
      name: 'LOG0000',
      firstSample: now - 14 * DAY,
      samples: SESSION_SAMPLES,
      channelsCount,
      recording: false,
      description: 'Compressed air monitoring session 1',
    },
    {
      name: 'LOG0001',
      firstSample: now - 7 * DAY,
      samples: SESSION_SAMPLES,
      channelsCount,
      recording: true,
      description: 'Compressed air monitoring session 2',
    },
  ];
}

export function createDeviceHandler(config) {
  const typeInfo = config.identification !== undefined
    ? resolveDeviceType(config.identification)
    : resolveDeviceType(config.type);
  const fwInfo = config.fwString !== undefined && config.fwByte !== undefined
    ? { fwString: config.fwString, fwByte: config.fwByte }
    : parseFirmware(config.fw ?? config.fwString);

  const dev = {
    addr: 1,
    busVersion: 2,
    identification: typeInfo.identification,
    model: config.model || typeInfo.model,
    fwByte: fwInfo.fwByte,
    fwString: fwInfo.fwString,
    hwVersion: config.hwVersion || '1.0',
    serial: config.serial,
    name: config.name,
    caliDate: config.caliDate || '2025-06-15',
  };

  const channels = config.channels;
  const channelStructs = channels.map((ch) => buildChannelStruct(ch, dev.name));
  const sessions = buildSessions(channels.length);
  const seed = config.seed ?? 0;
  const screenshots = [2 * DAY, 1 * DAY, 2 * 3600].map((age, i) => {
    const bytes = makeBmp(i * 1.7 + seed, channels);
    return { name: tsName(new Date(Date.now() - age * 1000)), bytes, size: bytes.length };
  });

  // Coupled compressed-air model (DN40 pipe) so Flow, Velocity, Consumption,
  // Temperature, and Pressure behave consistently at any timestamp t.
  const PIPE_AREA_DN40 = Math.PI * 0.02 * 0.02; // ~0.001257 m^2
  const devDrift = (Math.sin(seed * 1.37) + 1) * 0.5;
  const qBase = config.serial === 12344321 ? 115.0
    : config.serial === 12344322 ? 85.0
    : config.serial === 12344323 ? 165.0
    : 75.0 + devDrift * 120.0;
  const flowHarmonics = [
    { amp: qBase * 0.32, omega: 1 / 2400, phase: seed },
    { amp: qBase * 0.15, omega: 1 / 180, phase: seed * 1.3 },
    { amp: 3.0, omega: 1 / 37, phase: seed * 2.1 },
  ];

  function flowAt(t) {
    let q = qBase;
    for (const h of flowHarmonics) {
      q += h.amp * Math.sin(h.omega * t + h.phase);
    }
    return Math.max(20.0, q);
  }

  function consumptionAt(t) {
    const t0 = sessions[0].firstSample;
    let integral = qBase * (t - t0);
    for (const h of flowHarmonics) {
      integral -= (h.amp / h.omega) * (Math.cos(h.omega * t + h.phase) - Math.cos(h.omega * t0 + h.phase));
    }
    return 184320 + Math.floor(seed * 1200) + integral / 3600;
  }

  function pressureAt(t, q) {
    const pBase = config.serial === 12344321 ? 7.05
      : config.serial === 12344322 ? 7.25
      : config.serial === 12344323 ? 6.85
      : 6.8 + devDrift * 0.6;
    return pBase - 0.004 * (q - qBase) + 0.15 * Math.sin(t / 180 + seed) + 0.03 * Math.sin(t / 41);
  }

  function temperatureAt(t, q) {
    const tBase = config.serial === 12344321 ? 31.5
      : config.serial === 12344322 ? 30.2
      : config.serial === 12344323 ? 33.4
      : 29.5 + devDrift * 4.5;
    return tBase + 0.02 * (q - qBase) + 2.2 * Math.sin(t / 1800 + seed) + 0.15 * Math.sin(t / 331);
  }

  function channelValue(ch, t) {
    const s = seed;
    const drift = ((Math.sin(s * 1.37 + ch.no * 0.7) + 1) * 0.5); // deterministic 0..1 per device/ch
    switch (ch.desc) {
      case 'Flow':
        return flowAt(t);
      case 'Velocity': {
        const q = flowAt(t);
        const p = pressureAt(t, q);
        const temp = temperatureAt(t, q);
        return ((q / 3600) / PIPE_AREA_DN40) * (1.013 / (p + 1.013)) * ((temp + 273.15) / 293.15);
      }
      case 'Consumption':
        return consumptionAt(t);
      case 'Temperature':
        return temperatureAt(t, flowAt(t));
      case 'Pressure':
        return pressureAt(t, flowAt(t));
      case 'Dew Point':
        return (-46.0 + drift * 10.0) + 4.5 * Math.sin(t / 900 + s);
      case 'Current A':
        return (10.5 + drift * 4.0) + 2.8 * Math.sin(t / 240 + s) + 0.4 * Math.sin(t / 17);
      case 'Current B':
        return (10.2 + drift * 4.0) + 2.6 * Math.sin(t / 240 + s + (2 * Math.PI) / 3) + 0.3 * Math.sin(t / 19);
      case 'Current C':
        return (10.4 + drift * 4.0) + 2.7 * Math.sin(t / 240 + s + (4 * Math.PI) / 3) + 0.35 * Math.sin(t / 23);
      default:
        return 10.0 + drift * 50.0 + 5.0 * Math.sin(t / 300 + s + ch.no);
    }
  }

  function sysInfoReply(act) {
    switch (act) {
      case 0x03: return u32(dev.serial);
      case 0x07: { const b = Buffer.alloc(2); b.writeUInt16LE(dev.identification, 0); return b; }
      case 0x09: return str(dev.hwVersion);
      case 0x0b: return str(dev.caliDate);
      case 0x23: return Buffer.from([channels.length]);
      case 0x39: return str(dev.fwString);
      case 0x51: return str(dev.name);
      default: return null;
    }
  }

  function onlineValues(start, count) {
    const t = Date.now() / 1000;
    const out = Buffer.alloc(count * 7);
    for (let i = 0; i < count; i++) {
      const no = start + i;
      const ch = channels.find((c) => c.no === no);
      const off = i * 7;
      if (!ch) {
        out[off + 6] = 0x04; // invalid
        continue;
      }
      const v = channelValue(ch, t);
      if (CONSUMPTION_UNITS.has(ch.unitIdx)) {
        out.writeUInt32LE(Math.max(0, Math.floor(v)), off);
      } else {
        out.writeFloatLE(v, off);
      }
      out[off + 4] = ch.resolution;
      out[off + 5] = ch.unitIdx;
      out[off + 6] = 0x00; // normal
    }
    return out;
  }

  function channelSettings(start, count) {
    const parts = [];
    for (let no = start; no < start + count; no++) {
      const idx = channels.findIndex((c) => c.no === no);
      if (idx >= 0) parts.push(channelStructs[idx]);
      else {
        const empty = Buffer.alloc(204);
        empty[0] = 0xff;
        parts.push(empty);
      }
    }
    return Buffer.concat(parts);
  }

  function fileList(ctrl) {
    const sess = ctrl === 0 ? sessions : sessions.slice(10);
    const entries = sess.map((s) => {
      const e = Buffer.alloc(161);
      putStr(e, 0, 12, s.name);
      e.writeBigInt64LE(BigInt(s.firstSample), 12);
      e.writeUInt32LE(s.samples, 20);
      e[24] = channels.length;
      e.writeUInt32LE(s.recording ? 1 : 0, 25);
      e.writeUInt32LE(LOG_INTERVAL, 29);
      putStr(e, 33, 128, s.description);
      return e;
    });
    return Buffer.concat([Buffer.from([entries.length]), ...entries]);
  }

  function findScreenshot(rawName) {
    let name = String(rawName).replace(/\0+$/, '').trim();
    if (name.toLowerCase().endsWith('.png.bmp')) name = name.slice(0, -4);
    let hit = screenshots.find((s) => s.name === name);
    if (!hit && name.toLowerCase().endsWith('.bmp')) {
      const stripped = name.slice(0, -4);
      hit = screenshots.find((s) => s.name === stripped);
    }
    return hit;
  }

  function handlePayload(p) {
    // Discovery: payload 'A' (0x41)
    if (p.length === 1 && p[0] === 0x41) {
      return Buffer.concat([
        Buffer.from([dev.busVersion, dev.identification & 0xff, dev.identification >> 8, dev.fwByte]),
        u32(dev.serial),
      ]);
    }

    if (p[0] === CTY_SYS && p[1] === SUB_NONE) {
      const r = sysInfoReply(p[2]);
      if (r) return r;
    }

    // Channel settings: 0x02 standard + 0x0B transformed
    if (p[0] === CTY_MEAS && p[1] === 0x02 && (p[2] === 0x02 || p[2] === 0x0b) && p.length >= 5) {
      return channelSettings(p[3], p[4]);
    }

    // Online values: [04 01 01 start count]
    if (p[0] === CTY_MEAS && p[1] === 0x01 && p[2] === 0x01 && p.length >= 5) {
      return onlineValues(p[3], p[4]);
    }

    // Logger status [03 01 act]
    if (p[0] === CTY_LOGGER && p[1] === SCTY_LOG) {
      const cur = sessions[sessions.length - 1];
      switch (p[2]) {
        case 0x01: return Buffer.from([1]);
        case 0x02: return u32(cur.samples);
        case 0x03: return Buffer.concat([u32(cur.firstSample), u32(cur.firstSample + (cur.samples - 1) * LOG_INTERVAL)]);
        case 0x0c: return u32(LOG_INTERVAL);
      }
    }

    // Logger file access [03 FF act ...]
    if (p[0] === CTY_LOGGER && p[1] === SUB_NONE) {
      if (p[2] === 0x04) return Buffer.from(ACCESS_CODE);
      if (p[2] === 0x12) return u32(sessions.length);
      if (p[2] === 0x07 && p.length >= 8) return fileList(p[5]);
      if (p[2] === 0x0c) return Buffer.alloc(0);
    }

    // Device screenshots [09 08 act ...]
    if (p[0] === CTY_DEVICE && p[1] === 0x08) {
      switch (p[2]) {
        case 0x0d: return u32(screenshots.length);
        case 0x0e: {
          const startIdx = p.readUInt32LE(3);
          const batch = p.readUInt32LE(7);
          const items = screenshots.slice(startIdx, startIdx + batch);
          return Buffer.concat(items.map((s) => {
            const e = Buffer.alloc(59);
            e.writeUInt32LE(s.size, 0);
            putStr(e, 4, 55, s.name);
            return e;
          }));
        }
        case 0x0f: {
          const nameRaw = p.subarray(11, 11 + 55);
          const hit = findScreenshot(nameRaw);
          if (!hit) return { error: COMM_INVALID_COMMAND_BYTE };
          const off = p.readUInt32LE(3);
          return hit.bytes.subarray(off);
        }
        case 0x11: return Buffer.alloc(0);
      }
    }

    return { error: COMM_INVALID_COMMAND_BYTE };
  }

  return { dev, channels, sessions, screenshots, handlePayload };
}

function describe(p) {
  const h = (b) => (b ?? 0).toString(16).padStart(2, '0');
  if (p.length === 1 && p[0] === 0x41) return 'discovery';
  if (p.length < 3) return `raw ${[...p].map(h).join(' ')}`;
  const names = {
    '0103': 'sys/serial', '0107': 'sys/device-id', '0109': 'sys/hw', '010b': 'sys/cali',
    '0123': 'sys/max-channels', '0139': 'sys/fw', '0151': 'sys/name',
    '0402': `ch-settings(0x${h(p[2])}) ${p[3] ?? '?'}..${(p[3] ?? 0) + (p[4] ?? 0) - 1}`,
    '0401': `online-values ${p[3] ?? '?'}..${(p[3] ?? 0) + (p[4] ?? 0) - 1}`,
    '0301': `log-status/0x${h(p[2])}`,
    '0304': 'log/access-code', '0312': 'log/file-count',
    '0307': 'log/file-list', '030c': 'log/finished',
    '090d': 'img/count', '090e': 'img/info', '090f': 'img/read', '0911': 'img/close',
  };
  return names[`${h(p[0])}${h(p[1])}`] || 'unknown';
}

// ---------------------------------------------------------------------------
// TCP Server Creation
// ---------------------------------------------------------------------------

function startDeviceServer(deviceHandler, port, host, log = () => {}) {
  const { dev, handlePayload } = deviceHandler;

  const server = net.createServer((socket) => {
    let rest = Buffer.alloc(0);
    log(`[${dev.name}:${port}] client connected ${socket.remoteAddress}`);

    socket.on('data', (chunk) => {
      rest = Buffer.concat([rest, chunk]);
      let frames;
      try {
        [frames, rest] = extractFrames(rest);
      } catch (e) {
        log(`[${dev.name}:${port}] frame error: ${e.message}`);
        socket.write(packPacket(dev.addr, Buffer.from([COMM_CHECKSUM_ERROR_BYTE])));
        rest = Buffer.alloc(0);
        return;
      }
      for (const f of frames) {
        const expect = checksum(f.raw, f.raw.length - 2);
        if (f.raw[f.raw.length - 2] !== expect) {
          log(`[${dev.name}:${port}] checksum mismatch`);
          socket.write(packPacket(dev.addr, Buffer.from([COMM_CHECKSUM_ERROR_BYTE])));
          continue;
        }
        const label = describe(f.payload);
        const result = handlePayload(f.payload);
        if (result && result.error !== undefined) {
          log(`[${dev.name}:${port}] ← ${label}  → error 0x${result.error.toString(16)}`);
          socket.write(packPacket(dev.addr, Buffer.from([result.error])));
        } else {
          const reply = packFrames(dev.addr, result || Buffer.alloc(0));
          log(`[${dev.name}:${port}] ← ${label}  → ${reply.length} B`);
          socket.write(reply);
        }
      }
    });

    socket.on('error', (e) => log(`[${dev.name}:${port}] client error: ${e.message}`));
    socket.on('close', () => log(`[${dev.name}:${port}] client disconnected`));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      server.on('error', (e) => log(`[${dev.name}:${port}] server error: ${e.message}`));
      resolve(server);
    });
  });
}

// ---------------------------------------------------------------------------
// Main Multi-Device Launcher & Banner
// ---------------------------------------------------------------------------

function formatPortSummary(ports) {
  if (ports.length <= 5) return ports.join(', ');
  return `${ports.slice(0, 3).join(', ')} … ${ports[ports.length - 1]} (${ports.length} ports)`;
}

function printMultiBanner(servers, host) {
  const W = 76;
  const line = (text = '') => `  │  ${text.slice(0, W - 4).padEnd(W - 4)}  │`;
  const title = `SUTO Multi-Device Simulator (${servers.length} Simulator${servers.length === 1 ? '' : 's'} Active)`;
  const portsText = formatPortSummary(servers.map((s) => s.port));

  console.log('');
  console.log(`  ┌${'─'.repeat(W)}┐`);
  console.log(line(title));
  console.log(`  ├${'─'.repeat(W)}┤`);
  servers.forEach(({ dev, port, channels }) => {
    const idHex = `0x${dev.identification.toString(16).padStart(4, '0')}`;
    const chNames = channels.map((c) => c.desc).join(', ');
    console.log(
      line(
        `Port ${String(port).padEnd(5)} │ ${dev.name.slice(0, 16).padEnd(16)} │ ${dev.model} (${idHex}) │ SN ${dev.serial}`
      )
    );
    console.log(
      line(
        `           FW ${dev.fwString} · ${channels.length}ch: ${chNames}`
      )
    );
  });
  console.log(`  ├${'─'.repeat(W)}┤`);
  console.log(line(`Host: ${host}   │   Ports: ${portsText}`));
  console.log(line(`In Sensor Manager: '+ Connect Device' → 'Ethernet TCP' → 127.0.0.1:<port>`));
  console.log(`  └${'─'.repeat(W)}┘`);
  console.log('  Press Ctrl+C to stop all simulator servers.\n');
}

// ---------------------------------------------------------------------------
// Selftest Client (Protocol & CLI Verification)
// ---------------------------------------------------------------------------

export function deframe(raw) {
  if (raw.length < 5) throw new Error('too short');
  const firstLen = raw[1];
  if (raw.length === firstLen) {
    const ck = checksum(raw, firstLen - 2);
    if (raw[firstLen - 2] !== ck) throw new Error('single-frame checksum mismatch');
    if (raw[2] !== COMM_SUCCESSFUL_CHAR) throw new Error(`bad status 0x${raw[2].toString(16)}`);
    return { payload: raw.subarray(3, firstLen - 2), lastFrameLen: firstLen };
  }
  let out = Buffer.alloc(0);
  let off = 0;
  let lastLen = 0;
  let idx = 0;
  while (off < raw.length) {
    const len = raw[off + 1];
    if (len < 4) throw new Error(`bad frame len ${len}`);
    if (off + len > raw.length) throw new Error('truncated frame');
    const frame = raw.subarray(off, off + len);
    if (frame[len - 2] !== checksum(frame, len - 2)) throw new Error(`frame ${idx} checksum mismatch`);
    if (idx === 0) {
      if (frame[2] !== COMM_SUCCESSFUL_CHAR) throw new Error('first frame status not >');
      out = Buffer.concat([out, frame.subarray(3, len - 2)]);
    } else {
      out = Buffer.concat([out, frame.subarray(2, len - 2)]);
    }
    lastLen = len;
    off += len;
    idx++;
  }
  return { payload: out, lastFrameLen: lastLen };
}

async function queryDevice(handler) {
  const server = await startDeviceServer(handler, 0, '127.0.0.1', () => {});
  const { port } = server.address();
  const sock = net.connect(port, '127.0.0.1');
  await new Promise((r) => sock.once('connect', r));
  let rxBuf = Buffer.alloc(0);
  const pending = [];
  sock.on('data', (c) => {
    rxBuf = Buffer.concat([rxBuf, c]);
    let off = 0;
    while (off + 2 <= rxBuf.length) {
      const len = rxBuf[off + 1];
      if (len < 4 || rxBuf.length < off + len) return;
      if (len < 192) {
        const data = rxBuf;
        rxBuf = Buffer.alloc(0);
        pending.shift()?.(data);
        return;
      }
      off += len;
    }
  });

  const cmd = async (payload, addr = handler.dev.addr) => {
    sock.write(packPacket(addr, payload));
    const raw = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 5000);
      pending.push((data) => {
        clearTimeout(timer);
        resolve(data);
      });
    });
    return deframe(raw);
  };

  return {
    cmd,
    close: () => {
      sock.destroy();
      server.close();
    },
  };
}

export async function runSelftest() {
  let pass = 0;
  let fail = 0;
  const ok = (name, cond, detail = '') => {
    if (cond) {
      pass++;
      console.log(`  ✓ ${name}`);
    } else {
      fail++;
      console.error(`  ✗ ${name} ${detail}`);
    }
  };

  console.log('\nSUTO Multi-Device Simulator Selftest\n===================================');

  // 1. Default Device 1 protocol checks
  const client1 = await queryDevice(createDeviceHandler(DEVICE_CONFIGS[0]));
  try {
    const { payload, lastFrameLen } = await client1.cmd(Buffer.from([0x41]), 0);
    ok('discovery: frame ≥ 11 bytes', lastFrameLen >= 11);
    ok('discovery: bus version', payload[0] === DEV.busVersion);
    ok('discovery: identification = 0x1065', payload.readUInt16LE(1) === 0x1065);
    ok('discovery: serial in frame', payload.readUInt32LE(4) === DEV.serial);

    const sn = await client1.cmd(Buffer.from([CTY_SYS, SUB_NONE, 0x03]));
    ok('serial = 12344321', sn.payload.readUInt32LE(0) === 12344321);
    const nm = await client1.cmd(Buffer.from([CTY_SYS, SUB_NONE, 0x51]));
    ok('device name = "SUTO S331"', nm.payload.toString().trim() === 'SUTO S331');
    const mc = await client1.cmd(Buffer.from([CTY_SYS, SUB_NONE, 0x23]));
    ok('max channel count = 8', mc.payload[0] === 8);
  } finally {
    client1.close();
  }

  // 2. CLI plan builder & custom device checks
  {
    const defPlan = buildDevicePlan(parseCliArgs([]), {});
    ok('default plan has 3 devices on 502..504',
      defPlan.devices.length === 3 &&
      defPlan.devices[0].port === 502 &&
      defPlan.devices[1].port === 503 &&
      defPlan.devices[2].port === 504 &&
      defPlan.devices[0].serial === 12344321
    );

    const customPlan = buildDevicePlan(
      parseCliArgs([
        '--port', '1502',
        '--count', '4',
        '--type', 'S330',
        '--serial-start', '20260001',
        '--device', 'type=S551-P4,serial=99001122,name=Custom-S551,channels=5,fw=1.50,port=1600',
        '--device', 'type=0x1080,serial=88002233,channels=basic',
      ]),
      {}
    );
    ok('custom plan builds 4 devices', customPlan.devices.length === 4);
    ok('device[0] uses explicit port 1600, type 0x1066, serial 99001122, fw 1.50',
      customPlan.devices[0].port === 1600 &&
      customPlan.devices[0].identification === 0x1066 &&
      customPlan.devices[0].serial === 99001122 &&
      customPlan.devices[0].fwString === '1.50' &&
      customPlan.devices[0].fwByte === 150 &&
      customPlan.devices[0].channels.length === 5
    );
    ok('device[1] auto-port 1502, raw hex type 0x1080 (DP500), 3ch',
      customPlan.devices[1].port === 1502 &&
      customPlan.devices[1].identification === 0x1080 &&
      customPlan.devices[1].model === 'DP500' &&
      customPlan.devices[1].channels.length === 3
    );
    ok('device[2..3] auto-filled as S330 with incrementing serials & ports',
      customPlan.devices[2].identification === 0x1064 &&
      customPlan.devices[2].port === 1503 &&
      customPlan.devices[2].serial === 20260001 &&
      customPlan.devices[3].port === 1504 &&
      customPlan.devices[3].serial === 20260002
    );

    // Verify custom device over real TCP
    const client2 = await queryDevice(createDeviceHandler(customPlan.devices[0]));
    try {
      const disc = await client2.cmd(Buffer.from([0x41]), 0);
      ok('custom TCP discovery: identification = 0x1066', disc.payload.readUInt16LE(1) === 0x1066);
      ok('custom TCP discovery: fwByte = 150 (1.50)', disc.payload[3] === 150);
      ok('custom TCP discovery: serial = 99001122', disc.payload.readUInt32LE(4) === 99001122);
      const idReply = await client2.cmd(Buffer.from([CTY_SYS, SUB_NONE, 0x07]));
      ok('custom TCP sys/device-id = 0x1066', idReply.payload.readUInt16LE(0) === 0x1066);
      const fwReply = await client2.cmd(Buffer.from([CTY_SYS, SUB_NONE, 0x39]));
      ok('custom TCP sys/fw = "1.50"', fwReply.payload.toString().trim() === '1.50');
    } finally {
      client2.close();
    }
  }

  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}: ${pass} passed, ${fail} failed\n`);
  process.exitCode = fail === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Entrypoint (only when executed directly)
// ---------------------------------------------------------------------------

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  let cliOpts;
  try {
    cliOpts = parseCliArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`\n  ✗ ${e.message}\n`);
    process.exit(1);
  }

  if (cliOpts.help) {
    printHelp();
    process.exit(0);
  }

  if (cliOpts.selftest) {
    runSelftest().catch((e) => {
      console.error('selftest crashed:', e);
      process.exitCode = 1;
    });
  } else {
    let plan;
    try {
      plan = buildDevicePlan(cliOpts);
    } catch (e) {
      console.error(`\n  ✗ ${e.message}\n`);
      process.exit(1);
    }

    const logFn = (msg) => {
      const t = new Date().toISOString().slice(11, 19);
      console.log(`[${t}] ${msg}`);
    };

    Promise.all(
      plan.devices.map((cfg) => {
        const handler = createDeviceHandler(cfg);
        return startDeviceServer(handler, cfg.port, plan.host, logFn).then((srv) => ({
          server: srv,
          dev: handler.dev,
          port: cfg.port,
          channels: handler.channels,
        }));
      })
    )
      .then((runningServers) => {
        printMultiBanner(runningServers, plan.host);
      })
      .catch((e) => {
        if (e.code === 'EACCES' || e.code === 'EPERM') {
          const script = fileURLToPath(import.meta.url);
          console.error(`
  ✗ Cannot bind ports below 1024:
    To listen on ${plan.basePort}+ without root on Linux, run with sudo or use --port 1502:
        sudo -E env "PATH=$PATH" ${process.execPath} ${script}
        npm run sim:s331 -- --port 1502
`);
        } else if (e.code === 'EADDRINUSE') {
          console.error(`
  ✗ Port is already in use. Stop the other process or pass --port <port>:
        npm run sim:s331 -- --port 1502
`);
        } else {
          console.error(`  ✗ Simulator failed to start: ${e.message}`);
        }
        process.exit(1);
      });
  }
}
