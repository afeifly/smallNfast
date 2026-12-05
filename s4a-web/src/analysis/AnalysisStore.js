/**
 * AnalysisStore.js
 *
 * Shared, file-scoped state store decoupling CompressorAnalyze and GraphicView.
 * Persists per-file compressor configurations, leakage baseline, tariff settings,
 * and unit preferences in localStorage, with `.s4a-analyze.json` export/import
 * and reactive pub/sub updates.
 */

import {
  Compressor,
  COMPRESSOR_TYPE_LOAD_UNLOAD,
  COMPRESSOR_TYPE_VARIABLE_FREQUENCY,
} from './CompressorEngine.js';
import { calculateFlowBasedOnCurrent, calculateFlowBasedOnPower } from './VFConst.js';
import { convertFlowRate } from './MeasurementUnit.js';

const STORAGE_KEY = 's4a_analysis_store_v1';
const GLOBAL_STORAGE_KEY = 's4a_analysis_global_v1';
const EXPORT_SCHEMA_VERSION = 1;

export const DEFAULT_GLOBAL_SETTINGS = {
  currency: '\u20AC',
  costPerM3: 0.05,
  energyCost: 0.1,
  dualTariff: false,
  tariff1StartHour: 6,
  tariff1EndHour: 20,
  tariff1Cost: 0.15,
  tariff2StartHour: 20,
  tariff2EndHour: 6,
  tariff2Cost: 0.10,
  voltage: 400,
  co2PerKwh: 0.55,
  showCO2: true,
  workHourPerYear: 8760,
  airDeliveryUnit: 'm\u00B3/h',
  pdfOrientation: 'landscape', // 'landscape' | 'portrait'
  includeCoverPage: true,
  includeTrendGraph: true,
  serviceCompany: {
    name: '',
    address: '',
    contact: '',
    phone: '',
    email: '',
    website: '',
    logoDataUrl: '',
  },
};

const listeners = new Set();
let memoryCache = null;
let globalCache = null;
let pendingGraphicAction = null;

function readGlobalStorage() {
  if (globalCache) return globalCache;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(GLOBAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          globalCache = { ...DEFAULT_GLOBAL_SETTINGS, ...parsed };
          return globalCache;
        }
      }
    }
  } catch (e) {
    console.warn('[AnalysisStore] Failed to read global settings:', e);
  }
  globalCache = { ...DEFAULT_GLOBAL_SETTINGS };
  return globalCache;
}

function writeGlobalStorage(obj) {
  globalCache = { ...DEFAULT_GLOBAL_SETTINGS, ...obj };
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(GLOBAL_STORAGE_KEY, JSON.stringify(globalCache));
    }
  } catch (e) {
    console.warn('[AnalysisStore] Failed to write global settings:', e);
  }
}

function readStorage() {
  if (memoryCache) return memoryCache;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          memoryCache = parsed;
          return memoryCache;
        }
      }
    }
  } catch (e) {
    console.warn('[AnalysisStore] Failed to read localStorage:', e);
  }
  memoryCache = {};
  return memoryCache;
}

function writeStorage(map) {
  memoryCache = map;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    }
  } catch (e) {
    console.warn('[AnalysisStore] Failed to write localStorage:', e);
  }
}

function normalizeFileKey(fileKey) {
  const key = String(fileKey || '').trim();
  return key || '__default__';
}

function emit(event) {
  listeners.forEach((fn) => {
    try {
      fn(event);
    } catch (e) {
      console.error('[AnalysisStore] Subscriber error:', e);
    }
  });
}

// ── Compressor Serialization ─────────────────────────────────────────────────

export function serializeCompressor(comp) {
  if (!comp) return null;
  return {
    Type: comp.Type,
    Selected: Boolean(comp.Selected),
    Description: comp.Description,
    Unit: comp.Unit,
    inputChannelId: comp.inputChannelId ?? comp.Unit,
    flowChannelId: comp.flowChannelId ?? null,
    flowChannelUnit: comp.flowChannelUnit ?? null,
    pairedCurrentChannelId: comp.pairedCurrentChannelId ?? null,
    hasPowerChannel: Boolean(comp.hasPowerChannel),
    isFlowChannel: Boolean(comp.isFlowChannel),
    channelMin: comp.channelMin ?? 0,
    channelMax: comp.channelMax ?? 0,

    CosP: comp.CosP,
    FullLoadCurrent: comp.FullLoadCurrent,
    UnLoadCurrent: comp.UnLoadCurrent,
    NoLoadCurrent: comp.NoLoadCurrent,
    FullLoadCosP: comp.FullLoadCosP,
    UnLoadCosP: comp.UnLoadCosP,
    NoLoadCosP: comp.NoLoadCosP,
    FullLoadCurrentThreshold: comp.FullLoadCurrentThreshold,
    UnLoadCurrentThreshold: comp.UnLoadCurrentThreshold,
    NoLoadCurrentThreshold: comp.NoLoadCurrentThreshold,
    FullLoadAirDelivery: comp.FullLoadAirDelivery,
    UnLoadAirDelivery: comp.UnLoadAirDelivery,
    NoLoadAirDelivery: comp.NoLoadAirDelivery,
    AirDeliveryUnit: comp.AirDeliveryUnit,
    SupplyVoltage: comp.SupplyVoltage,
    CO2EmmisionPerKWh: comp.CO2EmmisionPerKWh,

    VFMotorPower: comp.VFMotorPower,
    VFSystemPressure: comp.VFSystemPressure,
    VFPowerMin: comp.VFPowerMin,
    VFPowerP2: comp.VFPowerP2,
    VFPowerP3: comp.VFPowerP3,
    VFPowerMax: comp.VFPowerMax,
    VFAirDeliveryMin: comp.VFAirDeliveryMin,
    VFAirDeliveryP2: comp.VFAirDeliveryP2,
    VFAirDeliveryP3: comp.VFAirDeliveryP3,
    VFAirDeliveryMax: comp.VFAirDeliveryMax,
    VFAirDeliveryUnit: comp.VFAirDeliveryUnit,
    VFCosPhi: comp.VFCosPhi,
    VFParameterSet: Boolean(comp.VFParameterSet),
    VFCustomCurve: Boolean(comp.VFCustomCurve),
  };
}

export function deserializeCompressor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw instanceof Compressor) return raw.clone();

  const c = new Compressor();
  const fields = [
    'Type', 'Selected', 'Description', 'Unit',
    'inputChannelId', 'flowChannelId', 'flowChannelUnit', 'pairedCurrentChannelId',
    'hasPowerChannel', 'isFlowChannel', 'channelMin', 'channelMax',
    'CosP', 'FullLoadCurrent', 'UnLoadCurrent', 'NoLoadCurrent',
    'FullLoadCosP', 'UnLoadCosP', 'NoLoadCosP',
    'FullLoadCurrentThreshold', 'UnLoadCurrentThreshold', 'NoLoadCurrentThreshold',
    'FullLoadAirDelivery', 'UnLoadAirDelivery', 'NoLoadAirDelivery',
    'AirDeliveryUnit', 'SupplyVoltage', 'CO2EmmisionPerKWh',
    'VFMotorPower', 'VFSystemPressure',
    'VFPowerMin', 'VFPowerP2', 'VFPowerP3', 'VFPowerMax',
    'VFAirDeliveryMin', 'VFAirDeliveryP2', 'VFAirDeliveryP3', 'VFAirDeliveryMax',
    'VFAirDeliveryUnit', 'VFCosPhi', 'VFParameterSet', 'VFCustomCurve',
  ];

  for (const key of fields) {
    if (raw[key] !== undefined) {
      c[key] = raw[key];
    }
  }
  c._calculateVFAmpAndLinearCoefficiency();
  return c;
}

// ── Electrical Value → Instantaneous Flow Rate Helper (GraphicView Overlay) ──

/**
 * Convert an instantaneous electrical reading (A or kW) of a configured compressor
 * into an instantaneous flow rate expressed in `targetFlowUnit`.
 */
export function convertElectricalValueToFlow(rawValue, comp, targetFlowUnit = 'm\u00B3/h') {
  if (rawValue == null || !Number.isFinite(rawValue) || !comp) return 0;
  const val = rawValue < 0 ? 0 : rawValue;

  if (comp.Type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY) {
    const flowM3Min = comp.hasPowerChannel
      ? calculateFlowBasedOnPower(val, comp)
      : calculateFlowBasedOnCurrent(val, comp);
    return convertFlowRate(flowM3Min, comp.VFAirDeliveryUnit || 'm\u00B3/min', targetFlowUnit);
  }

  // Fixed-speed Load/Unload
  if (comp.Type === COMPRESSOR_TYPE_LOAD_UNLOAD || comp.Type == null) {
    if (val >= (comp.FullLoadCurrentThreshold || 0)) {
      return convertFlowRate(comp.FullLoadAirDelivery || 0, comp.AirDeliveryUnit || 'm\u00B3/h', targetFlowUnit);
    }
    return 0;
  }

  return 0;
}

// ── Default Analysis Time Window Helper ──────────────────────────────────────

/**
 * Compute the default analysis time period for a newly opened file:
 * starts at `fileStartMs` and extends to next week's Sunday 23:59:59.999
 * (i.e. 1–2 weeks max, e.g. Wednesday → next week's Sunday end), clamped to `fileStopMs`.
 */
export function computeDefaultAnalysisRange(fileStartMs, fileStopMs) {
  if (!Number.isFinite(fileStartMs) || !Number.isFinite(fileStopMs) || fileStopMs <= fileStartMs) {
    return { startMs: fileStartMs, stopMs: fileStopMs };
  }
  const startDate = new Date(fileStartMs);
  const day = startDate.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const daysUntilThisSunday = (7 - day) % 7;
  const daysUntilNextSunday = daysUntilThisSunday + 7; // Sun→+7d, Mon→+13d (max 2 wks), Wed→+11d
  const endDate = new Date(
    startDate.getFullYear(),
    startDate.getMonth(),
    startDate.getDate() + daysUntilNextSunday,
    23, 59, 59, 999
  );
  const clampedStop = Math.min(fileStopMs, endDate.getTime());
  return {
    startMs: fileStartMs,
    stopMs: Math.max(fileStartMs, clampedStop),
  };
}

// ── Public Store API ─────────────────────────────────────────────────────────

export function getGlobalSettings() {
  return { ...readGlobalStorage() };
}

export function saveGlobalSettings(patch = {}) {
  const prev = readGlobalStorage();
  const next = { ...prev, ...patch };
  writeGlobalStorage(next);
  emit({ type: 'global', globalSettings: getGlobalSettings() });
  return getGlobalSettings();
}

export function getAnalysisState(fileKey) {
  const key = normalizeFileKey(fileKey);
  const all = readStorage();
  const entry = all[key];
  if (!entry) return null;
  const global = readGlobalStorage();
  return {
    ...global,
    ...entry,
    airDeliveryUnit: global.airDeliveryUnit || entry.airDeliveryUnit || 'm\u00B3/h',
    compressors: Array.isArray(entry.compressors)
      ? entry.compressors.map(deserializeCompressor).filter(Boolean)
      : [],
  };
}

export function hasAnalysis(fileKey) {
  const key = normalizeFileKey(fileKey);
  const all = readStorage();
  return Boolean(all[key] && all[key].hasAnalysis);
}

export function saveAnalysisState(fileKey, patch = {}) {
  const key = normalizeFileKey(fileKey);
  const all = { ...readStorage() };
  const prev = all[key] || {};

  const next = {
    ...prev,
    ...patch,
    hasAnalysis: patch.hasAnalysis !== undefined ? Boolean(patch.hasAnalysis) : true,
    updatedAt: Date.now(),
  };

  if (Array.isArray(patch.compressors)) {
    next.compressors = patch.compressors.map(serializeCompressor).filter(Boolean);
  }

  all[key] = next;
  writeStorage(all);
  emit({ type: 'update', fileKey: key, state: getAnalysisState(key) });
  return getAnalysisState(key);
}

export function setLeakThreshold(fileKey, leakThreshold) {
  const clean = Math.max(0, Math.round((Number(leakThreshold) || 0) * 100) / 100);
  return saveAnalysisState(fileKey, { leakThreshold: clean });
}

export function clearAnalysisState(fileKey) {
  const key = normalizeFileKey(fileKey);
  const all = { ...readStorage() };
  delete all[key];
  writeStorage(all);
  emit({ type: 'clear', fileKey: key, state: null });
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setPendingGraphicAction(action) {
  pendingGraphicAction = action || null;
}

export function consumePendingGraphicAction() {
  const action = pendingGraphicAction;
  pendingGraphicAction = null;
  return action;
}

export function exportAnalysisJson(fileKey) {
  const key = normalizeFileKey(fileKey);
  const all = readStorage();
  const raw = all[key];
  if (!raw) return null;
  return JSON.stringify({
    schema: 's4a-analyze',
    version: EXPORT_SCHEMA_VERSION,
    fileKey: key,
    exportedAt: new Date().toISOString(),
    state: raw,
  }, null, 2);
}

export function importAnalysisJson(fileKey, jsonStr) {
  const parsed = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
  if (!parsed || typeof parsed !== 'object' || !parsed.state || typeof parsed.state !== 'object') {
    throw new Error('Invalid .s4a-analyze.json format.');
  }
  return saveAnalysisState(fileKey, {
    ...parsed.state,
    hasAnalysis: true,
  });
}

/** Test utility to reset in-memory cache cleanly. */
export function _resetStoreForTests() {
  memoryCache = null;
  globalCache = null;
  pendingGraphicAction = null;
  listeners.clear();
}

const AnalysisStore = {
  DEFAULT_GLOBAL_SETTINGS,
  getGlobalSettings,
  saveGlobalSettings,
  getAnalysisState,
  hasAnalysis,
  saveAnalysisState,
  setLeakThreshold,
  clearAnalysisState,
  subscribe,
  setPendingGraphicAction,
  consumePendingGraphicAction,
  exportAnalysisJson,
  importAnalysisJson,
  serializeCompressor,
  deserializeCompressor,
  convertElectricalValueToFlow,
  computeDefaultAnalysisRange,
};

export default AnalysisStore;
