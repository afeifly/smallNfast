/**
 * AnalyzeToolbar.jsx
 *
 * Modular analysis control strip for GraphicView.
 * Supports `layout="horizontal"` (default top ribbon) and `layout="sidebar"`
 * (collapsible vertical panel) via CSS layout classes without changing business logic.
 */

import React from 'react';
import intl from 'react-intl-universal';
import './css/AnalyzeOverlay.css';

const VIEW_MODES = [
  { id: 'raw', key: 'GV_ANALYZE_MODE_RAW', fallback: 'Raw Curve' },
  { id: 'stack', key: 'GV_ANALYZE_MODE_STACK', fallback: 'Stack Flow' },
  { id: 'sorted', key: 'GV_ANALYZE_MODE_SORTED', fallback: 'Sorted Flow' },
  { id: 'compare', key: 'GV_ANALYZE_MODE_COMPARE', fallback: 'Compare Data' },
];

export default function AnalyzeToolbar({
  layout = 'horizontal',
  viewMode = 'raw',
  onChangeViewMode,
  showAsFlow = false,
  onToggleShowAsFlow,
  showLeakageLine = false,
  onToggleLeakageLine,
  leakThreshold = 0,
  flowUnit = 'm\u00B3/h',
  compareMode = 'daily',
  onChangeCompareMode,
  compareChannelId = '',
  availableChannels = [],
  onChangeCompareChannel,
  hasElectricalCompressors = false,
  onClearAnalysis,
}) {
  const showFlowConvert = viewMode === 'raw' || viewMode === 'stack' || viewMode === 'sorted';
  const showLeakageControl = viewMode === 'raw' || viewMode === 'stack' || viewMode === 'sorted';

  return (
    <div className={`gv-analyze-toolbar layout-${layout}`} role="toolbar" aria-label={intl.get('GV_ANALYZE_TOOLBAR') || 'Analyze Tools'}>
      {/* Section 1: View Mode Dropdown Selector */}
      <div className="gv-analyze-group gv-analyze-modes">
        <select
          className="gv-analyze-select gv-mode-select"
          value={viewMode}
          onChange={(e) => onChangeViewMode && onChangeViewMode(e.target.value)}
          aria-label={intl.get('GV_ANALYZE_TOOLBAR') || 'Analyze View Mode'}
        >
          {VIEW_MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {intl.get(m.key) || m.fallback}
            </option>
          ))}
        </select>
      </div>

      <div className="gv-analyze-divider" />

      {/* Section 2: Mode-Specific Controls */}
      <div className="gv-analyze-group gv-analyze-overlays">
        {showFlowConvert && (
          <button
            type="button"
            className={`gv-toggle-chip ${showAsFlow ? 'active' : ''}`}
            onClick={() => onToggleShowAsFlow && onToggleShowAsFlow()}
            title={
              hasElectricalCompressors
                ? (intl.get('GV_SHOW_AS_FLOW_TIP') || 'Convert configured A/kW compressor channels to equivalent flow rate')
                : (intl.get('GV_NO_COMP_FOR_FLOW_TIP') || 'Configure compressor channels in Analyze tab first')
            }
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
            <span>{intl.get('GV_SHOW_AS_FLOW') || 'A/kW → Flow'}</span>
          </button>
        )}

        {showLeakageControl && (
          <button
            type="button"
            className={`gv-toggle-chip leakage ${showLeakageLine ? 'active' : ''}`}
            onClick={() => onToggleLeakageLine && onToggleLeakageLine()}
            title={intl.get('GV_DEFINE_LEAKAGE_TIP') || 'Drag the red horizontal baseline on the chart to calibrate leak threshold'}
          >
            <span className="gv-leak-dot" />
            <span>{intl.get('GV_DEFINE_LEAKAGE') || 'Leakage Baseline'}</span>
            <span className="gv-leak-val-badge">
              {leakThreshold > 0 ? `${Number(leakThreshold).toFixed(2)} ${flowUnit}` : `0 ${flowUnit}`}
            </span>
          </button>
        )}

        {viewMode === 'compare' && (
          <div className="gv-compare-controls">
            <select
              className="gv-analyze-select"
              value={compareMode}
              onChange={(e) => onChangeCompareMode && onChangeCompareMode(e.target.value)}
              aria-label={intl.get('GV_COMPARE_PERIOD') || 'Compare Period'}
            >
              <option value="daily">{intl.get('GV_COMPARE_DAILY') || 'Daily Overlay (24h)'}</option>
              <option value="weekly">{intl.get('GV_COMPARE_WEEKLY') || 'Weekly Overlay (7d)'}</option>
            </select>

            <select
              className="gv-analyze-select"
              value={compareChannelId ?? ''}
              onChange={(e) => onChangeCompareChannel && onChangeCompareChannel(e.target.value)}
              aria-label={intl.get('GV_COMPARE_CHANNEL') || 'Channel'}
            >
              {availableChannels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.name}{ch.unit ? ` (${ch.unit})` : ''}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Section 3: Reset / Clear Analysis State */}
      <div className="gv-analyze-group gv-analyze-actions">
        <button
          type="button"
          className="gv-clear-analyze-btn"
          onClick={() => onClearAnalysis && onClearAnalysis()}
          title={intl.get('GV_CLEAR_ANALYZE_TIP') || 'Clear saved compressor analysis settings and return to pure Graphic View'}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 6h18" />
            <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
          </svg>
          <span>{intl.get('GV_CLEAR_ANALYZE') || 'Clear Settings'}</span>
        </button>
      </div>
    </div>
  );
}
