/**
 * ThresholdPickerDialog.jsx
 *
 * Interactive D3 waveform threshold picker for Fixed-Speed (Load/Unload) compressors.
 * Mirrors CAA ThresholdSettingDialog.java with draggable Full Load & Stop/No-Load lines,
 * automatic 55% Unload reference line, brush zoom, auto-suggest, and live state preview.
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as d3 from 'd3';
import intl from 'react-intl-universal';
import TestAPI from '../../api/TestAPI';
import { UNLOAD_THRESHOLD_RATIO, STOP_THRESHOLD_RATIO } from '../../analysis/CompressorEngine.js';

import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';

const TZ_SHIFT_MS = 3600000 * 8;
const MAX_PREVIEW_BUCKETS = 900; // Up to 1800 min/max points — smooth & lightweight

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

/**
 * Downsample an array of `{ t, v }` points into min/max buckets so spikes and
 * drops are preserved without keeping large arrays in memory.
 */
function downsampleMinMax(points, maxBuckets = MAX_PREVIEW_BUCKETS) {
  if (!points || points.length <= maxBuckets * 2) return points || [];
  const bucketSize = Math.ceil(points.length / maxBuckets);
  const out = [];
  for (let i = 0; i < points.length; i += bucketSize) {
    const end = Math.min(points.length, i + bucketSize);
    let minPt = points[i];
    let maxPt = points[i];
    for (let j = i + 1; j < end; j++) {
      const p = points[j];
      if (p.v < minPt.v) minPt = p;
      if (p.v > maxPt.v) maxPt = p;
    }
    if (minPt.t <= maxPt.t) {
      out.push(minPt);
      if (maxPt !== minPt) out.push(maxPt);
    } else {
      out.push(maxPt);
      out.push(minPt);
    }
  }
  return out;
}

export default function ThresholdPickerDialog({
  open,
  onClose,
  onApply,
  channelId,
  compressorName,
  unitLabel = 'A',
  initialFullLoad = 10,
  initialNoLoad = 1,
  startTimeMs = null,
  stopTimeMs = null,
}) {
  const [fullLoad, setFullLoad] = useState(round2(initialFullLoad));
  const [noLoad, setNoLoad] = useState(round2(initialNoLoad));
  const [points, setPoints] = useState([]);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [zoomDomain, setZoomDomain] = useState(null); // [t0, t1] or null

  const svgRef = useRef(null);
  const fullLoadRef = useRef(fullLoad);
  const noLoadRef = useRef(noLoad);
  fullLoadRef.current = fullLoad;
  noLoadRef.current = noLoad;

  const unloadRefVal = round2(fullLoad * UNLOAD_THRESHOLD_RATIO);

  // Sync initial thresholds whenever dialog opens
  useEffect(() => {
    if (!open) return;
    const initFull = Math.max(0.01, round2(initialFullLoad));
    const initStop = Math.max(0, Math.min(round2(initialNoLoad), round2(initFull * 0.98)));
    setFullLoad(initFull);
    setNoLoad(initStop);
    setZoomDomain(null);
  }, [open, initialFullLoad, initialNoLoad, channelId]);

  // Load downsampled waveform progressively without holding full file in memory
  useEffect(() => {
    if (!open || channelId == null) return undefined;
    let cancelled = false;

    const loadWaveform = async () => {
      setLoading(true);
      setProgress(0.1);

      try {
        const fileRange = TestAPI.getFileTimeRange ? TestAPI.getFileTimeRange() : null;
        const rangeStart = startTimeMs != null ? startTimeMs : (fileRange ? fileRange.start : 0);
        const rangeStop = stopTimeMs != null ? stopTimeMs : (fileRange ? fileRange.stop : Date.now());

        let extracted = [];

        // Fast path: lazy slice / downsampled measurement data API
        if (typeof TestAPI.getMeasurementData === 'function' && rangeStop > rangeStart) {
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
              rangeStart + TZ_SHIFT_MS,
              rangeStop + TZ_SHIFT_MS,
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
              const segStart = (starts[s] ?? (rangeStart + TZ_SHIFT_MS)) - TZ_SHIFT_MS;
              const segStep = intervals[s] || 1000;
              for (let i = 0; i < vals.length; i++) {
                const v = vals[i];
                if (v == null || !Number.isFinite(v) || v <= -9990) continue;
                const t = times && times[i] != null ? (times[i] - TZ_SHIFT_MS) : (segStart + i * segStep);
                if (startTimeMs != null && t < startTimeMs) continue;
                if (stopTimeMs != null && t > stopTimeMs) continue;
                extracted.push({ t, v: v < 0 ? 0 : v });
              }
            }
          }
        }

        // Fallback path: stride-paged getTablePage (e.g. mocked test APIs or custom adapters)
        if (extracted.length === 0 && typeof TestAPI.getTablePage === 'function') {
          const totalSamples = TestAPI.getNumOfSamples ? TestAPI.getNumOfSamples() : 0;
          const pageSize = 2500;
          const totalPages = totalSamples > 0 ? Math.ceil(totalSamples / pageSize) : 1;
          const pageStride = Math.max(1, Math.ceil(totalPages / 24));
          const tempPts = [];

          for (let page = 0; page < totalPages; page += pageStride) {
            if (cancelled) return;
            const res = await new Promise((resolve) => {
              TestAPI.getTablePage(page, pageSize, [channelId], (val) => resolve(val || { rows: [] }));
            });
            const rows = res.rows || [];
            const rowStride = Math.max(1, Math.floor(rows.length / 120));
            for (let i = 0; i < rows.length; i += rowStride) {
              const r = rows[i];
              if (!r || !r.values) continue;
              const v = r.values[channelId];
              if (v == null || !Number.isFinite(v)) continue;
              if (startTimeMs != null && r.timestampMs < startTimeMs) continue;
              if (stopTimeMs != null && r.timestampMs > stopTimeMs) continue;
              tempPts.push({ t: r.timestampMs, v: v < 0 ? 0 : v });
            }
            setProgress(0.15 + 0.8 * Math.min(1, (page + pageStride) / totalPages));
          }
          extracted = tempPts;
        }

        if (!cancelled) {
          setPoints(downsampleMinMax(extracted, MAX_PREVIEW_BUCKETS));
          setProgress(1);
        }
      } catch (err) {
        console.error('[ThresholdPickerDialog] Failed to load preview waveform:', err);
        if (!cancelled) setPoints([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadWaveform();
    return () => { cancelled = true; };
  }, [open, channelId, startTimeMs, stopTimeMs]);

  const visiblePoints = useMemo(() => {
    if (!zoomDomain || points.length === 0) return points;
    const [t0, t1] = zoomDomain;
    const filtered = points.filter((p) => p.t >= t0 && p.t <= t1);
    return filtered.length >= 2 ? filtered : points;
  }, [points, zoomDomain]);

  // Live state distribution preview across visible points
  const statePreview = useMemo(() => {
    if (!visiblePoints.length) return { fullPct: 0, unloadPct: 0, stopPct: 0 };
    let f = 0;
    let u = 0;
    let n = 0;
    for (let i = 0; i < visiblePoints.length; i++) {
      const v = visiblePoints[i].v;
      if (v >= fullLoad) f++;
      else if (v >= noLoad) u++;
      else n++;
    }
    const total = visiblePoints.length;
    return {
      fullPct: ((f / total) * 100).toFixed(1),
      unloadPct: ((u / total) * 100).toFixed(1),
      stopPct: ((n / total) * 100).toFixed(1),
    };
  }, [visiblePoints, fullLoad, noLoad]);

  const handleAutoSuggest = () => {
    if (!visiblePoints.length) return;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < visiblePoints.length; i++) {
      const v = visiblePoints[i].v;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    if (!Number.isFinite(maxV) || maxV <= 0) return;
    const lo = Number.isFinite(minV) ? Math.max(0, minV) : 0;
    const nextFull = Math.max(0.1, round2(maxV - (maxV - lo) * 0.1));
    const nextUnload = round2(nextFull * UNLOAD_THRESHOLD_RATIO);
    const nextStop = round2(nextUnload * STOP_THRESHOLD_RATIO);
    setFullLoad(nextFull);
    setNoLoad(Math.min(nextStop, round2(nextFull * 0.95)));
  };

  // Render interactive D3 chart + draggable threshold lines + brush zoom
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl || !open) return;

    const width = 760;
    const height = 310;
    const margin = { top: 20, right: 145, bottom: 34, left: 54 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();
    svg.attr('viewBox', `0 0 ${width} ${height}`);

    if (!visiblePoints.length) return;

    const xExtent = d3.extent(visiblePoints, (d) => d.t);
    const dataMax = d3.max(visiblePoints, (d) => d.v) || 10;
    const yUpper = Math.max(dataMax, fullLoad, noLoad, 1) * 1.15;

    const x = d3.scaleTime()
      .domain(xExtent[0] === xExtent[1] ? [xExtent[0] - 1000, xExtent[0] + 1000] : xExtent)
      .range([margin.left, width - margin.right]);

    const y = d3.scaleLinear()
      .domain([0, yUpper])
      .range([height - margin.bottom, margin.top]);

    // Clip path for waveform & zones
    svg.append('defs')
      .append('clipPath')
      .attr('id', 'threshold-plot-clip')
      .append('rect')
      .attr('x', margin.left)
      .attr('y', margin.top)
      .attr('width', plotW)
      .attr('height', plotH);

    const plotArea = svg.append('g').attr('clip-path', 'url(#threshold-plot-clip)');

    const clampedFullY = y(Math.min(yUpper, Math.max(0, fullLoad)));
    const clampedStopY = y(Math.min(yUpper, Math.max(0, noLoad)));
    const clampedUnloadY = y(Math.min(yUpper, Math.max(0, unloadRefVal)));

    // Shaded state zones
    plotArea.append('rect')
      .attr('x', margin.left)
      .attr('y', margin.top)
      .attr('width', plotW)
      .attr('height', Math.max(0, clampedFullY - margin.top))
      .attr('fill', '#00ac86')
      .attr('opacity', 0.08);

    plotArea.append('rect')
      .attr('x', margin.left)
      .attr('y', clampedFullY)
      .attr('width', plotW)
      .attr('height', Math.max(0, clampedStopY - clampedFullY))
      .attr('fill', '#f59e0b')
      .attr('opacity', 0.07);

    plotArea.append('rect')
      .attr('x', margin.left)
      .attr('y', clampedStopY)
      .attr('width', plotW)
      .attr('height', Math.max(0, height - margin.bottom - clampedStopY))
      .attr('fill', '#ef4444')
      .attr('opacity', 0.06);

    // Grid lines
    svg.append('g')
      .attr('transform', `translate(${margin.left}, 0)`)
      .call(d3.axisLeft(y).ticks(6).tickSize(-plotW).tickFormat(''))
      .call((g) => g.select('.domain').remove())
      .call((g) => g.selectAll('line').attr('stroke', '#e2e8f0').attr('stroke-dasharray', '2,2'));

    // Signal waveform
    const lineGen = d3.line()
      .x((d) => x(d.t))
      .y((d) => y(d.v));

    plotArea.append('path')
      .datum(visiblePoints)
      .attr('fill', 'none')
      .attr('stroke', '#334155')
      .attr('stroke-width', 1.4)
      .attr('d', lineGen);

    // Brush for horizontal time-window zoom
    const brush = d3.brushX()
      .extent([[margin.left, margin.top], [width - margin.right, height - margin.bottom]])
      .on('end', (event) => {
        if (!event.selection) return;
        const [px0, px1] = event.selection;
        if (Math.abs(px1 - px0) > 8) {
          const t0 = x.invert(px0).getTime();
          const t1 = x.invert(px1).getTime();
          setZoomDomain([t0, t1]);
        }
      });

    svg.append('g')
      .attr('class', 'threshold-brush')
      .call(brush);

    // Axes
    svg.append('g')
      .attr('transform', `translate(0, ${height - margin.bottom})`)
      .call(d3.axisBottom(x).ticks(6))
      .selectAll('text')
      .attr('font-size', 10)
      .attr('fill', '#475569');

    svg.append('g')
      .attr('transform', `translate(${margin.left}, 0)`)
      .call(d3.axisLeft(y).ticks(6))
      .selectAll('text')
      .attr('font-size', 10)
      .attr('fill', '#475569');

    svg.append('text')
      .attr('x', margin.left)
      .attr('y', 13)
      .attr('font-size', 11)
      .attr('font-weight', 700)
      .attr('fill', '#475569')
      .text(unitLabel);

    // Unload 55% Reference Line (non-draggable dashed line)
    const unloadGroup = svg.append('g').attr('transform', `translate(0, ${clampedUnloadY})`);
    unloadGroup.append('line')
      .attr('x1', margin.left)
      .attr('x2', width - margin.right)
      .attr('stroke', '#f59e0b')
      .attr('stroke-width', 1.5)
      .attr('stroke-dasharray', '5,4');
    unloadGroup.append('text')
      .attr('x', width - margin.right + 6)
      .attr('y', 4)
      .attr('font-size', 10.5)
      .attr('font-weight', 700)
      .attr('fill', '#b45309')
      .style('font-family', 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace')
      .text(`55%: ${unloadRefVal.toFixed(2)} ${unitLabel}`);

    // Helper to build a draggable horizontal threshold line
    const drawDraggableHandle = ({ yPos, color, label, onDragValue }) => {
      const grp = svg.append('g')
        .attr('transform', `translate(0, ${yPos})`)
        .style('cursor', 'ns-resize');

      // Wide invisible hit target for easy mouse/touch dragging
      grp.append('line')
        .attr('x1', margin.left)
        .attr('x2', width - margin.right + 135)
        .attr('stroke', 'transparent')
        .attr('stroke-width', 14);

      grp.append('line')
        .attr('x1', margin.left)
        .attr('x2', width - margin.right)
        .attr('stroke', color)
        .attr('stroke-width', 2.2);

      grp.append('rect')
        .attr('x', width - margin.right + 4)
        .attr('y', -10)
        .attr('width', 134)
        .attr('height', 20)
        .attr('rx', 4)
        .attr('fill', color);

      grp.append('text')
        .attr('x', width - margin.right + 10)
        .attr('y', 4)
        .attr('font-size', 10.5)
        .attr('font-weight', 700)
        .attr('fill', '#ffffff')
        .style('font-family', 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace')
        .text(label);

      const dragBehavior = d3.drag().on('drag', (event) => {
        const py = Math.max(margin.top, Math.min(height - margin.bottom, event.y));
        const val = round2(y.invert(py));
        onDragValue(val);
      });

      grp.call(dragBehavior);
    };

    // Full Load Threshold Handle
    drawDraggableHandle({
      yPos: clampedFullY,
      color: '#00ac86',
      label: `Full: ${fullLoad.toFixed(2)} ${unitLabel}`,
      onDragValue: (val) => {
        const minAllowed = round2(noLoadRef.current + 0.05);
        setFullLoad(Math.max(minAllowed, val));
      },
    });

    // Stop / No-Load Threshold Handle
    drawDraggableHandle({
      yPos: clampedStopY,
      color: '#ef4444',
      label: `Stop: ${noLoad.toFixed(2)} ${unitLabel}`,
      onDragValue: (val) => {
        const maxAllowed = Math.max(0, round2(fullLoadRef.current - 0.05));
        setNoLoad(Math.max(0, Math.min(maxAllowed, val)));
      },
    });
  }, [open, visiblePoints, fullLoad, noLoad, unloadRefVal, unitLabel]);

  const handleFullInputChange = (raw) => {
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed)) {
      setFullLoad(0);
      return;
    }
    const nextFull = Math.max(0, round2(parsed));
    setFullLoad(nextFull);
    if (noLoad >= nextFull && nextFull > 0) {
      setNoLoad(round2(nextFull * 0.5));
    }
  };

  const handleStopInputChange = (raw) => {
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed)) {
      setNoLoad(0);
      return;
    }
    const nextStop = Math.max(0, round2(parsed));
    setNoLoad(fullLoad > 0 ? Math.min(nextStop, round2(fullLoad - 0.01)) : nextStop);
  };

  const handleConfirm = () => {
    if (onApply) {
      onApply({
        fullLoadThreshold: round2(fullLoad),
        unloadThreshold: unloadRefVal,
        noLoadThreshold: round2(noLoad),
      });
    }
    if (onClose) onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth className="threshold-picker-dialog">
      <DialogTitle style={{ fontWeight: 800, color: '#0f172a', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>
          {intl.get('COMP_THRESHOLD_PICKER_TITLE') || 'Interactive Threshold Picker'}
          {compressorName ? ` — ${compressorName}` : ''}
        </span>
        <div style={{ display: 'flex', gap: '8px' }}>
          {zoomDomain && (
            <Button
              size="small"
              variant="outlined"
              onClick={() => setZoomDomain(null)}
              style={{ fontSize: '11px', fontWeight: 700, textTransform: 'none' }}
            >
              {intl.get('COMP_RESET_ZOOM') || 'Reset Zoom'}
            </Button>
          )}
          <Button
            size="small"
            variant="outlined"
            onClick={handleAutoSuggest}
            disabled={!visiblePoints.length}
            style={{ fontSize: '11px', fontWeight: 700, textTransform: 'none', borderColor: '#00ac86', color: '#00ac86' }}
          >
            {intl.get('COMP_AUTO_SUGGEST_THRESHOLDS') || 'Auto-Suggest'}
          </Button>
        </div>
      </DialogTitle>

      <DialogContent dividers>
        <div className="threshold-picker-body">
          <div className="threshold-picker-hint">
            {intl.get('COMP_THRESHOLD_PICKER_HINT') || 'Drag the horizontal Full Load (green) and Stop/No-Load (red) lines on the waveform, or drag horizontally across the chart to zoom.'}
          </div>

          {loading ? (
            <div className="threshold-picker-loading">
              <div style={{ fontWeight: 700, color: '#334155', fontSize: '13px' }}>
                {intl.get('COMP_LOADING_WAVEFORM') || 'Loading channel waveform preview...'}
              </div>
              <div className="threshold-progress-track">
                <div className="threshold-progress-bar" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            </div>
          ) : visiblePoints.length === 0 ? (
            <div className="threshold-picker-empty">
              {intl.get('COMP_NO_WAVEFORM_DATA') || 'No waveform samples available for this channel in the selected period.'}
            </div>
          ) : (
            <div className="threshold-chart-wrap">
              <svg ref={svgRef} width="100%" height="310" />
            </div>
          )}

          {/* Live Classification Badges */}
          {visiblePoints.length > 0 && (
            <div className="threshold-state-badges">
              <span className="threshold-badge full">
                {intl.get('COMP_FULL_LOAD') || 'Full Load'}: <strong>{statePreview.fullPct}%</strong>
              </span>
              <span className="threshold-badge unload">
                {intl.get('COMP_UNLOAD') || 'Unload'}: <strong>{statePreview.unloadPct}%</strong>
              </span>
              <span className="threshold-badge stop">
                {intl.get('COMP_NO_LOAD') || 'Stopped'}: <strong>{statePreview.stopPct}%</strong>
              </span>
            </div>
          )}

          {/* Two-way synced numeric inputs */}
          <div className="threshold-inputs-grid">
            <TextField
              label={`${intl.get('COMP_LOAD_THRESHOLD') || 'Load Threshold'} (${unitLabel})`}
              type="number"
              size="small"
              fullWidth
              inputProps={{ step: '0.1', min: '0', style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace' } }}
              value={fullLoad}
              onChange={(e) => handleFullInputChange(e.target.value)}
            />
            <TextField
              label={`${intl.get('COMP_UNLOAD_REF_55') || 'Unload Reference (55%)'} (${unitLabel})`}
              type="number"
              size="small"
              fullWidth
              disabled
              inputProps={{ style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace' } }}
              value={unloadRefVal}
            />
            <TextField
              label={`${intl.get('COMP_UNLOAD_STOP_THRESHOLD') || 'Unload/Stop Threshold'} (${unitLabel})`}
              type="number"
              size="small"
              fullWidth
              inputProps={{ step: '0.1', min: '0', style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace' } }}
              value={noLoad}
              onChange={(e) => handleStopInputChange(e.target.value)}
            />
          </div>
        </div>
      </DialogContent>

      <DialogActions style={{ padding: '14px 20px' }}>
        <Button onClick={onClose}>{intl.get('CANCEL') || 'Cancel'}</Button>
        <Button
          variant="contained"
          color="primary"
          onClick={handleConfirm}
          style={{ fontWeight: 700, borderRadius: '6px' }}
        >
          {intl.get('COMP_APPLY_THRESHOLDS') || 'Apply Thresholds'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
