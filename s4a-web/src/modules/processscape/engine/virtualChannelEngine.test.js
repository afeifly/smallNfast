import { describe, it, expect, beforeEach } from 'vitest';
import {
  VIRTUAL_CHANNEL_MODES,
  validateFormula,
  extractVirtualDependencies,
  evaluateVirtualChannels,
  expandDemandedChannelsWithVirtualSources,
  findDependentVirtualChannels,
  resetTotalizerState,
} from './virtualChannelEngine';

describe('virtualChannelEngine', () => {
  beforeEach(() => {
    localStorage.clear();
    resetTotalizerState();
  });

  const sampleDevices = [
    {
      id: 'dev_1',
      name: 'SUTO S331',
      serial: 12344321,
      sensors: [
        {
          id: 'sens_1',
          name: 'SUTO standard',
          channels: [
            { id: 'ch_flow', channel_id: 1, name: 'Flow', unit: 'm³/h', resolution: 1 },
            { id: 'ch_p1', channel_id: 5, name: 'Pressure 1', unit: 'bar', resolution: 2 },
            { id: 'ch_p2', channel_id: 6, name: 'Pressure 2', unit: 'bar', resolution: 2 },
          ],
        },
      ],
    },
  ];

  const sampleLocations = [
    {
      id: 'loc_1',
      name: 'Main Plant',
      measurementPoints: [
        {
          id: 'mp_1',
          name: 'Main Header',
          channels: [
            { id: 'ch_flow', channel_id: 1, name: 'Flow', unit: 'm³/h', resolution: 1 },
            {
              id: 'vch_dp',
              channel_id: 'vch_dp',
              name: 'Differential Pressure',
              unit: 'bar',
              resolution: 2,
              isVirtual: true,
              virtualConfig: {
                mode: VIRTUAL_CHANNEL_MODES.COMPARE,
                compareOp: 'diff',
                channelAId: 'ch_p1',
                channelBId: 'ch_p2',
              },
            },
            {
              id: 'vch_scaled',
              channel_id: 'vch_scaled',
              name: 'Scaled DP',
              unit: 'mbar',
              resolution: 1,
              isVirtual: true,
              virtualConfig: {
                mode: VIRTUAL_CHANNEL_MODES.FORMULA,
                formula: '{vch_dp} * 1000 + 5',
              },
            },
            {
              id: 'vch_tot',
              channel_id: 'vch_tot',
              name: 'Total Consumption',
              unit: 'm³',
              resolution: 2,
              isVirtual: true,
              virtualConfig: {
                mode: VIRTUAL_CHANNEL_MODES.TOTALIZER,
                sourceChannelId: 'ch_flow',
                timeBaseSec: 3600,
                initialValue: 100,
              },
            },
          ],
        },
      ],
    },
  ];

  it('validates arithmetic formulas safely', () => {
    const ok = validateFormula('({ch_1} + {ch_2}) * 0.5 - 10');
    expect(ok.valid).toBe(true);
    expect(ok.dependencies).toEqual(['ch_1', 'ch_2']);

    expect(validateFormula('').valid).toBe(false);
    expect(validateFormula('{ch_1').valid).toBe(false);
    expect(validateFormula('({ch_1} + 1').valid).toBe(false);
    expect(validateFormula('{ch_1} + $bad').valid).toBe(false);
  });

  it('evaluates compare, chained formula, and totalizer virtual channels on measurement points', () => {
    const raw1 = [
      { id: 'ch_flow', channel_id: 1, deviceId: 'dev_1', value: 120 },
      { id: 'ch_p1', channel_id: 5, deviceId: 'dev_1', value: 7.5 },
      { id: 'ch_p2', channel_id: 6, deviceId: 'dev_1', value: 7.1 },
    ];

    const t0 = 1_700_000_000_000;
    const res1 = evaluateVirtualChannels(raw1, t0, sampleDevices, sampleLocations);

    const dp1 = res1.find((c) => c.id === 'vch_dp');
    expect(dp1.value).toBeCloseTo(0.4, 5);
    expect(dp1.isVirtual).toBe(true);

    const scaled1 = res1.find((c) => c.id === 'vch_scaled');
    expect(scaled1.value).toBeCloseTo(405, 5);

    const tot1 = res1.find((c) => c.id === 'vch_tot');
    expect(tot1.value).toBeCloseTo(100, 5);

    // Advance 30 seconds at 120 m³/h -> +1.0 m³
    const res2 = evaluateVirtualChannels(raw1, t0 + 30_000, sampleDevices, sampleLocations);
    const tot2 = res2.find((c) => c.id === 'vch_tot');
    expect(tot2.value).toBeCloseTo(101, 5);
  });

  it('expands demandedChannels with transitive physical source dependencies', () => {
    const demanded = [sampleLocations[0].measurementPoints[0].channels[2]]; // vch_scaled -> vch_dp -> ch_p1, ch_p2
    const expanded = expandDemandedChannelsWithVirtualSources(demanded, sampleDevices, sampleLocations);
    const ids = expanded.map((c) => c.id);
    expect(ids).toContain('vch_scaled');
    expect(ids).toContain('vch_dp');
    expect(ids).toContain('ch_p1');
    expect(ids).toContain('ch_p2');
  });

  it('detects dependent virtual channels before deletion', () => {
    const deps = findDependentVirtualChannels('vch_dp', sampleDevices, null, sampleLocations);
    expect(deps.map((d) => d.channel.id)).toEqual(['vch_scaled']);
    expect(extractVirtualDependencies(sampleLocations[0].measurementPoints[0].channels[1].virtualConfig)).toEqual([
      'ch_p1',
      'ch_p2',
    ]);
  });
});
