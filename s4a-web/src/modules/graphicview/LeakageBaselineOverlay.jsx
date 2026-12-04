/**
 * LeakageBaselineOverlay.jsx
 *
 * Lightweight SVG overlay mounted inside LineChart's `#line-chart-container` ONLY
 * when GraphicView's Analyze Mode and Define Leakage toggle are active.
 * Renders a draggable red horizontal baseline synchronized with AnalysisStore.
 */

import React, { useEffect, useRef, useState } from 'react';
import * as d3 from 'd3';
import { isFlowRateUnit, convertFlowRate } from '../../analysis/MeasurementUnit.js';

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

export default function LeakageBaselineOverlay({
  chartController,
  leakThreshold = 0,
  flowUnit = 'm\u00B3/h',
  onChangeLeakThreshold,
}) {
  const groupRef = useRef(null);
  const [dragPreview, setDragPreview] = useState(null);

  const width = chartController ? chartController.chartWidth : 0;
  const height = chartController ? chartController.chartHeight : 0;
  const chartX = chartController ? chartController.chartX : 0;
  const yAxes = chartController ? (chartController.yAxisDataset || []) : [];

  // Pick the first flow Y-axis if present, otherwise fall back to primary Y-axis
  const targetAxis = yAxes.find((ax) => ax && ax.valid && isFlowRateUnit(ax.unit))
    || yAxes.find((ax) => ax && ax.valid)
    || null;

  const axisScale = targetAxis?.scale || null;
  const axisUnit = targetAxis?.unit || flowUnit;
  const axisIsFlow = isFlowRateUnit(axisUnit);

  const displayedThreshold = dragPreview != null ? dragPreview : (Number(leakThreshold) || 0);
  const valueInAxisUnit = axisIsFlow
    ? convertFlowRate(displayedThreshold, flowUnit, axisUnit)
    : displayedThreshold;

  const rawY = axisScale ? axisScale(valueInAxisUnit) : height;
  const clampedY = Number.isFinite(rawY) ? Math.max(0, Math.min(height, rawY)) : height;

  useEffect(() => {
    const el = groupRef.current;
    if (!el || !axisScale || width <= 0 || height <= 0) return undefined;

    const handleSelection = d3.select(el).select('.gv-leak-drag-handle');
    if (handleSelection.empty()) return undefined;

    let latestVal = Number(leakThreshold) || 0;

    const dragBehavior = d3.drag()
      .on('start', (event) => {
        if (event.sourceEvent) event.sourceEvent.stopPropagation();
      })
      .on('drag', (event) => {
        if (event.sourceEvent) event.sourceEvent.stopPropagation();
        const py = Math.max(0, Math.min(height, event.y));
        const valAxis = Math.max(0, axisScale.invert(py));
        const valFlow = axisIsFlow ? convertFlowRate(valAxis, axisUnit, flowUnit) : valAxis;
        latestVal = round2(valFlow);
        setDragPreview(latestVal);
      })
      .on('end', (event) => {
        if (event.sourceEvent) event.sourceEvent.stopPropagation();
        setDragPreview(null);
        if (onChangeLeakThreshold) {
          onChangeLeakThreshold(latestVal);
        }
      });

    handleSelection.call(dragBehavior);
    return () => {
      handleSelection.on('.drag', null);
    };
  }, [axisScale, axisIsFlow, axisUnit, flowUnit, width, height, leakThreshold, onChangeLeakThreshold]);

  if (!axisScale || width <= 0 || height <= 0) {
    return null;
  }

  const labelText = `Leak: ${displayedThreshold.toFixed(2)} ${flowUnit}`;
  const pillWidth = Math.max(118, labelText.length * 7.2 + 16);
  const pillX = Math.max(4, width - pillWidth - 8);
  const pillY = Math.max(2, Math.min(height - 24, clampedY - 11));

  return (
    <g
      ref={groupRef}
      className="gv-leakage-overlay"
      transform={`translate(${chartX}, 24)`}
    >
      {/* Subtle shaded zone below the leakage baseline */}
      {clampedY < height && (
        <rect
          x={0}
          y={clampedY}
          width={width}
          height={Math.max(0, height - clampedY)}
          fill="#ef4444"
          opacity={0.07}
          style={{ pointerEvents: 'none' }}
        />
      )}

      {/* Draggable baseline handle */}
      <g className="gv-leak-drag-handle" style={{ cursor: 'ns-resize' }}>
        {/* Wide transparent hit area */}
        <line
          x1={0}
          y1={clampedY}
          x2={width}
          y2={clampedY}
          stroke="transparent"
          strokeWidth={16}
        />
        {/* Visible dashed red baseline */}
        <line
          x1={0}
          y1={clampedY}
          x2={width}
          y2={clampedY}
          stroke="#ef4444"
          strokeWidth={2.2}
          strokeDasharray="6,4"
        />
        {/* Monospace value pill */}
        <rect
          x={pillX}
          y={pillY}
          width={pillWidth}
          height={22}
          rx={5}
          fill="#ef4444"
        />
        <text
          x={pillX + 8}
          y={pillY + 15}
          fill="#ffffff"
          fontSize={11}
          fontWeight={700}
          style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace', userSelect: 'none' }}
        >
          {labelText}
        </text>
      </g>
    </g>
  );
}
