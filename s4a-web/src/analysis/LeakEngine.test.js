import { describe, it, expect } from 'vitest';
import {
  analyzeSystem,
  analyzeSystemFlowChannel,
  analyzeFlowChannels,
  buildSystemComparison,
  createStreamingAnalyzer,
  validateDualTariff,
  getEnergyCostRateAtTimestamp,
} from './LeakEngine.js';
import {
  Compressor,
  createDefaultCompressor,
  COMPRESSOR_TYPE_VARIABLE_FREQUENCY,
  discoverCompressorsFromChannels,
  validateVFCurve,
} from './CompressorEngine.js';

const series = (n, fn) => Array.from({ length: n }, (_, i) => ({ timestampMs: i * 1000, value: fn(i) }));

function powerComp(id = 'P1') {
  const c = createDefaultCompressor();
  c.setInputChannel(id);
  c.hasPowerChannel = true;
  c.FullLoadCurrentThreshold = 10;
  c.NoLoadCurrentThreshold = 1;
  c.FullLoadAirDelivery = 100; // m3/h
  return c;
}

describe('LeakEngine System Analyze', () => {
  it('computes system flow statistics', () => {
    const res = analyzeSystemFlowChannel(series(10, () => 100), 1, {
      leakThreshold: 10, flowUnit: 'm\u00B3/h', airUnitCost: 0.05,
    });
    expect(res.averageFlow).toBe(100);
    expect(res.totalAirDelivery).toBeCloseTo(1000 / 3600, 8);
    expect(res.hasLeakBaseline).toBe(true);
    expect(res.totalLeakage).toBeGreaterThan(0);
  });

  it('Bug5: no leak baseline when threshold is 0', () => {
    const res = analyzeSystemFlowChannel(series(3, (i) => 50 + i * 50), 1, { flowUnit: 'm\u00B3/h' });
    expect(res.hasLeakBaseline).toBe(false);
    expect(res.totalLeakage).toBe(0);
    expect(res.leakageCost).toBe(0);
  });
});

describe('Compressor analysis bug fixes', () => {
  it('Bug1: assigned flow channel does not replace electrical channel', () => {
    const c = powerComp();
    c.flowChannelId = 'F1';
    const map = new Map([
      ['P1', series(3600, () => 20)],
      ['F1', series(3600, () => 60)],
    ]);
    const r = analyzeSystem([c], map, 1, { energyCostPerKwh: 0.1, flowUnit: 'm\u00B3/h',
      channelUnitMap: new Map([['F1', 'm\u00B3/h']]) });
    expect(r.compressors[0].TotalEnergyConsumption).toBeCloseTo(20, 4); // 20 kW * 1h
    expect(r.compressors[0].AverageFlow).toBeCloseTo(60, 4);
    expect(r.compressors[0].TotalAirDeliveryAmount).toBeCloseTo(60, 3);
  });

  it('Bug2: VF m3/min flow is converted by 60x', () => {
    const c = createDefaultCompressor(COMPRESSOR_TYPE_VARIABLE_FREQUENCY);
    c.setInputChannel('P1');
    c.hasPowerChannel = true;
    c._calculateVFAmpAndLinearCoefficiency();
    const map = new Map([['P1', series(3600, () => c.VFPowerMax)]]);
    const r = analyzeSystem([c], map, 1, { flowUnit: 'm\u00B3/h' });
    // max flow in m3/min * 60 = m3 over one hour
    expect(r.compressors[0].TotalAirDeliveryAmount).toBeCloseTo(c.VFAirDeliveryMax * 60, 1);
  });

  it('Bug3: average flow divides by all valid samples', () => {
    const c = powerComp();
    const map = new Map([['P1', series(100, (i) => (i % 2 ? 20 : 0))]]);
    const r = analyzeSystem([c], map, 1, { flowUnit: 'm\u00B3/h' });
    expect(r.compressors[0].AverageFlow).toBeCloseTo(50, 4);
  });

  it('Bug4: system average flow sums compressors and max is simultaneous', () => {
    const a = powerComp('A');
    const b = powerComp('B');
    const map = new Map([
      ['A', series(10, (i) => (i < 5 ? 20 : 0))],
      ['B', series(10, (i) => (i < 5 ? 20 : 0))],
    ]);
    const r = analyzeSystem([a, b], map, 1, { flowUnit: 'm\u00B3/h' });
    expect(r.system.averageFlow).toBeCloseTo(100, 4); // 50 + 50
    expect(r.system.maxFlow).toBeCloseTo(200, 4);
  });
});

describe('Dual tariff', () => {
  const t = { dualTariff: true, tariff1StartHour: 6, tariff1EndHour: 20, tariff1Cost: 0.15,
    tariff2StartHour: 20, tariff2EndHour: 6, tariff2Cost: 0.1 };
  it('validates partition of 24h', () => {
    expect(validateDualTariff(t).valid).toBe(true);
    expect(validateDualTariff({ ...t, tariff2EndHour: 5 }).valid).toBe(false);
  });
  it('resolves rate with overnight wrap', () => {
    const d = (h) => new Date(2024, 0, 1, h, 0, 0).getTime();
    expect(getEnergyCostRateAtTimestamp(d(12), { tariff: t })).toBe(0.15);
    expect(getEnergyCostRateAtTimestamp(d(23), { tariff: t })).toBe(0.1);
    expect(getEnergyCostRateAtTimestamp(d(3), { tariff: t })).toBe(0.1);
  });
});

describe('Flow analyses & system comparison', () => {
  it('converts units and sums simultaneous peak', () => {
    const chs = [
      { channel_id: 'a', unit_in_ascii: 'm\u00B3/h' },
      { channel_id: 'b', unit_in_ascii: 'm\u00B3/min' },
    ];
    const map = new Map([['a', series(10, () => 60)], ['b', series(10, () => 1)]]);
    const r = analyzeFlowChannels(chs, map, 1, { targetFlowUnit: 'm\u00B3/h' });
    expect(r.maxFlow).toBeCloseTo(120, 4);
    expect(r.averageFlow).toBeCloseTo(120, 4);
  });

  it('builds y (x) comparison', () => {
    const sys = { totalAirDelivery: 90, totalEnergyConsumption: 45, totalCost: 4.5, averageFlow: 1, maxFlow: 1,
      totalAirDeliveryOneYear: 1, costPerVolumeUnit: 0.05, flowUnit: 'm\u00B3/h', consumptionUnit: 'm\u00B3' };
    const flow = { totalAirDelivery: 100, averageFlow: 1, maxFlow: 1, minFlow: 0, totalAirDeliveryOneYear: 1,
      hasLeakBaseline: false, totalLeakage: 0, totalLeakageOneYear: 0, costPerM3: 0.05 };
    const c = buildSystemComparison(sys, flow);
    expect(c.systemSpecificPower).toBeCloseTo(0.45, 6);
    expect(c.airDeliveryDeltaPct).toBeCloseTo(-0.1, 6);
  });
});

describe('Streaming equivalence', () => {
  it('chunked feed equals batch analysis, with env stats', () => {
    const mk = () => powerComp('P1');
    const data = series(1000, (i) => (i % 10 < 5 ? 20 : 0.5));
    const batch = analyzeSystem([mk()], new Map([['P1', data]]), 1, { flowUnit: 'm\u00B3/h' });

    const rows = data.map((d, i) => ({ timestampMs: d.timestampMs, values: { P1: d.value, PR: 5 + (i % 3), DP: -20 + (i % 4) } }));
    const channels = [
      { channel_id: 'P1', unit_in_ascii: 'kW' },
      { channel_id: 'PR', unit_in_ascii: 'bar' },
      { channel_id: 'DP', unit_in_ascii: '\u00B0C td' },
    ];
    const session = createStreamingAnalyzer({ mode: 'compressor', compressors: [mk()], channels,
      sampleIntervalSec: 1, options: { targetFlowUnit: 'm\u00B3/h' } });
    for (let i = 0; i < rows.length; i += 128) session.feedRows(rows.slice(i, i + 128));
    const out = session.finalize();

    expect(out.system.totalEnergyConsumption).toBeCloseTo(batch.system.totalEnergyConsumption, 8);
    expect(out.system.averageFlow).toBeCloseTo(batch.system.averageFlow, 8);
    expect(out.envStats.pressure.available).toBe(true);
    expect(out.envStats.pressure.min).toBe(5);
    expect(out.envStats.pressure.max).toBe(7);
  });
});

describe('CompressorEngine helpers', () => {
  it('validates and applies custom VF curve', () => {
    const c = createDefaultCompressor(COMPRESSOR_TYPE_VARIABLE_FREQUENCY);
    const good = { powerMin: 5, powerP2: 10, powerP3: 15, powerMax: 20, airMin: 1, airP2: 2, airP3: 3, airMax: 4 };
    expect(validateVFCurve(good).valid).toBe(true);
    expect(validateVFCurve({ ...good, powerP2: 4 }).valid).toBe(false);
    expect(c.setCustomVFCurve(good).valid).toBe(true);
    expect(c.VFCustomCurve).toBe(true);
    expect(c.resetVFToPreset()).toBe(true);
    expect(c.VFCustomCurve).toBe(false);
  });

  it('copyConfigFrom enforces A->A / kW->kW', () => {
    const a = createDefaultCompressor(); a.FullLoadCurrentThreshold = 7;
    const kw = createDefaultCompressor(); kw.hasPowerChannel = true;
    expect(kw.copyConfigFrom(a)).toBe(false);
    const a2 = createDefaultCompressor();
    expect(a2.copyConfigFrom(a)).toBe(true);
    expect(a2.FullLoadCurrentThreshold).toBe(7);
  });

  it('pairs Power Meter A + kW channels into one compressor', () => {
    const base = { sub_device_id: 0x3510, new_device_id: 1, sensor_id: 9, file_index: 0 };
    const chs = [
      { ...base, channel_id: 'i', unit_in_ascii: 'A', min: 0, max: 30 },
      { ...base, channel_id: 'p', unit_in_ascii: 'kW', min: 0, max: 20 },
    ];
    const comps = discoverCompressorsFromChannels(chs, []);
    expect(comps).toHaveLength(1);
    expect(comps[0].hasPowerChannel).toBe(true);
    expect(comps[0].getInputChannelId()).toBe('p');
    expect(comps[0].FullLoadCurrentThreshold).toBeCloseTo(18, 1);
    // CAA parity: default FullLoadAirDelivery must be 0 until configured
    expect(comps[0].FullLoadAirDelivery).toBe(0);
  });

  it('pairs 0x3510 Power Meter prioritizing ACTIVE_POWER_CHANNEL_ID (5) and handles slave_address', () => {
    // 0x8000 + 0x3510 + slave_address (2) = 0xB512
    const base = { sub_device_id: 0x8000 + 0x3510 + 2, slave_address: 2, new_device_id: 10, sensor_id: 1, file_index: 0 };
    const chs = [
      { ...base, channel_id: 0, header_channel_id: 1, unit_in_ascii: 'A', logic_channel_description: 'Current', min: 0, max: 50 },
      { ...base, channel_id: 1, header_channel_id: 2, unit_in_ascii: 'kW', logic_channel_description: 'Phase L1 Power', min: 0, max: 10 },
      { ...base, channel_id: 2, header_channel_id: 5, unit_in_ascii: 'kW', logic_channel_description: 'Active Power', min: 0, max: 30 },
    ];
    const comps = discoverCompressorsFromChannels(chs, []);
    expect(comps).toHaveLength(1);
    expect(comps[0].getInputChannelId()).toBe(2);
    expect(comps[0].hasPowerChannel).toBe(true);
  });

  it('does not report misleading -100% delta in buildSystemComparison when compressor FAD is unconfigured (0)', () => {
    const sys = { totalAirDelivery: 0, totalEnergyConsumption: 45, totalCost: 4.5, averageFlow: 0, maxFlow: 0,
      totalAirDeliveryOneYear: 0, costPerVolumeUnit: 0, flowUnit: 'm\u00B3/h', consumptionUnit: 'm\u00B3' };
    const flow = { totalAirDelivery: 100, averageFlow: 100, maxFlow: 120, minFlow: 10, totalAirDeliveryOneYear: 876000,
      hasLeakBaseline: false, totalLeakage: 0, totalLeakageOneYear: 0, costPerM3: 0.05 };
    const cmp = buildSystemComparison(sys, flow);
    expect(cmp.airDeliveryDeltaPct).toBeNull();
  });

  it('clamps power-loss gaps and integrates variable/stitched intervals accurately', () => {
    // 10 samples at 1s, then a 2-hour power-loss gap, then 10 samples at 1s → total valid time = 20s (NOT 7220s)
    const gapped = [];
    for (let i = 0; i < 10; i++) gapped.push({ timestampMs: i * 1000, value: 36 }); // 36 kW
    for (let i = 0; i < 10; i++) gapped.push({ timestampMs: 7200000 + (10 + i) * 1000, value: 36 });

    const c = powerComp('P1');
    const r = analyzeSystem([c], new Map([['P1', gapped]]), 1, { flowUnit: 'm\u00B3/h' });
    // 20 seconds at 36 kW = 0.2 kWh
    expect(r.compressors[0].TotalHours).toBeCloseTo(20 / 3600, 6);
    expect(r.compressors[0].TotalEnergyConsumption).toBeCloseTo(0.2, 5);

    // Variable interval flow: 3 samples spaced by 1.5s each (<= 2*1s)
    const varFlow = [
      { timestampMs: 0, value: 360 },
      { timestampMs: 1500, value: 360 },
      { timestampMs: 3000, value: 360 },
    ];
    const fRes = analyzeSystemFlowChannel(varFlow, 1, { flowUnit: 'm\u00B3/h' });
    // 1s (initial) + 1.5s + 1.5s = 4s at 360 m³/h = 0.4 m³
    expect(fRes.validHours).toBeCloseTo(4 / 3600, 6);
    expect(fRes.totalAirDelivery).toBeCloseTo(0.4, 6);
  });

  it('preserves per-channel and report flowResolution in batch and streaming flow analyses', () => {
    const chs = [
      { channel_id: 1, unit_in_ascii: 'm\u00B3/h', resolution: 3, full_channel_name: 'HighRes Flow' },
      { channel_id: 2, unit_in_ascii: 'm\u00B3/h', resolution: 0, full_channel_name: 'Default Flow' },
    ];
    const data = new Map([
      [1, [{ timestampMs: 0, value: 12.345 }, { timestampMs: 1000, value: 12.345 }]],
      [2, [{ timestampMs: 0, value: 100 }, { timestampMs: 1000, value: 100 }]],
    ]);
    const batch = analyzeFlowChannels(chs, data, 1, { targetFlowUnit: 'm\u00B3/h' });
    expect(batch.channels[0].resolution).toBe(3);
    expect(batch.channels[1].resolution).toBe(1);
    expect(batch.flowResolution).toBe(3);

    const streaming = createStreamingAnalyzer({
      mode: 'flow',
      channels: chs,
      sampleIntervalSec: 1,
      options: { targetFlowUnit: 'm\u00B3/h' },
    });
    streaming.feedRows([
      { timestampMs: 0, values: { 1: 12.345, 2: 100 } },
      { timestampMs: 1000, values: { 1: 12.345, 2: 100 } },
    ]);
    const streamRes = streaming.finalize();
    expect(streamRes.flowReport.channels[0].resolution).toBe(3);
    expect(streamRes.flowReport.channels[1].resolution).toBe(1);
    expect(streamRes.flowReport.flowResolution).toBe(3);
  });
});
