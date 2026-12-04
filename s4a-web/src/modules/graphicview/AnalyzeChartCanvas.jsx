/**
 * AnalyzeChartCanvas.jsx
 *
 * Isolated D3 visualization canvas for GraphicView Analyze Mode views:
 *   - 'raw-flow' : Selected flow channels + A/kW compressor channels converted to flow rate
 *   - 'stack'    : Stacked area flow chart (`d3.stack()`) showing per-compressor/branch contributions
 *   - 'sorted'   : Sorted Volume Flow / Load Duration Curve (0% -> 100% cumulative time)
 *   - 'compare'  : Daily (24h) or Weekly (7d) overlaid comparison curves
 *
 * Uses downsampled lazy slice reads (`TestAPI.getMeasurementData` with stride fallback)
 * to stay O(1) memory on large CSD/CSV/STDB files.
 */

import React, { useEffect, useRef, useState } from 'react';
import * as d3 from 'd3';
import intl from 'react-intl-universal';
import TestAPI from '../../api/TestAPI';
import { convertElectricalValueToFlow } from '../../analysis/AnalysisStore.js';
import { convertFlowRate, isFlowRateUnit } from '../../analysis/MeasurementUnit.js';
import { classifyChannel } from '../../analysis/LeakEngine.js';

const TZ_SHIFT_MS = 3600000 * 8;
const SERIES_COLORS = ['#00ac86', '#3b82f6', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16', '#f97316'];
const MAX_POINTS_PER_SERIES = 900;
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

function downsampleEvenly(pts, maxPts = MAX_POINTS_PER_SERIES) {
  if (!pts || pts.length <= maxPts) return pts || [];
  const step = pts.length / maxPts;
  const out = [];
  for (let i = 0; i < maxPts; i++) {
    out.push(pts[Math.floor(i * step)]);
  }
  return out;
}

async function fetchDownsampledChannel(channelId, startMs, stopMs) {
  let pts = [];

  if (typeof TestAPI.getMeasurementData === 'function' && stopMs > startMs) {
    const rawRes = await new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          resolve(val || []);
        }
      };
      TestAPI.getMeasurementData(
        channelId,
        startMs + TZ_SHIFT_MS,
        stopMs + TZ_SHIFT_MS,
        1000,
        2,
        done
      );
      setTimeout(() => done([]), 4000);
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
        const segStart = (starts[s] ?? (startMs + TZ_SHIFT_MS)) - TZ_SHIFT_MS;
        const segStep = intervals[s] || 1000;
        for (let i = 0; i < vals.length; i++) {
          const v = vals[i];
          if (v == null || !Number.isFinite(v) || v <= -9990) continue;
          const t = times && times[i] != null ? (times[i] - TZ_SHIFT_MS) : (segStart + i * segStep);
          pts.push({ t, v });
        }
      }
    }
  }

  if (pts.length === 0 && typeof TestAPI.getTablePage === 'function') {
    const totalSamples = TestAPI.getNumOfSamples ? TestAPI.getNumOfSamples() : 0;
    const pageSize = 2500;
    const totalPages = totalSamples > 0 ? Math.ceil(totalSamples / pageSize) : 1;
    const pageStride = Math.max(1, Math.ceil(totalPages / 16));

    for (let page = 0; page < totalPages; page += pageStride) {
      const res = await new Promise((resolve) => {
        TestAPI.getTablePage(page, pageSize, [channelId], (val) => resolve(val || { rows: [] }));
      });
      const rows = res.rows || [];
      const rowStride = Math.max(1, Math.floor(rows.length / 80));
      for (let i = 0; i < rows.length; i += rowStride) {
        const r = rows[i];
        if (!r || !r.values) continue;
        const v = r.values[channelId];
        if (v == null || !Number.isFinite(v)) continue;
        pts.push({ t: r.timestampMs, v });
      }
    }
  }

  return downsampleEvenly(pts, MAX_POINTS_PER_SERIES);
}

/**
 * Resample multiple series onto a common uniform timestamp grid for stacked area & total sorted flow.
 */
function alignSeriesToGrid(seriesList, gridSize = 400) {
  if (!seriesList.length) return [];
  let minT = Infinity;
  let maxT = -Infinity;
  for (const s of seriesList) {
    if (!s.points.length) continue;
    if (s.points[0].t < minT) minT = s.points[0].t;
    const lastT = s.points[s.points.length - 1].t;
    if (lastT > maxT) maxT = lastT;
  }
  if (!Number.isFinite(minT) || !Number.isFinite(maxT) || maxT <= minT) return [];

  const step = (maxT - minT) / Math.max(1, gridSize - 1);
  const cursors = seriesList.map(() => 0);
  const rows = [];

  for (let i = 0; i < gridSize; i++) {
    const t = minT + i * step;
    const row = { t };
    for (let sIdx = 0; sIdx < seriesList.length; sIdx++) {
      const pts = seriesList[sIdx].points;
      if (!pts.length) {
        row[seriesList[sIdx].key] = 0;
        continue;
      }
      let c = cursors[sIdx];
      while (c < pts.length - 1 && pts[c + 1].t <= t) c++;
      cursors[sIdx] = c;
      row[seriesList[sIdx].key] = Math.max(0, pts[c].v || 0);
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Split a single time-series into Daily (0-24h) or Weekly (Mon 00:00 -> Sun 24:00) slices.
 */
function buildCompareSlices(points, compareMode = 'daily') {
  if (!points || !points.length) return [];
  const buckets = new Map();

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const d = new Date(p.t);
    if (isNaN(d.getTime())) continue;

    let key;
    let xHours;
    if (compareMode === 'weekly') {
      // ISO week Monday 00:00
      const dayOfWeek = (d.getDay() + 6) % 7; // Mon=0 .. Sun=6
      const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dayOfWeek);
      const pad = (n) => String(n).padStart(2, '0');
      key = `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())} (Wk)`;
      xHours = dayOfWeek * 24 + d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
    } else {
      const pad = (n) => String(n).padStart(2, '0');
      key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      xHours = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
    }

    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ x: xHours, v: p.v });
  }

  return Array.from(buckets.entries()).map(([label, pts], idx) => ({
    key: label,
    label,
    color: SERIES_COLORS[idx % SERIES_COLORS.length],
    points: pts.sort((a, b) => a.x - b.x),
  }));
}

export default function AnalyzeChartCanvas({
  mode = 'stack', // 'raw-flow' | 'stack' | 'sorted' | 'compare'
  analysisState,
  channels = [],
  showAsFlow = false,
  showLeakageLine = false,
  leakThreshold = 0,
  onChangeLeakThreshold,
  compareMode = 'daily',
  compareChannelId = null,
  startTimeMs = null,
  stopTimeMs = null,
}) {
  const svgRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [seriesList, setSeriesList] = useState([]);
  const [hiddenKeys, setHiddenKeys] = useState({});
  const [compareUnit, setCompareUnit] = useState('');

  const flowUnit = analysisState?.airDeliveryUnit || 'm\u00B3/h';

  // Load required channel data downsampled on demand
  useEffect(() => {
    let cancelled = false;
    const compressors = analysisState?.compressors || [];

    const load = async () => {
      setLoading(true);
      setProgress(0.1);
      setHiddenKeys({});

      try {
        const range = TestAPI.getFileTimeRange ? TestAPI.getFileTimeRange() : null;
        const startMs = Number.isFinite(startTimeMs) ? startTimeMs : (range ? range.start : 0);
        const stopMs = Number.isFinite(stopTimeMs) ? stopTimeMs : (range ? range.stop : Date.now());

        if (mode === 'compare') {
          const ch = channels.find((c) => String(c.channel_id) === String(compareChannelId)) || channels[0];
          if (!ch) {
            if (!cancelled) setSeriesList([]);
            return;
          }
          setCompareUnit(ch.unit_in_ascii || '');
          const pts = await fetchDownsampledChannel(ch.channel_id, startMs, stopMs);
          if (!cancelled) {
            setSeriesList(buildCompareSlices(pts, compareMode));
            setProgress(1);
          }
          return;
        }

        // Flow-based modes: 'raw-flow' | 'stack' | 'sorted'
        const targets = [];
        const addedChannelIds = new Set();

        // 1. If showAsFlow is enabled (or if no pure flow channels exist), include configured electrical compressors
        const flowChs = channels.filter((c) => classifyChannel(c.unit_in_ascii) === 'flow');
        const useConvertedComps = showAsFlow || (flowChs.length === 0 && compressors.length > 0);

        if (useConvertedComps) {
          for (const comp of compressors) {
            if (!comp.Selected) continue;
            const inputId = comp.getInputChannelId ? comp.getInputChannelId() : comp.Unit;
            if (inputId == null || addedChannelIds.has(`comp_${inputId}`)) continue;
            addedChannelIds.add(`comp_${inputId}`);
            targets.push({
              key: `comp_${inputId}`,
              label: `${comp.Description || `Comp ${inputId}`} (${comp.hasPowerChannel ? 'kW' : 'A'}→${flowUnit})`,
              channelId: inputId,
              convertComp: comp,
              srcUnit: null,
            });
          }
        }

        // 2. Include flow channels (in raw-flow or when not purely converted compressors)
        if (!useConvertedComps || mode === 'raw-flow') {
          const activeFlowIds = analysisState?.selectedFlowChannelIds;
          for (const ch of flowChs) {
            if (Array.isArray(activeFlowIds) && activeFlowIds.length > 0 && analysisState?.analyzeMode === 'flow') {
              if (!activeFlowIds.includes(ch.channel_id)) continue;
            }
            if (addedChannelIds.has(`flow_${ch.channel_id}`)) continue;
            addedChannelIds.add(`flow_${ch.channel_id}`);
            targets.push({
              key: `flow_${ch.channel_id}`,
              label: ch.full_channel_name || ch.logic_channel_description || `Channel ${ch.channel_id}`,
              channelId: ch.channel_id,
              convertComp: null,
              srcUnit: ch.unit_in_ascii || flowUnit,
            });
          }
        }

        const loaded = [];
        for (let i = 0; i < targets.length; i++) {
          if (cancelled) return;
          const t = targets[i];
          const rawPts = await fetchDownsampledChannel(t.channelId, startMs, stopMs);
          const flowPts = rawPts.map((p) => {
            if (t.convertComp) {
              return { t: p.t, v: convertElectricalValueToFlow(p.v, t.convertComp, flowUnit) };
            }
            const conv = isFlowRateUnit(t.srcUnit) ? convertFlowRate(Math.max(0, p.v), t.srcUnit, flowUnit) : Math.max(0, p.v);
            return { t: p.t, v: conv };
          });
          loaded.push({
            key: t.key,
            label: t.label,
            color: SERIES_COLORS[i % SERIES_COLORS.length],
            points: flowPts,
          });
          setProgress(0.15 + 0.85 * ((i + 1) / Math.max(1, targets.length)));
        }

        if (!cancelled) {
          setSeriesList(loaded);
          setProgress(1);
        }
      } catch (err) {
        console.error('[AnalyzeChartCanvas] Load error:', err);
        if (!cancelled) setSeriesList([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => { cancelled = true; };
  }, [mode, channels, showAsFlow, compareMode, compareChannelId, flowUnit, analysisState, startTimeMs, stopTimeMs]);

  const toggleSeriesVisibility = (key) => {
    setHiddenKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // D3 Render
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl || loading) return;

    const width = 920;
    const height = 420;
    const margin = { top: 24, right: 32, bottom: 42, left: 64 };
    const plotW = width - margin.left - margin.right;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();
    svg.attr('viewBox', `0 0 ${width} ${height}`);

    const visibleSeries = seriesList.filter((s) => !hiddenKeys[s.key] && s.points.length > 0);
    if (!visibleSeries.length) return;

    const drawGrid = (yScale) => {
      svg.append('g')
        .attr('transform', `translate(${margin.left}, 0)`)
        .call(d3.axisLeft(yScale).ticks(6).tickSize(-plotW).tickFormat(''))
        .call((g) => g.select('.domain').remove())
        .call((g) => g.selectAll('line').attr('stroke', '#e2e8f0').attr('stroke-dasharray', '2,2'));
    };

    const drawDraggableLeakageLine = (yScale) => {
      if (!showLeakageLine || mode === 'compare') return;
      const clampedY = Math.max(margin.top, Math.min(height - margin.bottom, yScale(Math.max(0, leakThreshold))));

      if (clampedY < height - margin.bottom) {
        svg.append('rect')
          .attr('x', margin.left)
          .attr('y', clampedY)
          .attr('width', plotW)
          .attr('height', Math.max(0, height - margin.bottom - clampedY))
          .attr('fill', '#ef4444')
          .attr('opacity', 0.08)
          .style('pointer-events', 'none');
      }

      const grp = svg.append('g').style('cursor', 'ns-resize');
      const hitLine = grp.append('line')
        .attr('x1', margin.left).attr('x2', width - margin.right)
        .attr('y1', clampedY).attr('y2', clampedY)
        .attr('stroke', 'transparent').attr('stroke-width', 16);
      const visLine = grp.append('line')
        .attr('x1', margin.left).attr('x2', width - margin.right)
        .attr('y1', clampedY).attr('y2', clampedY)
        .attr('stroke', '#ef4444').attr('stroke-width', 2.2).attr('stroke-dasharray', '6,4');

      const labelText = `Leak: ${Number(leakThreshold || 0).toFixed(2)} ${flowUnit}`;
      const pillW = Math.max(118, labelText.length * 7.2 + 16);
      const pillRect = grp.append('rect')
        .attr('x', width - margin.right - pillW - 6)
        .attr('y', Math.max(margin.top, clampedY - 11))
        .attr('width', pillW).attr('height', 22).attr('rx', 5)
        .attr('fill', '#ef4444');
      const pillTxt = grp.append('text')
        .attr('x', width - margin.right - pillW + 2)
        .attr('y', Math.max(margin.top, clampedY - 11) + 15)
        .attr('fill', '#ffffff').attr('font-size', 11).attr('font-weight', 700)
        .style('font-family', 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace')
        .text(labelText);

      let draggedVal = Number(leakThreshold) || 0;
      grp.call(
        d3.drag()
          .on('drag', (event) => {
            const py = Math.max(margin.top, Math.min(height - margin.bottom, event.y));
            draggedVal = round2(Math.max(0, yScale.invert(py)));
            hitLine.attr('y1', py).attr('y2', py);
            visLine.attr('y1', py).attr('y2', py);
            const nextPillY = Math.max(margin.top, Math.min(height - margin.bottom - 22, py - 11));
            pillRect.attr('y', nextPillY);
            pillTxt.attr('y', nextPillY + 15).text(`Leak: ${draggedVal.toFixed(2)} ${flowUnit}`);
          })
          .on('end', () => {
            if (onChangeLeakThreshold) onChangeLeakThreshold(draggedVal);
          })
      );
    };

    if (mode === 'raw-flow') {
      const allPts = visibleSeries.flatMap((s) => s.points);
      const xExtent = d3.extent(allPts, (d) => d.t);
      const yMax = Math.max(1, d3.max(allPts, (d) => d.v) || 1, showLeakageLine ? leakThreshold : 0) * 1.12;

      const x = d3.scaleTime().domain(xExtent).range([margin.left, width - margin.right]);
      const y = d3.scaleLinear().domain([0, yMax]).range([height - margin.bottom, margin.top]);
      drawGrid(y);

      const lineGen = d3.line().x((d) => x(d.t)).y((d) => y(d.v));
      visibleSeries.forEach((s) => {
        svg.append('path')
          .datum(s.points)
          .attr('fill', 'none')
          .attr('stroke', s.color)
          .attr('stroke-width', 1.8)
          .attr('d', lineGen);
      });

      svg.append('g').attr('transform', `translate(0, ${height - margin.bottom})`).call(d3.axisBottom(x).ticks(7));
      svg.append('g').attr('transform', `translate(${margin.left}, 0)`).call(d3.axisLeft(y).ticks(6));
      svg.append('text').attr('x', margin.left).attr('y', 14).attr('font-size', 11).attr('font-weight', 700).attr('fill', '#475569').text(flowUnit);
      drawDraggableLeakageLine(y);
      return;
    }

    if (mode === 'stack') {
      const gridRows = alignSeriesToGrid(visibleSeries, 360);
      if (!gridRows.length) return;
      const keys = visibleSeries.map((s) => s.key);
      const colorByKey = Object.fromEntries(visibleSeries.map((s) => [s.key, s.color]));
      const stacked = d3.stack().keys(keys)(gridRows);

      const x = d3.scaleTime().domain(d3.extent(gridRows, (d) => d.t)).range([margin.left, width - margin.right]);
      const maxStack = d3.max(stacked[stacked.length - 1], (d) => d[1]) || 1;
      const yMax = Math.max(1, maxStack, showLeakageLine ? leakThreshold : 0) * 1.12;
      const y = d3.scaleLinear().domain([0, yMax]).range([height - margin.bottom, margin.top]);
      drawGrid(y);

      const area = d3.area()
        .x((d) => x(d.data.t))
        .y0((d) => y(d[0]))
        .y1((d) => y(d[1]));

      svg.selectAll('.stack-layer')
        .data(stacked)
        .enter()
        .append('path')
        .attr('class', 'stack-layer')
        .attr('fill', (d) => colorByKey[d.key])
        .attr('opacity', 0.72)
        .attr('stroke', '#ffffff')
        .attr('stroke-width', 0.6)
        .attr('d', area);

      svg.append('g').attr('transform', `translate(0, ${height - margin.bottom})`).call(d3.axisBottom(x).ticks(7));
      svg.append('g').attr('transform', `translate(${margin.left}, 0)`).call(d3.axisLeft(y).ticks(6));
      svg.append('text').attr('x', margin.left).attr('y', 14).attr('font-size', 11).attr('font-weight', 700).attr('fill', '#475569').text(flowUnit);
      drawDraggableLeakageLine(y);
      return;
    }

    if (mode === 'sorted') {
      const gridRows = alignSeriesToGrid(visibleSeries, 400);
      if (!gridRows.length) return;
      const keys = visibleSeries.map((s) => s.key);
      const totals = gridRows.map((row) => keys.reduce((acc, k) => acc + (row[k] || 0), 0));
      totals.sort((a, b) => b - a); // Descending load duration curve

      const sortedPts = totals.map((v, idx) => ({
        pct: totals.length > 1 ? (idx / (totals.length - 1)) * 100 : 0,
        v,
      }));

      const x = d3.scaleLinear().domain([0, 100]).range([margin.left, width - margin.right]);
      const yMax = Math.max(1, sortedPts[0]?.v || 1, showLeakageLine ? leakThreshold : 0) * 1.12;
      const y = d3.scaleLinear().domain([0, yMax]).range([height - margin.bottom, margin.top]);
      drawGrid(y);

      const areaGen = d3.area()
        .x((d) => x(d.pct))
        .y0(y(0))
        .y1((d) => y(d.v));

      const lineGen = d3.line()
        .x((d) => x(d.pct))
        .y((d) => y(d.v));

      svg.append('path').datum(sortedPts).attr('fill', '#00ac86').attr('opacity', 0.16).attr('d', areaGen);
      svg.append('path').datum(sortedPts).attr('fill', 'none').attr('stroke', '#00ac86').attr('stroke-width', 2.4).attr('d', lineGen);

      svg.append('g')
        .attr('transform', `translate(0, ${height - margin.bottom})`)
        .call(d3.axisBottom(x).ticks(10).tickFormat((d) => `${d}%`));
      svg.append('g').attr('transform', `translate(${margin.left}, 0)`).call(d3.axisLeft(y).ticks(6));
      svg.append('text').attr('x', margin.left).attr('y', 14).attr('font-size', 11).attr('font-weight', 700).attr('fill', '#475569').text(flowUnit);
      svg.append('text')
        .attr('x', width - margin.right)
        .attr('y', height - 8)
        .attr('text-anchor', 'end')
        .attr('font-size', 11)
        .attr('fill', '#64748b')
        .text(intl.get('GV_SORTED_X_AXIS_LABEL') || 'Cumulative Duration (%)');
      drawDraggableLeakageLine(y);
      return;
    }

    if (mode === 'compare') {
      const maxX = compareMode === 'weekly' ? 168 : 24;
      const allVals = visibleSeries.flatMap((s) => s.points.map((p) => p.v));
      const yMin = Math.min(0, d3.min(allVals) || 0);
      const yMax = Math.max(1, d3.max(allVals) || 1) * 1.12;

      const x = d3.scaleLinear().domain([0, maxX]).range([margin.left, width - margin.right]);
      const y = d3.scaleLinear().domain([yMin, yMax]).range([height - margin.bottom, margin.top]);
      drawGrid(y);

      const lineGen = d3.line().x((d) => x(d.x)).y((d) => y(d.v));
      visibleSeries.forEach((s) => {
        svg.append('path')
          .datum(s.points)
          .attr('fill', 'none')
          .attr('stroke', s.color)
          .attr('stroke-width', 1.8)
          .attr('opacity', 0.88)
          .attr('d', lineGen);
      });

      const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      const xAxis = compareMode === 'weekly'
        ? d3.axisBottom(x).tickValues([0, 24, 48, 72, 96, 120, 144, 168]).tickFormat((h) => (h < 168 ? dayNames[Math.floor(h / 24)] : ''))
        : d3.axisBottom(x).tickValues([0, 3, 6, 9, 12, 15, 18, 21, 24]).tickFormat((h) => `${String(h).padStart(2, '0')}:00`);

      svg.append('g').attr('transform', `translate(0, ${height - margin.bottom})`).call(xAxis);
      svg.append('g').attr('transform', `translate(${margin.left}, 0)`).call(d3.axisLeft(y).ticks(6));
      if (compareUnit) {
        svg.append('text').attr('x', margin.left).attr('y', 14).attr('font-size', 11).attr('font-weight', 700).attr('fill', '#475569').text(compareUnit);
      }
    }
  }, [seriesList, hiddenKeys, loading, mode, showLeakageLine, leakThreshold, flowUnit, compareMode, compareUnit, onChangeLeakThreshold]);

  const titleMap = {
    'raw-flow': intl.get('GV_CANVAS_TITLE_RAW_FLOW') || 'Equivalent Flow View (A/kW → Flow)',
    stack: intl.get('GV_CANVAS_TITLE_STACK') || 'Stacked Flow Distribution',
    sorted: intl.get('GV_CANVAS_TITLE_SORTED') || 'Sorted Volume Flow (Load Duration Curve)',
    compare: compareMode === 'weekly'
      ? (intl.get('GV_CANVAS_TITLE_COMPARE_WEEKLY') || 'Weekly Overlay Comparison')
      : (intl.get('GV_CANVAS_TITLE_COMPARE_DAILY') || 'Daily Overlay Comparison (24h)'),
  };

  return (
    <div className="gv-analyze-canvas-root">
      <div className="gv-analyze-canvas-header">
        <h4 className="gv-analyze-canvas-title">{titleMap[mode] || titleMap.stack}</h4>
        <span className="gv-analyze-canvas-meta">
          {mode === 'compare' ? compareUnit : flowUnit}
        </span>
      </div>

      <div className="gv-analyze-canvas-body">
        {loading ? (
          <div className="gv-analyze-loading-box">
            <span>{intl.get('GV_LOADING_ANALYZE_CHART') || 'Preparing analysis chart...'}</span>
            <div className="gv-analyze-progress-track">
              <div className="gv-analyze-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          </div>
        ) : seriesList.length === 0 ? (
          <div className="gv-analyze-loading-box">
            <span>{intl.get('GV_NO_ANALYZE_SERIES') || 'No compatible channels available for this analysis view.'}</span>
          </div>
        ) : (
          <svg ref={svgRef} width="100%" height="100%" style={{ maxHeight: '100%' }} />
        )}
      </div>

      {!loading && seriesList.length > 0 && (
        <div className="gv-analyze-canvas-legend">
          {seriesList.map((s) => (
            <button
              key={s.key}
              type="button"
              className={`gv-canvas-legend-pill ${hiddenKeys[s.key] ? 'hidden-series' : ''}`}
              onClick={() => toggleSeriesVisibility(s.key)}
            >
              <span className="gv-canvas-legend-swatch" style={{ backgroundColor: s.color }} />
              <span>{s.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
