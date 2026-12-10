/**
 * AnalyzeTrendChart.jsx
 *
 * Unified interactive D3 v7 analysis chart inside Compressor Analyze.
 * Replaces both the legacy Graphic View Analyze Overlay and the static PNG trend preview.
 *
 * Features:
 *  - 4 CAA analysis modes: Trend, Stack Flow, Sorted Flow (hours X-axis), Compare Period
 *  - A/kW -> Flow conversion toggle
 *  - Configurable rolling averaging (Raw, 1, 5, 10, 15, 30, 60 min)
 *  - Hover crosshair + live multi-series tooltip
 *  - Horizontal drag-to-zoom + Reset Zoom
 *  - Inline vertically draggable Leakage Baseline (live <1 ms Stage-2 KPI update)
 *  - Printable event annotations / callouts
 *  - 1-click Fullscreen / Expand overlay
 *  - High-DPI SVG -> Canvas export helper for WYSIWYG PDF Page 2
 */

import React, { useState, useEffect, useRef, useMemo, useCallback, useImperativeHandle, forwardRef } from 'react';
import * as d3 from 'd3';
import { formatChannelValue, getDefaultUnitResolution, resolveChannelResolution } from '../../util/resolution';
import intl from 'react-intl-universal';
import TestAPI from '../../api/TestAPI';
import ExcalidrawColorDialog from '../../components/color/ExcalidrawColorDialog.jsx';
import { convertElectricalValueToFlow } from '../../analysis/AnalysisStore.js';
import { Compressor } from '../../analysis/CompressorEngine.js';
import { convertFlowRate, isFlowRateUnit } from '../../analysis/MeasurementUnit.js';
import { classifyChannel } from '../../analysis/LeakEngine.js';

const TZ_SHIFT_MS = 3600000 * 8;
const SERIES_COLORS = ['#00ac86', '#2563eb', '#f59e0b', '#8b5cf6', '#ec4899', '#0891b2', '#65a30d', '#ea580c'];
const SMOOTH_OPTIONS = [0, 1, 5, 10, 15, 30, 60]; // minutes (0 = Raw)
const EMPTY_ARRAY = [];
const EMPTY_COLORS = {};

function formatDateTime(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatShortTick(ms, spanMs) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  if (spanMs <= 36 * 3600 * 1000) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:00`;
}

/**
 * Fetch downsampled time-series for a single channel using the symmetric +8h/-8h
 * getMeasurementData wire contract (CsdAPI / CsvAPI / StdbAPI / MockAPI), with
 * stride-paged getTablePage fallback.
 */
async function fetchChannelSeries(channelId, startMs, stopMs) {
  const pts = [];
  if (typeof TestAPI.getMeasurementData === 'function' && stopMs > startMs) {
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
      setTimeout(() => done([]), 6000);
    });

    if (Array.isArray(rawRes) && rawRes.length > 0) {
      const entry = rawRes.find((item) => String(item.channel_id) === String(channelId)) || rawRes[0];
      const segments = entry?.measurementData || [];
      const starts = entry?.realStartTime || [];
      const intervals = entry?.pointInterval || [];
      const timesList = entry?.times || [];

      for (let s = 0; s < segments.length; s++) {
        const vals = segments[s] || [];
        const times = timesList[s];
        const hasStart = starts[s] != null && Number.isFinite(Number(starts[s]));
        const segStart = hasStart ? (Number(starts[s]) - TZ_SHIFT_MS) : startMs;
        const rawIv = Number(intervals[s]);
        const segStep = (Number.isFinite(rawIv) && rawIv > 0)
          ? rawIv
          : (vals.length > 1 ? (stopMs - startMs) / (vals.length - 1) : 1000);

        for (let i = 0; i < vals.length; i++) {
          const v = vals[i];
          if (v == null || !Number.isFinite(v) || v <= -9990) continue;
          const t = (times && times[i] != null && Number.isFinite(Number(times[i])))
            ? (Number(times[i]) - TZ_SHIFT_MS)
            : (segStart + i * segStep);
          if (!Number.isFinite(t)) continue;
          pts.push({ t, v });
        }
      }
    }
  }

  if (pts.length === 0 && typeof TestAPI.getTablePage === 'function') {
    const totalSamples = TestAPI.getNumOfSamples ? TestAPI.getNumOfSamples() : 0;
    const pageSize = Math.min(2500, Math.max(200, totalSamples || 2500));
    const totalPages = totalSamples > 0 ? Math.ceil(totalSamples / pageSize) : 1;
    const pageStride = Math.max(1, Math.ceil(totalPages / 20));
    const numId = Number(channelId);
    const reqIds = Number.isFinite(numId) ? [numId] : [channelId];

    for (let page = 0; page < totalPages; page += pageStride) {
      const res = await new Promise((resolve) => {
        TestAPI.getTablePage(page, pageSize, reqIds, (val) => resolve(val || { rows: [] }));
      });
      const rows = res.rows || [];
      const rowStride = Math.max(1, Math.floor(rows.length / 100));
      for (let i = 0; i < rows.length; i += rowStride) {
        const r = rows[i];
        if (!r || !r.values) continue;
        const t = r.timestampMs;
        if (Number.isFinite(t) && (t < startMs || t > stopMs)) continue;
        const v = r.values[channelId] !== undefined ? r.values[channelId] : r.values[numId];
        if (v == null || !Number.isFinite(v) || v <= -9990) continue;
        pts.push({ t, v });
      }
    }
  }

  pts.sort((a, b) => a.t - b.t);
  const tol = Math.max(1000, (stopMs - startMs) * 0.01);
  const inRange = pts.filter((p) => p.t >= startMs - tol && p.t <= stopMs + tol);
  return inRange.length >= 2 ? inRange : pts;
}

/** Bucket-average points into `windowMinutes` intervals for smooth noise reduction. */
function applySmoothing(pts, windowMinutes) {
  if (!pts || pts.length === 0 || !windowMinutes || windowMinutes <= 0) return pts || [];
  const winMs = windowMinutes * 60 * 1000;
  const out = [];
  let bucketIdx = Math.floor(pts[0].t / winMs);
  let sum = 0;
  let count = 0;
  let sumT = 0;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const b = Math.floor(p.t / winMs);
    if (b !== bucketIdx) {
      if (count > 0) out.push({ t: sumT / count, v: sum / count });
      bucketIdx = b;
      sum = p.v;
      sumT = p.t;
      count = 1;
    } else {
      sum += p.v;
      sumT += p.t;
      count++;
    }
  }
  if (count > 0) out.push({ t: sumT / count, v: sum / count });
  return out;
}

/** Align multiple series onto a common uniform timestamp grid for stacked area rendering. */
function alignToCommonGrid(seriesList, startMs, stopMs, gridCount = 320) {
  if (!seriesList.length || !(stopMs > startMs)) return [];
  const step = (stopMs - startMs) / Math.max(1, gridCount - 1);
  const cursors = seriesList.map(() => 0);
  const rows = [];

  for (let i = 0; i < gridCount; i++) {
    const t = startMs + i * step;
    const row = { t };
    for (let s = 0; s < seriesList.length; s++) {
      const pts = seriesList[s].points;
      let idx = cursors[s];
      while (idx + 1 < pts.length && pts[idx + 1].t <= t) idx++;
      cursors[s] = idx;
      const val = pts.length > 0 ? pts[idx].v : 0;
      row[`s${s}`] = Math.max(0, Number.isFinite(val) ? val : 0);
    }
    rows.push(row);
  }
  return rows;
}

/** Slice a single series into daily (24h) or weekly (7d) relative-hour periods for Compare mode. */
function buildComparePeriods(pts, periodMode = 'daily') {
  if (!pts || pts.length < 2) return [];
  const periodMs = periodMode === 'weekly' ? 7 * 86400000 : 86400000;
  const groups = new Map();

  for (const p of pts) {
    const d = new Date(p.t);
    let key;
    let offsetHours;
    if (periodMode === 'weekly') {
      const dayOfWeek = (d.getDay() + 6) % 7; // Mon = 0 .. Sun = 6
      const weekStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dayOfWeek, 0, 0, 0, 0);
      key = `${weekStart.getFullYear()}-${String(weekStart.getMonth() + 1).padStart(2, '0')}-${String(weekStart.getDate()).padStart(2, '0')}`;
      offsetHours = (p.t - weekStart.getTime()) / 3600000;
    } else {
      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
      key = `${dayStart.getFullYear()}-${String(dayStart.getMonth() + 1).padStart(2, '0')}-${String(dayStart.getDate()).padStart(2, '0')}`;
      offsetHours = (p.t - dayStart.getTime()) / 3600000;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ h: Math.max(0, Math.min(periodMs / 3600000, offsetHours)), v: p.v });
  }

  return Array.from(groups.entries())
    .slice(0, 8)
    .map(([label, points], idx) => ({
      name: periodMode === 'weekly' ? `Week of ${label}` : label,
      color: SERIES_COLORS[idx % SERIES_COLORS.length],
      points,
    }));
}

/** Render the live SVG and its series legend to an offscreen high-DPI canvas. */
export async function exportSvgElementToCanvas(svgEl, scale = 2, legend = []) {
  if (!svgEl) return null;
  const rect = svgEl.getBoundingClientRect();
  const w = Math.max(600, Math.round(rect.width || 960));
  const h = Math.max(300, Math.round(rect.height || 420));

  const clone = svgEl.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  // Remove transient hover crosshair elements from exported snapshot
  clone.querySelectorAll('.atc-hover-only').forEach((el) => el.remove());

  const svgStr = new XMLSerializer().serializeToString(clone);
  const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to create chart export canvas.');
    ctx.font = '12px sans-serif';

    const padding = 12;
    const lineHeight = 18;
    const labelOffset = 14;
    const maxLabelWidth = w - padding * 2 - labelOffset;
    let x = padding;
    let y = h + padding;
    let rowHeight = lineHeight;
    const items = legend.map(({ name, color }) => {
      const lines = [''];
      for (const char of Array.from(String(name))) {
        const last = lines.length - 1;
        if (lines[last] && ctx.measureText(lines[last] + char).width > maxLabelWidth) {
          lines.push(char);
        } else {
          lines[last] += char;
        }
      }
      const itemWidth = labelOffset + Math.max(...lines.map((line) => ctx.measureText(line).width));
      if (x > padding && x + itemWidth > w - padding) {
        x = padding;
        y += rowHeight;
        rowHeight = lineHeight;
      }
      const item = { x, y, lines, color };
      x += itemWidth + 20;
      rowHeight = Math.max(rowHeight, lines.length * lineHeight);
      return item;
    });
    const totalHeight = items.length ? y + rowHeight + padding : h;
    canvas.width = w * scale;
    canvas.height = totalHeight * scale;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, w, h);
    ctx.font = '12px sans-serif';
    ctx.textBaseline = 'middle';
    for (const item of items) {
      ctx.fillStyle = item.color;
      ctx.beginPath();
      ctx.arc(item.x + 4, item.y + lineHeight / 2, 4, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = '#334155';
      item.lines.forEach((line, index) => {
        ctx.fillText(line, item.x + labelOffset, item.y + lineHeight * (index + 0.5));
      });
    }
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const AnalyzeTrendChart = forwardRef(function AnalyzeTrendChart({
  mode = 'compressor',
  compressors = EMPTY_ARRAY,
  channels = EMPTY_ARRAY,
  selectedFlowChannelIds = EMPTY_ARRAY,
  systemFlowChannelId = null,
  startTimeMs = null,
  stopTimeMs = null,
  flowUnit = 'm\u00B3/h',
  leakThreshold = 0,
  onChangeLeakThreshold = null,
  annotations = EMPTY_ARRAY,
  onChangeAnnotations = null,
  seriesColors = EMPTY_COLORS,
  onChangeSeriesColors = null,
}, ref) {
  const containerRef = useRef(null);
  const svgRef = useRef(null);
  const leakPointerRef = useRef(null);

  const [viewMode, setViewMode] = useState('trend'); // 'trend' | 'stack' | 'sorted' | 'compare'
  const [showAsFlow, setShowAsFlow] = useState(false);
  const [smoothMin, setSmoothMin] = useState(0);
  const [comparePeriod, setComparePeriod] = useState('daily'); // 'daily' | 'weekly'
  const [compareSeriesIdx, setCompareSeriesIdx] = useState(0);
  const [noteMode, setNoteMode] = useState(false);
  const [pendingNote, setPendingNote] = useState(null); // { t, v, text }
  const [expanded, setExpanded] = useState(false);
  const [zoomRange, setZoomRange] = useState(null); // [t0, t1] | null
  const [rawSeries, setRawSeries] = useState([]);
  const [yAxisUnit, setYAxisUnit] = useState(flowUnit);
  const [loading, setLoading] = useState(false);
  const [chartWidth, setChartWidth] = useState(880);
  const [hoverInfo, setHoverInfo] = useState(null);
  const [draggingLeak, setDraggingLeak] = useState(false);
  const [dragYDomain, setDragYDomain] = useState(null);
  const [colorDialogTarget, setColorDialogTarget] = useState(null); // { colorKey, name, color } | null

  const selectedCompConfig = JSON.stringify(
    (compressors || []).filter((c) => c.Selected).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c))
  );
  const selectedComps = useMemo(
    () => JSON.parse(selectedCompConfig).map((c) => Compressor.fromJSON(c)),
    [selectedCompConfig]
  );
  const hasElectricalComps = useMemo(
    () => mode !== 'flow' && selectedComps.some((c) => !c.isFlowChannel),
    [mode, selectedComps]
  );

  // Whether the current view's Y-axis is expressed in `flowUnit` (enables inline Leakage Baseline drag)
  const isFlowYAxis = useMemo(() => {
    if (mode === 'flow') return true;
    if (viewMode === 'stack' || viewMode === 'sorted') return true;
    if (mode === 'system' && showAsFlow) return true;
    if (mode === 'compressor' && showAsFlow) return true;
    return isFlowRateUnit(yAxisUnit);
  }, [mode, viewMode, showAsFlow, yAxisUnit]);

  useImperativeHandle(ref, () => ({
    exportToCanvas: (scale = 2) => exportSvgElementToCanvas(svgRef.current, scale, chartModel?.series || []),
    getSvgElement: () => svgRef.current,
  }));

  // Responsive width observer
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 200) setChartWidth(w);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [expanded]);

  // Escape exits fullscreen expand
  useEffect(() => {
    if (!expanded) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  // Reset zoom when time range or mode changes
  useEffect(() => {
    setZoomRange(null);
  }, [startTimeMs, stopTimeMs, mode, viewMode]);

  // Load downsampled raw series whenever analysis inputs change
  useEffect(() => {
    let cancelled = false;
    const fileRange = TestAPI.getFileTimeRange ? TestAPI.getFileTimeRange() : { start: 0, stop: 0 };
    const t0 = startTimeMs ?? fileRange.start;
    const t1 = stopTimeMs ?? fileRange.stop;
    if (!(t1 > t0)) {
      setRawSeries([]);
      return undefined;
    }

    const forceFlow = mode === 'flow' || viewMode === 'stack' || viewMode === 'sorted' || showAsFlow;

    async function loadAll() {
      setLoading(true);
      try {
        const chById = new Map((channels || []).map((c) => [c.channel_id, c]));
        const loaded = [];
        let unitLabel = flowUnit;

        if (mode === 'flow') {
          const flowChs = (channels || []).filter((ch) => {
            if (classifyChannel(ch.unit_in_ascii) !== 'flow') return false;
            if (selectedFlowChannelIds && selectedFlowChannelIds.length > 0) {
              return selectedFlowChannelIds.includes(ch.channel_id);
            }
            return true;
          });
          for (let i = 0; i < flowChs.length; i++) {
            const ch = flowChs[i];
            const pts = await fetchChannelSeries(ch.channel_id, t0, t1);
            if (cancelled) return;
            const srcUnit = ch.unit_in_ascii || flowUnit;
            const conv = pts.map((p) => ({
              t: p.t,
              v: Math.max(0, convertFlowRate(p.v, srcUnit, flowUnit)),
            }));
            if (conv.length > 0) {
              loaded.push({
                id: String(ch.channel_id),
                colorKey: `channel:${ch.channel_id}`,
                colorChannelId: ch.channel_id,
                name: ch.full_channel_name || ch.logic_channel_description || `Channel ${ch.channel_id}`,
                color: SERIES_COLORS[loaded.length % SERIES_COLORS.length],
                resolution: srcUnit === flowUnit
                  ? resolveChannelResolution({ unit: ch.unit ?? ch.unit_in_ascii, unit_index: ch.unit_index, resolution: ch.resolution })
                  : getDefaultUnitResolution(flowUnit),
                points: conv,
              });
            }
          }
          unitLabel = flowUnit;
        } else {
          // System mode: include main system flow sensor when in flow-displaying view or system mode
          if (mode === 'system' && systemFlowChannelId != null) {
            const sysCh = chById.get(systemFlowChannelId);
            const pts = await fetchChannelSeries(systemFlowChannelId, t0, t1);
            if (cancelled) return;
            const srcUnit = sysCh?.unit_in_ascii || flowUnit;
            const conv = pts.map((p) => ({
              t: p.t,
              v: Math.max(0, convertFlowRate(p.v, srcUnit, flowUnit)),
            }));
            if (conv.length > 0 && (forceFlow || viewMode === 'trend')) {
              loaded.push({
                id: `sys_${systemFlowChannelId}`,
                colorKey: `channel:${systemFlowChannelId}`,
                colorChannelId: systemFlowChannelId,
                name: `${sysCh?.full_channel_name || sysCh?.logic_channel_description || 'System Flow'} (System)`,
                color: '#0f172a',
                dashed: false,
                isSystem: true,
                resolution: srcUnit === flowUnit
                  ? resolveChannelResolution({ unit: sysCh?.unit ?? sysCh?.unit_in_ascii, unit_index: sysCh?.unit_index, resolution: sysCh?.resolution })
                  : getDefaultUnitResolution(flowUnit),
                points: conv,
              });
            }
          }

          if (forceFlow || mode === 'compressor') {
            const hasPower = selectedComps.some((c) => c.hasPowerChannel);
            const hasCurrent = selectedComps.some((c) => !c.hasPowerChannel && !c.isFlowChannel);
            if (!forceFlow) {
              unitLabel = hasPower && !hasCurrent ? 'kW' : (!hasPower && hasCurrent ? 'A' : 'A / kW');
            }

            for (let i = 0; i < selectedComps.length; i++) {
              const comp = selectedComps[i];
              const useAssignedFlow = forceFlow && comp.flowChannelId != null;
              const inputId = comp.getInputChannelId();
              const chId = useAssignedFlow ? comp.flowChannelId : inputId;
              if (chId == null) continue;
              const pts = await fetchChannelSeries(chId, t0, t1);
              if (cancelled) return;
              const chMeta = chById.get(chId);

              const mapped = pts.map((p) => {
                if (useAssignedFlow) {
                  const srcU = chMeta?.unit_in_ascii || comp.flowChannelUnit || flowUnit;
                  return { t: p.t, v: Math.max(0, convertFlowRate(p.v, srcU, flowUnit)) };
                }
                if (forceFlow) {
                  return { t: p.t, v: Math.max(0, convertElectricalValueToFlow(p.v, comp, flowUnit)) };
                }
                return { t: p.t, v: Math.max(0, p.v) };
              });

              if (mapped.length > 0) {
                loaded.push({
                  id: `comp_${i}_${chId}`,
                  colorKey: `channel:${inputId}`,
                  colorChannelId: inputId,
                  name: comp.Description || `Compressor ${i + 1}`,
                  color: SERIES_COLORS[(loaded.length) % SERIES_COLORS.length],
                  resolution: forceFlow
                    ? (useAssignedFlow && (chMeta?.unit_in_ascii || comp.flowChannelUnit || flowUnit) === flowUnit
                      ? resolveChannelResolution({ unit: chMeta?.unit ?? chMeta?.unit_in_ascii, unit_index: chMeta?.unit_index, resolution: chMeta?.resolution })
                      : getDefaultUnitResolution(flowUnit))
                    : resolveChannelResolution({ unit: chMeta?.unit ?? chMeta?.unit_in_ascii, unit_index: chMeta?.unit_index, resolution: chMeta?.resolution }),
                  points: mapped,
                });
              }
            }
          }
        }

        if (!cancelled) {
          setRawSeries(loaded);
          setYAxisUnit(forceFlow ? flowUnit : unitLabel);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadAll();
    return () => { cancelled = true; };
  }, [mode, selectedComps, channels, selectedFlowChannelIds, systemFlowChannelId, startTimeMs, stopTimeMs, flowUnit, viewMode, showAsFlow]);

  // Apply smoothing & zoom filter
  const processedSeries = useMemo(() => {
    return rawSeries.map((s) => {
      const smoothed = smoothMin > 0 ? applySmoothing(s.points, smoothMin) : s.points;
      const customColor = seriesColors[s.colorKey];
      const color = typeof customColor === 'string' && /^#[\da-f]{6}$/i.test(customColor) ? customColor : s.color;
      if (!zoomRange || viewMode === 'sorted' || viewMode === 'compare') {
        return { ...s, color, points: smoothed };
      }
      const [z0, z1] = zoomRange;
      const filtered = smoothed.filter((p) => p.t >= z0 && p.t <= z1);
      return { ...s, color, points: filtered.length >= 2 ? filtered : smoothed };
    });
  }, [rawSeries, smoothMin, zoomRange, viewMode, seriesColors]);

  // Layout geometry
  const height = expanded ? Math.max(420, (typeof window !== 'undefined' ? window.innerHeight - 190 : 520)) : 320;
  const leakHandleWidth = Math.max(64, Math.min(80, chartWidth - 64 - 100 - 12));
  const margin = { top: 20, right: isFlowYAxis ? leakHandleWidth + 12 : 24, bottom: 38, left: 64 };
  const plotW = Math.max(1, chartWidth - margin.left - margin.right);
  const plotH = Math.max(140, height - margin.top - margin.bottom);

  // Compute domain & plot data per mode
  const chartModel = useMemo(() => {
    if (!processedSeries.length) return null;

    if (viewMode === 'sorted') {
      // Per-channel full-resolution descending flow duration curves with cumulative HOURS on X-axis
      const fileRange = TestAPI.getFileTimeRange ? TestAPI.getFileTimeRange() : { start: 0, stop: 0 };
      const t0 = startTimeMs ?? fileRange.start;
      const t1 = stopTimeMs ?? fileRange.stop;
      const spanHours = Math.max(0.01, (t1 - t0) / 3600000);

      const curves = processedSeries.map((s) => {
        const sortedVals = s.points.map((p) => p.v).sort((a, b) => b - a);
        const n = sortedVals.length;
        const pts = sortedVals.map((v, idx) => ({
          h: n > 1 ? (idx / (n - 1)) * spanHours : 0,
          v,
        }));
        return { ...s, points: pts };
      });
      const maxY = Math.max(
        1,
        d3.max(curves, (c) => d3.max(c.points, (p) => p.v)) || 0,
        isFlowYAxis ? (leakThreshold || 0) * 1.15 : 0
      );
      return {
        kind: 'sorted',
        xDomain: [0, spanHours],
        yDomain: [0, maxY * 1.08],
        series: curves,
      };
    }

    if (viewMode === 'compare') {
      const target = processedSeries[Math.min(compareSeriesIdx, processedSeries.length - 1)] || processedSeries[0];
      const periods = buildComparePeriods(target.points, comparePeriod);
      const maxH = comparePeriod === 'weekly' ? 168 : 24;
      const maxY = Math.max(
        1,
        d3.max(periods, (c) => d3.max(c.points, (p) => p.v)) || 0,
        isFlowYAxis ? (leakThreshold || 0) * 1.15 : 0
      );
      return {
        kind: 'compare',
        xDomain: [0, maxH],
        yDomain: [0, maxY * 1.08],
        series: periods,
      };
    }

    // Time-based modes ('trend' or 'stack')
    let minT = Infinity;
    let maxT = -Infinity;
    for (const s of processedSeries) {
      if (s.points.length > 0) {
        if (s.points[0].t < minT) minT = s.points[0].t;
        if (s.points[s.points.length - 1].t > maxT) maxT = s.points[s.points.length - 1].t;
      }
    }
    if (!Number.isFinite(minT) || !(maxT > minT)) return null;
    const xDom = zoomRange ? zoomRange : [minT, maxT];

    if (viewMode === 'stack') {
      // Exclude the system total line from stacking so we stack individual compressors cleanly
      const stackCandidates = processedSeries.filter((s) => !s.isSystem);
      const stackSrc = stackCandidates.length > 0 ? stackCandidates : processedSeries;
      const grid = alignToCommonGrid(stackSrc, xDom[0], xDom[1], 320);
      const keys = stackSrc.map((_, i) => `s${i}`);
      const stacked = d3.stack().keys(keys)(grid);
      const maxStack = d3.max(stacked, (layer) => d3.max(layer, (d) => d[1])) || 1;
      const maxY = Math.max(1, maxStack, isFlowYAxis ? (leakThreshold || 0) * 1.15 : 0);
      return {
        kind: 'stack',
        xDomain: xDom,
        yDomain: [0, maxY * 1.08],
        series: stackSrc,
        stacked,
        grid,
      };
    }

    const maxVal = d3.max(processedSeries, (s) => d3.max(s.points, (p) => p.v)) || 1;
    const maxY = Math.max(1, maxVal, isFlowYAxis ? (leakThreshold || 0) * 1.15 : 0);
    return {
      kind: 'trend',
      xDomain: xDom,
      yDomain: [0, maxY * 1.08],
      series: processedSeries,
    };
  }, [processedSeries, viewMode, startTimeMs, stopTimeMs, zoomRange, comparePeriod, compareSeriesIdx, leakThreshold, isFlowYAxis]);

  const xScale = useMemo(() => {
    if (!chartModel) return null;
    return d3.scaleLinear().domain(chartModel.xDomain).range([0, plotW]);
  }, [chartModel, plotW]);

  const yScale = useMemo(() => {
    if (!chartModel) return null;
    return d3.scaleLinear().domain(dragYDomain || chartModel.yDomain).range([plotH, 0]);
  }, [chartModel, dragYDomain, plotH]);

  // Drag-to-zoom state
  const [brushBox, setBrushBox] = useState(null); // { x0, x1 }

  const handlePlotPointerDown = useCallback((e) => {
    if (!chartModel || !xScale || !yScale || draggingLeak) return;
    const rect = svgRef.current.getBoundingClientRect();
    const px = Math.max(0, Math.min(plotW, e.clientX - rect.left - margin.left));
    const py = Math.max(0, Math.min(plotH, e.clientY - rect.top - margin.top));

    if (noteMode && (chartModel.kind === 'trend' || chartModel.kind === 'stack')) {
      const t = xScale.invert(px);
      const v = Math.max(0, Math.round(yScale.invert(py) * 100) / 100);
      setPendingNote({ t, v, text: '' });
      return;
    }

    if (chartModel.kind === 'trend' || chartModel.kind === 'stack') {
      setBrushBox({ x0: px, x1: px });
    }
  }, [chartModel, xScale, yScale, plotW, plotH, margin.left, margin.top, noteMode, draggingLeak]);

  const handlePlotPointerMove = useCallback((e) => {
    if (!chartModel || !xScale || !yScale || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const px = Math.max(0, Math.min(plotW, e.clientX - rect.left - margin.left));
    const py = Math.max(0, Math.min(plotH, e.clientY - rect.top - margin.top));

    if (leakPointerRef.current != null) {
      if (e.pointerId !== leakPointerRef.current.id || !isFlowYAxis || !onChangeLeakThreshold) return;
      const dragY = Math.max(0, Math.min(plotH, e.clientY - rect.top - margin.top + leakPointerRef.current.offset));
      const nextVal = Math.max(0, Math.round(yScale.invert(dragY) * 100) / 100);
      onChangeLeakThreshold(nextVal);
      return;
    }

    if (brushBox) {
      setBrushBox((prev) => (prev ? { ...prev, x1: px } : null));
      return;
    }

    // Hover crosshair readout
    const xVal = xScale.invert(px);
    const items = [];
    if (chartModel.kind === 'trend' || chartModel.kind === 'stack') {
      for (const s of chartModel.series) {
        if (!s.points.length) continue;
        const idx = d3.bisector((d) => d.t).center(s.points, xVal);
        const pt = s.points[Math.max(0, Math.min(s.points.length - 1, idx))];
        if (pt) items.push({ name: s.name, color: s.color, value: pt.v, resolution: s.resolution });
      }
      setHoverInfo({ px, label: formatDateTime(xVal), items });
    } else {
      for (const s of chartModel.series) {
        if (!s.points.length) continue;
        const idx = d3.bisector((d) => d.h).center(s.points, xVal);
        const pt = s.points[Math.max(0, Math.min(s.points.length - 1, idx))];
        if (pt) items.push({ name: s.name, color: s.color, value: pt.v, resolution: s.resolution });
      }
      setHoverInfo({ px, label: `${xVal.toFixed(1)} h`, items });
    }
  }, [chartModel, xScale, yScale, plotW, plotH, margin.left, margin.top, draggingLeak, isFlowYAxis, onChangeLeakThreshold, brushBox]);

  const finishLeakDrag = useCallback((e) => {
    if (leakPointerRef.current == null || e.pointerId !== leakPointerRef.current.id) return false;
    leakPointerRef.current = null;
    if (svgRef.current?.hasPointerCapture?.(e.pointerId)) {
      svgRef.current.releasePointerCapture(e.pointerId);
    }
    setDragYDomain(null);
    setDraggingLeak(false);
    return true;
  }, []);

  const handlePlotPointerUp = useCallback((e) => {
    if (finishLeakDrag(e)) {
      return;
    }
    if (brushBox && xScale && chartModel && (chartModel.kind === 'trend' || chartModel.kind === 'stack')) {
      const dx = Math.abs(brushBox.x1 - brushBox.x0);
      if (dx > 16) {
        const tA = xScale.invert(Math.min(brushBox.x0, brushBox.x1));
        const tB = xScale.invert(Math.max(brushBox.x0, brushBox.x1));
        if (tB > tA + 1000) setZoomRange([tA, tB]);
      }
      setBrushBox(null);
    }
  }, [finishLeakDrag, brushBox, xScale, chartModel]);

  const handleConfirmPendingNote = () => {
    if (!pendingNote || !pendingNote.text.trim() || !onChangeAnnotations) {
      setPendingNote(null);
      return;
    }
    const next = [
      ...(annotations || []),
      {
        id: `note_${Date.now()}`,
        t: pendingNote.t,
        v: pendingNote.v,
        text: pendingNote.text.trim().slice(0, 60),
      },
    ];
    onChangeAnnotations(next);
    setPendingNote(null);
    setNoteMode(false);
  };

  const handleDeleteNote = (id) => {
    if (!onChangeAnnotations) return;
    onChangeAnnotations((annotations || []).filter((n) => n.id !== id));
  };

  // Pre-build SVG paths
  const renderedPaths = useMemo(() => {
    if (!chartModel || !xScale || !yScale) return [];
    if (chartModel.kind === 'stack') {
      const areaGen = d3.area()
        .x((d) => xScale(d.data.t))
        .y0((d) => yScale(d[0]))
        .y1((d) => yScale(d[1]))
        .curve(d3.curveMonotoneX);
      return chartModel.stacked.map((layer, idx) => ({
        key: `stack_${idx}`,
        d: areaGen(layer),
        fill: chartModel.series[idx].color,
        stroke: chartModel.series[idx].color,
        isArea: true,
      }));
    }

    const lineGen = (chartModel.kind === 'trend')
      ? d3.line().x((d) => xScale(d.t)).y((d) => yScale(d.v))
      : d3.line().x((d) => xScale(d.h)).y((d) => yScale(d.v));

    return chartModel.series.map((s, idx) => ({
      key: `line_${idx}`,
      d: lineGen(s.points),
      stroke: s.color,
      isArea: false,
      strokeWidth: s.isSystem ? 2.2 : 1.75,
    }));
  }, [chartModel, xScale, yScale]);

  const yTicks = useMemo(() => (yScale ? yScale.ticks(5) : []), [yScale]);
  const xTicks = useMemo(() => (xScale ? xScale.ticks(6) : []), [xScale]);
  const leakY = (isFlowYAxis && yScale && leakThreshold >= 0)
    ? Math.max(0, Math.min(plotH, yScale(leakThreshold)))
    : null;
  const leakHandleY = leakY == null ? 0 : Math.max(-margin.top + 8, Math.min(plotH + margin.bottom - 38, leakY - 15));
  const leakLabel = intl.get('GV_DEFINE_LEAKAGE') || 'Leakage Baseline';
  const leakHandleLabel = intl.get('COMP_LEAK_HANDLE') || 'Leak';
  const flowDisplayRes = useMemo(() => {
    const flowResList = (rawSeries || []).map((s) => s.resolution).filter((r) => typeof r === 'number');
    return isFlowYAxis && flowResList.length > 0 ? Math.max(...flowResList) : getDefaultUnitResolution(flowUnit);
  }, [rawSeries, isFlowYAxis, flowUnit]);
  const leakValue = `${formatChannelValue(Number(leakThreshold), flowDisplayRes)} ${flowUnit}`;

  return (
    <div className={`table-card atc-card ${expanded ? 'atc-expanded' : ''}`}>
      {/* Header Toolbar */}
      <div className="atc-toolbar no-print">
        <div className="atc-toolbar-left">
          <div className="atc-mode-pills" role="tablist">
            {[
              { id: 'trend', label: intl.get('GV_ANALYZE_MODE_RAW') || 'Trend' },
              { id: 'stack', label: intl.get('GV_ANALYZE_MODE_STACK') || 'Stack Flow' },
              { id: 'sorted', label: intl.get('GV_ANALYZE_MODE_SORTED') || 'Sorted Flow' },
              { id: 'compare', label: intl.get('GV_ANALYZE_MODE_COMPARE') || 'Compare' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={viewMode === m.id}
                className={`atc-pill-btn ${viewMode === m.id ? 'active' : ''}`}
                onClick={() => setViewMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>

          {hasElectricalComps && viewMode === 'trend' && (
            <button
              type="button"
              className={`atc-chip-btn ${showAsFlow ? 'active' : ''}`}
              onClick={() => setShowAsFlow((v) => !v)}
              title={intl.get('GV_SHOW_AS_FLOW_TIP') || 'Convert configured A/kW compressor channels to equivalent flow rate'}
            >
              {intl.get('GV_SHOW_AS_FLOW') || 'A/kW → Flow'}
            </button>
          )}

          <select
            className="atc-select"
            aria-label="Smoothing interval"
            value={smoothMin}
            onChange={(e) => setSmoothMin(Number(e.target.value) || 0)}
          >
            {SMOOTH_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {m === 0
                  ? (intl.get('COMP_SMOOTH_RAW') || 'Raw')
                  : `${m} min avg`}
              </option>
            ))}
          </select>

          {viewMode === 'compare' && (
            <>
              <select
                className="atc-select"
                aria-label="Compare period"
                value={comparePeriod}
                onChange={(e) => setComparePeriod(e.target.value)}
              >
                <option value="daily">{intl.get('COMP_COMPARE_DAILY') || 'Daily (24h)'}</option>
                <option value="weekly">{intl.get('COMP_COMPARE_WEEKLY') || 'Weekly (7d)'}</option>
              </select>
              {rawSeries.length > 1 && (
                <select
                  className="atc-select"
                  aria-label="Compare series"
                  value={compareSeriesIdx}
                  onChange={(e) => setCompareSeriesIdx(Number(e.target.value) || 0)}
                >
                  {rawSeries.map((s, idx) => (
                    <option key={s.id} value={idx}>{s.name}</option>
                  ))}
                </select>
              )}
            </>
          )}
        </div>

        <div className="atc-toolbar-right">
          {zoomRange && (
            <button type="button" className="atc-chip-btn" onClick={() => setZoomRange(null)}>
              {intl.get('COMP_RESET_ZOOM') || 'Reset Zoom'}
            </button>
          )}

          {(viewMode === 'trend' || viewMode === 'stack') && onChangeAnnotations && (
            <button
              type="button"
              className={`atc-chip-btn ${noteMode ? 'active' : ''}`}
              onClick={() => { setNoteMode((v) => !v); setPendingNote(null); }}
              title={intl.get('COMP_ADD_NOTE_HINT') || 'Click on chart to pin a printable event note'}
            >
              + {intl.get('COMP_ADD_NOTE') || 'Note'}
            </button>
          )}

          <button
            type="button"
            className="atc-chip-btn"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? 'Exit Fullscreen (Esc)' : 'Expand Chart'}
          >
            {expanded ? (intl.get('COMP_COLLAPSE_CHART') || 'Collapse') : (intl.get('COMP_EXPAND_CHART') || 'Expand')}
          </button>
        </div>
      </div>

      {/* Inline note input bar when placing a callout */}
      {pendingNote && (
        <div className="atc-note-prompt no-print">
          <span className="mono-num" style={{ fontSize: '11px', color: '#475569' }}>
            {formatDateTime(pendingNote.t)} ({pendingNote.v} {yAxisUnit})
          </span>
          <input
            type="text"
            className="sidebar-input"
            style={{ flex: 1, maxWidth: '300px' }}
            placeholder={intl.get('COMP_NOTE_PLACEHOLDER') || 'e.g. Weekend valve left open...'}
            value={pendingNote.text}
            autoFocus
            onChange={(e) => setPendingNote((p) => ({ ...p, text: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleConfirmPendingNote();
              if (e.key === 'Escape') setPendingNote(null);
            }}
          />
          <button type="button" className="atc-pill-btn active" onClick={handleConfirmPendingNote}>
            {intl.get('SAVE') || 'Save'}
          </button>
          <button type="button" className="atc-chip-btn" onClick={() => setPendingNote(null)}>
            {intl.get('CANCEL') || 'Cancel'}
          </button>
        </div>
      )}

      {/* Main SVG Plot Container */}
      <div className="atc-plot-wrap" ref={containerRef} style={{ position: 'relative' }}>
        {loading && (
          <div className="atc-loading-overlay">
            {intl.get('COMP_LOADING_WAVEFORM') || 'Loading chart data...'}
          </div>
        )}

        {!loading && !chartModel && (
          <div className="atc-empty-msg">
            {intl.get('COMP_NO_WAVEFORM_DATA') || 'No waveform samples available for the selected period.'}
          </div>
        )}

        {chartModel && xScale && yScale && (
          <svg
            ref={svgRef}
            width={chartWidth}
            height={height}
            style={{
              display: 'block',
              userSelect: 'none',
              cursor: draggingLeak ? 'ns-resize' : (noteMode ? 'crosshair' : 'default'),
            }}
            onPointerDown={handlePlotPointerDown}
            onPointerMove={handlePlotPointerMove}
            onPointerUp={handlePlotPointerUp}
            onPointerCancel={finishLeakDrag}
            onLostPointerCapture={finishLeakDrag}
            onPointerLeave={() => {
              setHoverInfo(null);
              if (brushBox) setBrushBox(null);
            }}
          >
            <g transform={`translate(${margin.left}, ${margin.top})`}>
              {/* Plot background */}
              <rect x={0} y={0} width={plotW} height={plotH} fill="#ffffff" stroke="#e2e8f0" strokeWidth={1} />

              {/* Horizontal Grid + Y ticks */}
              {yTicks.map((tick, idx) => {
                const ty = yScale(tick);
                return (
                  <g key={`yt_${idx}`}>
                    <line x1={0} y1={ty} x2={plotW} y2={ty} stroke="#f1f5f9" strokeWidth={1} />
                    <text
                      x={-8}
                      y={ty + 4}
                      textAnchor="end"
                      fontSize="10"
                      fill="#64748b"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {tick >= 1000 ? `${(tick / 1000).toFixed(1)}k` : tick}
                    </text>
                  </g>
                );
              })}

              {/* Y-axis unit label */}
              <text
                x={-margin.left + 12}
                y={-6}
                fontSize="10"
                fontWeight="700"
                fill="#0f172a"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                {yAxisUnit}
              </text>

              {/* Vertical Grid + X ticks */}
              {xTicks.map((tick, idx) => {
                const tx = xScale(tick);
                const label = (chartModel.kind === 'trend' || chartModel.kind === 'stack')
                  ? formatShortTick(tick, chartModel.xDomain[1] - chartModel.xDomain[0])
                  : `${tick.toFixed(chartModel.xDomain[1] < 10 ? 1 : 0)} h`;
                return (
                  <g key={`xt_${idx}`}>
                    <line x1={tx} y1={0} x2={tx} y2={plotH} stroke="#f1f5f9" strokeWidth={1} />
                    <text
                      x={tx}
                      y={plotH + 16}
                      textAnchor="middle"
                      fontSize="10"
                      fill="#64748b"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {label}
                    </text>
                  </g>
                );
              })}

              {/* Clipped Curves */}
              <defs>
                <clipPath id="atc-plot-clip">
                  <rect x={0} y={0} width={plotW} height={plotH} />
                </clipPath>
              </defs>
              <g clipPath="url(#atc-plot-clip)">
                {renderedPaths.map((p) => (
                  <path
                    key={p.key}
                    d={p.d || ''}
                    fill={p.isArea ? p.fill : 'none'}
                    fillOpacity={p.isArea ? 0.35 : 0}
                    stroke={p.stroke}
                    strokeWidth={p.strokeWidth || 1.6}
                  />
                ))}

                {/* Brush selection box */}
                {brushBox && (
                  <rect
                    className="atc-hover-only"
                    x={Math.min(brushBox.x0, brushBox.x1)}
                    y={0}
                    width={Math.abs(brushBox.x1 - brushBox.x0)}
                    height={plotH}
                    fill="rgba(0, 172, 134, 0.14)"
                    stroke="#00ac86"
                    strokeDasharray="4,3"
                  />
                )}

                {/* Printable Event Annotations */}
                {(chartModel.kind === 'trend' || chartModel.kind === 'stack') && (annotations || []).map((note) => {
                  const nx = xScale(note.t);
                  const ny = Math.max(16, Math.min(plotH - 8, yScale(note.v)));
                  if (nx < 0 || nx > plotW) return null;
                  const boxW = Math.min(180, Math.max(60, note.text.length * 6.5 + 22));
                  const bx = nx + boxW > plotW ? nx - boxW - 4 : nx + 4;
                  return (
                    <g key={note.id}>
                      <line x1={nx} y1={0} x2={nx} y2={plotH} stroke="#f59e0b" strokeWidth={1} strokeDasharray="3,3" />
                      <circle cx={nx} cy={ny} r={4} fill="#f59e0b" stroke="#ffffff" strokeWidth={1.5} />
                      <rect x={bx} y={Math.max(4, ny - 22)} width={boxW} height={20} rx={4} fill="#fffbeb" stroke="#f59e0b" strokeWidth={1} />
                      <text x={bx + 6} y={Math.max(4, ny - 22) + 13} fontSize="10" fontWeight="600" fill="#92400e">
                        {note.text}
                      </text>
                      {onChangeAnnotations && (
                        <text
                          className="atc-hover-only"
                          x={bx + boxW - 10}
                          y={Math.max(4, ny - 22) + 13}
                          fontSize="11"
                          fontWeight="700"
                          fill="#b45309"
                          style={{ cursor: 'pointer' }}
                          onClick={(ev) => { ev.stopPropagation(); handleDeleteNote(note.id); }}
                        >
                          ×
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>

              {/* Leakage baseline and its separate drag handle */}
              {leakY != null && (
                <g>
                  <line
                    className="atc-leak-line"
                    x1={0}
                    y1={leakY}
                    x2={plotW}
                    y2={leakY}
                    stroke="#ef4444"
                    strokeWidth={leakThreshold > 0 ? 2 : 1.2}
                    strokeDasharray="6,4"
                    pointerEvents="none"
                  />
                  <g
                    className="atc-leak-handle"
                    role={onChangeLeakThreshold ? 'slider' : undefined}
                    tabIndex={onChangeLeakThreshold ? 0 : undefined}
                    aria-label={leakLabel}
                    aria-valuemin={0}
                    aria-valuemax={yScale.domain()[1]}
                    aria-valuenow={leakThreshold}
                    aria-valuetext={leakValue}
                    aria-orientation="vertical"
                    style={{ cursor: onChangeLeakThreshold ? 'ns-resize' : 'default', touchAction: 'none' }}
                    onPointerDown={(e) => {
                      if (!onChangeLeakThreshold || e.button !== 0 || leakPointerRef.current != null) return;
                      e.preventDefault();
                      e.stopPropagation();
                      const rect = svgRef.current.getBoundingClientRect();
                      leakPointerRef.current = {
                        id: e.pointerId,
                        offset: leakY - (e.clientY - rect.top - margin.top),
                      };
                      setDragYDomain(yScale.domain());
                      setDraggingLeak(true);
                      setHoverInfo(null);
                      svgRef.current?.setPointerCapture?.(e.pointerId);
                    }}
                    onKeyDown={(e) => {
                      if (!onChangeLeakThreshold) return;
                      const max = yScale.domain()[1];
                      const step = Math.max(0.01, max / 100);
                      let value;
                      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') value = leakThreshold + step;
                      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') value = leakThreshold - step;
                      else if (e.key === 'Home') value = 0;
                      else if (e.key === 'End') value = max;
                      else return;
                      e.preventDefault();
                      onChangeLeakThreshold(Math.round(Math.max(0, Math.min(max, value)) * 100) / 100);
                    }}
                  >
                    <title>{intl.get('COMP_DRAG_LEAK_HINT') || 'Drag the leak handle up or down'}</title>
                    <rect
                      className="atc-leak-handle-hit"
                      x={plotW + 6}
                      y={leakHandleY - 7}
                      width={leakHandleWidth}
                      height={44}
                      fill="transparent"
                    />
                    <rect
                      className="atc-leak-handle-body"
                      x={plotW + 6}
                      y={leakHandleY}
                      width={leakHandleWidth}
                      height={30}
                      rx={4}
                      fill={leakThreshold > 0 ? '#ef4444' : '#64748b'}
                    />
                    <text
                      x={plotW + 6 + leakHandleWidth / 2}
                      y={leakHandleY + 11}
                      textAnchor="middle"
                      fontSize="9"
                      fontWeight="700"
                      fill="#ffffff"
                      pointerEvents="none"
                      textLength={leakHandleLabel.length * 6 > leakHandleWidth - 12 ? leakHandleWidth - 12 : undefined}
                      lengthAdjust="spacingAndGlyphs"
                    >
                      {leakHandleLabel}
                    </text>
                    <text
                      x={plotW + 6 + leakHandleWidth / 2}
                      y={leakHandleY + 24}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="700"
                      fill="#ffffff"
                      pointerEvents="none"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      textLength={leakValue.length * 7 > leakHandleWidth - 12 ? leakHandleWidth - 12 : undefined}
                      lengthAdjust="spacingAndGlyphs"
                    >
                      {leakValue}
                    </text>
                  </g>
                </g>
              )}

              {/* Hover Crosshair */}
              {hoverInfo && !draggingLeak && !brushBox && (
                <line
                  className="atc-hover-only"
                  x1={hoverInfo.px}
                  y1={0}
                  x2={hoverInfo.px}
                  y2={plotH}
                  stroke="#94a3b8"
                  strokeWidth={1}
                  strokeDasharray="3,3"
                />
              )}
            </g>
          </svg>
        )}

        {/* Floating Tooltip */}
        {hoverInfo && hoverInfo.items.length > 0 && !draggingLeak && !brushBox && (
          <div
            className="atc-tooltip no-print"
            style={{
              left: hoverInfo.px + margin.left + 14 > chartWidth - 200
                ? Math.max(8, hoverInfo.px + margin.left - 210)
                : hoverInfo.px + margin.left + 14,
              top: 14,
            }}
          >
            <div className="atc-tooltip-time mono-num">{hoverInfo.label}</div>
            {hoverInfo.items.slice(0, 6).map((it, idx) => (
              <div key={idx} className="atc-tooltip-row">
                <span className="atc-legend-dot" style={{ backgroundColor: it.color }} />
                <span className="atc-tooltip-name">{it.name}</span>
                <span className="mono-num" style={{ fontWeight: 700 }}>
                  {formatChannelValue(it.value, it.resolution ?? 2)} {yAxisUnit}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Legend Strip */}
      {chartModel && chartModel.series.length > 0 && (
        <div className="atc-legend">
          {chartModel.series.map((s, idx) => (
            <span key={idx} className="atc-legend-item">
              {s.colorKey && onChangeSeriesColors ? (
                <button
                  type="button"
                  className="atc-color-picker"
                  title={intl.get('COMP_CURVE_COLOR') || 'Curve color'}
                  aria-label={`${intl.get('COMP_CURVE_COLOR') || 'Curve color'}: ${s.name} (${s.colorChannelId})`}
                  data-color={s.color}
                  onClick={() => {
                    setColorDialogTarget({ colorKey: s.colorKey, name: s.name, color: s.color || '#00ac86' });
                  }}
                >
                  <span className="atc-legend-dot" style={{ backgroundColor: s.color }} />
                </button>
              ) : (
                <span className="atc-legend-dot" style={{ backgroundColor: s.color }} />
              )}
              <span>{s.name}</span>
            </span>
          ))}
          {viewMode !== 'compare' && onChangeSeriesColors && Object.keys(seriesColors).length > 0 && (
            <button type="button" className="atc-chip-btn" onClick={() => onChangeSeriesColors({})}>
              {intl.get('COMP_RESET_CURVE_COLORS') || 'Reset colors'}
            </button>
          )}
          {isFlowYAxis && (
            <span className="atc-legend-item" style={{ marginLeft: 'auto', color: '#64748b', fontSize: '11px' }}>
              {intl.get('COMP_DRAG_LEAK_HINT') || 'Drag the leak handle up or down'}
            </span>
          )}
        </div>
      )}

      <ExcalidrawColorDialog
        open={Boolean(colorDialogTarget)}
        color={colorDialogTarget?.color || '#00ac86'}
        label={colorDialogTarget?.name || ''}
        onClose={() => setColorDialogTarget(null)}
        onApply={(nextColor) => {
          if (colorDialogTarget?.colorKey && onChangeSeriesColors) {
            onChangeSeriesColors({ ...seriesColors, [colorDialogTarget.colorKey]: nextColor });
          }
        }}
      />
    </div>
  );
});

export default AnalyzeTrendChart;
