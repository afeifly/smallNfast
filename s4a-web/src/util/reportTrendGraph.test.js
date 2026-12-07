import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Compressor } from '../analysis/CompressorEngine.js';

const mockTestAPI = vi.hoisted(() => ({
  getFileTimeRange: vi.fn(),
  getMeasurementData: vi.fn(),
  getNumOfSamples: vi.fn(),
  getTablePage: vi.fn(),
}));

vi.mock('../api/TestAPI', () => ({ default: mockTestAPI }));

import { renderMainTrendGraphCanvas } from './reportTrendGraph.js';

const TZ_SHIFT_MS = 3600000 * 8;

function createMockCanvasContext() {
  const ops = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    scale: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text) => ({ width: String(text || '').length * 6 })),
    beginPath: vi.fn(() => ops.push({ op: 'beginPath' })),
    closePath: vi.fn(() => ops.push({ op: 'closePath' })),
    rect: vi.fn(),
    clip: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    setLineDash: vi.fn(),
    arc: vi.fn((x, y) => ops.push({ op: 'arc', x, y })),
    moveTo: vi.fn((x, y) => ops.push({ op: 'moveTo', x, y })),
    lineTo: vi.fn((x, y) => ops.push({ op: 'lineTo', x, y })),
    stroke: vi.fn(() => ops.push({ op: 'stroke', color: ctx.strokeStyle, lineWidth: ctx.lineWidth })),
    fill: vi.fn(() => ops.push({ op: 'fill' })),
    _ops: ops,
  };
  return ctx;
}

describe('renderMainTrendGraphCanvas', () => {
  let origCreateElement;
  let lastCtx;

  beforeEach(() => {
    vi.clearAllMocks();
    lastCtx = createMockCanvasContext();
    origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      const el = origCreateElement(tag);
      if (tag === 'canvas') {
        el.getContext = () => lastCtx;
      }
      return el;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('draws curves when getMeasurementData returns UTC+8 shifted timestamps', async () => {
    const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const stopMs = startMs + 3600 * 1000;

    mockTestAPI.getFileTimeRange.mockReturnValue({ start: startMs, stop: stopMs });
    mockTestAPI.getMeasurementData.mockImplementation((chId, _s, _e, _iv, _w, cb) => {
      cb([{
        channel_id: chId,
        measurementData: [[10, 45, 50, 48, 12]],
        realStartTime: [startMs + TZ_SHIFT_MS],
        pointInterval: [900 * 1000],
      }]);
    });

    const comp = new Compressor();
    comp.Selected = true;
    comp.Unit = 0;
    comp.inputChannelId = 0;
    comp.Description = 'Comp 1';
    comp.FullLoadCurrentThreshold = 30;
    comp.FullLoadAirDelivery = 600;

    const canvas = await renderMainTrendGraphCanvas({
      mode: 'compressor',
      compressors: [comp],
      startTimeMs: startMs,
      stopTimeMs: stopMs,
      flowUnit: 'm³/h',
      leakThreshold: 0,
      orientation: 'landscape',
    });

    expect(canvas).not.toBeNull();
    const curveStrokes = lastCtx._ops.filter((o) => o.op === 'stroke' && o.color === '#00ac86');
    expect(curveStrokes.length).toBeGreaterThan(0);

    const lineTos = lastCtx._ops.filter((o) => o.op === 'lineTo' && Number.isFinite(o.x) && Number.isFinite(o.y));
    expect(lineTos.length).toBeGreaterThanOrEqual(4);
  });

  it('falls back to getTablePage when getMeasurementData returns empty', async () => {
    const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const stopMs = startMs + 600 * 1000;

    mockTestAPI.getFileTimeRange.mockReturnValue({ start: startMs, stop: stopMs });
    mockTestAPI.getMeasurementData.mockImplementation((_chId, _s, _e, _iv, _w, cb) => cb([]));
    mockTestAPI.getNumOfSamples.mockReturnValue(6);
    mockTestAPI.getTablePage.mockImplementation((_page, _size, chIds, cb) => {
      expect(typeof chIds[0]).toBe('number');
      cb({
        rows: [
          { timestampMs: startMs, values: { 2: 120 } },
          { timestampMs: startMs + 200000, values: { 2: 240 } },
          { timestampMs: startMs + 400000, values: { 2: 180 } },
          { timestampMs: stopMs, values: { 2: 210 } },
        ],
      });
    });

    const canvas = await renderMainTrendGraphCanvas({
      mode: 'flow',
      channels: [{ channel_id: 2, unit_in_ascii: 'm³/h', full_channel_name: 'Main Flow' }],
      selectedFlowChannelIds: [2],
      startTimeMs: startMs,
      stopTimeMs: stopMs,
      flowUnit: 'm³/h',
      leakThreshold: 50,
    });

    expect(canvas).not.toBeNull();
    const curveStrokes = lastCtx._ops.filter((o) => o.op === 'stroke' && o.color === '#00ac86');
    expect(curveStrokes.length).toBeGreaterThan(0);
    const leakStrokes = lastCtx._ops.filter((o) => o.op === 'stroke' && o.color === '#ef4444');
    expect(leakStrokes.length).toBeGreaterThan(0);
  });

  it('falls back to raw electrical readings if electrical->flow conversion flattens all values to zero', async () => {
    const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const stopMs = startMs + 3600 * 1000;

    mockTestAPI.getFileTimeRange.mockReturnValue({ start: startMs, stop: stopMs });
    mockTestAPI.getMeasurementData.mockImplementation((chId, _s, _e, _iv, _w, cb) => {
      cb([{
        channel_id: chId,
        measurementData: [[15, 22, 18, 25]],
        realStartTime: [startMs + TZ_SHIFT_MS],
        pointInterval: [900 * 1000],
      }]);
    });

    const comp = new Compressor();
    comp.Selected = true;
    comp.Unit = 0;
    comp.inputChannelId = 0;
    comp.Description = 'Comp Uncalibrated';
    comp.FullLoadCurrentThreshold = 100;
    comp.FullLoadAirDelivery = 500;

    const canvas = await renderMainTrendGraphCanvas({
      mode: 'compressor',
      compressors: [comp],
      startTimeMs: startMs,
      stopTimeMs: stopMs,
      flowUnit: 'm³/h',
      leakThreshold: 10,
    });

    expect(canvas).not.toBeNull();
    // In compressor mode with A channels, plots raw A directly instead of converting to m³/h
    const headerTexts = lastCtx.fillText.mock.calls.map((c) => String(c[0]));
    expect(headerTexts.some((t) => t.includes('|   A'))).toBe(true);
    const curveStrokes = lastCtx._ops.filter((o) => o.op === 'stroke' && o.color === '#00ac86');
    expect(curveStrokes.length).toBeGreaterThan(0);
  });

  it('unshifts UTC+8 timestamps cleanly on >8h (24h) recordings without +8h shift or folding', async () => {
    const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const stopMs = startMs + 24 * 3600 * 1000;
    const hourMs = 3600 * 1000;

    // Simulate MIN_MAX times spanning full 24h in UTC+8 wire space
    const rawTimes = Array.from({ length: 25 }, (_, h) => startMs + h * hourMs + TZ_SHIFT_MS);
    const rawVals = Array.from({ length: 25 }, (_, h) => 100 + h * 5);

    mockTestAPI.getFileTimeRange.mockReturnValue({ start: startMs, stop: stopMs });
    mockTestAPI.getMeasurementData.mockImplementation((chId, _s, _e, _iv, _w, cb) => {
      cb([{
        channel_id: chId,
        measurementData: [rawVals],
        realStartTime: [rawTimes[0]],
        pointInterval: [hourMs],
        times: [rawTimes],
      }]);
    });

    const canvas = await renderMainTrendGraphCanvas({
      mode: 'flow',
      channels: [{ channel_id: 2, unit_in_ascii: 'm³/h', full_channel_name: 'Main Flow' }],
      selectedFlowChannelIds: [2],
      startTimeMs: startMs,
      stopTimeMs: stopMs,
      flowUnit: 'm³/h',
      leakThreshold: 0,
      orientation: 'landscape',
    });

    expect(canvas).not.toBeNull();
    // Extract the curve path that terminates with stroke color '#00ac86' (skipping gridlines)
    const strokeIdx = lastCtx._ops.findIndex((o) => o.op === 'stroke' && o.color === '#00ac86');
    expect(strokeIdx).toBeGreaterThan(0);
    let beginIdx = strokeIdx;
    while (beginIdx > 0 && lastCtx._ops[beginIdx].op !== 'beginPath') beginIdx--;
    const xs = lastCtx._ops
      .slice(beginIdx, strokeIdx)
      .filter((o) => o.op === 'moveTo' || o.op === 'lineTo')
      .map((o) => o.x);
    expect(xs.length).toBe(25);
    // Must be strictly increasing (no backward jump at the 8-hour mark) and span from left margin to right margin
    for (let i = 1; i < xs.length; i++) {
      expect(xs[i]).toBeGreaterThan(xs[i - 1]);
    }
    // First point must start near left edge (padLeft = 72), NOT shifted +8h (1/3 across the chart)
    expect(xs[0]).toBeLessThan(90);
  });
});
