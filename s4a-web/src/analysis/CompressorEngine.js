/**
 * CompressorEngine.js
 *
 * Port of com.cs.canalyzer.structs.Compressor.java
 * Compressor data model, smart threshold initialization, VFD preset/custom curve
 * management, config copy, and Power Meter channel deduplication.
 */

import { MOTOR_POWER_LIST, SYSTEM_PRESSURE_LIST, POWER_LIST, AIR_DELIVERY_LIST, INDEX, COSPHI } from './VFConst.js';
import { isCurrentUnit, isPowerUnit } from './MeasurementUnit.js';

// ── Compressor type constants ────────────────────────────────────────────────

export const COMPRESSOR_TYPE_LOAD_UNLOAD = 0;
export const COMPRESSOR_TYPE_VARIABLE_FREQUENCY = 1;

export const COMPRESS_TYPE_TEXT = ['Load/Unload', 'Variable Frequency'];

// ── Status constants ─────────────────────────────────────────────────────────

export const STATUS_NOT_READY = 0;
export const STATUS_OK = 1;

export const STATUS_STRING = { 0: 'Not Ready', 1: 'OK' };

// ── CAA threshold & hardware constants ───────────────────────────────────────

export const UNLOAD_THRESHOLD_RATIO = 0.55;
export const STOP_THRESHOLD_RATIO = 0.1;
export const POWER_METER_SUBDEVICE_ID = 0x3510;
export const ACTIVE_POWER_CHANNEL_ID = 5; // 13584

// ── Default values ───────────────────────────────────────────────────────────

export const DEFAULTS = {
  AIR_DELIVERY: 0,
  COSP_PARAMETER: 0,
  FULL_LOAD_COSP: 0.86,
  UN_LOAD_COSP: 0.5,
  SUPPLY_VOLTAGE: 400,
  ENERGY_COST_PER_KWH: 0.1,
  CO2_EMMISION_PER_KWH: 0.55,
  CO2_EMISSION_PER_KWH: 0.55,
  CURRENCY: '\u20AC',
};

const round2 = (v) => Math.round(v * 100) / 100;

/**
 * Validate an 8-point Variable Frequency curve (4 power points in kW, 4 air delivery points in m³/min).
 * Mirrors CAA VFSettingDialog.verifyInput().
 */
export function validateVFCurve({
  powerMin, powerP2, powerP3, powerMax,
  airMin, airP2, airP3, airMax,
}) {
  const vals = [powerMin, powerP2, powerP3, powerMax, airMin, airP2, airP3, airMax];
  if (vals.some((v) => v == null || !Number.isFinite(Number(v)) || Number(v) <= 0)) {
    return { valid: false, reason: 'non_positive' };
  }
  if (!(powerMin < powerP2 && powerP2 < powerP3 && powerP3 < powerMax)) {
    return { valid: false, reason: 'power_not_increasing' };
  }
  if (!(airMin < airP2 && airP2 < airP3 && airP3 < airMax)) {
    return { valid: false, reason: 'air_not_increasing' };
  }
  return { valid: true };
}

// ── Compressor data model ────────────────────────────────────────────────────

export class Compressor {
  constructor() {
    this.Type = COMPRESSOR_TYPE_LOAD_UNLOAD;
    this.Status = STATUS_OK;
    this.Selected = true;
    this.Description = 'Standard compressor';
    this.Unit = 'A';

    // Explicit channel bindings (decouples electrical input channel from optional flow channel)
    this.inputChannelId = null;
    this.flowChannelId = null;
    this.flowChannelUnit = null;
    this.pairedCurrentChannelId = null;
    this.channelMin = 0;
    this.channelMax = 0;

    // ── Measured / calculated statistics (populated by analysis) ──
    this.FullLoadHours = 0;
    this.FullLoadPercentageMeasurementInterval = 0;
    this.FullLoadEnergyConsumption = 0;
    this.FullLoadEnergyCost = 0;

    this.UnLoadHours = 0;
    this.UnLoadPercentageMeasurementInterval = 0;
    this.UnLoadEnergyConsumption = 0;
    this.UnLoadEnergyCost = 0;

    this.NoLoadHours = 0;
    this.NoLoadPercentageMeasurementInterval = 0;
    this.NoLoadEnergyConsumption = 0;
    this.NoLoadEnergyCost = 0;

    this.NumOfLoadChanges = 0;
    this.NumOfLoad_UnloadChanges = 0;
    this.NumOfLoad_UnloadChangesOneYear = 0;

    this.TotalHours = 0;
    this.TotalEnergyConsumption = 0;
    this.TotalCost = 0;

    this.TotalAirDeliveryAmount = 0;
    this.TotalAirDeliveryM3 = 0;
    this.MaxFlow = 0;
    this.MinFlow = 0;
    this.AverageFlow = 0;
    this.AirUnitCost = 0;

    this.TotalLeakage = 0;
    this.LeakageRate = 0;
    this.LeakageCost = 0;
    this.AverageLeakage = 0;

    // One-year projections
    this.FullLoadHoursOneYear = 0;
    this.NoLoadHoursOneYear = 0;
    this.UnLoadHoursOneYear = 0;
    this.NumOfLoadChangesOneYear = 0;
    this.FullLoadEnergyConsumptionOneYear = 0;
    this.UnLoadEnergyConsumptionOneYear = 0;
    this.NoLoadEnergyConsumptionOneYear = 0;
    this.TotalEnergyConsumptionOneYear = 0;
    this.TotalCostOneYear = 0;
    this.FullLoadEnergyCostOneYear = 0;
    this.UnLoadEnergyCostOneYear = 0;
    this.NoLoadEnergyCostOneYear = 0;
    this.LeakageCostOneYear = 0;
    this.TotalLeakageOneYear = 0;
    this.TotalAirDeliveryAmountOneYear = 0;

    this.CO2Emmision = 0;
    this.CO2EmmisionOneYear = 0;

    this.NumStarts = 0;
    this.NumStartsOneYear = 0;
    this.SpecificPower = 0;
    this.SpecificPowerUnit = 'kWh/m\u00B3';

    // ── Configuration ──
    this.CosP = 0.85;
    this.FullLoadCurrent = 0;
    this.UnLoadCurrent = 0;
    this.NoLoadCurrent = 0;
    this.FullLoadCosP = 0;
    this.UnLoadCosP = 0;
    this.NoLoadCosP = 0;
    this.FullLoadCurrentThreshold = 0;
    this.UnLoadCurrentThreshold = 0;
    this.NoLoadCurrentThreshold = 0;
    this.FullLoadAirDelivery = 0;
    this.UnLoadAirDelivery = 0;
    this.NoLoadAirDelivery = 0;
    this.AirDeliveryUnit = 'm\u00B3/h';
    this.MaxAirDelivery = 0;
    this.MinAirDelivery = 0;
    this.CosPRatio = 1;
    this.CosPA0 = 0;
    this.SupplyVoltage = DEFAULTS.SUPPLY_VOLTAGE;
    this.UseCustomVoltage = false;
    this.CO2EmmisionPerKWh = DEFAULTS.CO2_EMMISION_PER_KWH;

    // ── Variable Frequency (VF) parameters ──
    this.VFMotorPower = 22;
    this.VFSystemPressure = 7.5;
    this.VFPowerMin = 0;
    this.VFPowerP2 = 0;
    this.VFPowerP3 = 0;
    this.VFPowerMax = 0;
    this.VFAirDeliveryMin = 0;
    this.VFAirDeliveryP2 = 0;
    this.VFAirDeliveryP3 = 0;
    this.VFAirDeliveryMax = 0;
    this.VFAmpMin = 0;
    this.VFAmpP2 = 0;
    this.VFAmpP3 = 0;
    this.VFAmpMax = 0;
    this.VFLinearCoefficientP2Min = 0;
    this.VFLinearCoefficientP3P2 = 0;
    this.VFLinearCoefficientMaxP3 = 0;
    this.VFLinearCoefficientP2MinA0 = 0;
    this.VFLinearCoefficientP3P2A0 = 0;
    this.VFLinearCoefficientMaxP3A0 = 0;
    this.VFAirDeliveryUnit = 'm\u00B3/min';
    this.VFCosPhi = COSPHI;
    this.VFParameterSet = false;
    this.VFCustomCurve = false;

    // Channel flags
    this.hasPowerChannel = false;
    this.isFlowChannel = false;
    this.yearRatio = 0;

    // Initialize VF defaults
    this._initVFVariables();
  }

  /** Return the primary electrical/input channel ID (supports legacy `Unit` binding). */
  getInputChannelId() {
    return this.inputChannelId != null ? this.inputChannelId : this.Unit;
  }

  /** Bind the primary current/power channel without losing `Unit` compatibility. */
  setInputChannel(channelId) {
    this.inputChannelId = channelId;
    this.Unit = channelId;
  }

  /**
   * Initialize Full/Unload/Stop thresholds and nominal currents from channel [min, max].
   * Mirrors CAA CompressorSettingDialog.addChannels():
   *   FullLoad = Max - 0.1 * (Max - Min)
   *   Unload   = 0.55 * FullLoad
   *   Stop     = 0.10 * Unload
   */
  initThresholdsFromRange(minVal, maxVal, isPower = false) {
    this.channelMin = Number.isFinite(minVal) ? minVal : 0;
    this.channelMax = Number.isFinite(maxVal) ? maxVal : 0;

    let full;
    let unload;
    let stop;

    if (Number.isFinite(maxVal) && maxVal > 0 && (!Number.isFinite(minVal) || maxVal > minVal)) {
      const lo = Number.isFinite(minVal) ? Math.max(0, minVal) : 0;
      const span = maxVal - lo;
      full = Math.max(0.1, round2(maxVal - span * 0.1));
      unload = round2(full * UNLOAD_THRESHOLD_RATIO);
      stop = round2(unload * STOP_THRESHOLD_RATIO);
    } else if (isPower) {
      full = 15;
      unload = round2(15 * UNLOAD_THRESHOLD_RATIO);
      stop = 2;
    } else {
      full = 20;
      unload = 11;
      stop = 1.1;
    }

    this.FullLoadCurrentThreshold = full;
    this.UnLoadCurrentThreshold = unload;
    this.NoLoadCurrentThreshold = stop;

    this.FullLoadCurrent = full;
    this.UnLoadCurrent = unload;
    this.NoLoadCurrent = stop;
    this.FullLoadCosP = DEFAULTS.FULL_LOAD_COSP;
    this.UnLoadCosP = DEFAULTS.UN_LOAD_COSP;
  }

  /**
   * Update Full Load & Stop thresholds and recompute Unload (55% of Full Load).
   * Optionally synchronizes nominal CosPhi currents (CAA v3-9).
   */
  syncThresholds(fullLoadThreshold, noLoadThreshold, syncNominalCurrents = false) {
    const full = Math.max(0, Number(fullLoadThreshold) || 0);
    const unload = round2(full * UNLOAD_THRESHOLD_RATIO);
    const stop = Math.max(0, Number(noLoadThreshold) || 0);

    this.FullLoadCurrentThreshold = full;
    this.UnLoadCurrentThreshold = unload;
    this.NoLoadCurrentThreshold = stop;

    if (syncNominalCurrents) {
      this.FullLoadCurrent = full;
      this.UnLoadCurrent = unload;
      this.NoLoadCurrent = stop;
    }
  }

  /** Reset all statistics fields to zero */
  resetStatisticsValues() {
    this.FullLoadHours = 0;
    this.FullLoadPercentageMeasurementInterval = 0;
    this.FullLoadEnergyConsumption = 0;
    this.FullLoadEnergyCost = 0;

    this.UnLoadHours = 0;
    this.UnLoadPercentageMeasurementInterval = 0;
    this.UnLoadEnergyConsumption = 0;
    this.UnLoadEnergyCost = 0;

    this.NoLoadHours = 0;
    this.NoLoadPercentageMeasurementInterval = 0;
    this.NoLoadEnergyConsumption = 0;
    this.NoLoadEnergyCost = 0;

    this.NumOfLoadChanges = 0;
    this.NumOfLoad_UnloadChanges = 0;
    this.NumOfLoad_UnloadChangesOneYear = 0;

    this.TotalHours = 0;
    this.TotalEnergyConsumption = 0;
    this.TotalCost = 0;

    this.TotalAirDeliveryAmount = 0;
    this.TotalAirDeliveryM3 = 0;
    this.MaxFlow = 0;
    this.MinFlow = 0;
    this.AverageFlow = 0;
    this.AirUnitCost = 0;

    this.TotalLeakage = 0;
    this.LeakageRate = 0;
    this.LeakageCost = 0;
    this.AverageLeakage = 0;

    this.FullLoadHoursOneYear = 0;
    this.NoLoadHoursOneYear = 0;
    this.UnLoadHoursOneYear = 0;
    this.NumOfLoadChangesOneYear = 0;
    this.FullLoadEnergyConsumptionOneYear = 0;
    this.UnLoadEnergyConsumptionOneYear = 0;
    this.NoLoadEnergyConsumptionOneYear = 0;
    this.TotalEnergyConsumptionOneYear = 0;
    this.TotalCostOneYear = 0;
    this.FullLoadEnergyCostOneYear = 0;
    this.UnLoadEnergyCostOneYear = 0;
    this.NoLoadEnergyCostOneYear = 0;
    this.LeakageCostOneYear = 0;
    this.TotalLeakageOneYear = 0;
    this.TotalAirDeliveryAmountOneYear = 0;

    this.CO2Emmision = 0;
    this.CO2EmmisionOneYear = 0;

    this.NumStarts = 0;
    this.NumStartsOneYear = 0;
    this.SpecificPower = 0;
  }

  /** Get status string for current type + status */
  getStatusString() {
    return STATUS_STRING[this.Status] || 'OK';
  }

  // ── VF compressor parameter initialization ─────────────────────────────

  _initVFVariables() {
    const motorIdx = Math.max(0, MOTOR_POWER_LIST.indexOf(this.VFMotorPower));
    const pressIdx = Math.max(0, SYSTEM_PRESSURE_LIST.indexOf(this.VFSystemPressure));

    this.VFMotorPower = MOTOR_POWER_LIST[motorIdx];
    this.VFSystemPressure = SYSTEM_PRESSURE_LIST[pressIdx];
    this.VFPowerMin = POWER_LIST[pressIdx][motorIdx][INDEX.MIN];
    this.VFPowerP2 = POWER_LIST[pressIdx][motorIdx][INDEX.P2];
    this.VFPowerP3 = POWER_LIST[pressIdx][motorIdx][INDEX.P3];
    this.VFPowerMax = POWER_LIST[pressIdx][motorIdx][INDEX.MAX];
    this.VFAirDeliveryMin = AIR_DELIVERY_LIST[pressIdx][motorIdx][INDEX.MIN];
    this.VFAirDeliveryP2 = AIR_DELIVERY_LIST[pressIdx][motorIdx][INDEX.P2];
    this.VFAirDeliveryP3 = AIR_DELIVERY_LIST[pressIdx][motorIdx][INDEX.P3];
    this.VFAirDeliveryMax = AIR_DELIVERY_LIST[pressIdx][motorIdx][INDEX.MAX];
    this.VFCustomCurve = false;

    this._calculateVFAmpAndLinearCoefficiency();
  }

  /** Reset VF 8-point curve to the preset matching current VFMotorPower & VFSystemPressure. */
  resetVFToPreset() {
    this._initVFVariables();
    this.VFParameterSet = true;
    return true;
  }

  /** Apply a custom 8-point VF curve if valid, and recompute linear coefficients. */
  setCustomVFCurve(curve) {
    const check = validateVFCurve(curve);
    if (!check.valid) return check;

    this.VFPowerMin = Number(curve.powerMin);
    this.VFPowerP2 = Number(curve.powerP2);
    this.VFPowerP3 = Number(curve.powerP3);
    this.VFPowerMax = Number(curve.powerMax);
    this.VFAirDeliveryMin = Number(curve.airMin);
    this.VFAirDeliveryP2 = Number(curve.airP2);
    this.VFAirDeliveryP3 = Number(curve.airP3);
    this.VFAirDeliveryMax = Number(curve.airMax);
    this.VFCustomCurve = true;
    this.VFParameterSet = true;
    this._calculateVFAmpAndLinearCoefficiency();
    return { valid: true };
  }

  /** Calculate VF amp values from power: I = P / (√3 × U × cos φ) */
  _calculateVFAmpAndLinearCoefficiency() {
    const sqrt3 = Math.sqrt(3);
    const U = this.SupplyVoltage > 0 ? this.SupplyVoltage : DEFAULTS.SUPPLY_VOLTAGE;
    const cosPhi = this.VFCosPhi > 0 ? this.VFCosPhi : COSPHI;

    this.VFAmpMin = (this.VFPowerMin * 1000) / (sqrt3 * U * cosPhi);
    this.VFAmpP2 = (this.VFPowerP2 * 1000) / (sqrt3 * U * cosPhi);
    this.VFAmpP3 = (this.VFPowerP3 * 1000) / (sqrt3 * U * cosPhi);
    this.VFAmpMax = (this.VFPowerMax * 1000) / (sqrt3 * U * cosPhi);

    if (this.hasPowerChannel) {
      this.calculateVFLinearCoefficiency();
    } else {
      this._calculateLinearCoefficiency(this.VFAmpMin, this.VFAmpP2, this.VFAmpP3, this.VFAmpMax);
    }
  }

  /** Calculate linear coefficiency for power-based flow calculation */
  calculateVFLinearCoefficiency() {
    this._calculateLinearCoefficiency(this.VFPowerMin, this.VFPowerP2, this.VFPowerP3, this.VFPowerMax);
  }

  _calculateLinearCoefficiency(xMin, xP2, xP3, xMax) {
    const d1 = xP2 - xMin || 1;
    const d2 = xP3 - xP2 || 1;
    const d3 = xMax - xP3 || 1;
    this.VFLinearCoefficientP2Min = (this.VFAirDeliveryP2 - this.VFAirDeliveryMin) / d1;
    this.VFLinearCoefficientP3P2 = (this.VFAirDeliveryP3 - this.VFAirDeliveryP2) / d2;
    this.VFLinearCoefficientMaxP3 = (this.VFAirDeliveryMax - this.VFAirDeliveryP3) / d3;
    this.VFLinearCoefficientP2MinA0 = this.VFAirDeliveryP2 - xP2 * this.VFLinearCoefficientP2Min;
    this.VFLinearCoefficientP3P2A0 = this.VFAirDeliveryP3 - xP3 * this.VFLinearCoefficientP3P2;
    this.VFLinearCoefficientMaxP3A0 = this.VFAirDeliveryMax - xMax * this.VFLinearCoefficientMaxP3;
  }

  /** Set motor power (exact preset or any custom positive kW) and recompute VF params */
  setMotorPower(motorPower) {
    const val = Number(motorPower);
    if (!Number.isFinite(val) || val <= 0) return false;

    const exactIdx = MOTOR_POWER_LIST.indexOf(val);
    const pressIdx = SYSTEM_PRESSURE_LIST.indexOf(this.VFSystemPressure);
    if (exactIdx >= 0 && pressIdx >= 0) {
      this.VFMotorPower = val;
      this.VFPowerMin = POWER_LIST[pressIdx][exactIdx][INDEX.MIN];
      this.VFPowerP2 = POWER_LIST[pressIdx][exactIdx][INDEX.P2];
      this.VFPowerP3 = POWER_LIST[pressIdx][exactIdx][INDEX.P3];
      this.VFPowerMax = POWER_LIST[pressIdx][exactIdx][INDEX.MAX];
      this.VFAirDeliveryMin = AIR_DELIVERY_LIST[pressIdx][exactIdx][INDEX.MIN];
      this.VFAirDeliveryP2 = AIR_DELIVERY_LIST[pressIdx][exactIdx][INDEX.P2];
      this.VFAirDeliveryP3 = AIR_DELIVERY_LIST[pressIdx][exactIdx][INDEX.P3];
      this.VFAirDeliveryMax = AIR_DELIVERY_LIST[pressIdx][exactIdx][INDEX.MAX];
      this.VFCustomCurve = false;
      this.VFParameterSet = true;
      this._calculateVFAmpAndLinearCoefficiency();
      return true;
    }

    // Nearest preset scaling for arbitrary motor kW (<22 kW, >250 kW, or non-standard)
    let nearestMotorIdx = 0;
    let bestMotorDiff = Infinity;
    for (let i = 0; i < MOTOR_POWER_LIST.length; i++) {
      const diff = Math.abs(MOTOR_POWER_LIST[i] - val);
      if (diff < bestMotorDiff) {
        bestMotorDiff = diff;
        nearestMotorIdx = i;
      }
    }
    const pi = pressIdx >= 0 ? pressIdx : 0;
    const scale = val / MOTOR_POWER_LIST[nearestMotorIdx];
    const r2 = (n) => Math.round(n * 100) / 100;

    this.VFMotorPower = val;
    this.VFPowerMin = r2(POWER_LIST[pi][nearestMotorIdx][INDEX.MIN] * scale);
    this.VFPowerP2 = r2(POWER_LIST[pi][nearestMotorIdx][INDEX.P2] * scale);
    this.VFPowerP3 = r2(POWER_LIST[pi][nearestMotorIdx][INDEX.P3] * scale);
    this.VFPowerMax = r2(POWER_LIST[pi][nearestMotorIdx][INDEX.MAX] * scale);
    this.VFAirDeliveryMin = r2(AIR_DELIVERY_LIST[pi][nearestMotorIdx][INDEX.MIN] * scale);
    this.VFAirDeliveryP2 = r2(AIR_DELIVERY_LIST[pi][nearestMotorIdx][INDEX.P2] * scale);
    this.VFAirDeliveryP3 = r2(AIR_DELIVERY_LIST[pi][nearestMotorIdx][INDEX.P3] * scale);
    this.VFAirDeliveryMax = r2(AIR_DELIVERY_LIST[pi][nearestMotorIdx][INDEX.MAX] * scale);
    this.VFCustomCurve = true;
    this.VFParameterSet = true;
    this._calculateVFAmpAndLinearCoefficiency();
    return true;
  }

  /** Set system pressure (exact preset or any custom positive bar) and recompute VF params */
  setSystemPressure(pressure) {
    const val = Number(pressure);
    if (!Number.isFinite(val) || val <= 0) return false;

    const exactPressIdx = SYSTEM_PRESSURE_LIST.indexOf(val);
    const exactMotorIdx = MOTOR_POWER_LIST.indexOf(this.VFMotorPower);
    if (exactPressIdx >= 0 && exactMotorIdx >= 0) {
      this.VFSystemPressure = val;
      this.VFPowerMin = POWER_LIST[exactPressIdx][exactMotorIdx][INDEX.MIN];
      this.VFPowerP2 = POWER_LIST[exactPressIdx][exactMotorIdx][INDEX.P2];
      this.VFPowerP3 = POWER_LIST[exactPressIdx][exactMotorIdx][INDEX.P3];
      this.VFPowerMax = POWER_LIST[exactPressIdx][exactMotorIdx][INDEX.MAX];
      this.VFAirDeliveryMin = AIR_DELIVERY_LIST[exactPressIdx][exactMotorIdx][INDEX.MIN];
      this.VFAirDeliveryP2 = AIR_DELIVERY_LIST[exactPressIdx][exactMotorIdx][INDEX.P2];
      this.VFAirDeliveryP3 = AIR_DELIVERY_LIST[exactPressIdx][exactMotorIdx][INDEX.P3];
      this.VFAirDeliveryMax = AIR_DELIVERY_LIST[exactPressIdx][exactMotorIdx][INDEX.MAX];
      this.VFCustomCurve = false;
      this.VFParameterSet = true;
      this._calculateVFAmpAndLinearCoefficiency();
      return true;
    }

    // Store custom pressure and keep/scale nearest preset curve
    this.VFSystemPressure = val;
    this.VFCustomCurve = true;
    this.VFParameterSet = true;
    this._calculateVFAmpAndLinearCoefficiency();
    return true;
  }

  /**
   * Copy electrical/model parameters from `source` without overwriting channel identity.
   * Mirrors CAA CompressorSettingDialog "Copy to" action.
   */
  copyConfigFrom(source) {
    if (!source) return false;
    // CAA rule: Amp channels can only be copied to amp channels, power to power
    if (Boolean(this.hasPowerChannel) !== Boolean(source.hasPowerChannel)) {
      return false;
    }

    this.Type = source.Type;
    this.FullLoadAirDelivery = source.FullLoadAirDelivery;
    this.UnLoadAirDelivery = source.UnLoadAirDelivery;
    this.NoLoadAirDelivery = source.NoLoadAirDelivery;
    this.AirDeliveryUnit = source.AirDeliveryUnit;

    this.FullLoadCurrentThreshold = source.FullLoadCurrentThreshold;
    this.UnLoadCurrentThreshold = source.UnLoadCurrentThreshold;
    this.NoLoadCurrentThreshold = source.NoLoadCurrentThreshold;

    this.FullLoadCurrent = source.FullLoadCurrent;
    this.UnLoadCurrent = source.UnLoadCurrent;
    this.NoLoadCurrent = source.NoLoadCurrent;
    this.FullLoadCosP = source.FullLoadCosP;
    this.UnLoadCosP = source.UnLoadCosP;
    this.NoLoadCosP = source.NoLoadCosP;
    this.CosP = source.CosP;
    this.SupplyVoltage = source.SupplyVoltage;
    this.CO2EmmisionPerKWh = source.CO2EmmisionPerKWh;

    this.VFMotorPower = source.VFMotorPower;
    this.VFSystemPressure = source.VFSystemPressure;
    this.VFPowerMin = source.VFPowerMin;
    this.VFPowerP2 = source.VFPowerP2;
    this.VFPowerP3 = source.VFPowerP3;
    this.VFPowerMax = source.VFPowerMax;
    this.VFAirDeliveryMin = source.VFAirDeliveryMin;
    this.VFAirDeliveryP2 = source.VFAirDeliveryP2;
    this.VFAirDeliveryP3 = source.VFAirDeliveryP3;
    this.VFAirDeliveryMax = source.VFAirDeliveryMax;
    this.VFAirDeliveryUnit = source.VFAirDeliveryUnit;
    this.VFCosPhi = source.VFCosPhi;
    this.VFParameterSet = source.VFParameterSet;
    this.VFCustomCurve = source.VFCustomCurve;

    this._calculateVFAmpAndLinearCoefficiency();
    return true;
  }

  /** Clone this compressor — preserves all fields, channel bindings, and custom VF curves */
  clone() {
    const c = new Compressor();

    c.Type = this.Type;
    c.Status = this.Status;
    c.Selected = this.Selected;
    c.Description = this.Description;
    c.Unit = this.Unit;
    c.inputChannelId = this.inputChannelId;
    c.flowChannelId = this.flowChannelId;
    c.flowChannelUnit = this.flowChannelUnit;
    c.pairedCurrentChannelId = this.pairedCurrentChannelId;
    c.channelMin = this.channelMin;
    c.channelMax = this.channelMax;

    // Copy statistics
    c.FullLoadHours = this.FullLoadHours;
    c.FullLoadPercentageMeasurementInterval = this.FullLoadPercentageMeasurementInterval;
    c.FullLoadEnergyConsumption = this.FullLoadEnergyConsumption;
    c.FullLoadEnergyCost = this.FullLoadEnergyCost;
    c.UnLoadHours = this.UnLoadHours;
    c.UnLoadPercentageMeasurementInterval = this.UnLoadPercentageMeasurementInterval;
    c.UnLoadEnergyConsumption = this.UnLoadEnergyConsumption;
    c.UnLoadEnergyCost = this.UnLoadEnergyCost;
    c.NoLoadHours = this.NoLoadHours;
    c.NoLoadPercentageMeasurementInterval = this.NoLoadPercentageMeasurementInterval;
    c.NoLoadEnergyConsumption = this.NoLoadEnergyConsumption;
    c.NoLoadEnergyCost = this.NoLoadEnergyCost;
    c.NumOfLoadChanges = this.NumOfLoadChanges;
    c.NumOfLoad_UnloadChanges = this.NumOfLoad_UnloadChanges;
    c.NumOfLoad_UnloadChangesOneYear = this.NumOfLoad_UnloadChangesOneYear;
    c.TotalHours = this.TotalHours;
    c.TotalEnergyConsumption = this.TotalEnergyConsumption;
    c.TotalCost = this.TotalCost;
    c.TotalAirDeliveryAmount = this.TotalAirDeliveryAmount;
    c.TotalAirDeliveryM3 = this.TotalAirDeliveryM3;
    c.MaxFlow = this.MaxFlow;
    c.MinFlow = this.MinFlow;
    c.AverageFlow = this.AverageFlow;
    c.AirUnitCost = this.AirUnitCost;
    c.TotalLeakage = this.TotalLeakage;
    c.LeakageRate = this.LeakageRate;
    c.LeakageCost = this.LeakageCost;
    c.AverageLeakage = this.AverageLeakage;

    // One-year projections
    c.FullLoadHoursOneYear = this.FullLoadHoursOneYear;
    c.NoLoadHoursOneYear = this.NoLoadHoursOneYear;
    c.UnLoadHoursOneYear = this.UnLoadHoursOneYear;
    c.NumOfLoadChangesOneYear = this.NumOfLoadChangesOneYear;
    c.FullLoadEnergyConsumptionOneYear = this.FullLoadEnergyConsumptionOneYear;
    c.UnLoadEnergyConsumptionOneYear = this.UnLoadEnergyConsumptionOneYear;
    c.NoLoadEnergyConsumptionOneYear = this.NoLoadEnergyConsumptionOneYear;
    c.TotalEnergyConsumptionOneYear = this.TotalEnergyConsumptionOneYear;
    c.TotalCostOneYear = this.TotalCostOneYear;
    c.FullLoadEnergyCostOneYear = this.FullLoadEnergyCostOneYear;
    c.UnLoadEnergyCostOneYear = this.UnLoadEnergyCostOneYear;
    c.NoLoadEnergyCostOneYear = this.NoLoadEnergyCostOneYear;
    c.LeakageCostOneYear = this.LeakageCostOneYear;
    c.TotalLeakageOneYear = this.TotalLeakageOneYear;
    c.TotalAirDeliveryAmountOneYear = this.TotalAirDeliveryAmountOneYear;
    c.CO2Emmision = this.CO2Emmision;
    c.CO2EmmisionOneYear = this.CO2EmmisionOneYear;
    c.NumStarts = this.NumStarts;
    c.NumStartsOneYear = this.NumStartsOneYear;
    c.SpecificPower = this.SpecificPower;
    c.SpecificPowerUnit = this.SpecificPowerUnit;

    // Configuration
    c.CosP = this.CosP;
    c.FullLoadCurrent = this.FullLoadCurrent;
    c.UnLoadCurrent = this.UnLoadCurrent;
    c.NoLoadCurrent = this.NoLoadCurrent;
    c.FullLoadCosP = this.FullLoadCosP;
    c.UnLoadCosP = this.UnLoadCosP;
    c.NoLoadCosP = this.NoLoadCosP;
    c.FullLoadCurrentThreshold = this.FullLoadCurrentThreshold;
    c.UnLoadCurrentThreshold = this.UnLoadCurrentThreshold;
    c.NoLoadCurrentThreshold = this.NoLoadCurrentThreshold;
    c.FullLoadAirDelivery = this.FullLoadAirDelivery;
    c.UnLoadAirDelivery = this.UnLoadAirDelivery;
    c.NoLoadAirDelivery = this.NoLoadAirDelivery;
    c.AirDeliveryUnit = this.AirDeliveryUnit;
    c.SupplyVoltage = this.SupplyVoltage;
    c.UseCustomVoltage = this.UseCustomVoltage;
    c.CO2EmmisionPerKWh = this.CO2EmmisionPerKWh;
    c.CosPRatio = this.CosPRatio;
    c.CosPA0 = this.CosPA0;

    // VF parameters
    c.VFMotorPower = this.VFMotorPower;
    c.VFSystemPressure = this.VFSystemPressure;
    c.VFPowerMin = this.VFPowerMin;
    c.VFPowerP2 = this.VFPowerP2;
    c.VFPowerP3 = this.VFPowerP3;
    c.VFPowerMax = this.VFPowerMax;
    c.VFAirDeliveryMin = this.VFAirDeliveryMin;
    c.VFAirDeliveryP2 = this.VFAirDeliveryP2;
    c.VFAirDeliveryP3 = this.VFAirDeliveryP3;
    c.VFAirDeliveryMax = this.VFAirDeliveryMax;
    c.VFAmpMin = this.VFAmpMin;
    c.VFAmpP2 = this.VFAmpP2;
    c.VFAmpP3 = this.VFAmpP3;
    c.VFAmpMax = this.VFAmpMax;
    c.VFLinearCoefficientP2Min = this.VFLinearCoefficientP2Min;
    c.VFLinearCoefficientP3P2 = this.VFLinearCoefficientP3P2;
    c.VFLinearCoefficientMaxP3 = this.VFLinearCoefficientMaxP3;
    c.VFLinearCoefficientP2MinA0 = this.VFLinearCoefficientP2MinA0;
    c.VFLinearCoefficientP3P2A0 = this.VFLinearCoefficientP3P2A0;
    c.VFLinearCoefficientMaxP3A0 = this.VFLinearCoefficientMaxP3A0;
    c.VFAirDeliveryUnit = this.VFAirDeliveryUnit;
    c.VFCosPhi = this.VFCosPhi;
    c.VFParameterSet = this.VFParameterSet;
    c.VFCustomCurve = this.VFCustomCurve;
    c.hasPowerChannel = this.hasPowerChannel;
    c.isFlowChannel = this.isFlowChannel;
    c.yearRatio = this.yearRatio;

    c._calculateVFAmpAndLinearCoefficiency();
    return c;
  }

  /** Serialize configuration fields to a plain JSON-safe object (for Workers & storage). */
  toJSON() {
    return {
      Type: this.Type,
      Status: this.Status,
      Selected: this.Selected,
      Description: this.Description,
      Unit: this.Unit,
      inputChannelId: this.inputChannelId,
      flowChannelId: this.flowChannelId,
      flowChannelUnit: this.flowChannelUnit,
      pairedCurrentChannelId: this.pairedCurrentChannelId,
      channelMin: this.channelMin,
      channelMax: this.channelMax,
      hasPowerChannel: this.hasPowerChannel,
      isFlowChannel: this.isFlowChannel,
      CosP: this.CosP,
      FullLoadCurrent: this.FullLoadCurrent,
      UnLoadCurrent: this.UnLoadCurrent,
      NoLoadCurrent: this.NoLoadCurrent,
      FullLoadCosP: this.FullLoadCosP,
      UnLoadCosP: this.UnLoadCosP,
      NoLoadCosP: this.NoLoadCosP,
      FullLoadCurrentThreshold: this.FullLoadCurrentThreshold,
      UnLoadCurrentThreshold: this.UnLoadCurrentThreshold,
      NoLoadCurrentThreshold: this.NoLoadCurrentThreshold,
      FullLoadAirDelivery: this.FullLoadAirDelivery,
      UnLoadAirDelivery: this.UnLoadAirDelivery,
      NoLoadAirDelivery: this.NoLoadAirDelivery,
      AirDeliveryUnit: this.AirDeliveryUnit,
      SupplyVoltage: this.SupplyVoltage,
      UseCustomVoltage: this.UseCustomVoltage,
      CO2EmmisionPerKWh: this.CO2EmmisionPerKWh,
      VFMotorPower: this.VFMotorPower,
      VFSystemPressure: this.VFSystemPressure,
      VFPowerMin: this.VFPowerMin,
      VFPowerP2: this.VFPowerP2,
      VFPowerP3: this.VFPowerP3,
      VFPowerMax: this.VFPowerMax,
      VFAirDeliveryMin: this.VFAirDeliveryMin,
      VFAirDeliveryP2: this.VFAirDeliveryP2,
      VFAirDeliveryP3: this.VFAirDeliveryP3,
      VFAirDeliveryMax: this.VFAirDeliveryMax,
      VFAirDeliveryUnit: this.VFAirDeliveryUnit,
      VFCosPhi: this.VFCosPhi,
      VFParameterSet: this.VFParameterSet,
      VFCustomCurve: this.VFCustomCurve,
    };
  }

  /** Rehydrate a Compressor instance from a plain object produced by `toJSON()`. */
  static fromJSON(raw) {
    const c = new Compressor();
    if (!raw || typeof raw !== 'object') return c;
    Object.assign(c, raw);
    c._calculateVFAmpAndLinearCoefficiency();
    return c;
  }
}

// ── Utility & Discovery ──────────────────────────────────────────────────────

/**
 * Create a default compressor configuration suitable for testing or initial discovery.
 */
export function createDefaultCompressor(type = COMPRESSOR_TYPE_LOAD_UNLOAD) {
  const comp = new Compressor();
  comp.Type = type;
  comp.Description = type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY
    ? 'Variable Frequency compressor'
    : 'Load/Unload compressor';
  return comp;
}

/**
 * Build a subdevice/sensor identity key to pair Power Meter (0x3510) current + power channels
 * on the same physical meter, mirroring CAA CompressorSettingDialog.addChannels().
 * Supports all CSD firmware encodings: plain 0x3510, 0x3510 + slaveAddress, and
 * 0x8000 + 0x3510 + slaveAddress.
 */
function getPowerMeterGroupKey(ch) {
  if (!ch) return null;
  const subId = ch.sub_device_id;
  if (subId != null && subId !== 0) {
    const stripped = subId > 32768 ? subId - 32768 : subId;
    const slave = ch.slave_address || 0;
    const isPowerMeter =
      subId === POWER_METER_SUBDEVICE_ID ||
      stripped === POWER_METER_SUBDEVICE_ID ||
      (stripped - slave) === POWER_METER_SUBDEVICE_ID;
    if (isPowerMeter) {
      return `pm_${ch.file_index ?? 0}_${ch.new_device_id ?? 0}_${subId}_${ch.sensor_id ?? 0}`;
    }
  }
  return null;
}

/**
 * Pick the Total Active Power (kW) channel for a 0x3510 Power Meter group.
 * Mirrors CAA CompressorSettingDialog.java: prioritize header_channel_id === 5
 * (ACTIVE_POWER_CHANNEL_ID), falling back to non-per-phase kW channels when
 * header_channel_id is absent (e.g. CSV or synthetic channels).
 */
function selectActivePowerChannel(powerGroup) {
  if (!powerGroup || powerGroup.length === 0) return null;
  const exactActive = powerGroup.find((pch) => pch.header_channel_id === ACTIVE_POWER_CHANNEL_ID);
  if (exactActive) return exactActive;

  // If CSD header_channel_id is populated on all channels in the group and none is 5,
  // do not silently mis-pair a per-phase kW channel unless there is no other signal.
  const withoutHeaderId = powerGroup.filter((pch) => !pch.header_channel_id);
  const candidates = withoutHeaderId.length > 0 ? withoutHeaderId : powerGroup;
  const totalNamed = candidates.find((pch) => {
    const label = `${pch.logic_channel_description || ''} ${pch.full_channel_name || ''}`;
    return !/\b(l[123]|p[123]|phase\s*[123a-c])\b/i.test(label);
  });
  return totalNamed || candidates[0];
}

/**
 * Discover compressor configurations from `logging_chs`, deduplicating paired Power Meter
 * Current (A) + Active Power (kW) channels and preserving existing user edits.
 */
export function discoverCompressorsFromChannels(channels = [], existingCompressors = [], options = {}) {
  const voltage = options.voltage ?? DEFAULTS.SUPPLY_VOLTAGE;
  const airDeliveryUnit = options.airDeliveryUnit ?? 'm\u00B3/h';

  const currentChs = channels.filter((ch) => isCurrentUnit(ch.unit_in_ascii));
  const powerChs = channels.filter((ch) => isPowerUnit(ch.unit_in_ascii));

  // Group all Power Meter kW channels by physical meter key so we can pick Total Active Power (channelID === 5)
  const powerGroupsByMeterKey = new Map();
  for (const pch of powerChs) {
    const pmKey = getPowerMeterGroupKey(pch);
    if (pmKey) {
      if (!powerGroupsByMeterKey.has(pmKey)) powerGroupsByMeterKey.set(pmKey, []);
      powerGroupsByMeterKey.get(pmKey).push(pch);
    }
  }

  const powerByMeterGroup = new Map();
  for (const [pmKey, group] of powerGroupsByMeterKey.entries()) {
    const chosen = selectActivePowerChannel(group);
    if (chosen) {
      powerByMeterGroup.set(pmKey, chosen);
    }
  }

  const usedPowerChannelIds = new Set();
  const discovered = [];

  const buildOrReuse = (primaryCh, isPower, pairedCurrentId = null) => {
    const chId = primaryCh.channel_id;
    const existing = existingCompressors.find(
      (c) => c.getInputChannelId() === chId || (pairedCurrentId != null && c.getInputChannelId() === pairedCurrentId)
    );
    if (existing) {
      const cloned = existing.clone();
      cloned.setInputChannel(chId);
      cloned.hasPowerChannel = isPower;
      cloned.isFlowChannel = false;
      cloned.pairedCurrentChannelId = pairedCurrentId;
      cloned.SupplyVoltage = existing.UseCustomVoltage ? existing.SupplyVoltage : voltage;
      cloned.UseCustomVoltage = Boolean(existing.UseCustomVoltage);
      cloned.AirDeliveryUnit = existing.AirDeliveryUnit || airDeliveryUnit;
      cloned._calculateVFAmpAndLinearCoefficiency();
      return cloned;
    }

    const comp = createDefaultCompressor(COMPRESSOR_TYPE_LOAD_UNLOAD);
    comp.Description = primaryCh.full_channel_name || primaryCh.logic_channel_description || primaryCh.sensor_description || `Compressor ${chId}`;
    comp.setInputChannel(chId);
    comp.hasPowerChannel = isPower;
    comp.isFlowChannel = false;
    comp.pairedCurrentChannelId = pairedCurrentId;
    comp.SupplyVoltage = voltage;
    comp.AirDeliveryUnit = airDeliveryUnit;
    // CAA parity (Compressor.DEFAULT_AIR_DELIVERY = 0): do not fabricate fake air volume
    // before the user enters the compressor's nameplate FAD.
    comp.FullLoadAirDelivery = DEFAULTS.AIR_DELIVERY;
    comp.initThresholdsFromRange(primaryCh.min, primaryCh.max, isPower);
    comp._calculateVFAmpAndLinearCoefficiency();
    return comp;
  };

  for (const cch of currentChs) {
    const pmKey = getPowerMeterGroupKey(cch);
    const pairedPower = pmKey ? powerByMeterGroup.get(pmKey) : null;
    if (pairedPower) {
      if (!usedPowerChannelIds.has(pairedPower.channel_id)) {
        usedPowerChannelIds.add(pairedPower.channel_id);
        // If Total Active Power (channelID === 5) was paired on this meter, mark sibling
        // per-phase kW channels on the same meter as consumed so they are not double-counted.
        if (pairedPower.header_channel_id === ACTIVE_POWER_CHANNEL_ID) {
          for (const sibling of (powerGroupsByMeterKey.get(pmKey) || [])) {
            usedPowerChannelIds.add(sibling.channel_id);
          }
        }
        discovered.push(buildOrReuse(pairedPower, true, cch.channel_id));
      }
      continue;
    }
    discovered.push(buildOrReuse(cch, false, null));
  }

  for (const pch of powerChs) {
    if (usedPowerChannelIds.has(pch.channel_id)) continue;
    const pmKey = getPowerMeterGroupKey(pch);
    if (pmKey) {
      const chosen = powerByMeterGroup.get(pmKey);
      if (chosen && chosen.header_channel_id === ACTIVE_POWER_CHANNEL_ID && chosen.channel_id !== pch.channel_id) {
        // Skip auxiliary per-phase kW channel when Total Active Power (ch 5) exists on this meter
        continue;
      }
    }
    usedPowerChannelIds.add(pch.channel_id);
    discovered.push(buildOrReuse(pch, true, null));
  }

  return discovered;
}
