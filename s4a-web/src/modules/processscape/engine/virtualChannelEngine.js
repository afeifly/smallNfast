/**
 * Virtual Channel Engine
 *
 * Evaluates user-defined virtual channels in real time from live physical
 * channel measurements. Supports:
 *   1. 'formula'   — Safe arithmetic expressions referencing existing channels
 *                    by token (e.g. `({chA} - {chB}) * 1.5 + 10`)
 *   2. 'totalizer' — Time-integration over a source channel (e.g. m³/h -> m³)
 *   3. 'compare'   — Two-channel comparison (diff, abs_diff, ratio_pct, loss_pct)
 *
 * Inspired by SUTO DS310 VirtualPanel / VirtualComparePanel with extended
 * industrial compressed-air presets and safe expression parsing (no eval).
 */

import { getSavedDevices, getLocations } from './sensorManagerStorage';

const TOTALIZER_STORAGE_KEY = 'ps_virtual_totalizer_state_v1';

// In-memory cache of totalizer accumulators: { [virtualChannelId]: { value, lastTsMs } }
let totalizerState = loadTotalizerState();

function loadTotalizerState() {
  try {
    const raw = localStorage.getItem(TOTALIZER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (_) {
    // ignore storage errors
  }
  return {};
}

function saveTotalizerState() {
  try {
    localStorage.setItem(TOTALIZER_STORAGE_KEY, JSON.stringify(totalizerState));
  } catch (_) {
    // ignore storage errors
  }
}

export function resetTotalizerState(channelId = null) {
  if (channelId) {
    delete totalizerState[String(channelId)];
  } else {
    totalizerState = {};
  }
  saveTotalizerState();
}

// ---------------------------------------------------------------------------
// Industrial Presets
// ---------------------------------------------------------------------------

export const VIRTUAL_CHANNEL_MODES = {
  FORMULA: 'formula',
  TOTALIZER: 'totalizer',
  COMPARE: 'compare',
};

export const COMPARE_OPERATIONS = [
  { id: 'diff', label: 'Difference (A - B)', formulaLabel: 'A - B' },
  { id: 'abs_diff', label: 'Absolute Difference |A - B|', formulaLabel: '|A - B|' },
  { id: 'ratio_pct', label: 'Ratio / Efficiency (A / B × 100%)', formulaLabel: '(A / B) × 100' },
  { id: 'loss_pct', label: 'Loss / Leakage ((A - B) / A × 100%)', formulaLabel: '((A - B) / A) × 100' },
];

export const VIRTUAL_CHANNEL_PRESETS = [
  {
    id: 'custom_formula',
    name: 'Formula (f(x)) — Custom Arithmetic',
    mode: VIRTUAL_CHANNEL_MODES.FORMULA,
    defaultName: 'Virtual Channel',
    defaultUnit: '',
    defaultResolution: 2,
    description: 'Build an arithmetic expression (+, -, *, /, parentheses) from existing channels.',
  },
  {
    id: 'flow_totalizer',
    name: 'Totalizer (∫ dt) — Time Integration',
    mode: VIRTUAL_CHANNEL_MODES.TOTALIZER,
    timeBaseSec: 3600,
    defaultName: 'Total Consumption',
    defaultUnit: 'm³',
    defaultResolution: 1,
    matchHints: ['flow'],
    description: 'Integrate a rate channel (e.g. m³/h or kW) over time into cumulative total (m³ or kWh).',
  },
  {
    id: 'custom_compare',
    name: 'Compare (A vs B) — Diff / Ratio / Loss',
    mode: VIRTUAL_CHANNEL_MODES.COMPARE,
    compareOp: 'diff',
    defaultName: 'Channel Compare',
    defaultUnit: '',
    defaultResolution: 2,
    description: 'Compare two channels (Difference, Absolute Difference, Ratio %, or Loss %).',
  },
  {
    id: 'diff_pressure',
    name: 'Preset: Differential Pressure (ΔP = P1 − P2)',
    mode: VIRTUAL_CHANNEL_MODES.COMPARE,
    compareOp: 'diff',
    defaultName: 'Differential Pressure',
    defaultUnit: 'bar',
    defaultResolution: 2,
    matchHints: ['pressure', 'pressure'],
    description: 'Monitor pressure drop across filters or dryers (Inlet P1 − Outlet P2).',
  },
  {
    id: 'three_phase_power',
    name: 'Preset: 3-Phase Active Power (kW)',
    mode: VIRTUAL_CHANNEL_MODES.FORMULA,
    defaultName: 'Total Power',
    defaultUnit: 'kW',
    defaultResolution: 2,
    // √3 * 400V * I_avg * 0.85 PF / 1000 ≈ 0.5889 * (IA + IB + IC) / 3 = 0.1963 * (IA + IB + IC)
    templateFormula: (refs) => {
      if (refs.length >= 3) {
        return `(${refs[0]} + ${refs[1]} + ${refs[2]}) * 0.1963`;
      }
      if (refs.length >= 1) {
        return `${refs[0]} * 0.5889`;
      }
      return '';
    },
    matchHints: ['current a', 'current b', 'current c'],
    description: 'Estimate 3-phase power (400V, PF 0.85) from phase currents I_A, I_B, I_C.',
  },
  {
    id: 'specific_power',
    name: 'Preset: Specific Energy (SEC = kW / Flow)',
    mode: VIRTUAL_CHANNEL_MODES.FORMULA,
    defaultName: 'Specific Power',
    defaultUnit: 'kWh/m³',
    defaultResolution: 3,
    templateFormula: (refs) => {
      if (refs.length >= 2) {
        return `${refs[0]} / ${refs[1]}`;
      }
      return '';
    },
    matchHints: ['power', 'flow'],
    description: 'Compressor efficiency KPI: Power (kW) divided by Flow (m³/h).',
  },
  {
    id: 'leakage_ratio',
    name: 'Preset: Leakage / Loss Ratio (%)',
    mode: VIRTUAL_CHANNEL_MODES.COMPARE,
    compareOp: 'loss_pct',
    defaultName: 'Air Loss %',
    defaultUnit: '%',
    defaultResolution: 1,
    matchHints: ['flow', 'flow'],
    description: 'Percentage difference between header supply flow and downstream demand.',
  },
];

// ---------------------------------------------------------------------------
// Safe Recursive-Descent Arithmetic Parser (no eval / Function)
// ---------------------------------------------------------------------------

/**
 * Tokenize an arithmetic expression containing numbers, operators (+ - * /),
 * parentheses, and `{channelRef}` tokens.
 */
function tokenizeFormula(expr) {
  const tokens = [];
  let i = 0;
  const s = String(expr || '');
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '{') {
      const close = s.indexOf('}', i + 1);
      if (close === -1) {
        throw new Error('Unclosed channel reference "{" in formula.');
      }
      const refId = s.slice(i + 1, close).trim();
      if (!refId) {
        throw new Error('Empty channel reference "{}" in formula.');
      }
      tokens.push({ type: 'REF', value: refId });
      i = close + 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dotCount = 0;
      while (i < s.length && /[0-9.]/.test(s[i])) {
        if (s[i] === '.') dotCount++;
        numStr += s[i];
        i++;
      }
      if (dotCount > 1 || numStr === '.') {
        throw new Error(`Invalid number "${numStr}" in formula.`);
      }
      tokens.push({ type: 'NUM', value: parseFloat(numStr) });
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
      tokens.push({ type: 'OP', value: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in formula.`);
  }
  return tokens;
}

/**
 * Extract all `{refId}` dependencies referenced by a formula or virtualConfig.
 */
export function extractVirtualDependencies(virtualConfig) {
  if (!virtualConfig) return [];
  const deps = new Set();
  if (virtualConfig.mode === VIRTUAL_CHANNEL_MODES.TOTALIZER) {
    if (virtualConfig.sourceChannelId) deps.add(String(virtualConfig.sourceChannelId));
  } else if (virtualConfig.mode === VIRTUAL_CHANNEL_MODES.COMPARE) {
    if (virtualConfig.channelAId) deps.add(String(virtualConfig.channelAId));
    if (virtualConfig.channelBId) deps.add(String(virtualConfig.channelBId));
  } else if (virtualConfig.formula) {
    try {
      const tokens = tokenizeFormula(virtualConfig.formula);
      for (const tok of tokens) {
        if (tok.type === 'REF') deps.add(tok.value);
      }
    } catch (_) {
      // Fallback regex extraction if formula is partially invalid
      const re = /\{([^}]+)\}/g;
      let m;
      while ((m = re.exec(virtualConfig.formula)) !== null) {
        if (m[1].trim()) deps.add(m[1].trim());
      }
    }
  }
  return Array.from(deps);
}

/**
 * Validate a formula string syntactically (without needing live values).
 * Returns `{ valid: boolean, error?: string, dependencies: string[] }`.
 */
export function validateFormula(formula) {
  try {
    const tokens = tokenizeFormula(formula);
    if (tokens.length === 0) {
      return { valid: false, error: 'Formula cannot be empty.', dependencies: [] };
    }
    // Dry-run parse with dummy value 1.0
    evaluateTokens(tokens, () => 1.0);
    const deps = tokens.filter((t) => t.type === 'REF').map((t) => t.value);
    return { valid: true, dependencies: Array.from(new Set(deps)) };
  } catch (err) {
    return { valid: false, error: err.message || 'Invalid formula', dependencies: [] };
  }
}

function evaluateTokens(tokens, resolveRef) {
  let pos = 0;

  function peek() {
    return tokens[pos] || null;
  }
  function consume() {
    return tokens[pos++];
  }

  function parseExpr() {
    let left = parseTerm();
    while (peek()?.type === 'OP' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parseUnary();
    while (peek()?.type === 'OP' && (peek().value === '*' || peek().value === '/')) {
      const op = consume().value;
      const right = parseUnary();
      if (op === '/') {
        if (right === 0) return NaN;
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.type === 'OP' && peek().value === '-') {
      consume();
      return -parseUnary();
    }
    if (peek()?.type === 'OP' && peek().value === '+') {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) {
      throw new Error('Unexpected end of formula.');
    }
    if (tok.type === 'NUM') {
      consume();
      return tok.value;
    }
    if (tok.type === 'REF') {
      consume();
      const val = resolveRef(tok.value);
      return val;
    }
    if (tok.type === 'OP' && tok.value === '(') {
      consume();
      const val = parseExpr();
      if (peek()?.type !== 'OP' || peek().value !== ')') {
        throw new Error('Missing closing parenthesis ")".');
      }
      consume();
      return val;
    }
    throw new Error(`Unexpected token "${tok.value}" in formula.`);
  }

  const result = parseExpr();
  if (pos < tokens.length) {
    throw new Error(`Unexpected trailing token "${tokens[pos].value}" in formula.`);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Channel Value Resolution & Topological Evaluation
// ---------------------------------------------------------------------------

function isInvalidReading(val) {
  return (
    val === null ||
    val === undefined ||
    typeof val !== 'number' ||
    Number.isNaN(val) ||
    !Number.isFinite(val) ||
    val === -8888 ||
    val === -9999 ||
    val === -8886
  );
}

/**
 * Collect all virtual channels from locations (measurement points) and,
 * for backward compatibility, any legacy virtual channels stored on devices.
 * Returns array of `{ channel, location?, measurementPoint?, device?, sensor? }`.
 */
export function getAllVirtualChannels(devices = null, locations = null) {
  const locs = Array.isArray(locations) ? locations : getLocations();
  const devs = Array.isArray(devices) ? devices : getSavedDevices();
  const list = [];
  const seenIds = new Set();

  (locs || []).forEach((loc) => {
    (loc.measurementPoints || []).forEach((mp) => {
      (mp.channels || []).forEach((ch) => {
        if (ch && ch.isVirtual && ch.virtualConfig) {
          seenIds.add(String(ch.id));
          list.push({ channel: ch, location: loc, measurementPoint: mp });
        }
      });
    });
  });

  (devs || []).forEach((dev) => {
    (dev.sensors || []).forEach((sens) => {
      (sens.channels || []).forEach((ch) => {
        if (ch && ch.isVirtual && ch.virtualConfig && !seenIds.has(String(ch.id))) {
          seenIds.add(String(ch.id));
          list.push({ channel: ch, device: dev, sensor: sens });
        }
      });
    });
  });

  return list;
}

/**
 * Check if a channel ID is referenced by any virtual channel (other than `excludeChannelId`).
 */
export function findDependentVirtualChannels(targetChannelId, devices = null, excludeChannelId = null, locations = null) {
  const targetStr = String(targetChannelId);
  const allVirtual = getAllVirtualChannels(devices, locations);
  return allVirtual.filter(({ channel }) => {
    if (excludeChannelId && String(channel.id) === String(excludeChannelId)) return false;
    const deps = extractVirtualDependencies(channel.virtualConfig);
    return deps.includes(targetStr);
  });
}

/**
 * Expand a `demandedChannels` list with any physical source channels required
 * by virtual channels present in `demandedChannels`.
 */
export function expandDemandedChannelsWithVirtualSources(demandedChannels, devices = null, locations = null) {
  if (!Array.isArray(demandedChannels) || demandedChannels.length === 0) {
    return demandedChannels;
  }
  const devs = Array.isArray(devices) ? devices : getSavedDevices();
  const locs = Array.isArray(locations) ? locations : getLocations();
  const channelById = new Map();
  (devs || []).forEach((dev) => {
    (dev.sensors || []).forEach((sens) => {
      (sens.channels || []).forEach((ch) => {
        if (ch && ch.id) {
          channelById.set(String(ch.id), {
            ...ch,
            device: ch.device || dev.name,
            deviceId: ch.deviceId || dev.id,
            deviceSerial: ch.deviceSerial || dev.serial,
            devicePort: ch.devicePort || dev.connectionConfig?.port,
            sensorName: ch.sensorName || sens.name,
            sensorId: ch.sensorId || sens.id,
          });
        }
      });
    });
  });
  (locs || []).forEach((loc) => {
    (loc.measurementPoints || []).forEach((mp) => {
      (mp.channels || []).forEach((ch) => {
        if (ch && ch.id && !channelById.has(String(ch.id))) {
          channelById.set(String(ch.id), ch);
        }
      });
    });
  });

  const result = [...demandedChannels];
  const seenIds = new Set(
    demandedChannels.map((c) => String(c.id || c.key || c.channel_id || ''))
  );

  const queue = [...demandedChannels];
  const visitedVirtual = new Set();

  while (queue.length > 0) {
    const item = queue.shift();
    const itemId = String(item.id || '');
    const stored = item.isVirtual ? item : channelById.get(itemId);
    if (!stored || !stored.isVirtual || !stored.virtualConfig) continue;
    if (visitedVirtual.has(itemId)) continue;
    visitedVirtual.add(itemId);

    const deps = extractVirtualDependencies(stored.virtualConfig);
    for (const depId of deps) {
      const depCh = channelById.get(depId);
      if (depCh && !seenIds.has(depId)) {
        seenIds.add(depId);
        result.push(depCh);
        queue.push(depCh);
      }
    }
  }

  return result;
}

/**
 * Evaluate a single virtual channel given a `resolveValue(channelId)` function
 * and current timestamp `nowMs`.
 */
export function evaluateSingleVirtualChannel(ch, resolveValue, nowMs = Date.now()) {
  const cfg = ch?.virtualConfig;
  if (!cfg) return null;

  if (cfg.mode === VIRTUAL_CHANNEL_MODES.FORMULA) {
    const tokens = tokenizeFormula(cfg.formula);
    const val = evaluateTokens(tokens, (refId) => {
      const v = resolveValue(refId);
      if (isInvalidReading(v)) return NaN;
      return v;
    });
    return isInvalidReading(val) ? null : val;
  }

  if (cfg.mode === VIRTUAL_CHANNEL_MODES.COMPARE) {
    const a = resolveValue(cfg.channelAId);
    const b = resolveValue(cfg.channelBId);
    if (isInvalidReading(a) || isInvalidReading(b)) return null;
    switch (cfg.compareOp) {
      case 'diff':
        return a - b;
      case 'abs_diff':
        return Math.abs(a - b);
      case 'ratio_pct':
        return b === 0 ? null : (a / b) * 100;
      case 'loss_pct':
        return a === 0 ? null : ((a - b) / a) * 100;
      default:
        return a - b;
    }
  }

  if (cfg.mode === VIRTUAL_CHANNEL_MODES.TOTALIZER) {
    const srcVal = resolveValue(cfg.sourceChannelId);
    const chKey = String(ch.id);
    const prev = totalizerState[chKey];
    const initialVal = Number.isFinite(Number(cfg.initialValue)) ? Number(cfg.initialValue) : 0;
    const timeBase = Number(cfg.timeBaseSec) > 0 ? Number(cfg.timeBaseSec) : 3600;

    if (!prev) {
      totalizerState[chKey] = { value: initialVal, lastTsMs: nowMs };
      saveTotalizerState();
      return initialVal;
    }

    if (isInvalidReading(srcVal)) {
      totalizerState[chKey].lastTsMs = nowMs;
      return prev.value;
    }

    const dtSec = Math.max(0, (nowMs - prev.lastTsMs) / 1000);
    // Cap huge time gaps (e.g. app closed for days) to 60s per step if desired, or integrate actual dt
    const cappedDtSec = Math.min(dtSec, 3600);
    const delta = (srcVal * cappedDtSec) / timeBase;
    const nextVal = prev.value + delta;
    totalizerState[chKey] = { value: nextVal, lastTsMs: nowMs };
    saveTotalizerState();
    return nextVal;
  }

  return null;
}

/**
 * Evaluate all virtual channels against a live telemetry result (`Array` or `{ channels: Array }`),
 * returning the augmented result with computed virtual channel readings appended.
 */
export function evaluateVirtualChannels(rawResult, nowMs = Date.now(), devicesOverride = null, locationsOverride = null) {
  if (!rawResult) return rawResult;
  const isArray = Array.isArray(rawResult);
  const baseList = isArray ? rawResult : (Array.isArray(rawResult.channels) ? rawResult.channels : null);
  if (!baseList) return rawResult;

  const virtualEntries = getAllVirtualChannels(devicesOverride, locationsOverride);
  if (virtualEntries.length === 0) return rawResult;

  // Build value lookup from live measurements
  const valueById = new Map();
  const valueByDevCh = new Map();

  baseList.forEach((item) => {
    if (!item) return;
    const val = item.value !== undefined ? item.value : item.channel_value;
    const numVal = typeof val === 'number' ? val : parseFloat(val);
    if (isInvalidReading(numVal)) return;

    if (item.id !== undefined && item.id !== null) {
      valueById.set(String(item.id), numVal);
    }
    if (item.channel_id !== undefined && item.channel_id !== null) {
      const cidStr = String(item.channel_id);
      if (!valueById.has(cidStr)) {
        valueById.set(cidStr, numVal);
      }
      const devKeys = [
        item.deviceId,
        item.device_id,
        item.serial,
        item.serial_number,
        item.port ? String(item.port) : null,
      ].filter(Boolean);
      devKeys.forEach((dk) => {
        valueByDevCh.set(`${String(dk).toLowerCase()}_${cidStr}`, numVal);
      });
    }
  });

  // Also map saved physical channel IDs to their live values by deviceId / serial / port + channel_id
  const devs = Array.isArray(devicesOverride) ? devicesOverride : getSavedDevices();
  (devs || []).forEach((dev) => {
    (dev.sensors || []).forEach((sens) => {
      (sens.channels || []).forEach((ch) => {
        if (!ch || ch.isVirtual || !ch.id) return;
        if (valueById.has(String(ch.id))) return;
        const cid = ch.channel_id ?? ch.channelId;
        if (cid !== undefined && cid !== null) {
          const port = dev.connectionConfig?.port ? String(dev.connectionConfig.port) : null;
          const byDev =
            (dev.id && valueByDevCh.get(`${String(dev.id).toLowerCase()}_${cid}`)) ??
            (dev.serial && valueByDevCh.get(`${String(dev.serial).toLowerCase()}_${cid}`)) ??
            (port && valueByDevCh.get(`${port}_${cid}`)) ??
            ((devs || []).length <= 1 ? valueById.get(String(cid)) : undefined);
          if (byDev !== undefined) {
            valueById.set(String(ch.id), byDev);
          }
        }
      });
    });
  });

  // Multi-pass topological evaluation (handles virtual channels referencing other virtual channels)
  const resolvedVirtual = new Map();
  const pending = [...virtualEntries];
  let progress = true;

  while (pending.length > 0 && progress) {
    progress = false;
    for (let i = pending.length - 1; i >= 0; i--) {
      const entry = pending[i];
      const { channel, device, sensor } = entry;
      const deps = extractVirtualDependencies(channel.virtualConfig);
      const allDepsKnownOrPhysical = deps.every(
        (d) => valueById.has(d) || resolvedVirtual.has(d) || !virtualEntries.some((ve) => String(ve.channel.id) === d)
      );

      if (!allDepsKnownOrPhysical) continue;

      try {
        const computed = evaluateSingleVirtualChannel(
          channel,
          (refId) => {
            if (resolvedVirtual.has(String(refId))) return resolvedVirtual.get(String(refId));
            return valueById.get(String(refId));
          },
          nowMs
        );
        if (computed !== null && Number.isFinite(computed)) {
          resolvedVirtual.set(String(channel.id), computed);
          valueById.set(String(channel.id), computed);
        }
      } catch (_) {
        // Formula evaluation error — skip this sample
      }

      pending.splice(i, 1);
      progress = true;
    }
  }

  // Append computed virtual channel items
  const virtualItems = [];
  virtualEntries.forEach(({ channel, location, measurementPoint, device, sensor }) => {
    const val = resolvedVirtual.get(String(channel.id));
    if (val === undefined || val === null || !Number.isFinite(val)) return;
    virtualItems.push({
      id: channel.id,
      channel_id: channel.channel_id ?? channel.id,
      name: channel.name,
      channel_name: channel.name,
      unit: channel.unit || '',
      resolution: channel.resolution ?? 2,
      value: val,
      deviceId: device?.id || null,
      device: device?.name || location?.name || 'Virtual',
      deviceSerial: device?.serial || null,
      sensorName: sensor?.name || measurementPoint?.name || 'Virtual',
      sensorId: sensor?.id || measurementPoint?.id || null,
      isVirtual: true,
    });
  });

  if (virtualItems.length === 0) return rawResult;

  const combined = [...baseList, ...virtualItems];
  return isArray ? combined : { ...rawResult, channels: combined };
}
