/**
 * reportTrendGraph.js
 *
 * Renders a crisp, high-DPI offscreen <canvas> of the Main Trend Graph Page
 * (Page 2 of the PDF Audit Report) using downsampled lazy slice reads so
 * large CSD/CSV/STDB files never exhaust memory.
 */

import TestAPI from '../api/TestAPI';
import { convertElectricalValueToFlow } from '../analysis/AnalysisStore.js';
import { convertFlowRate, isFlowRateUnit } from '../analysis/MeasurementUnit.js';
import { classifyChannel } from '../analysis/LeakEngine.js';

const TZ_SHIFT_MS = 3600000 * 8;
const MAX_POINTS = 1000;
const SERIES_COLORS = ['#00ac86', '#2563eb', '#f59e0b', '#8b5cf6', '#ec4899', '#0891b2', '#65a30d', '#ea580c'];

function downsample(pts, maxPts = MAX_POINTS) {
  if (!pts || pts.length <= maxPts) return pts || [];
  const step = pts.length / maxPts;
  const out = [];
  for (let i = 0; i < maxPts; i++) {
    out.push(pts[Math.floor(i * step)]);
  }
  return out;
}

/**
 * Normalize a timestamp returned by getMeasurementData:
 * CsdAPI / CsvAPI / StdbAPI add +8h (TZ_SHIFT_MS) for the legacy chart layer,
 * whereas live/mock sources may already be in local ms. Pick whichever aligns
 * closer to the queried [startMs, stopMs] midpoint.
 */
function normalizeApiTimestamp(rawTs, midMs) {
  if (!Number.isFinite(rawTs)) return NaN;
  const shifted = rawTs - TZ_SHIFT_MS;
  return Math.abs(shifted - midMs) < Math.abs(rawTs - midMs) ? shifted : rawTs;
}

async function fetchSeriesViaMeasurementData(channelId, startMs, stopMs) {
  if (typeof TestAPI.getMeasurementData !== 'function' || !(stopMs > startMs)) {
    return [];
  }

  const rawRes = await new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (!settled) {
        settled = true;
        resolve(val || []);
      }
    };
    try {
      TestAPI.getMeasurementData(
        channelId,
        startMs + TZ_SHIFT_MS,
        stopMs + TZ_SHIFT_MS,
        1000,
        2,
        done
      );
    } catch {
      done([]);
    }
    setTimeout(() => done([]), 8000);
  });

  if (!Array.isArray(rawRes) || rawRes.length === 0) return [];

  const entry = rawRes.find((item) => String(item.channel_id) === String(channelId)) || rawRes[0];
  const segments = entry?.measurementData || [];
  const starts = entry?.realStartTime || [];
  const intervals = entry?.pointInterval || [];
  const timesList = entry?.times || [];
  const midMs = (startMs + stopMs) / 2;

  const pts = [];
  for (let s = 0; s < segments.length; s++) {
    const vals = segments[s] || [];
    const times = timesList[s];
    const hasStart = starts[s] != null && Number.isFinite(Number(starts[s]));
    const segStart = hasStart ? normalizeApiTimestamp(Number(starts[s]), midMs) : startMs;
    const rawInterval = Number(intervals[s]);
    const segStep = (Number.isFinite(rawInterval) && rawInterval > 0)
      ? rawInterval
      : (vals.length > 1 ? (stopMs - startMs) / (vals.length - 1) : 1000);

    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (v == null || !Number.isFinite(v) || v <= -9990) continue;
      const t = (times && times[i] != null && Number.isFinite(Number(times[i])))
        ? normalizeApiTimestamp(Number(times[i]), midMs)
        : (segStart + i * segStep);
      if (!Number.isFinite(t)) continue;
      pts.push({ t, v });
    }
  }

  // Prefer points within the queried window (with small tolerance); if all fell slightly outside, keep all
  const tol = Math.max(1000, (stopMs - startMs) * 0.01);
  const inRange = pts.filter((p) => p.t >= startMs - tol && p.t <= stopMs + tol);
  return inRange.length >= 2 ? inRange : pts;
}

async function fetchSeriesViaTablePages(channelId, startMs, stopMs, fileRange) {
  if (typeof TestAPI.getTablePage !== 'function') return [];

  const totalSamples = TestAPI.getNumOfSamples ? TestAPI.getNumOfSamples() : 0;
  const pageSize = Math.min(2500, Math.max(200, totalSamples || 2500));
  const totalPages = totalSamples > 0 ? Math.ceil(totalSamples / pageSize) : 1;

  // Estimate page window covering [startMs, stopMs] so sub-range selections aren't skipped
  let startPage = 0;
  let endPage = totalPages - 1;
  if (fileRange && fileRange.stop > fileRange.start && totalPages > 1) {
    const span = fileRange.stop - fileRange.start;
    const fracStart = Math.max(0, Math.min(1, (startMs - fileRange.start) / span));
    const fracStop = Math.max(0, Math.min(1, (stopMs - fileRange.start) / span));
    startPage = Math.max(0, Math.floor(fracStart * totalPages) - 1);
    endPage = Math.min(totalPages - 1, Math.ceil(fracStop * totalPages) + 1);
  }

  const spanPages = Math.max(1, endPage - startPage + 1);
  const pageStride = Math.max(1, Math.ceil(spanPages / 16));
  const numId = Number(channelId);
  const queryIds = Number.isFinite(numId) ? [numId] : [channelId];

  const pts = [];
  for (let page = startPage; page <= endPage; page += pageStride) {
    const res = await new Promise((resolve) => {
      try {
        TestAPI.getTablePage(page, pageSize, queryIds, (val) => resolve(val || { rows: [] }));
      } catch {
        resolve({ rows: [] });
      }
    });
    const rows = res.rows || [];
    const rowStride = Math.max(1, Math.floor(rows.length / 80));
    for (let i = 0; i < rows.length; i += rowStride) {
      const r = rows[i];
      if (!r || !r.values) continue;
      const v = r.values[numId] !== undefined ? r.values[numId] : r.values[channelId];
      if (v == null || !Number.isFinite(v) || v <= -9990) continue;
      if (r.timestampMs < startMs || r.timestampMs > stopMs) continue;
      pts.push({ t: r.timestampMs, v });
    }
  }
  return pts;
}

async function fetchSeriesPoints(channelId, startMs, stopMs, fileRange) {
  let pts = await fetchSeriesViaMeasurementData(channelId, startMs, stopMs);
  if (pts.length < 2) {
    const tablePts = await fetchSeriesViaTablePages(channelId, startMs, stopMs, fileRange);
    if (tablePts.length > pts.length) {
      pts = tablePts;
    }
  }
  pts.sort((a, b) => a.t - b.t);
  return downsample(pts, MAX_POINTS);
}

function fmtShortTime(ms) {
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Build a crisp 2x DPI canvas containing the main trend graph for the PDF report.
 * Returns `HTMLCanvasElement | null`.
 */
export async function renderMainTrendGraphCanvas({
  mode = 'compressor',
  channels = [],
  compressors = [],
  selectedFlowChannelIds = [],
  systemFlowChannelId = null,
  startTimeMs = null,
  stopTimeMs = null,
  flowUnit = 'm\u00B3/h',
  leakThreshold = 0,
  title = 'Main Trend Graph',
  orientation = 'landscape',
} = {}) {
  const fileRange = TestAPI.getFileTimeRange ? TestAPI.getFileTimeRange() : null;
  const startMs = Number.isFinite(startTimeMs) ? startTimeMs : (fileRange ? fileRange.start : 0);
  const stopMs = Number.isFinite(stopTimeMs) ? stopTimeMs : (fileRange ? fileRange.stop : Date.now());
  if (!(stopMs > startMs)) return null;

  const targets = [];
  let yAxisUnit = flowUnit;
  let yAxisIsFlow = true;

  if (mode === 'flow') {
    const flowChs = channels.filter((c) => classifyChannel(c.unit_in_ascii) === 'flow');
    const chosen = selectedFlowChannelIds.length > 0
      ? flowChs.filter((c) => selectedFlowChannelIds.includes(c.channel_id))
      : flowChs;
    chosen.slice(0, 8).forEach((ch) => {
      targets.push({
        channelId: ch.channel_id,
        label: ch.full_channel_name || ch.logic_channel_description || `Channel ${ch.channel_id}`,
        srcUnit: ch.unit_in_ascii || flowUnit,
        convertComp: null,
        isFlowSource: true,
      });
    });
  } else {
    if (mode === 'system' && systemFlowChannelId != null) {
      const sysCh = channels.find((c) => c.channel_id === systemFlowChannelId);
      if (sysCh) {
        targets.push({
          channelId: sysCh.channel_id,
          label: `${sysCh.full_channel_name || sysCh.logic_channel_description || 'System Flow'} (Measured)`,
          srcUnit: sysCh.unit_in_ascii || flowUnit,
          convertComp: null,
          isFlowSource: true,
        });
      }
    }

    const activeComps = (compressors || []).filter((c) => c.Selected).slice(0, 8);
    const hasMixedElec = activeComps.some((c) => c.hasPowerChannel) && activeComps.some((c) => !c.hasPowerChannel);
    const hasFlowComp = activeComps.some((c) => c.isFlowChannel);
    // In Compressor mode, plot true electrical waveforms (A or kW) directly instead of converting to m³/h,
    // so uncalibrated air-delivery settings or a Flow/System leakage baseline never flatten or squash the curve.
    const convertToFlow = mode === 'system' || hasFlowComp;
    const convertCurrentToKw = !convertToFlow && hasMixedElec;

    if (!convertToFlow && activeComps.length > 0) {
      yAxisIsFlow = false;
      yAxisUnit = (convertCurrentToKw || activeComps[0].hasPowerChannel) ? 'kW' : 'A';
    }

    activeComps.forEach((comp) => {
      const inputId = comp.getInputChannelId ? comp.getInputChannelId() : comp.Unit;
      if (inputId == null) return;
      const isFlowSrc = Boolean(comp.isFlowChannel);
      targets.push({
        channelId: inputId,
        label: comp.Description || `Compressor ${inputId}`,
        srcUnit: isFlowSrc ? (comp.flowChannelUnit || flowUnit) : (comp.hasPowerChannel ? 'kW' : 'A'),
        convertComp: (!isFlowSrc && convertToFlow) ? comp : null,
        convertToKwComp: (!isFlowSrc && convertCurrentToKw && !comp.hasPowerChannel) ? comp : null,
        isFlowSource: isFlowSrc,
      });
    });
  }

  if (targets.length === 0) return null;

  const fetched = [];
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    const rawPts = await fetchSeriesPoints(t.channelId, startMs, stopMs, fileRange);
    if (!rawPts.length) continue;
    fetched.push({ target: t, rawPts, color: SERIES_COLORS[i % SERIES_COLORS.length] });
  }

  if (fetched.length === 0) return null;

  const mapSeriesList = (allowCompConversion) => fetched.map(({ target: t, rawPts, color }) => {
    const points = rawPts.map((p) => {
      let v;
      if (allowCompConversion && t.convertComp) {
        v = convertElectricalValueToFlow(p.v, t.convertComp, flowUnit);
      } else if (t.convertToKwComp) {
        const volt = t.convertToKwComp.SupplyVoltage || 400;
        const cosP = t.convertToKwComp.CosP || 0.85;
        v = (Math.max(0, p.v) * volt * Math.sqrt(3) * cosP) / 1000;
      } else if (yAxisIsFlow && t.isFlowSource && isFlowRateUnit(t.srcUnit)) {
        v = convertFlowRate(Math.max(0, p.v), t.srcUnit, flowUnit);
      } else {
        v = Math.max(0, p.v);
      }
      return { t: p.t, v: Number.isFinite(v) ? Math.max(0, v) : 0 };
    });
    return { label: t.label, color, points };
  });

  let series = mapSeriesList(true);

  // Guard: if electrical→flow conversion flattened everything to 0 while raw readings are non-zero,
  // fall back to plotting the raw electrical curve so the trend page is never blank.
  const convertedMax = series.reduce((m, s) => s.points.reduce((sm, p) => Math.max(sm, p.v), m), 0);
  if (convertedMax <= 0 && fetched.some((f) => f.target.convertComp)) {
    const rawMax = fetched.reduce((m, f) => f.rawPts.reduce((sm, p) => Math.max(sm, p.v), m), 0);
    if (rawMax > 0) {
      yAxisIsFlow = false;
      yAxisUnit = fetched[0].target.srcUnit || 'A';
      series = mapSeriesList(false);
    }
  }

  // Derive X-axis bounds: use [startMs, stopMs], but fall back to actual data bounds if points fall outside
  let dataMinT = Infinity;
  let dataMaxT = -Infinity;
  let maxV = 0;
  for (const s of series) {
    for (const p of s.points) {
      if (p.t < dataMinT) dataMinT = p.t;
      if (p.t > dataMaxT) dataMaxT = p.t;
      if (p.v > maxV) maxV = p.v;
    }
  }
  const hasOverlap = dataMaxT >= startMs && dataMinT <= stopMs;
  const xMin = hasOverlap ? startMs : dataMinT;
  const xMax = hasOverlap ? stopMs : (dataMaxT > dataMinT ? dataMaxT : dataMinT + 1000);

  if (yAxisIsFlow && leakThreshold > maxV) maxV = leakThreshold;
  const yMax = Math.max(1, maxV * 1.12);

  // High-DPI offscreen canvas sizing
  const isPortrait = orientation === 'portrait';
  const cssW = isPortrait ? 780 : 1120;
  const cssH = isPortrait ? 520 : 660;
  const dpr = 2;

  const canvas = document.createElement('canvas');
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  // White background & crisp outer border
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, cssW - 1, cssH - 1);

  // Header
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 15px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillText(title, 20, 28);

  ctx.fillStyle = '#475569';
  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';
  const rangeLabel = `${fmtShortTime(xMin)}  →  ${fmtShortTime(xMax)}   |   ${yAxisUnit}`;
  ctx.fillText(rangeLabel, 20, 46);

  // Plot geometry
  const legendRows = Math.ceil(series.length / 4);
  const pad = { top: 64, right: 24, bottom: 42 + legendRows * 20, left: 66 };
  const plotW = cssW - pad.left - pad.right;
  const plotH = cssH - pad.top - pad.bottom;

  const mapX = (t) => pad.left + ((t - xMin) / Math.max(1, xMax - xMin)) * plotW;
  const mapY = (v) => pad.top + plotH - (Math.max(0, v) / yMax) * plotH;

  // Grid & Y-axis ticks
  const yTicks = 6;
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';
  for (let i = 0; i <= yTicks; i++) {
    const val = (yMax * i) / yTicks;
    const py = mapY(val);
    ctx.strokeStyle = i === 0 ? '#64748b' : '#e2e8f0';
    ctx.lineWidth = i === 0 ? 1 : 0.8;
    ctx.beginPath();
    ctx.moveTo(pad.left, py);
    ctx.lineTo(pad.left + plotW, py);
    ctx.stroke();

    ctx.fillStyle = '#334155';
    ctx.textAlign = 'right';
    ctx.fillText(val >= 100 ? val.toFixed(0) : val.toFixed(1), pad.left - 8, py + 3.5);
  }

  // Left axis spine
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.left, pad.top);
  ctx.lineTo(pad.left, pad.top + plotH);
  ctx.stroke();

  // X-axis ticks
  const xTicks = isPortrait ? 5 : 7;
  ctx.textAlign = 'center';
  for (let i = 0; i <= xTicks; i++) {
    const t = xMin + ((xMax - xMin) * i) / xTicks;
    const px = mapX(t);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(px, pad.top);
    ctx.lineTo(px, pad.top + plotH);
    ctx.stroke();

    ctx.fillStyle = '#334155';
    ctx.fillText(fmtShortTime(t), px, pad.top + plotH + 16);
  }

  // Plot curves
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad.left, pad.top, plotW, plotH);
  ctx.clip();

  series.forEach((s) => {
    if (!s.points.length) return;

    if (s.points.length === 1) {
      const px = mapX(s.points[0].t);
      const py = mapY(s.points[0].v);
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(px, py, 3.5, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    // Subtle area fill when plotting a single series
    if (series.length === 1) {
      ctx.fillStyle = 'rgba(0, 172, 134, 0.08)';
      ctx.beginPath();
      s.points.forEach((p, idx) => {
        const px = mapX(p.t);
        const py = mapY(p.v);
        if (idx === 0) ctx.moveTo(px, pad.top + plotH);
        ctx.lineTo(px, py);
      });
      ctx.lineTo(mapX(s.points[s.points.length - 1].t), pad.top + plotH);
      ctx.closePath();
      ctx.fill();
    }

    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2.0;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let started = false;
    s.points.forEach((p) => {
      const px = mapX(p.t);
      const py = mapY(p.v);
      if (!Number.isFinite(px) || !Number.isFinite(py)) return;
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();
  });

  // Leakage baseline (red dashed line) when applicable
  if (yAxisIsFlow && leakThreshold > 0) {
    const ly = mapY(leakThreshold);
    ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
    ctx.fillRect(pad.left, ly, plotW, pad.top + plotH - ly);

    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.left, ly);
    ctx.lineTo(pad.left + plotW, ly);
    ctx.stroke();
    ctx.setLineDash([]);

    const leakLabel = `Leakage: ${Number(leakThreshold).toFixed(2)} ${flowUnit}`;
    ctx.font = 'bold 10.5px ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';
    const pillW = ctx.measureText(leakLabel).width + 14;
    const pillX = pad.left + plotW - pillW - 6;
    const pillY = Math.max(pad.top + 4, ly - 18);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(pillX, pillY, pillW, 18);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.fillText(leakLabel, pillX + 7, pillY + 12.5);
  }

  ctx.restore();

  // Legend at bottom
  const legendTop = pad.top + plotH + 30;
  const colW = plotW / 4;
  ctx.textAlign = 'left';
  ctx.font = '10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  series.forEach((s, idx) => {
    const row = Math.floor(idx / 4);
    const col = idx % 4;
    const lx = pad.left + col * colW;
    const ly = legendTop + row * 18;
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, ly - 8, 12, 8);
    ctx.fillStyle = '#0f172a';
    const shortName = s.label.length > 26 ? `${s.label.slice(0, 24)}…` : s.label;
    ctx.fillText(shortName, lx + 17, ly);
  });

  return canvas;
}
