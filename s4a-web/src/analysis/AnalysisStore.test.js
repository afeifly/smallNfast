import { describe, it, expect, beforeEach } from 'vitest';
import AnalysisStore, {
  _resetStoreForTests,
  convertElectricalValueToFlow,
} from './AnalysisStore.js';
import {
  createDefaultCompressor,
  COMPRESSOR_TYPE_VARIABLE_FREQUENCY,
} from './CompressorEngine.js';

describe('AnalysisStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    _resetStoreForTests();
  });

  it('reports hasAnalysis=false for untouched files and true after save', () => {
    expect(AnalysisStore.hasAnalysis('fresh.csd')).toBe(false);
    expect(AnalysisStore.getAnalysisState('fresh.csd')).toBeNull();

    const comp = createDefaultCompressor();
    comp.setInputChannel('ch0');
    comp.FullLoadAirDelivery = 120;
    comp.FullLoadCurrentThreshold = 12;

    AnalysisStore.saveAnalysisState('fresh.csd', {
      analyzeMode: 'compressor',
      airDeliveryUnit: 'm\u00B3/h',
      leakThreshold: 8.5,
      compressors: [comp],
    });

    expect(AnalysisStore.hasAnalysis('fresh.csd')).toBe(true);
    const loaded = AnalysisStore.getAnalysisState('fresh.csd');
    expect(loaded.leakThreshold).toBe(8.5);
    expect(loaded.compressors).toHaveLength(1);
    expect(loaded.compressors[0].FullLoadAirDelivery).toBe(120);
  });

  it('updates leakThreshold and notifies subscribers, then clears back to init state', () => {
    const events = [];
    const unsub = AnalysisStore.subscribe((e) => events.push(e));

    AnalysisStore.saveAnalysisState('demo.csd', { leakThreshold: 5 });
    AnalysisStore.setLeakThreshold('demo.csd', 14.256);
    expect(AnalysisStore.getAnalysisState('demo.csd').leakThreshold).toBe(14.26);

    AnalysisStore.clearAnalysisState('demo.csd');
    expect(AnalysisStore.hasAnalysis('demo.csd')).toBe(false);
    expect(AnalysisStore.getAnalysisState('demo.csd')).toBeNull();
    expect(events.map((e) => e.type)).toEqual(['update', 'update', 'clear']);
    unsub();
  });

  it('exports and imports .s4a-analyze.json cleanly', () => {
    const comp = createDefaultCompressor(COMPRESSOR_TYPE_VARIABLE_FREQUENCY);
    comp.setInputChannel('kw1');
    comp.hasPowerChannel = true;
    comp.setCustomVFCurve({
      powerMin: 6, powerP2: 12, powerP3: 18, powerMax: 24,
      airMin: 1, airP2: 2, airP3: 3, airMax: 4,
    });
    AnalysisStore.saveAnalysisState('src.csd', { leakThreshold: 9.2, compressors: [comp] });

    const json = AnalysisStore.exportAnalysisJson('src.csd');
    expect(json).toBeTruthy();

    AnalysisStore.importAnalysisJson('dst.csd', json);
    const dst = AnalysisStore.getAnalysisState('dst.csd');
    expect(dst.leakThreshold).toBe(9.2);
    expect(dst.compressors[0].VFCustomCurve).toBe(true);
    expect(dst.compressors[0].VFAirDeliveryMax).toBe(4);
  });

  it('converts fixed-speed and VFD electrical readings to target flow unit', () => {
    const fixed = createDefaultCompressor();
    fixed.FullLoadCurrentThreshold = 10;
    fixed.FullLoadAirDelivery = 60; // m³/h
    fixed.AirDeliveryUnit = 'm\u00B3/h';

    expect(convertElectricalValueToFlow(15, fixed, 'm\u00B3/h')).toBeCloseTo(60, 4);
    expect(convertElectricalValueToFlow(15, fixed, 'm\u00B3/min')).toBeCloseTo(1, 4);
    expect(convertElectricalValueToFlow(5, fixed, 'm\u00B3/h')).toBe(0);

    const vfd = createDefaultCompressor(COMPRESSOR_TYPE_VARIABLE_FREQUENCY);
    vfd.hasPowerChannel = true;
    vfd._calculateVFAmpAndLinearCoefficiency();
    expect(convertElectricalValueToFlow(vfd.VFPowerMax, vfd, 'm\u00B3/h'))
      .toBeCloseTo(vfd.VFAirDeliveryMax * 60, 2);
  });

  it('persists global settings across files and preserves them when clearing a single file', () => {
    AnalysisStore.saveGlobalSettings({
      currency: '$',
      energyCost: 0.18,
      voltage: 480,
      pdfOrientation: 'portrait',
    });
    AnalysisStore.saveAnalysisState('fileA.csd', { leakThreshold: 12 });
    AnalysisStore.clearAnalysisState('fileA.csd');

    expect(AnalysisStore.hasAnalysis('fileA.csd')).toBe(false);
    const g = AnalysisStore.getGlobalSettings();
    expect(g.currency).toBe('$');
    expect(g.energyCost).toBe(0.18);
    expect(g.voltage).toBe(480);
    expect(g.pdfOrientation).toBe('portrait');
  });

  it('computes default analysis range from start time to next week Sunday end (max 2 weeks)', () => {
    // 2026-12-02 is Wednesday (day=3); this Sunday is Dec 6, next week Sunday is Dec 13 23:59:59.999
    const wedStart = new Date(2026, 11, 2, 10, 30, 0, 0).getTime();
    const longStop = new Date(2026, 11, 31, 23, 59, 59, 0).getTime();
    const resWed = AnalysisStore.computeDefaultAnalysisRange(wedStart, longStop);
    const stopWed = new Date(resWed.stopMs);
    expect(resWed.startMs).toBe(wedStart);
    expect(stopWed.getFullYear()).toBe(2026);
    expect(stopWed.getMonth()).toBe(11);
    expect(stopWed.getDate()).toBe(13);
    expect(stopWed.getDay()).toBe(0); // Sunday
    expect(stopWed.getHours()).toBe(23);
    expect(stopWed.getMinutes()).toBe(59);
    expect(stopWed.getSeconds()).toBe(59);

    // 2026-11-30 is Monday (day=1); next week Sunday is Dec 13 (14 calendar days = 2 weeks max)
    const monStart = new Date(2026, 10, 30, 0, 0, 0, 0).getTime();
    const resMon = AnalysisStore.computeDefaultAnalysisRange(monStart, longStop);
    const stopMon = new Date(resMon.stopMs);
    expect(stopMon.getDate()).toBe(13);
    expect(stopMon.getDay()).toBe(0);

    // Short 2-day file clamps to fileStopMs
    const shortStop = new Date(2026, 11, 4, 15, 0, 0, 0).getTime();
    const resShort = AnalysisStore.computeDefaultAnalysisRange(wedStart, shortStop);
    expect(resShort.stopMs).toBe(shortStop);
  });
});
