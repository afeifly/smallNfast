/**
 * LeakEngine.js
 *
 * Port of com.cs.canalyzer.structs.LeakStatistics.java
 * Compressed air system, compressor, flow, and leakage analysis engine.
 *
 * Supports both in-memory batch arrays and O(1)-memory page-by-page streaming
 * (`createStreamingAnalyzer`) for multi-million-row CSD/CSV/STDB files.
 */

import {
  Compressor,
  COMPRESSOR_TYPE_VARIABLE_FREQUENCY,
  DEFAULTS,
} from './CompressorEngine.js';
import {
  ratioToM3PerHour,
  ratioToM3BasedOnFlowUnit,
  flowUnitRatioToOneHour,
  getConsumptionUnit,
  convertFlowRate,
  isFlowRateUnit,
  isPressureUnit,
  isDewpointUnit,
  isCurrentUnit,
  isPowerUnit,
  isEnergyUnit,
} from './MeasurementUnit.js';
import { calculateFlowBasedOnCurrent, calculateFlowBasedOnPower } from './VFConst.js';
import { getDefaultUnitResolution, resolveChannelResolution } from '../util/resolution.js';

function resolveFlowDisplayResolution(ch, targetFlowUnit) {
  const srcUnit = ch?.unit_in_ascii || targetFlowUnit;
  if (srcUnit === targetFlowUnit) {
    return resolveChannelResolution({
      unit: ch?.unit ?? ch?.unit_in_ascii,
      unit_index: ch?.unit_index,
      resolution: ch?.resolution,
    });
  }
  return getDefaultUnitResolution(targetFlowUnit);
}

// ── Analyze type constants (aligned with CAA LeakStatistics.java) ────────────

export const ANALYZE_TYPE_FLOW = 0;
export const ANALYZE_TYPE_COMPRESSOR = 1;
export const ANALYZE_TYPE_SYSTEM = 2;

// ── Working hours defaults ───────────────────────────────────────────────────

export const WORKING_HOUR_PER_YEAR = 8760;

const SQRT3 = Math.sqrt(3);

// ── VFD Flow → Power helper ──────────────────────────────────────────────────

/**
 * Linearly interpolate the power consumption (kW) of a Variable Frequency compressor
 * based on its measured flow rate (m³/min).
 */
export function calculatePowerBasedOnFlow(flowRate, comp) {
  if (flowRate <= comp.VFAirDeliveryMin) return comp.VFPowerMin;
  if (flowRate <= comp.VFAirDeliveryP2) {
    const ratio = (flowRate - comp.VFAirDeliveryMin) / (comp.VFAirDeliveryP2 - comp.VFAirDeliveryMin || 1);
    return comp.VFPowerMin + ratio * (comp.VFPowerP2 - comp.VFPowerMin);
  }
  if (flowRate <= comp.VFAirDeliveryP3) {
    const ratio = (flowRate - comp.VFAirDeliveryP2) / (comp.VFAirDeliveryP3 - comp.VFAirDeliveryP2 || 1);
    return comp.VFPowerP2 + ratio * (comp.VFPowerP3 - comp.VFPowerP2);
  }
  if (flowRate <= comp.VFAirDeliveryMax) {
    const ratio = (flowRate - comp.VFAirDeliveryP3) / (comp.VFAirDeliveryMax - comp.VFAirDeliveryP3 || 1);
    return comp.VFPowerP3 + ratio * (comp.VFPowerMax - comp.VFPowerP3);
  }
  return comp.VFPowerMax;
}

// ── Time-of-Use Dual Electricity Tariff helpers (CAA v3-5) ───────────────────

/**
 * Validate a dual Time-of-Use electricity tariff configuration.
 * Mirrors CAA CompressorSettingDialog.checkTimeValue():
 * Either one full-day window (0→24 & 0→0) or two complementary windows partitioning 24h
 * (e.g. 6→20 and 20→6, supporting overnight wraparound).
 */
export function validateDualTariff(tariff) {
  if (!tariff || !tariff.dualTariff) return { valid: true };

  const s1 = Number(tariff.tariff1StartHour);
  const e1 = Number(tariff.tariff1EndHour);
  const s2 = Number(tariff.tariff2StartHour);
  const e2 = Number(tariff.tariff2EndHour);
  const c1 = Number(tariff.tariff1Cost);
  const c2 = Number(tariff.tariff2Cost);

  if ([s1, e1, s2, e2].some((h) => !Number.isInteger(h) || h < 0 || h > 24)) {
    return { valid: false, reason: 'invalid_hour_range' };
  }
  if (!Number.isFinite(c1) || c1 < 0 || !Number.isFinite(c2) || c2 < 0) {
    return { valid: false, reason: 'invalid_tariff_cost' };
  }
  if (s1 === 0 && e1 === 0 && s2 === 0 && e2 === 0) {
    return { valid: false, reason: 'empty_tariff_hours' };
  }

  // Case 1: Only Period 1 spans 24h
  if (s2 === 0 && e2 === 0 && ((s1 === 0 && e1 === 24) || (s1 === 24 && e1 === 0))) {
    return { valid: true };
  }
  // Case 2: Only Period 2 spans 24h
  if (s1 === 0 && e1 === 0 && ((s2 === 0 && e2 === 24) || (s2 === 24 && e2 === 0))) {
    return { valid: true };
  }
  // Case 3: Two non-empty complementary windows covering 24h (e.g. 0->12 & 12->24, or 6->20 & 20->6)
  const norm = (h) => (h === 24 ? 0 : h);
  const dur = (s, e) => {
    if (s === 0 && e === 24) return 24;
    if (s === e) return 0;
    return e > s ? e - s : 24 - s + e;
  };
  const d1 = dur(s1, e1);
  const d2 = dur(s2, e2);
  if (d1 > 0 && d2 > 0 && d1 + d2 === 24 && norm(e1) === norm(s2) && norm(e2) === norm(s1)) {
    return { valid: true };
  }

  return { valid: false, reason: 'hours_not_24h_partition' };
}

function isHourInWindow(hour, startHour, endHour) {
  if (startHour === 0 && endHour === 24) return true;
  if (startHour === 24 && endHour === 0) return true;
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  // Overnight wraparound (e.g. 20 -> 6)
  return hour >= startHour || hour < endHour;
}

/**
 * Resolve the active kWh electricity rate at `timestampMs`.
 */
export function getEnergyCostRateAtTimestamp(timestampMs, options = {}) {
  const tariff = options.tariff;
  if (tariff && tariff.dualTariff) {
    const hour = Number.isFinite(timestampMs) ? new Date(timestampMs).getHours() : 0;
    const s1 = Number(tariff.tariff1StartHour) || 0;
    const e1 = Number(tariff.tariff1EndHour) || 0;
    const s2 = Number(tariff.tariff2StartHour) || 0;
    const e2 = Number(tariff.tariff2EndHour) || 0;
    if (isHourInWindow(hour, s1, e1)) return Number(tariff.tariff1Cost) || 0;
    if (isHourInWindow(hour, s2, e2)) return Number(tariff.tariff2Cost) || 0;
    return Number(tariff.tariff1Cost) || 0;
  }
  return options.energyCostPerKwh ?? DEFAULTS.ENERGY_COST_PER_KWH;
}

// ── Variable-Interval & Gap-Safe Δt Tracker ──────────────────────────────────

/**
 * Track per-sample integration duration `dtSec` from consecutive timestamps while
 * protecting against power-loss / logging gaps and supporting variable-interval or
 * multi-rate stitched logs (CSV / STDB / multi-CSD).
 *
 * - Uniform logs (t[i] - t[i-1] === sampleIntervalSec): returns `sampleIntervalSec` identically.
 * - Variable intervals within 2× cadence: integrates exact `rawDt`.
 * - Steady rate change (e.g. stitched 1s + 10s logs where `rawDt` repeats): adapts cadence.
 * - One-off power-loss / logger-off gap (`rawDt > cadence * 2`): clamps to `cadence`
 *   so offline gaps are never billed as fake energy or air volume.
 */
function createDeltaTracker(defaultSampleIntervalSec) {
  const baseSec = (Number.isFinite(defaultSampleIntervalSec) && defaultSampleIntervalSec > 0)
    ? defaultSampleIntervalSec
    : 1;
  let prevTs = null;
  let prevRawDtSec = null;
  let cadenceSec = baseSec;

  return function nextDtSec(timestampMs) {
    if (!Number.isFinite(timestampMs)) return cadenceSec;
    if (prevTs == null) {
      prevTs = timestampMs;
      return cadenceSec;
    }
    const rawDtSec = (timestampMs - prevTs) / 1000;
    prevTs = timestampMs;

    if (!(rawDtSec > 0)) {
      return cadenceSec;
    }

    let dtSec;
    if (rawDtSec <= cadenceSec * 2) {
      dtSec = rawDtSec;
      // Smoothly follow steady cadence changes (e.g. 1s → 2s or 10s → 1s)
      if (prevRawDtSec != null && Math.abs(rawDtSec - prevRawDtSec) <= Math.max(0.05, rawDtSec * 0.15)) {
        cadenceSec = rawDtSec;
      }
    } else if (
      rawDtSec <= 3600 &&
      prevRawDtSec != null &&
      Math.abs(rawDtSec - prevRawDtSec) <= Math.max(0.05, rawDtSec * 0.15)
    ) {
      // Two consecutive matching intervals at a slower logging rate (stitched multi-rate file)
      cadenceSec = rawDtSec;
      dtSec = rawDtSec;
    } else {
      // Power-loss / logger-off gap: do not integrate across missing time
      dtSec = cadenceSec;
    }

    prevRawDtSec = rawDtSec;
    return dtSec;
  };
}

// ── Internal Per-Compressor Incremental Accumulator ──────────────────────────

function createCompressorAccumulator(compressor, sampleIntervalSec, options = {}) {
  const voltage = (compressor.UseCustomVoltage && compressor.SupplyVoltage > 0)
    ? compressor.SupplyVoltage
    : (options.voltage ?? compressor.SupplyVoltage ?? DEFAULTS.SUPPLY_VOLTAGE);
  const workHourPerYear = options.workHourPerYear ?? WORKING_HOUR_PER_YEAR;
  const targetFlowUnit = options.targetFlowUnit || compressor.AirDeliveryUnit || 'm\u00B3/h';
  const voltSqrt3Div1000 = (voltage * SQRT3) / 1000;
  const nextElecDtSec = createDeltaTracker(sampleIntervalSec);
  const nextFlowDtSec = createDeltaTracker(sampleIntervalSec);

  compressor.SupplyVoltage = voltage;
  compressor._calculateVFAmpAndLinearCoefficiency();
  compressor.resetStatisticsValues();

  const hasAssignedFlow = compressor.flowChannelId != null && !compressor.isFlowChannel;
  const assignedFlowSrcUnit = options.flowChannelUnit || compressor.flowChannelUnit || targetFlowUnit;

  // Source flow unit when flow is calculated from electrical curve
  const calcFlowSrcUnit = compressor.isFlowChannel
    ? (compressor.AirDeliveryUnit || targetFlowUnit)
    : (compressor.Type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY
      ? (compressor.VFAirDeliveryUnit || 'm\u00B3/min')
      : (compressor.AirDeliveryUnit || targetFlowUnit));

  // Linear cos φ setup for Fixed Speed current channels
  let calCosP = false;
  let baseCosP = compressor.CosP || DEFAULTS.FULL_LOAD_COSP;
  if (
    !compressor.hasPowerChannel &&
    compressor.Type !== COMPRESSOR_TYPE_VARIABLE_FREQUENCY &&
    compressor.FullLoadCurrent > 0 &&
    compressor.UnLoadCurrent > 0 &&
    compressor.FullLoadCosP > 0 &&
    compressor.UnLoadCosP > 0 &&
    compressor.FullLoadCurrent > compressor.UnLoadCurrent &&
    compressor.FullLoadCosP <= 1 &&
    compressor.UnLoadCosP <= 1
  ) {
    calCosP = true;
    const ratio = (compressor.FullLoadCosP - compressor.UnLoadCosP) /
                  (compressor.FullLoadCurrent - compressor.UnLoadCurrent);
    compressor.CosPRatio = ratio;
    compressor.CosPA0 = compressor.FullLoadCosP - compressor.FullLoadCurrent * ratio;
  }

  let fullLoadThreshold;
  let noLoadThreshold;
  if (compressor.Type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY) {
    if (compressor.hasPowerChannel) {
      fullLoadThreshold = compressor.VFPowerMin * 0.75;
      noLoadThreshold = compressor.VFPowerMin * 0.2;
    } else {
      fullLoadThreshold = compressor.VFAmpMin * 0.75;
      noLoadThreshold = compressor.VFAmpMin * 0.2;
    }
    baseCosP = compressor.VFCosPhi;
    calCosP = false;
  } else {
    fullLoadThreshold = compressor.FullLoadCurrentThreshold;
    noLoadThreshold = compressor.NoLoadCurrentThreshold;
  }

  let fullLoadSeconds = 0;
  let unLoadSeconds = 0;
  let noLoadSeconds = 0;
  let validSeconds = 0;
  let numValidElectrical = 0;

  let fullLoadEnergyKwh = 0;
  let unLoadEnergyKwh = 0;
  let noLoadEnergyKwh = 0;

  // 24-hour local-hour energy buckets for instant (<1 ms) Stage-2 tariff/cost recomputation
  const hourlyFullEnergyKwh = new Float64Array(24);
  const hourlyUnLoadEnergyKwh = new Float64Array(24);
  const hourlyNoLoadEnergyKwh = new Float64Array(24);

  let fullLoadCost = 0;
  let unLoadCost = 0;
  let noLoadCost = 0;

  let numLoadChanges = 0;
  let numLoadUnloadCycles = 0;
  let numStarts = 0;
  let hasSeenElectrical = false;
  let previousIsFullLoad = false;
  let previousIsUnLoad = false;
  let previousIsNoLoad = true;

  // Flow accumulators (time-weighted: sum of flowRate * dtSec)
  let sumCalcFlowSec = 0;
  let maxCalcFlow = -Infinity;
  let minCalcFlow = Infinity;

  let sumAssignedFlowSec = 0;
  let validAssignedFlowSeconds = 0;
  let numValidAssignedFlow = 0;
  let maxAssignedFlow = -Infinity;
  let minAssignedFlow = Infinity;

  /**
   * Feed a single electrical sample `{ timestampMs, value }` and return the instantaneous
   * calculated flow converted to `targetFlowUnit` (used when no flow channel is assigned).
   */
  function feedElectricalSample(timestampMs, rawValue) {
    if (rawValue == null || !Number.isFinite(rawValue)) return null;
    const value = rawValue < 0 ? 0 : rawValue;
    const dtSec = nextElecDtSec(timestampMs);
    const dtHour = dtSec / 3600;

    let theCosP = baseCosP;
    if (calCosP) {
      if (value <= compressor.UnLoadCurrent) {
        theCosP = compressor.UnLoadCosP;
      } else if (value >= compressor.FullLoadCurrent) {
        theCosP = compressor.FullLoadCosP;
      } else {
        theCosP = compressor.CosPA0 + value * compressor.CosPRatio;
      }
    }

    let state;
    if (compressor.Type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY) {
      if (value < noLoadThreshold) state = 'noload';
      else if (value < fullLoadThreshold) state = 'unload';
      else state = 'full';
    } else {
      if (value >= fullLoadThreshold) state = 'full';
      else if (value >= noLoadThreshold) state = 'unload';
      else state = 'noload';
    }

    let energyKwh = 0;
    if (compressor.isFlowChannel) {
      if (compressor.Type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY) {
        const flowRateInM3PerMin = (value * ratioToM3PerHour(calcFlowSrcUnit)) / 60;
        const powerKw = calculatePowerBasedOnFlow(flowRateInM3PerMin, compressor);
        energyKwh = powerKw * dtHour;
      } else if (state === 'full') {
        energyKwh = compressor.FullLoadCurrent * voltSqrt3Div1000 * dtHour * (compressor.FullLoadCosP || baseCosP);
      } else if (state === 'unload') {
        energyKwh = compressor.UnLoadCurrent * voltSqrt3Div1000 * dtHour * (compressor.UnLoadCosP || baseCosP);
      }
    } else if (compressor.hasPowerChannel) {
      energyKwh = value * dtHour;
    } else {
      energyKwh = value * voltSqrt3Div1000 * dtHour * theCosP;
    }

    const kwhRate = getEnergyCostRateAtTimestamp(timestampMs, options);
    const sampleCost = energyKwh * kwhRate;
    const hourBucket = Number.isFinite(timestampMs) ? new Date(timestampMs).getHours() : 0;

    if (state === 'full') {
      fullLoadSeconds += dtSec;
      fullLoadEnergyKwh += energyKwh;
      hourlyFullEnergyKwh[hourBucket] += energyKwh;
      fullLoadCost += sampleCost;
    } else if (state === 'unload') {
      unLoadSeconds += dtSec;
      unLoadEnergyKwh += energyKwh;
      hourlyUnLoadEnergyKwh[hourBucket] += energyKwh;
      unLoadCost += sampleCost;
    } else {
      noLoadSeconds += dtSec;
      noLoadEnergyKwh += energyKwh;
      hourlyNoLoadEnergyKwh[hourBucket] += energyKwh;
      noLoadCost += sampleCost;
    }
    validSeconds += dtSec;
    numValidElectrical++;

    // Calculated flow rate in `calcFlowSrcUnit`
    let flowRate = 0;
    if (compressor.isFlowChannel) {
      flowRate = value;
    } else if (compressor.Type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY) {
      flowRate = compressor.hasPowerChannel
        ? calculateFlowBasedOnPower(value, compressor)
        : calculateFlowBasedOnCurrent(value, compressor);
    } else if (state === 'full') {
      flowRate = compressor.FullLoadAirDelivery;
    }

    sumCalcFlowSec += flowRate * dtSec;
    if (flowRate > maxCalcFlow) maxCalcFlow = flowRate;
    if (flowRate < minCalcFlow) minCalcFlow = flowRate;

    // Transitions
    const isFullLoad = state === 'full';
    const isUnLoad = state === 'unload';
    const isNoLoad = state === 'noload';

    if (hasSeenElectrical) {
      if (isFullLoad && !previousIsFullLoad) {
        numLoadChanges++;
      }
      if ((isFullLoad && previousIsUnLoad) || (isUnLoad && previousIsFullLoad)) {
        numLoadUnloadCycles++;
      }
      if (previousIsNoLoad && !isNoLoad) {
        numStarts++;
      }
    }

    hasSeenElectrical = true;
    previousIsFullLoad = isFullLoad;
    previousIsUnLoad = isUnLoad;
    previousIsNoLoad = isNoLoad;

    return convertFlowRate(flowRate, calcFlowSrcUnit, targetFlowUnit);
  }

  /**
   * Feed a single sample from the compressor's assigned flow channel (if bound),
   * returning the instantaneous flow converted to `targetFlowUnit`.
   */
  function feedAssignedFlowSample(rawValue, timestampMs) {
    if (rawValue == null || !Number.isFinite(rawValue)) return null;
    const v = rawValue < 0 ? 0 : rawValue;
    const dtSec = nextFlowDtSec(timestampMs);
    sumAssignedFlowSec += v * dtSec;
    validAssignedFlowSeconds += dtSec;
    numValidAssignedFlow++;
    if (v > maxAssignedFlow) maxAssignedFlow = v;
    if (v < minAssignedFlow) minAssignedFlow = v;
    return convertFlowRate(v, assignedFlowSrcUnit, targetFlowUnit);
  }

  function finalize() {
    if (numValidElectrical === 0 && numValidAssignedFlow === 0) {
      return compressor;
    }

    const totalSeconds = fullLoadSeconds + unLoadSeconds + noLoadSeconds;
    const totalHours = totalSeconds / 3600;

    compressor.FullLoadHours = fullLoadSeconds / 3600;
    compressor.UnLoadHours = unLoadSeconds / 3600;
    compressor.NoLoadHours = noLoadSeconds / 3600;
    compressor.TotalHours = totalHours;

    compressor.FullLoadPercentageMeasurementInterval = validSeconds > 0 ? fullLoadSeconds / validSeconds : 0;
    compressor.UnLoadPercentageMeasurementInterval = validSeconds > 0 ? unLoadSeconds / validSeconds : 0;
    compressor.NoLoadPercentageMeasurementInterval = validSeconds > 0 ? noLoadSeconds / validSeconds : 0;

    compressor.FullLoadEnergyConsumption = fullLoadEnergyKwh;
    compressor.UnLoadEnergyConsumption = unLoadEnergyKwh;
    compressor.NoLoadEnergyConsumption = noLoadEnergyKwh;
    compressor.TotalEnergyConsumption = fullLoadEnergyKwh + unLoadEnergyKwh + noLoadEnergyKwh;

    compressor.FullLoadEnergyCost = fullLoadCost;
    compressor.UnLoadEnergyCost = unLoadCost;
    compressor.NoLoadEnergyCost = noLoadCost;
    compressor.TotalCost = fullLoadCost + unLoadCost + noLoadCost;

    compressor.NumOfLoadChanges = numLoadChanges;
    compressor.NumOfLoad_UnloadChanges = numLoadUnloadCycles;
    compressor.NumStarts = numStarts;

    compressor.CO2Emmision = compressor.TotalEnergyConsumption * compressor.CO2EmmisionPerKWh;

    const targetVolumeRatioToM3 = ratioToM3BasedOnFlowUnit(targetFlowUnit);
    const consumptionUnit = getConsumptionUnit(targetFlowUnit);
    compressor.ReportFlowUnit = targetFlowUnit;
    compressor.SpecificPowerUnit = `kWh/${consumptionUnit}`;

    // Populate flow & air delivery metrics (prefer assigned flow channel when present & valid)
    if (hasAssignedFlow && numValidAssignedFlow > 0 && validAssignedFlowSeconds > 0) {
      const flowRatio = ratioToM3PerHour(assignedFlowSrcUnit) / ratioToM3PerHour(targetFlowUnit);
      compressor.AverageFlow = (sumAssignedFlowSec / validAssignedFlowSeconds) * flowRatio;
      compressor.MaxFlow = (maxAssignedFlow === -Infinity ? 0 : maxAssignedFlow) * flowRatio;
      compressor.MinFlow = (minAssignedFlow === Infinity ? 0 : minAssignedFlow) * flowRatio;

      const totalM3 = (sumAssignedFlowSec / 3600) * ratioToM3PerHour(assignedFlowSrcUnit);
      compressor.TotalAirDeliveryM3 = totalM3;
      compressor.TotalAirDeliveryAmount = targetVolumeRatioToM3 > 0 ? totalM3 / targetVolumeRatioToM3 : totalM3;
    } else if (numValidElectrical > 0 && validSeconds > 0) {
      const flowRatio = ratioToM3PerHour(calcFlowSrcUnit) / ratioToM3PerHour(targetFlowUnit);
      // CAA standard: divide by ALL valid time in the measurement period, not just running time
      compressor.AverageFlow = (sumCalcFlowSec / validSeconds) * flowRatio;
      compressor.MaxFlow = (maxCalcFlow === -Infinity ? 0 : maxCalcFlow) * flowRatio;
      compressor.MinFlow = (minCalcFlow === Infinity ? 0 : minCalcFlow) * flowRatio;

      // Exact unit conversion: (sumCalcFlowSec / 3600) * ratioToM3PerHour(srcUnit) = m³
      // (Fixes the 60× m³/min bug for Variable Frequency compressors)
      const totalM3 = (sumCalcFlowSec / 3600) * ratioToM3PerHour(calcFlowSrcUnit);
      compressor.TotalAirDeliveryM3 = totalM3;
      compressor.TotalAirDeliveryAmount = targetVolumeRatioToM3 > 0 ? totalM3 / targetVolumeRatioToM3 : totalM3;
    }

    // 1-year projection
    const effectiveSeconds = validSeconds > 0 ? validSeconds : validAssignedFlowSeconds;
    const yearRatio = effectiveSeconds > 0 ? (workHourPerYear * 3600) / effectiveSeconds : 0;
    compressor.yearRatio = yearRatio;

    compressor.FullLoadHoursOneYear = compressor.FullLoadHours * yearRatio;
    compressor.UnLoadHoursOneYear = compressor.UnLoadHours * yearRatio;
    compressor.NoLoadHoursOneYear = compressor.NoLoadHours * yearRatio;
    compressor.FullLoadEnergyConsumptionOneYear = compressor.FullLoadEnergyConsumption * yearRatio;
    compressor.UnLoadEnergyConsumptionOneYear = compressor.UnLoadEnergyConsumption * yearRatio;
    compressor.NoLoadEnergyConsumptionOneYear = compressor.NoLoadEnergyConsumption * yearRatio;
    compressor.TotalEnergyConsumptionOneYear = compressor.TotalEnergyConsumption * yearRatio;
    compressor.TotalCostOneYear = compressor.TotalCost * yearRatio;
    compressor.FullLoadEnergyCostOneYear = compressor.FullLoadEnergyCost * yearRatio;
    compressor.UnLoadEnergyCostOneYear = compressor.UnLoadEnergyCost * yearRatio;
    compressor.NoLoadEnergyCostOneYear = compressor.NoLoadEnergyCost * yearRatio;
    compressor.NumOfLoadChangesOneYear = numLoadChanges * yearRatio;
    compressor.NumOfLoad_UnloadChangesOneYear = numLoadUnloadCycles * yearRatio;
    compressor.NumStartsOneYear = numStarts * yearRatio;
    compressor.CO2EmmisionOneYear = compressor.CO2Emmision * yearRatio;
    compressor.TotalAirDeliveryAmountOneYear = compressor.TotalAirDeliveryAmount * yearRatio;

    if (compressor.TotalAirDeliveryAmount > 0) {
      compressor.SpecificPower = compressor.TotalEnergyConsumption / compressor.TotalAirDeliveryAmount;
      compressor.AirUnitCost = compressor.TotalCost / compressor.TotalAirDeliveryAmount;
    } else {
      compressor.SpecificPower = 0;
      compressor.AirUnitCost = 0;
    }

    return compressor;
  }

  function getRawSummary() {
    return {
      compressorJson: typeof compressor.toJSON === 'function' ? compressor.toJSON() : { ...compressor },
      hasAssignedFlow,
      assignedFlowSrcUnit,
      calcFlowSrcUnit,
      fullLoadSeconds,
      unLoadSeconds,
      noLoadSeconds,
      validSeconds,
      numValidElectrical,
      fullLoadEnergyKwh,
      unLoadEnergyKwh,
      noLoadEnergyKwh,
      hourlyFullEnergyKwh: Array.from(hourlyFullEnergyKwh),
      hourlyUnLoadEnergyKwh: Array.from(hourlyUnLoadEnergyKwh),
      hourlyNoLoadEnergyKwh: Array.from(hourlyNoLoadEnergyKwh),
      numLoadChanges,
      numLoadUnloadCycles,
      numStarts,
      sumCalcFlowSec,
      maxCalcFlow: maxCalcFlow === -Infinity ? 0 : maxCalcFlow,
      minCalcFlow: minCalcFlow === Infinity ? 0 : minCalcFlow,
      sumAssignedFlowSec,
      validAssignedFlowSeconds,
      numValidAssignedFlow,
      maxAssignedFlow: maxAssignedFlow === -Infinity ? 0 : maxAssignedFlow,
      minAssignedFlow: minAssignedFlow === Infinity ? 0 : minAssignedFlow,
    };
  }

  return {
    compressor,
    hasAssignedFlow,
    feedElectricalSample,
    feedAssignedFlowSample,
    finalize,
    getRawSummary,
  };
}

// ── Per-compressor batch API ─────────────────────────────────────────────────

/**
 * Analyze a single compressor's current/power time-series data (plus optional assigned flow data).
 */
export function analyzeCompressorChannel(
  compressor,
  channelData,
  sampleIntervalSec,
  options = {}
) {
  compressor.resetStatisticsValues();
  const hasElectrical = channelData && channelData.length >= 2;
  const hasFlow = options.flowChannelData && options.flowChannelData.length >= 2;
  if (!hasElectrical && !hasFlow) return compressor;

  const acc = createCompressorAccumulator(compressor, sampleIntervalSec, options);
  if (channelData) {
    for (let i = 0; i < channelData.length; i++) {
      const r = channelData[i];
      if (r) acc.feedElectricalSample(r.timestampMs, r.value);
    }
  }
  if (acc.hasAssignedFlow && options.flowChannelData) {
    for (let i = 0; i < options.flowChannelData.length; i++) {
      const r = options.flowChannelData[i];
      if (r) acc.feedAssignedFlowSample(r.value, r.timestampMs);
    }
  }
  return acc.finalize();
}

// ── System totals helper ─────────────────────────────────────────────────────

function computeSystemTotals(compressors, options = {}) {
  const leakThreshold = options.leakThreshold ?? 0;
  const flowUnit = options.flowUnit ?? 'm\u00B3/h';
  const consumptionUnit = getConsumptionUnit(flowUnit);
  const workHourPerYear = options.workHourPerYear ?? WORKING_HOUR_PER_YEAR;
  const simultaneousMaxFlow = options.simultaneousMaxFlow;
  const simultaneousMinFlow = options.simultaneousMinFlow;

  let totalEnergyKwh = 0;
  let totalFullLoadEnergy = 0;
  let totalUnLoadEnergy = 0;
  let totalNoLoadEnergy = 0;
  let totalCost = 0;
  let totalFullLoadCost = 0;
  let totalUnLoadCost = 0;
  let totalNoLoadCost = 0;
  let totalAirDelivery = 0;
  let totalAirDeliveryM3 = 0;
  let totalFullLoadHours = 0;
  let totalUnLoadHours = 0;
  let totalNoLoadHours = 0;
  let totalCO2 = 0;
  let sumAverageFlow = 0;
  let fallbackMaxFlow = 0;
  let fallbackMinFlow = Infinity;

  for (const comp of compressors) {
    totalEnergyKwh += comp.TotalEnergyConsumption;
    totalFullLoadEnergy += comp.FullLoadEnergyConsumption;
    totalUnLoadEnergy += comp.UnLoadEnergyConsumption;
    totalNoLoadEnergy += comp.NoLoadEnergyConsumption;

    totalCost += comp.TotalCost;
    totalFullLoadCost += comp.FullLoadEnergyCost;
    totalUnLoadCost += comp.UnLoadEnergyCost;
    totalNoLoadCost += comp.NoLoadEnergyCost;

    totalAirDelivery += comp.TotalAirDeliveryAmount;
    totalAirDeliveryM3 += comp.TotalAirDeliveryM3 || 0;
    totalFullLoadHours += comp.FullLoadHours;
    totalUnLoadHours += comp.UnLoadHours;
    totalNoLoadHours += comp.NoLoadHours;
    totalCO2 += comp.CO2Emmision;

    // CAA JTablePanel.java: system average flow is the SUM of active compressor average flows
    sumAverageFlow += comp.AverageFlow;
    if (comp.MaxFlow > fallbackMaxFlow) fallbackMaxFlow = comp.MaxFlow;
    if (comp.MinFlow < fallbackMinFlow) fallbackMinFlow = comp.MinFlow;
  }

  const totalSampleHours = compressors.length > 0
    ? compressors.reduce((sum, c) => sum + c.TotalHours, 0) / compressors.length
    : 0;
  const yearRatio = totalSampleHours > 0 ? workHourPerYear / totalSampleHours : 0;

  // Consistent CAA leak baseline: only calculate leakage when user sets leakThreshold > 0
  const hasLeakBaseline = leakThreshold > 0;
  const totalLeakage = hasLeakBaseline && totalSampleHours > 0
    ? leakThreshold * totalSampleHours * flowUnitRatioToOneHour(flowUnit)
    : 0;
  const totalLeakageOneYear = totalLeakage * yearRatio;
  const costPerVolumeUnit = totalAirDelivery > 0 ? totalCost / totalAirDelivery : 0;
  const leakageRate = hasLeakBaseline && totalAirDelivery > 0
    ? Math.min(1, totalLeakage / totalAirDelivery)
    : 0;
  const leakageCost = hasLeakBaseline ? totalLeakage * costPerVolumeUnit : 0;
  const leakageCostOneYear = leakageCost * yearRatio;

  const maxFlow = Number.isFinite(simultaneousMaxFlow) ? simultaneousMaxFlow : fallbackMaxFlow;
  const minFlow = Number.isFinite(simultaneousMinFlow)
    ? simultaneousMinFlow
    : (fallbackMinFlow === Infinity ? 0 : fallbackMinFlow);

  return {
    totalEnergyConsumption: totalEnergyKwh,
    totalFullLoadEnergy,
    totalUnLoadEnergy,
    totalNoLoadEnergy,
    totalEnergyConsumptionOneYear: compressors.reduce((sum, c) => sum + c.TotalEnergyConsumptionOneYear, 0),
    totalCost,
    totalFullLoadCost,
    totalUnLoadCost,
    totalNoLoadCost,
    totalCostOneYear: compressors.reduce((sum, c) => sum + c.TotalCostOneYear, 0),
    totalAirDelivery: totalAirDelivery > 0 ? totalAirDelivery : 0,
    totalAirDeliveryM3,
    totalAirDeliveryOneYear: compressors.reduce((sum, c) => sum + c.TotalAirDeliveryAmountOneYear, 0),
    totalFullLoadHours,
    totalUnLoadHours,
    totalNoLoadHours,
    validHours: totalSampleHours,
    specificPower: totalAirDelivery > 0 ? totalEnergyKwh / totalAirDelivery : 0,
    costPerVolumeUnit,
    totalCO2Emmision: totalCO2,
    totalCO2EmmisionOneYear: compressors.reduce((sum, c) => sum + c.CO2EmmisionOneYear, 0),
    averageFlow: sumAverageFlow,
    maxFlow: maxFlow === -Infinity ? 0 : maxFlow,
    minFlow: minFlow === Infinity ? 0 : minFlow,
    flowUnit,
    consumptionUnit,
    hasLeakBaseline,
    averageLeakage: hasLeakBaseline ? leakThreshold : 0,
    totalLeakage,
    totalLeakageOneYear,
    leakageRate,
    leakageCost,
    leakageCostOneYear,
    numCompressors: options.totalConfiguredCompressors ?? compressors.length,
    numCompressorsSelected: compressors.length,
  };
}

/**
 * Build CAA System Analyze `y (x)` comparison metrics between the designated main
 * system flow sensor (`y`) and the calculated compressor sum (`x`).
 */
export function buildSystemComparison(systemTotals, systemFlowResult) {
  if (!systemTotals || !systemFlowResult) return null;

  const yAir = systemFlowResult.totalAirDelivery || 0;
  const xAir = systemTotals.totalAirDelivery || 0;
  const totalEnergy = systemTotals.totalEnergyConsumption || 0;
  const totalCost = systemTotals.totalCost || 0;

  const systemSpecificPower = yAir > 0 ? totalEnergy / yAir : 0;
  const compressorSpecificPower = xAir > 0 ? totalEnergy / xAir : 0;
  const systemCostPerVolumeUnit = yAir > 0 ? totalCost / yAir : 0;

  // Leakage in System Mode evaluated against actual plant electricity cost per m³
  const hasLeakBaseline = systemFlowResult.hasLeakBaseline;
  const effectiveUnitCost = systemCostPerVolumeUnit > 0 ? systemCostPerVolumeUnit : systemFlowResult.costPerM3;
  const systemLeakageCost = hasLeakBaseline ? systemFlowResult.totalLeakage * effectiveUnitCost : 0;
  const systemLeakageCostOneYear = hasLeakBaseline ? systemFlowResult.totalLeakageOneYear * effectiveUnitCost : 0;

  const airDeliveryDeltaPct = (yAir > 0 && xAir > 0) ? (xAir - yAir) / yAir : null;

  return {
    flowUnit: systemTotals.flowUnit,
    consumptionUnit: systemTotals.consumptionUnit,
    measuredAverageFlow: systemFlowResult.averageFlow,
    compressorAverageFlow: systemTotals.averageFlow,
    measuredMaxFlow: systemFlowResult.maxFlow,
    compressorMaxFlow: systemTotals.maxFlow,
    measuredMinFlow: systemFlowResult.minFlow,
    measuredTotalAirDelivery: yAir,
    compressorTotalAirDelivery: xAir,
    measuredTotalAirDeliveryOneYear: systemFlowResult.totalAirDeliveryOneYear,
    compressorTotalAirDeliveryOneYear: systemTotals.totalAirDeliveryOneYear,
    systemSpecificPower,
    compressorSpecificPower,
    systemCostPerVolumeUnit,
    compressorCostPerVolumeUnit: systemTotals.costPerVolumeUnit,
    hasLeakBaseline,
    averageLeakage: systemFlowResult.averageLeakage,
    totalLeakage: systemFlowResult.totalLeakage,
    totalLeakageOneYear: systemFlowResult.totalLeakageOneYear,
    leakageRate: systemFlowResult.leakageRate,
    leakageCost: systemLeakageCost,
    leakageCostOneYear: systemLeakageCostOneYear,
    validHours: systemFlowResult.validHours,
    airDeliveryDeltaPct,
  };
}

// ── Batch System Analysis API ────────────────────────────────────────────────

/**
 * Run system/compressor analysis on a Map of channelId → [{ timestampMs, value }].
 */
export function analyzeSystem(compressors, channelDataMap, sampleIntervalSec, options = {}) {
  const energyCostPerKwh = options.energyCostPerKwh ?? DEFAULTS.ENERGY_COST_PER_KWH;
  const voltage = options.voltage ?? DEFAULTS.SUPPLY_VOLTAGE;
  const leakThreshold = options.leakThreshold ?? 0;
  const flowUnit = options.flowUnit ?? 'm\u00B3/h';
  const workHourPerYear = options.workHourPerYear ?? WORKING_HOUR_PER_YEAR;
  const channelUnitMap = options.channelUnitMap || new Map();

  const selectedComps = compressors.filter((c) => c.Selected);
  const analyzed = [];
  const sumFlowByTimestamp = new Map();

  for (const comp of selectedComps) {
    const inputId = comp.getInputChannelId ? comp.getInputChannelId() : comp.Unit;
    const data = channelDataMap.get(inputId) || [];
    const flowId = comp.flowChannelId;
    const flowData = flowId != null ? (channelDataMap.get(flowId) || []) : null;
    const flowChannelUnit = flowId != null ? (channelUnitMap.get(flowId) || comp.flowChannelUnit || flowUnit) : null;

    const acc = createCompressorAccumulator(comp, sampleIntervalSec, {
      energyCostPerKwh,
      tariff: options.tariff,
      voltage,
      workHourPerYear,
      targetFlowUnit: flowUnit,
      flowChannelUnit,
    });

    if (acc.hasAssignedFlow && flowData && flowData.length > 0) {
      for (let i = 0; i < data.length; i++) {
        const r = data[i];
        if (r) acc.feedElectricalSample(r.timestampMs, r.value);
      }
      for (let i = 0; i < flowData.length; i++) {
        const r = flowData[i];
        if (!r) continue;
        const instFlow = acc.feedAssignedFlowSample(r.value, r.timestampMs);
        if (instFlow != null && Number.isFinite(r.timestampMs)) {
          sumFlowByTimestamp.set(r.timestampMs, (sumFlowByTimestamp.get(r.timestampMs) || 0) + instFlow);
        }
      }
    } else {
      for (let i = 0; i < data.length; i++) {
        const r = data[i];
        if (!r) continue;
        const instFlow = acc.feedElectricalSample(r.timestampMs, r.value);
        if (instFlow != null && Number.isFinite(r.timestampMs)) {
          sumFlowByTimestamp.set(r.timestampMs, (sumFlowByTimestamp.get(r.timestampMs) || 0) + instFlow);
        }
      }
    }

    analyzed.push(acc.finalize());
  }

  let simultaneousMaxFlow = -Infinity;
  let simultaneousMinFlow = Infinity;
  for (const totalAtT of sumFlowByTimestamp.values()) {
    if (totalAtT > simultaneousMaxFlow) simultaneousMaxFlow = totalAtT;
    if (totalAtT < simultaneousMinFlow) simultaneousMinFlow = totalAtT;
  }

  const system = computeSystemTotals(analyzed, {
    leakThreshold,
    flowUnit,
    workHourPerYear,
    totalConfiguredCompressors: compressors.length,
    simultaneousMaxFlow: simultaneousMaxFlow === -Infinity ? undefined : simultaneousMaxFlow,
    simultaneousMinFlow: simultaneousMinFlow === Infinity ? undefined : simultaneousMinFlow,
  });

  return { compressors: analyzed, system };
}

// ── System Flow Channel Analysis (CAA System Analyze) ────────────────────────

/**
 * Analyze the designated main system flow channel.
 * Consistent with CAA: when `leakThreshold <= 0`, `hasLeakBaseline` is `false` and leakage is `0`.
 */
export function analyzeSystemFlowChannel(channelData, sampleIntervalSec, options = {}) {
  const leakThreshold = options.leakThreshold ?? 0;
  const srcFlowUnit = options.flowUnit ?? 'm\u00B3/h';
  const targetFlowUnit = options.targetFlowUnit ?? srcFlowUnit;
  const consumptionUnit = getConsumptionUnit(targetFlowUnit);
  const airUnitCost = options.airUnitCost ?? 0;
  const workHourPerYear = options.workHourPerYear ?? WORKING_HOUR_PER_YEAR;

  let sumFlowSec = 0;
  let numValid = 0;
  let maxFlow = -Infinity;
  let minFlow = Infinity;
  let totalSeconds = 0;
  const nextDtSec = createDeltaTracker(sampleIntervalSec);

  for (const r of (channelData || [])) {
    const v = r ? r.value : null;
    if (v == null || !Number.isFinite(v)) continue;
    const clamped = v < 0 ? 0 : v;
    const dtSec = nextDtSec(r.timestampMs);
    sumFlowSec += clamped * dtSec;
    numValid++;
    if (clamped > maxFlow) maxFlow = clamped;
    if (clamped < minFlow) minFlow = clamped;
    totalSeconds += dtSec;
  }

  if (numValid === 0 || totalSeconds <= 0) {
    return {
      averageFlow: 0, maxFlow: 0, minFlow: 0,
      totalAirDelivery: 0, totalAirDeliveryM3: 0, totalAirDeliveryOneYear: 0,
      hasLeakBaseline: leakThreshold > 0,
      averageLeakage: 0,
      totalLeakage: 0, totalLeakageOneYear: 0,
      leakageRate: 0, leakageCost: 0, leakageCostOneYear: 0,
      totalCost: 0, totalCostOneYear: 0, costPerM3: airUnitCost,
      validHours: 0, flowUnit: targetFlowUnit, consumptionUnit,
    };
  }

  const hours = totalSeconds / 3600;
  const flowRatio = ratioToM3PerHour(srcFlowUnit) / ratioToM3PerHour(targetFlowUnit);
  const targetVolumeRatioToM3 = ratioToM3BasedOnFlowUnit(targetFlowUnit);

  const averageFlow = (sumFlowSec / totalSeconds) * flowRatio;
  const convertedMax = (maxFlow === -Infinity ? 0 : maxFlow) * flowRatio;
  const convertedMin = (minFlow === Infinity ? 0 : minFlow) * flowRatio;

  const totalAirDeliveryM3 = (sumFlowSec / 3600) * ratioToM3PerHour(srcFlowUnit);
  const totalAirDelivery = targetVolumeRatioToM3 > 0
    ? totalAirDeliveryM3 / targetVolumeRatioToM3
    : totalAirDeliveryM3;

  const yearRatio = workHourPerYear / hours;
  const totalAirDeliveryOneYear = totalAirDelivery * yearRatio;

  // Only compute leakage when leakThreshold > 0 (CAA consistent behavior)
  const hasLeakBaseline = leakThreshold > 0;
  const totalLeakage = hasLeakBaseline
    ? leakThreshold * hours * flowUnitRatioToOneHour(targetFlowUnit)
    : 0;
  const totalLeakageM3 = totalLeakage * targetVolumeRatioToM3;
  const totalLeakageOneYear = totalLeakage * yearRatio;
  const leakageRate = hasLeakBaseline && totalAirDelivery > 0
    ? Math.min(1, totalLeakage / totalAirDelivery)
    : 0;

  const totalCost = totalAirDeliveryM3 * airUnitCost;
  const totalCostOneYear = totalCost * yearRatio;
  const leakageCost = hasLeakBaseline ? totalLeakageM3 * airUnitCost : 0;
  const leakageCostOneYear = leakageCost * yearRatio;

  return {
    averageFlow,
    maxFlow: convertedMax,
    minFlow: convertedMin,
    totalAirDelivery,
    totalAirDeliveryM3,
    totalAirDeliveryOneYear,
    hasLeakBaseline,
    averageLeakage: hasLeakBaseline ? leakThreshold : 0,
    totalLeakage,
    totalLeakageOneYear,
    leakageRate,
    leakageCost,
    leakageCostOneYear,
    totalCost,
    totalCostOneYear,
    costPerM3: airUnitCost,
    validHours: hours,
    flowUnit: targetFlowUnit,
    consumptionUnit,
  };
}

// ── Multi-Flow Channel Analysis (CAA Flow Analyzes / ANALYZE_TYPE_FLOW) ──────

/**
 * Analyze one or more volumetric flow-rate channels without electrical channels.
 * Mirrors CAA `LeakStatistics.calculateBasedOnFlow()`.
 *
 * @param {Array<{channel_id, unit_in_ascii, logic_channel_description, full_channel_name}>} flowChannels
 * @param {Map<any, Array<{timestampMs, value}>>} channelDataMap
 * @param {number} sampleIntervalSec
 * @param {object} options
 */
export function analyzeFlowChannels(flowChannels, channelDataMap, sampleIntervalSec, options = {}) {
  const targetFlowUnit = options.targetFlowUnit || options.flowUnit || 'm\u00B3/h';
  const consumptionUnit = getConsumptionUnit(targetFlowUnit);
  const targetVolumeRatioToM3 = ratioToM3BasedOnFlowUnit(targetFlowUnit);
  const leakThreshold = options.leakThreshold ?? 0;
  const airUnitCost = options.airUnitCost ?? 0;
  const workHourPerYear = options.workHourPerYear ?? WORKING_HOUR_PER_YEAR;
  const srateHour = sampleIntervalSec / 3600;

  const perChannel = [];
  const sumFlowByTimestamp = new Map();
  let maxValidHours = 0;

  for (const ch of (flowChannels || [])) {
    const chId = ch.channel_id;
    const srcUnit = ch.unit_in_ascii || targetFlowUnit;
    const flowRatio = ratioToM3PerHour(srcUnit) / ratioToM3PerHour(targetFlowUnit);
    const series = channelDataMap.get(chId) || [];

    let sumSrcSec = 0;
    let validSec = 0;
    let count = 0;
    let maxVal = -Infinity;
    let minVal = Infinity;
    const nextDtSec = createDeltaTracker(sampleIntervalSec);

    for (let i = 0; i < series.length; i++) {
      const r = series[i];
      if (!r || r.value == null || !Number.isFinite(r.value)) continue;
      const v = r.value < 0 ? 0 : r.value;
      const dtSec = nextDtSec(r.timestampMs);
      sumSrcSec += v * dtSec;
      validSec += dtSec;
      count++;
      if (v > maxVal) maxVal = v;
      if (v < minVal) minVal = v;
      if (Number.isFinite(r.timestampMs)) {
        sumFlowByTimestamp.set(r.timestampMs, (sumFlowByTimestamp.get(r.timestampMs) || 0) + v * flowRatio);
      }
    }

    const chHours = validSec / 3600;
    if (chHours > maxValidHours) maxValidHours = chHours;

    const chAirM3 = (sumSrcSec / 3600) * ratioToM3PerHour(srcUnit);
    const chAirVol = targetVolumeRatioToM3 > 0 ? chAirM3 / targetVolumeRatioToM3 : chAirM3;
    const chYearRatio = chHours > 0 ? workHourPerYear / chHours : 0;
    const chCost = chAirM3 * airUnitCost;

    perChannel.push({
      channelId: chId,
      name: ch.full_channel_name || ch.logic_channel_description || ch.sensor_description || `Channel ${chId}`,
      sourceUnit: srcUnit,
      flowUnit: targetFlowUnit,
      consumptionUnit,
      resolution: resolveFlowDisplayResolution(ch, targetFlowUnit),
      validHours: chHours,
      averageFlow: validSec > 0 ? (sumSrcSec / validSec) * flowRatio : 0,
      maxFlow: count > 0 ? maxVal * flowRatio : 0,
      minFlow: count > 0 ? minVal * flowRatio : 0,
      totalAirDelivery: chAirVol,
      totalAirDeliveryM3: chAirM3,
      totalAirDeliveryOneYear: chAirVol * chYearRatio,
      totalCost: chCost,
      totalCostOneYear: chCost * chYearRatio,
    });
  }

  let simultaneousMaxFlow = 0;
  let simultaneousMinFlow = Infinity;
  for (const v of sumFlowByTimestamp.values()) {
    if (v > simultaneousMaxFlow) simultaneousMaxFlow = v;
    if (v < simultaneousMinFlow) simultaneousMinFlow = v;
  }
  if (simultaneousMinFlow === Infinity) simultaneousMinFlow = 0;

  const totalAirDelivery = perChannel.reduce((s, c) => s + c.totalAirDelivery, 0);
  const totalAirDeliveryM3 = perChannel.reduce((s, c) => s + c.totalAirDeliveryM3, 0);
  const averageFlow = perChannel.reduce((s, c) => s + c.averageFlow, 0);
  const yearRatio = maxValidHours > 0 ? workHourPerYear / maxValidHours : 0;
  const totalAirDeliveryOneYear = totalAirDelivery * yearRatio;

  const totalCost = totalAirDeliveryM3 * airUnitCost;
  const totalCostOneYear = totalCost * yearRatio;

  const hasLeakBaseline = leakThreshold > 0;
  const totalLeakage = hasLeakBaseline && maxValidHours > 0
    ? leakThreshold * maxValidHours * flowUnitRatioToOneHour(targetFlowUnit)
    : 0;
  const totalLeakageM3 = totalLeakage * targetVolumeRatioToM3;
  const totalLeakageOneYear = totalLeakage * yearRatio;
  const leakageRate = hasLeakBaseline && totalAirDelivery > 0
    ? Math.min(1, totalLeakage / totalAirDelivery)
    : 0;
  const leakageCost = hasLeakBaseline ? totalLeakageM3 * airUnitCost : 0;
  const leakageCostOneYear = leakageCost * yearRatio;

  return {
    flowUnit: targetFlowUnit,
    consumptionUnit,
    flowResolution: perChannel.length > 0 ? Math.max(...perChannel.map((c) => c.resolution)) : getDefaultUnitResolution(targetFlowUnit),
    validHours: maxValidHours,
    averageFlow,
    maxFlow: simultaneousMaxFlow,
    minFlow: simultaneousMinFlow,
    totalAirDelivery,
    totalAirDeliveryM3,
    totalAirDeliveryOneYear,
    costPerM3: airUnitCost,
    totalCost,
    totalCostOneYear,
    hasLeakBaseline,
    averageLeakage: hasLeakBaseline ? leakThreshold : 0,
    totalLeakage,
    totalLeakageOneYear,
    leakageRate,
    leakageCost,
    leakageCostOneYear,
    channels: perChannel,
  };
}

// ── Streaming / Chunked Analyzer Session (O(1) Memory per Page) ──────────────

/**
 * Create an incremental streaming analyzer session that processes paged rows
 * `{ timestampMs, values: { [channelId]: number } }` without accumulating `allRows` in memory.
 */
export function createStreamingAnalyzer(config = {}) {
  const {
    mode = 'compressor', // 'flow' | 'compressor' | 'system'
    compressors = [],
    channels = [],
    selectedFlowChannelIds = null,
    systemFlowChannelId = null,
    sampleIntervalSec = 1,
    startTimeMs = null,
    stopTimeMs = null,
    options = {},
  } = config;

  const targetFlowUnit = options.targetFlowUnit || options.flowUnit || 'm\u00B3/h';
  const consumptionUnit = getConsumptionUnit(targetFlowUnit);
  const targetVolumeRatioToM3 = ratioToM3BasedOnFlowUnit(targetFlowUnit);
  const leakThreshold = options.leakThreshold ?? 0;
  const airUnitCost = options.airUnitCost ?? 0;
  const workHourPerYear = options.workHourPerYear ?? WORKING_HOUR_PER_YEAR;
  const srateHour = sampleIntervalSec / 3600;

  const channelById = new Map();
  for (const ch of channels) {
    channelById.set(ch.channel_id, ch);
  }

  // 1. Compressor accumulators (for 'compressor' and 'system' modes)
  const compAccs = [];
  if (mode !== 'flow') {
    for (const comp of compressors) {
      if (!comp.Selected) continue;
      const inputId = comp.getInputChannelId ? comp.getInputChannelId() : comp.Unit;
      const flowId = comp.flowChannelId;
      const flowCh = flowId != null ? channelById.get(flowId) : null;
      const acc = createCompressorAccumulator(comp, sampleIntervalSec, {
        ...options,
        targetFlowUnit,
        flowChannelUnit: flowCh ? flowCh.unit_in_ascii : comp.flowChannelUnit,
      });
      compAccs.push({
        inputId,
        flowId,
        acc,
      });
    }
  }

  let compSimultaneousMax = -Infinity;
  let compSimultaneousMin = Infinity;

  // 2. System designated flow channel accumulator (for 'system' mode)
  const sysFlowCh = systemFlowChannelId != null ? channelById.get(systemFlowChannelId) : null;
  const sysFlowSrcUnit = sysFlowCh ? (sysFlowCh.unit_in_ascii || targetFlowUnit) : targetFlowUnit;
  const sysFlowRatio = ratioToM3PerHour(sysFlowSrcUnit) / ratioToM3PerHour(targetFlowUnit);
  const nextSysFlowDtSec = createDeltaTracker(sampleIntervalSec);
  let sysFlowSumSec = 0;
  let sysFlowValidSec = 0;
  let sysFlowCount = 0;
  let sysFlowMax = -Infinity;
  let sysFlowMin = Infinity;

  // 3. Flow-only mode accumulators (for 'flow' mode)
  const activeFlowChs = mode === 'flow'
    ? channels.filter((ch) => {
      if (classifyChannel(ch.unit_in_ascii) !== 'flow') return false;
      if (Array.isArray(selectedFlowChannelIds) && selectedFlowChannelIds.length > 0) {
        return selectedFlowChannelIds.includes(ch.channel_id);
      }
      return true;
    })
    : [];

  const flowChAccs = activeFlowChs.map((ch) => {
    const srcUnit = ch.unit_in_ascii || targetFlowUnit;
    return {
      ch,
      chId: ch.channel_id,
      srcUnit,
      flowRatio: ratioToM3PerHour(srcUnit) / ratioToM3PerHour(targetFlowUnit),
      nextDtSec: createDeltaTracker(sampleIntervalSec),
      sumSrcSec: 0,
      validSec: 0,
      count: 0,
      maxVal: -Infinity,
      minVal: Infinity,
    };
  });
  let flowSimultaneousMax = -Infinity;
  let flowSimultaneousMin = Infinity;

  // 4. Environmental extremes: Pressure & Dew Point channels (CAA getMaxMinDewpointPressure)
  const pressureChs = channels.filter((ch) => classifyChannel(ch.unit_in_ascii) === 'pressure');
  const dewpointChs = channels.filter((ch) => classifyChannel(ch.unit_in_ascii) === 'dewpoint');

  const createEnvTracker = (envChs) => {
    if (!envChs.length) return { available: false, unitMismatch: false, unit: '', min: 0, max: 0, avg: 0, count: 0, sum: 0 };
    const firstUnit = (envChs[0].unit_in_ascii || '').trim();
    const unitMismatch = envChs.some((c) => (c.unit_in_ascii || '').trim() !== firstUnit);
    return {
      chs: envChs,
      available: false,
      unitMismatch,
      unit: firstUnit,
      min: Infinity,
      max: -Infinity,
      sum: 0,
      count: 0,
    };
  };

  const pressureTracker = createEnvTracker(pressureChs);
  const dewpointTracker = createEnvTracker(dewpointChs);

  function feedRows(rows) {
    if (!rows || !rows.length) return;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || !row.values) continue;
      const ts = row.timestampMs;
      if (startTimeMs != null && ts < startTimeMs) continue;
      if (stopTimeMs != null && ts > stopTimeMs) continue;

      const vals = row.values;

      // Compressors
      if (compAccs.length > 0) {
        let sumCompFlowAtRow = 0;
        let anyCompValidAtRow = false;
        for (let k = 0; k < compAccs.length; k++) {
          const item = compAccs[k];
          const elecVal = vals[item.inputId];
          const calcFlow = item.acc.feedElectricalSample(ts, elecVal);

          if (item.acc.hasAssignedFlow) {
            const fVal = vals[item.flowId];
            const assignedFlow = item.acc.feedAssignedFlowSample(fVal, ts);
            if (assignedFlow != null) {
              sumCompFlowAtRow += assignedFlow;
              anyCompValidAtRow = true;
            }
          } else if (calcFlow != null) {
            sumCompFlowAtRow += calcFlow;
            anyCompValidAtRow = true;
          }
        }
        if (anyCompValidAtRow) {
          if (sumCompFlowAtRow > compSimultaneousMax) compSimultaneousMax = sumCompFlowAtRow;
          if (sumCompFlowAtRow < compSimultaneousMin) compSimultaneousMin = sumCompFlowAtRow;
        }
      }

      // System flow channel
      if (mode === 'system' && systemFlowChannelId != null) {
        const sv = vals[systemFlowChannelId];
        if (sv != null && Number.isFinite(sv)) {
          const clamped = sv < 0 ? 0 : sv;
          const dtSec = nextSysFlowDtSec(ts);
          sysFlowSumSec += clamped * dtSec;
          sysFlowValidSec += dtSec;
          sysFlowCount++;
          if (clamped > sysFlowMax) sysFlowMax = clamped;
          if (clamped < sysFlowMin) sysFlowMin = clamped;
        }
      }

      // Flow-only mode channels
      if (flowChAccs.length > 0) {
        let sumFlowAtRow = 0;
        let anyFlowAtRow = false;
        for (let k = 0; k < flowChAccs.length; k++) {
          const fa = flowChAccs[k];
          const fv = vals[fa.chId];
          if (fv != null && Number.isFinite(fv)) {
            const clamped = fv < 0 ? 0 : fv;
            const dtSec = fa.nextDtSec(ts);
            fa.sumSrcSec += clamped * dtSec;
            fa.validSec += dtSec;
            fa.count++;
            if (clamped > fa.maxVal) fa.maxVal = clamped;
            if (clamped < fa.minVal) fa.minVal = clamped;
            sumFlowAtRow += clamped * fa.flowRatio;
            anyFlowAtRow = true;
          }
        }
        if (anyFlowAtRow) {
          if (sumFlowAtRow > flowSimultaneousMax) flowSimultaneousMax = sumFlowAtRow;
          if (sumFlowAtRow < flowSimultaneousMin) flowSimultaneousMin = sumFlowAtRow;
        }
      }

      // Environmental trackers
      if (pressureTracker.chs) {
        for (let k = 0; k < pressureTracker.chs.length; k++) {
          const pv = vals[pressureTracker.chs[k].channel_id];
          if (pv != null && Number.isFinite(pv)) {
            pressureTracker.available = true;
            if (pv < pressureTracker.min) pressureTracker.min = pv;
            if (pv > pressureTracker.max) pressureTracker.max = pv;
            pressureTracker.sum += pv;
            pressureTracker.count++;
          }
        }
      }
      if (dewpointTracker.chs) {
        for (let k = 0; k < dewpointTracker.chs.length; k++) {
          const dv = vals[dewpointTracker.chs[k].channel_id];
          if (dv != null && Number.isFinite(dv)) {
            dewpointTracker.available = true;
            if (dv < dewpointTracker.min) dewpointTracker.min = dv;
            if (dv > dewpointTracker.max) dewpointTracker.max = dv;
            dewpointTracker.sum += dv;
            dewpointTracker.count++;
          }
        }
      }
    }
  }

  function finalizeTracker(t) {
    if (!t.available || t.count === 0) {
      return { available: false, unitMismatch: Boolean(t.unitMismatch), unit: t.unit || '', min: 0, max: 0, avg: 0 };
    }
    return {
      available: true,
      unitMismatch: Boolean(t.unitMismatch),
      unit: t.unit,
      min: t.min === Infinity ? 0 : t.min,
      max: t.max === -Infinity ? 0 : t.max,
      avg: t.sum / t.count,
    };
  }

  function finalize() {
    const envStats = {
      pressure: finalizeTracker(pressureTracker),
      dewpoint: finalizeTracker(dewpointTracker),
    };

    if (mode === 'flow') {
      let maxValidHours = 0;
      const perChannel = flowChAccs.map((fa) => {
        const chHours = fa.validSec / 3600;
        if (chHours > maxValidHours) maxValidHours = chHours;
        const chAirM3 = (fa.sumSrcSec / 3600) * ratioToM3PerHour(fa.srcUnit);
        const chAirVol = targetVolumeRatioToM3 > 0 ? chAirM3 / targetVolumeRatioToM3 : chAirM3;
        const chYearRatio = chHours > 0 ? workHourPerYear / chHours : 0;
        const chCost = chAirM3 * airUnitCost;

        return {
          channelId: fa.chId,
          name: fa.ch.full_channel_name || fa.ch.logic_channel_description || fa.ch.sensor_description || `Channel ${fa.chId}`,
          sourceUnit: fa.srcUnit,
          flowUnit: targetFlowUnit,
          consumptionUnit,
          resolution: resolveFlowDisplayResolution(fa.ch, targetFlowUnit),
          validHours: chHours,
          averageFlow: fa.validSec > 0 ? (fa.sumSrcSec / fa.validSec) * fa.flowRatio : 0,
          maxFlow: fa.count > 0 ? fa.maxVal * fa.flowRatio : 0,
          minFlow: fa.count > 0 ? fa.minVal * fa.flowRatio : 0,
          totalAirDelivery: chAirVol,
          totalAirDeliveryM3: chAirM3,
          totalAirDeliveryOneYear: chAirVol * chYearRatio,
          totalCost: chCost,
          totalCostOneYear: chCost * chYearRatio,
        };
      });

      const totalAirDelivery = perChannel.reduce((s, c) => s + c.totalAirDelivery, 0);
      const totalAirDeliveryM3 = perChannel.reduce((s, c) => s + c.totalAirDeliveryM3, 0);
      const averageFlow = perChannel.reduce((s, c) => s + c.averageFlow, 0);
      const yearRatio = maxValidHours > 0 ? workHourPerYear / maxValidHours : 0;
      const totalAirDeliveryOneYear = totalAirDelivery * yearRatio;
      const totalCost = totalAirDeliveryM3 * airUnitCost;
      const totalCostOneYear = totalCost * yearRatio;

      const hasLeakBaseline = leakThreshold > 0;
      const totalLeakage = hasLeakBaseline && maxValidHours > 0
        ? leakThreshold * maxValidHours * flowUnitRatioToOneHour(targetFlowUnit)
        : 0;
      const totalLeakageM3 = totalLeakage * targetVolumeRatioToM3;
      const totalLeakageOneYear = totalLeakage * yearRatio;
      const leakageRate = hasLeakBaseline && totalAirDelivery > 0
        ? Math.min(1, totalLeakage / totalAirDelivery)
        : 0;
      const leakageCost = hasLeakBaseline ? totalLeakageM3 * airUnitCost : 0;
      const leakageCostOneYear = leakageCost * yearRatio;

      return {
        mode: 'flow',
        compressors: [],
        system: null,
        systemFlow: null,
        systemComparison: null,
        envStats,
        flowReport: {
          flowUnit: targetFlowUnit,
          consumptionUnit,
          flowResolution: perChannel.length > 0 ? Math.max(...perChannel.map((c) => c.resolution)) : getDefaultUnitResolution(targetFlowUnit),
          validHours: maxValidHours,
          averageFlow,
          maxFlow: flowSimultaneousMax === -Infinity ? 0 : flowSimultaneousMax,
          minFlow: flowSimultaneousMin === Infinity ? 0 : flowSimultaneousMin,
          totalAirDelivery,
          totalAirDeliveryM3,
          totalAirDeliveryOneYear,
          costPerM3: airUnitCost,
          totalCost,
          totalCostOneYear,
          hasLeakBaseline,
          averageLeakage: hasLeakBaseline ? leakThreshold : 0,
          totalLeakage,
          totalLeakageOneYear,
          leakageRate,
          leakageCost,
          leakageCostOneYear,
          channels: perChannel,
        },
      };
    }

    // Finalize compressors
    const analyzedCompressors = compAccs.map((item) => item.acc.finalize());
    const system = computeSystemTotals(analyzedCompressors, {
      leakThreshold,
      flowUnit: targetFlowUnit,
      workHourPerYear,
      totalConfiguredCompressors: compressors.length,
      simultaneousMaxFlow: compSimultaneousMax === -Infinity ? undefined : compSimultaneousMax,
      simultaneousMinFlow: compSimultaneousMin === Infinity ? undefined : compSimultaneousMin,
    });

    // Finalize system flow channel if in 'system' mode
    let systemFlow = null;
    let systemComparison = null;
    if (mode === 'system' && systemFlowChannelId != null) {
      const hours = sysFlowValidSec / 3600;
      if (sysFlowCount > 0 && hours > 0) {
        const totalAirM3 = (sysFlowSumSec / 3600) * ratioToM3PerHour(sysFlowSrcUnit);
        const totalAirVol = targetVolumeRatioToM3 > 0 ? totalAirM3 / targetVolumeRatioToM3 : totalAirM3;
        const yearRatio = workHourPerYear / hours;
        const totalAirOneYear = totalAirVol * yearRatio;
        const hasLeakBaseline = leakThreshold > 0;
        const totalLeakage = hasLeakBaseline
          ? leakThreshold * hours * flowUnitRatioToOneHour(targetFlowUnit)
          : 0;
        const totalLeakageM3 = totalLeakage * targetVolumeRatioToM3;
        const totalLeakageOneYear = totalLeakage * yearRatio;
        const leakageRate = hasLeakBaseline && totalAirVol > 0
          ? Math.min(1, totalLeakage / totalAirVol)
          : 0;
        const totalCost = totalAirM3 * airUnitCost;

        systemFlow = {
          averageFlow: (sysFlowSumSec / sysFlowValidSec) * sysFlowRatio,
          maxFlow: (sysFlowMax === -Infinity ? 0 : sysFlowMax) * sysFlowRatio,
          minFlow: (sysFlowMin === Infinity ? 0 : sysFlowMin) * sysFlowRatio,
          totalAirDelivery: totalAirVol,
          totalAirDeliveryM3: totalAirM3,
          totalAirDeliveryOneYear: totalAirOneYear,
          hasLeakBaseline,
          averageLeakage: hasLeakBaseline ? leakThreshold : 0,
          totalLeakage,
          totalLeakageOneYear,
          leakageRate,
          leakageCost: hasLeakBaseline ? totalLeakageM3 * airUnitCost : 0,
          leakageCostOneYear: hasLeakBaseline ? totalLeakageM3 * airUnitCost * yearRatio : 0,
          totalCost,
          totalCostOneYear: totalCost * yearRatio,
          costPerM3: airUnitCost,
          validHours: hours,
          flowUnit: targetFlowUnit,
          consumptionUnit,
        };
      } else {
        systemFlow = analyzeSystemFlowChannel([], sampleIntervalSec, {
          leakThreshold,
          flowUnit: sysFlowSrcUnit,
          targetFlowUnit,
          airUnitCost,
          workHourPerYear,
        });
      }
      systemComparison = buildSystemComparison(system, systemFlow);
    }

    return {
      mode,
      compressors: analyzedCompressors,
      system,
      systemFlow,
      systemComparison,
      flowReport: null,
      envStats,
    };
  }

  function getRawSnapshot() {
    const targetToM3H = ratioToM3PerHour(targetFlowUnit) || 1;
    const envStats = {
      pressure: finalizeTracker(pressureTracker),
      dewpoint: finalizeTracker(dewpointTracker),
    };
    return {
      mode,
      totalConfiguredCompressors: compressors.length,
      systemFlowChannelId,
      compRaw: compAccs.map((item) => item.acc.getRawSummary()),
      compSimultaneousMaxM3H: compSimultaneousMax === -Infinity ? null : compSimultaneousMax * targetToM3H,
      compSimultaneousMinM3H: compSimultaneousMin === Infinity ? null : compSimultaneousMin * targetToM3H,
      sysFlowRaw: mode === 'system' && systemFlowChannelId != null
        ? {
          srcUnit: sysFlowSrcUnit,
          sumSec: sysFlowSumSec,
          validSec: sysFlowValidSec,
          count: sysFlowCount,
          maxVal: sysFlowMax === -Infinity ? 0 : sysFlowMax,
          minVal: sysFlowMin === Infinity ? 0 : sysFlowMin,
        }
        : null,
      flowRaw: flowChAccs.map((fa) => ({
        chId: fa.chId,
        name: fa.ch.full_channel_name || fa.ch.logic_channel_description || fa.ch.sensor_description || `Channel ${fa.chId}`,
        srcUnit: fa.srcUnit,
        sumSec: fa.sumSrcSec,
        validSec: fa.validSec,
        count: fa.count,
        maxVal: fa.maxVal === -Infinity ? 0 : fa.maxVal,
        minVal: fa.minVal === Infinity ? 0 : fa.minVal,
      })),
      flowSimultaneousMaxM3H: flowSimultaneousMax === -Infinity ? 0 : flowSimultaneousMax * targetToM3H,
      flowSimultaneousMinM3H: flowSimultaneousMin === Infinity ? 0 : flowSimultaneousMin * targetToM3H,
      envStats,
    };
  }

  return {
    feedRows,
    finalize,
    getRawSnapshot,
  };
}

/**
 * Stage-2 instant (< 1 ms) recomputation from a cached Stage-1 raw scan snapshot.
 * Allows changing Currency, Energy Cost / Dual-Tariff rates, Cost per m³, CO₂/kWh,
 * Working Hours/Year, Display Flow Unit, or Leakage Baseline without re-scanning raw pages.
 */
export function recomputeReportFromSnapshot(snapshot, params = {}) {
  if (!snapshot) return null;

  const {
    energyCostPerKwh = DEFAULTS.ENERGY_COST_PER_KWH,
    tariff = null,
    airUnitCost = 0,
    co2EmissionPerKWh = DEFAULTS.CO2_EMISSION_PER_KWH,
    workHourPerYear = WORKING_HOUR_PER_YEAR,
    targetFlowUnit = 'm\u00B3/h',
    leakThreshold = 0,
  } = params;

  const consumptionUnit = getConsumptionUnit(targetFlowUnit);
  const targetVolumeRatioToM3 = ratioToM3BasedOnFlowUnit(targetFlowUnit);
  const targetM3H = ratioToM3PerHour(targetFlowUnit) || 1;
  const envStats = snapshot.envStats || {
    pressure: { available: false, unitMismatch: false, unit: '', min: 0, max: 0, avg: 0 },
    dewpoint: { available: false, unitMismatch: false, unit: '', min: 0, max: 0, avg: 0 },
  };

  const rateForHour = (h) => {
    if (tariff && tariff.dualTariff) {
      const s1 = Number(tariff.tariff1StartHour);
      const e1 = Number(tariff.tariff1EndHour);
      const s2 = Number(tariff.tariff2StartHour);
      const e2 = Number(tariff.tariff2EndHour);
      if (isHourInWindow(h, s1, e1)) return Number(tariff.tariff1Cost) || 0;
      if (isHourInWindow(h, s2, e2)) return Number(tariff.tariff2Cost) || 0;
      return Number(tariff.tariff1Cost) || 0;
    }
    return energyCostPerKwh;
  };

  if (snapshot.mode === 'flow') {
    let maxValidHours = 0;
    const perChannel = (snapshot.flowRaw || []).map((fa) => {
      const flowRatio = ratioToM3PerHour(fa.srcUnit) / targetM3H;
      const chHours = fa.validSec / 3600;
      if (chHours > maxValidHours) maxValidHours = chHours;
      const chAirM3 = (fa.sumSec / 3600) * ratioToM3PerHour(fa.srcUnit);
      const chAirVol = targetVolumeRatioToM3 > 0 ? chAirM3 / targetVolumeRatioToM3 : chAirM3;
      const chYearRatio = chHours > 0 ? workHourPerYear / chHours : 0;
      const chCost = chAirM3 * airUnitCost;

      return {
        channelId: fa.chId,
        name: fa.name,
        sourceUnit: fa.srcUnit,
        flowUnit: targetFlowUnit,
        consumptionUnit,
        validHours: chHours,
        averageFlow: fa.validSec > 0 ? (fa.sumSec / fa.validSec) * flowRatio : 0,
        maxFlow: fa.count > 0 ? fa.maxVal * flowRatio : 0,
        minFlow: fa.count > 0 ? fa.minVal * flowRatio : 0,
        totalAirDelivery: chAirVol,
        totalAirDeliveryM3: chAirM3,
        totalAirDeliveryOneYear: chAirVol * chYearRatio,
        totalCost: chCost,
        totalCostOneYear: chCost * chYearRatio,
      };
    });

    const totalAirDelivery = perChannel.reduce((s, c) => s + c.totalAirDelivery, 0);
    const totalAirDeliveryM3 = perChannel.reduce((s, c) => s + c.totalAirDeliveryM3, 0);
    const averageFlow = perChannel.reduce((s, c) => s + c.averageFlow, 0);
    const yearRatio = maxValidHours > 0 ? workHourPerYear / maxValidHours : 0;
    const totalAirDeliveryOneYear = totalAirDelivery * yearRatio;
    const totalCost = totalAirDeliveryM3 * airUnitCost;
    const totalCostOneYear = totalCost * yearRatio;

    const hasLeakBaseline = leakThreshold > 0;
    const totalLeakage = hasLeakBaseline && maxValidHours > 0
      ? leakThreshold * maxValidHours * flowUnitRatioToOneHour(targetFlowUnit)
      : 0;
    const totalLeakageM3 = totalLeakage * targetVolumeRatioToM3;
    const totalLeakageOneYear = totalLeakage * yearRatio;
    const leakageRate = hasLeakBaseline && totalAirDelivery > 0
      ? Math.min(1, totalLeakage / totalAirDelivery)
      : 0;
    const leakageCost = hasLeakBaseline ? totalLeakageM3 * airUnitCost : 0;
    const leakageCostOneYear = leakageCost * yearRatio;

    return {
      mode: 'flow',
      compressors: [],
      system: null,
      systemFlow: null,
      systemComparison: null,
      envStats,
      flowReport: {
        flowUnit: targetFlowUnit,
        consumptionUnit,
        validHours: maxValidHours,
        averageFlow,
        maxFlow: (snapshot.flowSimultaneousMaxM3H || 0) / targetM3H,
        minFlow: (snapshot.flowSimultaneousMinM3H || 0) / targetM3H,
        totalAirDelivery,
        totalAirDeliveryM3,
        totalAirDeliveryOneYear,
        costPerM3: airUnitCost,
        totalCost,
        totalCostOneYear,
        hasLeakBaseline,
        averageLeakage: hasLeakBaseline ? leakThreshold : 0,
        totalLeakage,
        totalLeakageOneYear,
        leakageRate,
        leakageCost,
        leakageCostOneYear,
        channels: perChannel,
      },
    };
  }

  // Reconstruct finalized Compressor instances from raw summaries
  const analyzedCompressors = (snapshot.compRaw || []).map((raw) => {
    const comp = Compressor.fromJSON(raw.compressorJson || {});
    comp.resetStatisticsValues();
    comp.CO2EmmisionPerKWh = co2EmissionPerKWh;

    if (raw.numValidElectrical === 0 && raw.numValidAssignedFlow === 0) {
      return comp;
    }

    const totalSeconds = raw.fullLoadSeconds + raw.unLoadSeconds + raw.noLoadSeconds;
    const totalHours = totalSeconds / 3600;

    comp.FullLoadHours = raw.fullLoadSeconds / 3600;
    comp.UnLoadHours = raw.unLoadSeconds / 3600;
    comp.NoLoadHours = raw.noLoadSeconds / 3600;
    comp.TotalHours = totalHours;

    comp.FullLoadPercentageMeasurementInterval = raw.validSeconds > 0 ? raw.fullLoadSeconds / raw.validSeconds : 0;
    comp.UnLoadPercentageMeasurementInterval = raw.validSeconds > 0 ? raw.unLoadSeconds / raw.validSeconds : 0;
    comp.NoLoadPercentageMeasurementInterval = raw.validSeconds > 0 ? raw.noLoadSeconds / raw.validSeconds : 0;

    comp.FullLoadEnergyConsumption = raw.fullLoadEnergyKwh;
    comp.UnLoadEnergyConsumption = raw.unLoadEnergyKwh;
    comp.NoLoadEnergyConsumption = raw.noLoadEnergyKwh;
    comp.TotalEnergyConsumption = raw.fullLoadEnergyKwh + raw.unLoadEnergyKwh + raw.noLoadEnergyKwh;

    let fullLoadCost = 0;
    let unLoadCost = 0;
    let noLoadCost = 0;
    for (let h = 0; h < 24; h++) {
      const r = rateForHour(h);
      fullLoadCost += (raw.hourlyFullEnergyKwh[h] || 0) * r;
      unLoadCost += (raw.hourlyUnLoadEnergyKwh[h] || 0) * r;
      noLoadCost += (raw.hourlyNoLoadEnergyKwh[h] || 0) * r;
    }
    comp.FullLoadEnergyCost = fullLoadCost;
    comp.UnLoadEnergyCost = unLoadCost;
    comp.NoLoadEnergyCost = noLoadCost;
    comp.TotalCost = fullLoadCost + unLoadCost + noLoadCost;

    comp.NumOfLoadChanges = raw.numLoadChanges;
    comp.NumOfLoad_UnloadChanges = raw.numLoadUnloadCycles;
    comp.NumStarts = raw.numStarts;
    comp.CO2Emmision = comp.TotalEnergyConsumption * co2EmissionPerKWh;
    comp.ReportFlowUnit = targetFlowUnit;
    comp.SpecificPowerUnit = `kWh/${consumptionUnit}`;

    if (raw.hasAssignedFlow && raw.numValidAssignedFlow > 0 && raw.validAssignedFlowSeconds > 0) {
      const flowRatio = ratioToM3PerHour(raw.assignedFlowSrcUnit) / targetM3H;
      comp.AverageFlow = (raw.sumAssignedFlowSec / raw.validAssignedFlowSeconds) * flowRatio;
      comp.MaxFlow = raw.maxAssignedFlow * flowRatio;
      comp.MinFlow = raw.minAssignedFlow * flowRatio;
      const totalM3 = (raw.sumAssignedFlowSec / 3600) * ratioToM3PerHour(raw.assignedFlowSrcUnit);
      comp.TotalAirDeliveryM3 = totalM3;
      comp.TotalAirDeliveryAmount = targetVolumeRatioToM3 > 0 ? totalM3 / targetVolumeRatioToM3 : totalM3;
    } else if (raw.numValidElectrical > 0 && raw.validSeconds > 0) {
      const flowRatio = ratioToM3PerHour(raw.calcFlowSrcUnit) / targetM3H;
      comp.AverageFlow = (raw.sumCalcFlowSec / raw.validSeconds) * flowRatio;
      comp.MaxFlow = raw.maxCalcFlow * flowRatio;
      comp.MinFlow = raw.minCalcFlow * flowRatio;
      const totalM3 = (raw.sumCalcFlowSec / 3600) * ratioToM3PerHour(raw.calcFlowSrcUnit);
      comp.TotalAirDeliveryM3 = totalM3;
      comp.TotalAirDeliveryAmount = targetVolumeRatioToM3 > 0 ? totalM3 / targetVolumeRatioToM3 : totalM3;
    }

    const effectiveSeconds = raw.validSeconds > 0 ? raw.validSeconds : raw.validAssignedFlowSeconds;
    const yearRatio = effectiveSeconds > 0 ? (workHourPerYear * 3600) / effectiveSeconds : 0;
    comp.yearRatio = yearRatio;

    comp.FullLoadHoursOneYear = comp.FullLoadHours * yearRatio;
    comp.UnLoadHoursOneYear = comp.UnLoadHours * yearRatio;
    comp.NoLoadHoursOneYear = comp.NoLoadHours * yearRatio;
    comp.FullLoadEnergyConsumptionOneYear = comp.FullLoadEnergyConsumption * yearRatio;
    comp.UnLoadEnergyConsumptionOneYear = comp.UnLoadEnergyConsumption * yearRatio;
    comp.NoLoadEnergyConsumptionOneYear = comp.NoLoadEnergyConsumption * yearRatio;
    comp.TotalEnergyConsumptionOneYear = comp.TotalEnergyConsumption * yearRatio;
    comp.TotalCostOneYear = comp.TotalCost * yearRatio;
    comp.FullLoadEnergyCostOneYear = comp.FullLoadEnergyCost * yearRatio;
    comp.UnLoadEnergyCostOneYear = comp.UnLoadEnergyCost * yearRatio;
    comp.NoLoadEnergyCostOneYear = comp.NoLoadEnergyCost * yearRatio;
    comp.NumOfLoadChangesOneYear = raw.numLoadChanges * yearRatio;
    comp.NumOfLoad_UnloadChangesOneYear = raw.numLoadUnloadCycles * yearRatio;
    comp.NumStartsOneYear = raw.numStarts * yearRatio;
    comp.CO2EmmisionOneYear = comp.CO2Emmision * yearRatio;
    comp.TotalAirDeliveryAmountOneYear = comp.TotalAirDeliveryAmount * yearRatio;

    if (comp.TotalAirDeliveryAmount > 0) {
      comp.SpecificPower = comp.TotalEnergyConsumption / comp.TotalAirDeliveryAmount;
      comp.AirUnitCost = comp.TotalCost / comp.TotalAirDeliveryAmount;
    } else {
      comp.SpecificPower = 0;
      comp.AirUnitCost = 0;
    }
    return comp;
  });

  const system = computeSystemTotals(analyzedCompressors, {
    leakThreshold,
    flowUnit: targetFlowUnit,
    workHourPerYear,
    totalConfiguredCompressors: snapshot.totalConfiguredCompressors ?? analyzedCompressors.length,
    simultaneousMaxFlow: snapshot.compSimultaneousMaxM3H != null ? snapshot.compSimultaneousMaxM3H / targetM3H : undefined,
    simultaneousMinFlow: snapshot.compSimultaneousMinM3H != null ? snapshot.compSimultaneousMinM3H / targetM3H : undefined,
  });

  let systemFlow = null;
  let systemComparison = null;
  if (snapshot.mode === 'system' && snapshot.sysFlowRaw) {
    const sf = snapshot.sysFlowRaw;
    const hours = sf.validSec / 3600;
    if (sf.count > 0 && hours > 0) {
      const sysFlowRatio = ratioToM3PerHour(sf.srcUnit) / targetM3H;
      const totalAirM3 = (sf.sumSec / 3600) * ratioToM3PerHour(sf.srcUnit);
      const totalAirVol = targetVolumeRatioToM3 > 0 ? totalAirM3 / targetVolumeRatioToM3 : totalAirM3;
      const yearRatio = workHourPerYear / hours;
      const totalAirOneYear = totalAirVol * yearRatio;
      const hasLeakBaseline = leakThreshold > 0;
      const totalLeakage = hasLeakBaseline
        ? leakThreshold * hours * flowUnitRatioToOneHour(targetFlowUnit)
        : 0;
      const totalLeakageM3 = totalLeakage * targetVolumeRatioToM3;
      const totalLeakageOneYear = totalLeakage * yearRatio;
      const leakageRate = hasLeakBaseline && totalAirVol > 0
        ? Math.min(1, totalLeakage / totalAirVol)
        : 0;
      const totalCost = totalAirM3 * airUnitCost;

      systemFlow = {
        averageFlow: (sf.sumSec / sf.validSec) * sysFlowRatio,
        maxFlow: sf.maxVal * sysFlowRatio,
        minFlow: sf.minVal * sysFlowRatio,
        totalAirDelivery: totalAirVol,
        totalAirDeliveryM3: totalAirM3,
        totalAirDeliveryOneYear: totalAirOneYear,
        hasLeakBaseline,
        averageLeakage: hasLeakBaseline ? leakThreshold : 0,
        totalLeakage,
        totalLeakageOneYear,
        leakageRate,
        leakageCost: hasLeakBaseline ? totalLeakageM3 * airUnitCost : 0,
        leakageCostOneYear: hasLeakBaseline ? totalLeakageM3 * airUnitCost * yearRatio : 0,
        totalCost,
        totalCostOneYear: totalCost * yearRatio,
        costPerM3: airUnitCost,
        validHours: hours,
        flowUnit: targetFlowUnit,
        consumptionUnit,
      };
    } else {
      systemFlow = analyzeSystemFlowChannel([], 1, {
        leakThreshold,
        flowUnit: sf.srcUnit,
        targetFlowUnit,
        airUnitCost,
        workHourPerYear,
      });
    }
    systemComparison = buildSystemComparison(system, systemFlow);
  }

  return {
    mode: snapshot.mode,
    compressors: analyzedCompressors,
    system,
    systemFlow,
    systemComparison,
    flowReport: null,
    envStats,
  };
}

// ── Channel classification & extraction helpers ──────────────────────────────

/**
 * Classify a channel by its unit string to determine what kind of data it carries.
 */
export function classifyChannel(unitText) {
  if (!unitText) return 'unknown';
  const u = unitText.trim();

  if (isCurrentUnit(u)) return 'current';
  if (isFlowRateUnit(u)) return 'flow';
  if (isPressureUnit(u)) return 'pressure';
  if (isDewpointUnit(u)) return 'dewpoint';
  if (isPowerUnit(u)) return 'power';
  if (isEnergyUnit(u)) return 'energy';
  if (u === 'V' || u === 'mV' || u === 'uV' || u === 'KV') return 'voltage';

  return 'other';
}

/**
 * Extract time-series data for a specific channel from an API data structure.
 */
export function extractChannelData(rows, channelId) {
  if (!rows || !rows.length) return [];
  const result = [];
  for (const row of rows) {
    const val = row.values ? row.values[channelId] : null;
    if (val != null && Number.isFinite(val)) {
      result.push({ timestampMs: row.timestampMs, value: val });
    }
  }
  return result;
}
