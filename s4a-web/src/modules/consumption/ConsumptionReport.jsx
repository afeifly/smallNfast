import React from 'react';
import * as d3 from 'd3';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import intl from 'react-intl-universal';
import TestAPI from '../../api/TestAPI';
import { runReport } from './ConsumptionEngine';
import { exportReportToPdf } from '../../util/reportPdfExport.js';
import ResizableSidebar from '../../components/ResizableSidebar.jsx';
import ExcalidrawColorDialog from '../../components/color/ExcalidrawColorDialog.jsx';
import './ConsumptionReport.css';

const EMPTY_SERIES_COLORS = {};

// Sleek modern icons in SVG format
const Icons = {
  Plus: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="5" x2="12" y2="19"></line>
      <line x1="5" y1="12" x2="19" y2="12"></line>
    </svg>
  ),
  Trash: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 6 5 6 21 6"></polyline>
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
    </svg>
  ),
  Pdf: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
      <polyline points="14 2 14 8 20 8"></polyline>
      <line x1="16" y1="13" x2="8" y2="13"></line>
      <line x1="16" y1="17" x2="8" y2="17"></line>
      <polyline points="10 9 9 9 8 9"></polyline>
    </svg>
  ),
  Energy: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
    </svg>
  ),
  Dollar: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="1" x2="12" y2="23"></line>
      <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path>
    </svg>
  ),
  Chart: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="20" x2="18" y2="10"></line>
      <line x1="12" y1="20" x2="12" y2="4"></line>
      <line x1="6" y1="20" x2="6" y2="14"></line>
    </svg>
  ),
  ChevronLeft: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="15 18 9 12 15 6"></polyline>
    </svg>
  ),
  ChevronRight: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="9 18 15 12 9 6"></polyline>
    </svg>
  ),
  Settings: () => (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3"></circle>
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
    </svg>
  ),
  BarChart: () => (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="20" x2="18" y2="10"></line>
      <line x1="12" y1="20" x2="12" y2="4"></line>
      <line x1="6" y1="20" x2="6" y2="14"></line>
    </svg>
  )
};

const formatDateTime = (ms) => {
  if (!ms || isNaN(ms)) return '—';
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '—';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const parseDateTimeStr = (str, isEnd = false) => {
  if (!str) return null;
  const trimmed = str.trim();
  const dtMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (dtMatch) {
    return new Date(
      parseInt(dtMatch[1], 10),
      parseInt(dtMatch[2], 10) - 1,
      parseInt(dtMatch[3], 10),
      parseInt(dtMatch[4], 10),
      parseInt(dtMatch[5], 10),
      dtMatch[6] ? parseInt(dtMatch[6], 10) : (isEnd ? 59 : 0),
      isEnd ? 999 : 0
    );
  }
  const dMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dMatch) {
    return new Date(
      parseInt(dMatch[1], 10),
      parseInt(dMatch[2], 10) - 1,
      parseInt(dMatch[3], 10),
      isEnd ? 23 : 0,
      isEnd ? 59 : 0,
      isEnd ? 59 : 0,
      isEnd ? 999 : 0
    );
  }
  const d = new Date(trimmed);
  return isNaN(d.getTime()) ? null : d;
};

// Helper to format date range in YYYY-MM-DD HH:mm:ss
const formatDateRange = (startMs, endMs) => {
  const startStr = formatDateTime(startMs);
  const endStr = formatDateTime(Math.max(startMs, endMs - 1));
  return `${startStr} – ${endStr}`;
};

// ── Reusable sub-component to draw the D3 chart dynamically ──
function ConsumptionChart({
  page,
  activeGroup,
  allRows,
  channels,
  costPerUnit,
  currency,
  reportUnit,
  height = 320,
  isPrint = false,
  seriesColors = EMPTY_SERIES_COLORS,
  onChangeSeriesColors = null,
}) {
  const svgRef = React.useRef(null);
  const tooltipRef = React.useRef(null);
  const [colorDialogTarget, setColorDialogTarget] = React.useState(null); // { key, label, color } | null

  // Compute report data for this page's exact time frame and bucket interval
  const reportData = React.useMemo(() => {
    if (!activeGroup || allRows.length === 0) return null;
    return runReport(
      [activeGroup],
      allRows,
      channels,
      page.startMs,
      page.endMs,
      page.period, // hourly inside day, daily inside week/month
      costPerUnit,
      currency
    );
  }, [activeGroup, allRows, channels, page.startMs, page.endMs, page.period, costPerUnit, currency]);

  // Draw chart inside SVG container
  React.useEffect(() => {
    if (!svgRef.current || !reportData || !activeGroup) return;

    const svgEl = d3.select(svgRef.current);
    svgEl.selectAll('*').remove();

    const parent = svgRef.current.parentNode;
    const width = isPrint ? 1060 : (parent.clientWidth || 600);
    const isSmall = !isPrint && (width < 500 || (typeof window !== 'undefined' && window.innerWidth <= 768));
    const margin = isSmall ? { top: 20, right: 16, bottom: 35, left: 45 } : { top: 30, right: 30, bottom: 40, left: 65 };
    const chartHeight = isSmall ? 240 : height;

    svgEl
      .attr('width', '100%')
      .attr('height', chartHeight)
      .attr('viewBox', `0 0 ${width} ${chartHeight}`)
      .attr('preserveAspectRatio', 'xMidYMid meet');

    const colors = ['#00ac86', '#3b82f6', '#8b5cf6', '#f59e0b', '#ec4899', '#14b8a6', '#f43f5e'];

    const subKeys = activeGroup.subChannelIds.map(cid => `ch_${cid}`);
    const stack = d3.stack().keys(subKeys);

    const chartData = reportData.rows.map(r => {
      const d = { label: r.label };
      subKeys.forEach(k => {
        d[k] = r.values[k] || 0;
      });
      if (activeGroup.mainChannelId != null) {
        d[`main_${activeGroup.mainChannelId}`] = r.values[`main_${activeGroup.mainChannelId}`] || 0;
      }
      return d;
    });

    const stackedData = stack(chartData);

    const maxStacked = d3.max(chartData, d => subKeys.reduce((sum, k) => sum + d[k], 0)) || 0;
    const maxMain = activeGroup.mainChannelId != null
      ? d3.max(chartData, d => d[`main_${activeGroup.mainChannelId}`]) || 0
      : 0;
    const maxY = Math.max(maxStacked, maxMain) || 10;

    const x0 = d3.scaleBand()
      .domain(chartData.map(d => d.label))
      .range([margin.left, width - margin.right])
      .padding(0.25);

    const x1Domain = ['stack'];
    if (activeGroup.mainChannelId != null) {
      x1Domain.push('main');
    }
    const x1 = d3.scaleBand()
      .domain(x1Domain)
      .range([0, x0.bandwidth()])
      .padding(0.05);

    const y = d3.scaleLinear()
      .domain([0, maxY * 1.05])
      .range([height - margin.bottom, margin.top]);

    svgEl.append('g')
      .attr('class', 'grid')
      .attr('transform', `translate(${margin.left}, 0)`)
      .call(d3.axisLeft(y).tickSize(-width + margin.left + margin.right).tickFormat(''))
      .call(g => g.select('.domain').remove())
      .call(g => g.selectAll('.tick line').attr('stroke', '#f1f5f9'));

    const xAxis = d3.axisBottom(x0).tickFormat((d) => {
      if (page.period === 'hourly') {
        // Daily Report (Hourly points): just return HH:00
        return d;
      } else {
        if (page.label.includes('-W')) {
          // Weekly Report: map MM-dd date to weekday Mon, Tue, etc.
          const parts = d.split('-');
          if (parts.length === 3) {
            const year = parseInt(parts[0], 10);
            const month = parseInt(parts[1], 10) - 1;
            const day = parseInt(parts[2], 10);
            const dateObj = new Date(year, month, day);
            const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            return weekdays[dateObj.getDay()];
          }
          return d;
        } else {
          // Monthly Report: just return day number (1-31)
          if (d.includes('-')) {
            const parts = d.split('-');
            return parts[2] ? parseInt(parts[2], 10).toString() : d;
          }
          return d;
        }
      }
    });
    const yAxis = d3.axisLeft(y).ticks(6);

    svgEl.append('g')
      .attr('transform', `translate(0, ${height - margin.bottom})`)
      .call(xAxis)
      .call(g => g.select('.domain').attr('stroke', '#cbd5e1'))
      .call(g => g.selectAll('.tick text').attr('fill', '#475569').attr('font-size', '10px').attr('font-weight', '600'));

    svgEl.append('g')
      .attr('transform', `translate(${margin.left}, 0)`)
      .call(yAxis)
      .call(g => g.select('.domain').remove())
      .call(g => g.selectAll('.tick text').attr('fill', '#475569').attr('font-size', '10px').attr('font-weight', '600'));

    const gStack = svgEl.append('g')
      .selectAll('g')
      .data(stackedData)
      .join('g')
      .attr('fill', (d, i) => seriesColors[d.key] || colors[i % colors.length]);

    gStack.selectAll('rect')
      .data(d => d)
      .join('rect')
      .attr('x', d => x0(d.data.label) + x1('stack'))
      .attr('y', d => y(d[1]))
      .attr('height', d => y(d[0]) - y(d[1]))
      .attr('width', x1.bandwidth())
      .attr('rx', 2)
      .on('mouseover', function (event, d) {
        const seriesKey = d3.select(this.parentNode).datum().key;
        const col = reportData.columns.find(c => c.key === seriesKey);
        const name = col ? col.label : seriesKey;
        const val = d[1] - d[0];
        const cost = val * costPerUnit;

        d3.select(tooltipRef.current)
          .style('opacity', 1)
          .html(`
            <div class="tooltip-title">${d.data.label}</div>
            <div class="tooltip-row"><span>${intl.get('CONS_TOOLTIP_CHANNEL') || 'Channel:'}</span> <span>${name}</span></div>
            <div class="tooltip-row"><span>${intl.get('CONS_TOOLTIP_CONS') || 'Cons.:'}</span> <span>${val.toFixed(2)} ${reportUnit}</span></div>
            <div class="tooltip-row"><span>${intl.get('CONS_TOOLTIP_COST') || 'Cost:'}</span> <span>${currency} ${cost.toFixed(2)}</span></div>
          `);
        d3.select(this).attr('opacity', 0.85);
      })
      .on('mousemove', function (event) {
        const [mx, my] = d3.pointer(event, svgEl.node());
        d3.select(tooltipRef.current)
          .style('left', `${mx + 15}px`)
          .style('top', `${my - 25}px`);
      })
      .on('mouseleave', function () {
        d3.select(tooltipRef.current).style('opacity', 0);
        d3.select(this).attr('opacity', 1);
      });

    if (activeGroup.mainChannelId != null) {
      const mainKey = `main_${activeGroup.mainChannelId}`;
      svgEl.append('g')
        .attr('fill', seriesColors[mainKey] || '#475569')
        .selectAll('rect')
        .data(chartData)
        .join('rect')
        .attr('x', d => x0(d.label) + x1('main'))
        .attr('y', d => y(d[mainKey]))
        .attr('height', d => y(0) - y(d[mainKey]))
        .attr('width', x1.bandwidth())
        .attr('rx', 2)
        .on('mouseover', function (event, d) {
          const col = reportData.columns.find(c => c.key === mainKey);
          const name = col ? col.label : (intl.get('CONS_MAIN_CHANNEL') || 'Main Channel');
          const val = d[mainKey];
          const cost = val * costPerUnit;

          d3.select(tooltipRef.current)
            .style('opacity', 1)
            .html(`
              <div class="tooltip-title">${d.label}</div>
              <div class="tooltip-row"><span>${intl.get('CONS_TOOLTIP_MAIN_CH') || 'Main Ch:'}</span> <span>${name}</span></div>
              <div class="tooltip-row"><span>${intl.get('CONS_TOOLTIP_CONS') || 'Cons.:'}</span> <span>${val.toFixed(2)} ${reportUnit}</span></div>
              <div class="tooltip-row"><span>${intl.get('CONS_TOOLTIP_COST') || 'Cost:'}</span> <span>${currency} ${cost.toFixed(2)}</span></div>
            `);
          d3.select(this).attr('opacity', 0.85);
        })
        .on('mousemove', function (event) {
          const [mx, my] = d3.pointer(event, svgEl.node());
          d3.select(tooltipRef.current)
            .style('left', `${mx + 15}px`)
            .style('top', `${my - 25}px`);
        })
        .on('mouseleave', function () {
          d3.select(tooltipRef.current).style('opacity', 0);
          d3.select(this).attr('opacity', 1);
        });
    }
  }, [reportData, activeGroup, costPerUnit, currency, reportUnit, height, seriesColors]);

  const legendItems = React.useMemo(() => {
    if (!activeGroup || !reportData) return [];
    const items = [];
    const colors = ['#00ac86', '#3b82f6', '#8b5cf6', '#f59e0b', '#ec4899', '#14b8a6', '#f43f5e'];
    activeGroup.subChannelIds.forEach((cid, i) => {
      const key = `ch_${cid}`;
      const col = reportData.columns.find(c => c.key === key);
      items.push({
        key,
        label: col ? col.label : `Ch${cid}`,
        color: seriesColors[key] || colors[i % colors.length]
      });
    });
    if (activeGroup.mainChannelId != null) {
      const mainKey = `main_${activeGroup.mainChannelId}`;
      const col = reportData.columns.find(c => c.key === mainKey);
      items.push({
        key: mainKey,
        label: col ? `${col.label} (${intl.get('CONS_MAIN') || 'Main'})` : (intl.get('CONS_MAIN_CHANNEL') || 'Main Channel'),
        color: seriesColors[mainKey] || '#475569'
      });
    }
    return items;
  }, [activeGroup, reportData, seriesColors]);

  return (
    <div className="chart-container-div" style={{ minHeight: `${height + 35}px`, display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <svg ref={svgRef} className="d3-chart-svg" style={{ height: `${height}px`, width: '100%' }}></svg>
      <div ref={tooltipRef} className="d3-tooltip" style={{ opacity: 0 }}></div>
      {legendItems.length > 0 && (
        <div className="chart-legend-container" style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', justifyContent: 'center', alignItems: 'center', padding: '2px 10px' }}>
          {legendItems.map((item) => (
            <div key={item.key} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 700, color: '#475569' }}>
              {!isPrint && onChangeSeriesColors ? (
                <button
                  type="button"
                  className="cons-color-picker"
                  title={intl.get('COLOR_PICKER') || 'Color Picker'}
                  aria-label={`${intl.get('COLOR_PICKER') || 'Color Picker'}: ${item.label}`}
                  data-color={item.color}
                  onClick={() => setColorDialogTarget({ key: item.key, label: item.label, color: item.color })}
                >
                  <span style={{ display: 'inline-block', width: '12px', height: '12px', borderRadius: '3px', backgroundColor: item.color }}></span>
                </button>
              ) : (
                <span style={{ display: 'inline-block', width: '12px', height: '12px', borderRadius: '3px', backgroundColor: item.color }}></span>
              )}
              <span>{item.label}</span>
            </div>
          ))}
          {!isPrint && onChangeSeriesColors && Object.keys(seriesColors).length > 0 && (
            <button
              type="button"
              className="cons-reset-colors-btn no-print"
              onClick={() => onChangeSeriesColors({})}
            >
              {intl.get('COMP_RESET_CURVE_COLORS') || 'Reset colors'}
            </button>
          )}
        </div>
      )}
      {!isPrint && onChangeSeriesColors && (
        <ExcalidrawColorDialog
          open={Boolean(colorDialogTarget)}
          color={colorDialogTarget?.color || '#00ac86'}
          label={colorDialogTarget?.label || ''}
          onClose={() => setColorDialogTarget(null)}
          onApply={(nextColor) => {
            if (colorDialogTarget?.key) {
              onChangeSeriesColors({ ...seriesColors, [colorDialogTarget.key]: nextColor });
            }
          }}
        />
      )}
    </div>
  );
}

// ── Main Consumption Report Component ──
export default function ConsumptionReport() {
  const [loading, setLoading] = React.useState(true);
  const [progress, setProgress] = React.useState(0);
  const [channels, setChannels] = React.useState([]);
  const [allRows, setAllRows] = React.useState([]);

  // Date Range and Period bucket size
  const [startDateStr, setStartDateStr] = React.useState('');
  const [endDateStr, setEndDateStr] = React.useState('');
  const [period, setPeriod] = React.useState('monthly'); // 'daily' (hourly points per day), 'weekly' (daily points per week), 'monthly' (daily points per month)
  const [costPerUnit, setCostPerUnit] = React.useState(0.1);
  const [currency, setCurrency] = React.useState('$');

  // Groups state
  const [groups, setGroups] = React.useState([]);
  const [activeGroupId, setActiveGroupId] = React.useState(null);

  // Group config cards state
  const [groupSidebarTab, setGroupSidebarTab] = React.useState({});

  // Active page index for screen pagination (only controls the active chart page)
  const [activePageIndex, setActivePageIndex] = React.useState(0);

  // Mobile view switcher ('config' | 'report') & PDF export state
  const [mobileTab, setMobileTab] = React.useState('config');
  const [exportingPdf, setExportingPdf] = React.useState(false);
  const reportContentRef = React.useRef(null);
  const [seriesColors, setSeriesColors] = React.useState(() => {
    try {
      const fileKey = (TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || '';
      if (!fileKey) return {};
      const raw = window.localStorage.getItem(`s4a_consumption_colors_${fileKey}`);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  });

  const handleChangeSeriesColors = React.useCallback((nextColors) => {
    const clean = nextColors && typeof nextColors === 'object' && !Array.isArray(nextColors) ? nextColors : {};
    setSeriesColors(clean);
    try {
      const fileKey = (TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || '';
      if (fileKey) {
        if (Object.keys(clean).length === 0) {
          window.localStorage.removeItem(`s4a_consumption_colors_${fileKey}`);
        } else {
          window.localStorage.setItem(`s4a_consumption_colors_${fileKey}`, JSON.stringify(clean));
        }
      }
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const handleExportPdf = async () => {
    if (exportingPdf || !reportContentRef.current) return;
    setExportingPdf(true);
    try {
      const res = await exportReportToPdf(reportContentRef.current, 'S4A_Consumption_Report', {
        orientation: 'landscape',
      });
      if (res && res.method === 'tauri-pdf' && res.saved && window.showAppNotification) {
        window.showAppNotification(
          intl.get('COMP_EXPORT_PDF') || 'Export PDF',
          res.path ? `Saved PDF: ${res.path}` : 'PDF exported successfully.',
          'success'
        );
      }
    } catch (err) {
      console.error('[ConsumptionReport] PDF export failed:', err);
      if (window.showAppNotification) {
        window.showAppNotification(
          intl.get('COMP_EXPORT_PDF') || 'Export PDF',
          err?.message || String(err),
          'error'
        );
      }
    } finally {
      setExportingPdf(false);
    }
  };

  // Fetch initial channels & time-series rows
  React.useEffect(() => {
    TestAPI.getChannels(chanRes => {
      const chs = chanRes.logging_chs || [];
      setChannels(chs);

      if (TestAPI.getConsumptionData) {
        setLoading(true);
        TestAPI.getConsumptionData(p => {
          setProgress(p);
        }).then(rows => {
          setAllRows(rows);

          if (rows.length > 0) {
            const startMs = rows[0].timestampMs;
            const stopMs = rows[rows.length - 1].timestampMs;

            setStartDateStr(formatDateTime(startMs));
            setEndDateStr(formatDateTime(stopMs));
          }

          // Auto-detect groups ("Try Defined First")
          const initialGroups = [];
          const m3Chans = chs.filter(c => {
            const unit = (c.unit_in_ascii || '').toLowerCase();
            const desc = (c.logic_channel_description || '').toLowerCase();
            return unit.includes('m³') || unit.includes('m3') || desc.includes('consumption') || desc.includes('flow');
          });
          const gjChans = chs.filter(c => {
            const unit = (c.unit_in_ascii || '').toLowerCase();
            return unit.includes('gj') || unit.includes('wh') || unit.includes('cal');
          });

          if (gjChans.length > 0) {
            initialGroups.push({
              id: 'group_energy',
              name: 'Energy Group',
              subChannelIds: gjChans.map(c => c.channel_id),
              mainChannelId: null,
              needsSum: true
            });
          }
          if (m3Chans.length > 0) {
            initialGroups.push({
              id: 'group_water',
              name: 'Flow & Water Group',
              subChannelIds: m3Chans.map(c => c.channel_id),
              mainChannelId: null,
              needsSum: true
            });
          }

          if (initialGroups.length === 0 && chs.length > 0) {
            initialGroups.push({
              id: 'group_general',
              name: 'Consumption Group 1',
              subChannelIds: chs.slice(0, Math.min(chs.length, 3)).map(c => c.channel_id),
              mainChannelId: null,
              needsSum: true
            });
          }

          setGroups(initialGroups);
          if (initialGroups.length > 0) {
            setActiveGroupId(initialGroups[0].id);
          }

          setLoading(false);
        }).catch(err => {
          console.error('[ConsumptionReport] error loading data rows:', err);
          setLoading(false);
        });
      } else {
        setLoading(false);
      }
    });
  }, []);

  // Reset active page index when period or dates change
  React.useEffect(() => {
    setActivePageIndex(0);
  }, [period, startDateStr, endDateStr]);

  // Compute active variables
  const activeGroup = groups.find(g => g.id === activeGroupId);
  const startDateObj = parseDateTimeStr(startDateStr, false);
  const endDateObj = parseDateTimeStr(endDateStr, true);
  const startMs = startDateObj ? startDateObj.getTime() : 0;
  const endMs = endDateObj ? endDateObj.getTime() + 1 : 0;

  // 1. Generate segmented pages (each page handles its own date range + bucket period)
  const pages = React.useMemo(() => {
    if (!startMs || !endMs) return [];

    const pageList = [];
    const cursor = new Date(startMs);
    cursor.setHours(0, 0, 0, 0);

    if (period === 'daily') {
      // Daily Report: Each day is a page with 24 Hourly buckets.
      while (cursor.getTime() < endMs) {
        const pageStart = Math.max(cursor.getTime(), startMs);
        const next = new Date(cursor);
        next.setDate(next.getDate() + 1);
        const pageEnd = Math.min(next.getTime(), endMs);

        const pad = n => String(n).padStart(2, '0');
        const label = `${cursor.getFullYear()}-${pad(cursor.getMonth() + 1)}-${pad(cursor.getDate())}`;

        pageList.push({
          label,
          startMs: pageStart,
          endMs: pageEnd,
          period: 'hourly'
        });
        cursor.setTime(next.getTime());
      }
    } else if (period === 'weekly') {
      // Weekly Report: Each week (Monday-Sunday) is a page with 7 Daily buckets.
      const day = cursor.getDay();
      const diff = cursor.getDate() - day + (day === 0 ? -6 : 1);
      cursor.setDate(diff);

      while (cursor.getTime() < endMs) {
        const pageStart = Math.max(cursor.getTime(), startMs);
        const next = new Date(cursor);
        next.setDate(next.getDate() + 7);
        const pageEnd = Math.min(next.getTime(), endMs);

        const pad = n => String(n).padStart(2, '0');
        const tmp = new Date(cursor);
        tmp.setDate(tmp.getDate() + 4 - (tmp.getDay() || 7));
        const yearStart = new Date(tmp.getFullYear(), 0, 1);
        const weekNo = Math.ceil(((tmp - yearStart) / 86400000 + 1) / 7);
        const label = `${tmp.getFullYear()}-W${pad(weekNo)}`;

        pageList.push({
          label,
          startMs: pageStart,
          endMs: pageEnd,
          period: 'daily'
        });
        cursor.setTime(next.getTime());
      }
    } else if (period === 'monthly') {
      // Monthly Report: Each month is a page with up to 31 Daily buckets.
      cursor.setDate(1);

      while (cursor.getTime() < endMs) {
        const pageStart = Math.max(cursor.getTime(), startMs);
        const next = new Date(cursor);
        next.setMonth(next.getMonth() + 1);
        next.setDate(1);
        const pageEnd = Math.min(next.getTime(), endMs);

        const pad = n => String(n).padStart(2, '0');
        const label = `${cursor.getFullYear()}-${pad(cursor.getMonth() + 1)}`;

        pageList.push({
          label,
          startMs: pageStart,
          endMs: pageEnd,
          period: 'daily'
        });
        cursor.setTime(next.getTime());
      }
    }

    return pageList;
  }, [startMs, endMs, period]);

  // 2. Compute COMPLETE continuous report data for the full table (no page splits)
  const fullReportData = React.useMemo(() => {
    if (!activeGroup || allRows.length === 0 || !startMs || !endMs) return null;

    // The table bucket period matches the inner page buckets!
    const tableBucketPeriod = period === 'daily' ? 'hourly' : 'daily';

    return runReport(
      [activeGroup],
      allRows,
      channels,
      startMs,
      endMs,
      tableBucketPeriod,
      costPerUnit,
      currency
    );
  }, [activeGroup, allRows, channels, startMs, endMs, period, costPerUnit, currency]);

  // Overall metadata
  let reportUnit = '';
  if (fullReportData && activeGroup) {
    const mainColKey = activeGroup.needsSum && activeGroup.subChannelIds.length > 1
      ? `sum_${activeGroup.id}`
      : activeGroup.subChannelIds.length > 0
        ? `ch_${activeGroup.subChannelIds[0]}`
        : null;

    if (mainColKey) {
      const col = fullReportData.columns.find(c => c.key === mainColKey);
      reportUnit = col ? col.unit : '';
    }
  }

  // Active page variables
  const activePage = pages[activePageIndex];

  // Sidebar actions
  const handleAddGroup = () => {
    const newId = `group_${Date.now()}`;
    const newGroup = {
      id: newId,
      name: `New Group ${groups.length + 1}`,
      subChannelIds: [],
      mainChannelId: null,
      needsSum: true
    };
    setGroups([...groups, newGroup]);
    setActiveGroupId(newId);
  };

  const handleDeleteGroup = (id, e) => {
    e.stopPropagation();
    const filtered = groups.filter(g => g.id !== id);
    setGroups(filtered);
    if (activeGroupId === id) {
      setActiveGroupId(filtered.length > 0 ? filtered[0].id : null);
    }
  };

  const handleGroupFieldChange = (groupId, field, value) => {
    setGroups(groups.map(g => {
      if (g.id === groupId) {
        return { ...g, [field]: value };
      }
      return g;
    }));
  };

  const toggleSubChannelSelection = (groupId, chanId) => {
    setGroups(groups.map(g => {
      if (g.id === groupId) {
        const exists = g.subChannelIds.includes(chanId);
        const subChannelIds = exists
          ? g.subChannelIds.filter(id => id !== chanId)
          : [...g.subChannelIds, chanId];
        return { ...g, subChannelIds };
      }
      return g;
    }));
  };

  const handlePresetSelect = (preset) => {
    if (allRows.length === 0) return;
    const startMs = allRows[0].timestampMs;
    const stopMs = allRows[allRows.length - 1].timestampMs;
    const stopDate = new Date(stopMs);

    if (preset === 'month') {
      const firstOfMonth = new Date(stopDate.getFullYear(), stopDate.getMonth(), 1, 0, 0, 0);
      setStartDateStr(formatDateTime(firstOfMonth.getTime()));
      setEndDateStr(formatDateTime(stopMs));
    } else if (preset === 'year') {
      const firstOfYear = new Date(stopDate.getFullYear(), 0, 1, 0, 0, 0);
      setStartDateStr(formatDateTime(firstOfYear.getTime()));
      setEndDateStr(formatDateTime(stopMs));
    } else if (preset === 'all') {
      setStartDateStr(formatDateTime(startMs));
      setEndDateStr(formatDateTime(stopMs));
    }
  };

  if (loading) {
    return (
      <div className="empty-state-container" style={{ height: '80vh' }}>
        <div className="empty-state-title">{intl.get('CONS_ANALYZING_DATA') || 'Analyzing & Compiling Consumption Data...'}</div>
        <div className="empty-state-desc" style={{ width: '300px' }}>
          <div style={{ width: '100%', height: '8px', background: '#cbd5e1', borderRadius: '4px', overflow: 'hidden', marginTop: '12px' }}>
            <div style={{ width: `${Math.round(progress * 100)}%`, height: '100%', background: '#00ac86', transition: 'width 0.1s ease' }}></div>
          </div>
          <div style={{ fontSize: '11px', marginTop: '6px', color: '#64748b' }}>
            {intl.get('CONS_PERCENT_LOADED', { percent: (progress * 100).toFixed(0) }) || `${(progress * 100).toFixed(0)}% loaded`}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`consumption-report-container mobile-tab-${mobileTab}`}>

      {/* Small Screen View Switcher (Hidden on Desktop via CSS) */}
      <div className="mobile-view-switcher">
        <button
          type="button"
          className={`mobile-view-btn ${mobileTab === 'config' ? 'active' : ''}`}
          onClick={() => setMobileTab('config')}
        >
          <Icons.Settings />
          <span>{intl.get('CONS_SETTINGS_AND_GROUPS') || 'Settings & Groups'}</span>
        </button>
        <button
          type="button"
          className={`mobile-view-btn ${mobileTab === 'report' ? 'active' : ''}`}
          onClick={() => setMobileTab('report')}
        >
          <Icons.BarChart />
          <span>{intl.get('CONS_REPORT_VIEW') || 'Report View'}</span>
        </button>
      </div>

      {/* ── Left Sidebar Configuration (Screen Only) ── */}
      <ResizableSidebar
        className="consumption-sidebar screen-only"
        storageKey="consumption"
        defaultWidth={320}
        minWidth={240}
        maxWidth={540}
      >

        {/* Report Settings */}
        <div className="sidebar-section">
          <div className="sidebar-section-title">{intl.get('CONS_REPORT_SETTINGS') || 'Report Settings'}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div className="sidebar-input-group">
              <span className="sidebar-label">{intl.get('CONS_START_DATE') || 'Start Date'}</span>
              <DatePicker
                className="sidebar-input"
                selected={startDateObj}
                onChange={date => setStartDateStr(date ? formatDateTime(date.getTime()) : '')}
                dateFormat="yyyy-MM-dd HH:mm:ss"
                timeInputLabel={intl.get('GV_START_TIME_COLON') || 'Start Time:'}
                showMonthDropdown
                useShortMonthInDropdown
                showTimeInput
                placeholderText="YYYY-MM-DD HH:mm:ss"
              />
            </div>

            <div className="sidebar-input-group">
              <span className="sidebar-label">{intl.get('CONS_END_DATE') || 'End Date'}</span>
              <DatePicker
                className="sidebar-input"
                selected={endDateObj}
                onChange={date => setEndDateStr(date ? formatDateTime(date.getTime()) : '')}
                dateFormat="yyyy-MM-dd HH:mm:ss"
                timeInputLabel={intl.get('GV_END_TIME_COLON') || 'End Time:'}
                showMonthDropdown
                useShortMonthInDropdown
                showTimeInput
                placeholderText="YYYY-MM-DD HH:mm:ss"
              />
            </div>

            {/* Presets */}
            <div className="sidebar-actions" style={{ marginBottom: 0 }}>
              <button className="sidebar-btn" onClick={() => handlePresetSelect('month')}>{intl.get('CONS_MTD') || 'MTD'}</button>
              <button className="sidebar-btn" onClick={() => handlePresetSelect('year')}>{intl.get('CONS_YTD') || 'YTD'}</button>
              <button className="sidebar-btn" onClick={() => handlePresetSelect('all')}>{intl.get('CONS_ALL_TIME') || 'All Time'}</button>
            </div>

            <div className="sidebar-input-group">
              <span className="sidebar-label">{intl.get('CONS_REPORT_PERIOD_TYPE') || 'Report Period Type'}</span>
              <select
                className="sidebar-select"
                value={period}
                onChange={e => setPeriod(e.target.value)}
              >
                <option value="daily">{intl.get('CONS_DAILY_REPORT') || 'Daily Report'} </option>
                <option value="weekly">{intl.get('CONS_WEEKLY_REPORT') || 'Weekly Report'} </option>
                <option value="monthly">{intl.get('CONS_MONTHLY_REPORT') || 'Monthly Report'} </option>
              </select>
            </div>
          </div>
        </div>

        {/* Pricing / Cost Card */}
        <div className="sidebar-section">
          <div className="sidebar-section-title">{intl.get('CONS_COST_CALCULATOR') || 'Cost Calculator'}</div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <div className="sidebar-input-group" style={{ flex: 1.2 }}>
              <span className="sidebar-label">{intl.get('CONS_PRICE_PER_UNIT') || 'Price / Unit'}</span>
              <input
                type="number"
                step="0.01"
                className="sidebar-input"
                value={costPerUnit}
                onChange={e => setCostPerUnit(parseFloat(e.target.value) || 0)}
              />
            </div>
            <div className="sidebar-input-group" style={{ flex: 0.8 }}>
              <span className="sidebar-label">{intl.get('CONS_CURRENCY') || 'Currency'}</span>
              <input
                type="text"
                className="sidebar-input"
                placeholder="$"
                value={currency}
                onChange={e => setCurrency(e.target.value)}
              />
            </div>
          </div>
        </div>

        {/* Channel Groups Configurator */}
        <div className="sidebar-section" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <div className="sidebar-section-title">{intl.get('CONS_CHANNEL_GROUPS') || 'Channel Groups'}</div>
          <div className="channels-list-scroll" style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, overflowY: 'auto' }}>
            {groups.length === 0 ? (
              <div style={{ fontSize: '11px', color: '#94a3b8', textAlign: 'center', padding: '16px 0' }}>
                {intl.get('CONS_NO_ACTIVE_GROUPS') || 'No active groups. Add one below.'}
              </div>
            ) : (
              <div className="groups-list">
                {groups.map(g => {
                  const isActive = g.id === activeGroupId;
                  const currentTab = groupSidebarTab[g.id] || 'sub';

                  return (
                    <div
                      key={g.id}
                      className={`group-item-card ${isActive ? 'active' : ''}`}
                      onClick={() => setActiveGroupId(g.id)}
                    >
                      <div className="group-card-header">
                        <input
                          type="text"
                          className="group-name-input"
                          value={g.name}
                          onChange={e => handleGroupFieldChange(g.id, 'name', e.target.value)}
                          onClick={e => e.stopPropagation()}
                        />
                        <button
                          className="group-delete-btn"
                          onClick={(e) => handleDeleteGroup(g.id, e)}
                        >
                          <Icons.Trash />
                        </button>
                      </div>

                      <div className="group-tabs" onClick={e => e.stopPropagation()}>
                        <button
                          className={`group-tab-btn ${currentTab === 'sub' ? 'active' : ''}`}
                          onClick={() => setGroupSidebarTab({ ...groupSidebarTab, [g.id]: 'sub' })}
                        >
                          {intl.get('CONS_SUB_BRANCHES') || 'Sub-branches'} (${g.subChannelIds.length})
                        </button>
                        <button
                          className={`group-tab-btn ${currentTab === 'main' ? 'active' : ''}`}
                          onClick={() => setGroupSidebarTab({ ...groupSidebarTab, [g.id]: 'main' })}
                        >
                          {intl.get('CONS_MAIN_CHANNEL') || 'Main Channel'}
                        </button>
                      </div>

                      <div className="group-selector-scroll" onClick={e => e.stopPropagation()}>
                        {currentTab === 'sub' ? (
                          channels.map(ch => {
                            const isSel = g.subChannelIds.includes(ch.channel_id);
                            return (
                              <label key={ch.channel_id} className="channel-selector-row">
                                <input
                                  type="checkbox"
                                  checked={isSel}
                                  onChange={() => toggleSubChannelSelection(g.id, ch.channel_id)}
                                  style={{ margin: 0 }}
                                />
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {ch.logic_channel_description || `Ch${ch.channel_id}`}
                                </span>
                              </label>
                            );
                          })
                        ) : (
                          <>
                            <label className="channel-selector-row">
                              <input
                                type="radio"
                                name={`main_${g.id}`}
                                checked={g.mainChannelId === null}
                                onChange={() => handleGroupFieldChange(g.id, 'mainChannelId', null)}
                                style={{ margin: 0 }}
                              />
                              <span style={{ fontStyle: 'italic', color: '#64748b' }}>{intl.get('CONS_NONE') || 'None'}</span>
                            </label>
                            {channels.map(ch => (
                              <label key={ch.channel_id} className="channel-selector-row">
                                <input
                                  type="radio"
                                  name={`main_${g.id}`}
                                  checked={g.mainChannelId === ch.channel_id}
                                  onChange={() => handleGroupFieldChange(g.id, 'mainChannelId', ch.channel_id)}
                                  style={{ margin: 0 }}
                                />
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {ch.logic_channel_description || `Ch${ch.channel_id}`}
                                </span>
                              </label>
                            ))}
                          </>
                        )}
                      </div>

                      <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: '#475569' }} onClick={e => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          id={`sum_toggle_${g.id}`}
                          checked={g.needsSum}
                          onChange={e => handleGroupFieldChange(g.id, 'needsSum', e.target.checked)}
                          style={{ margin: 0 }}
                        />
                        <label htmlFor={`sum_toggle_${g.id}`} style={{ cursor: 'pointer', fontWeight: 600 }}>
                          {intl.get('CONS_INCLUDE_SUBTOTAL_SUM') || 'Include Group Sub-total Sum'}
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <button className="sidebar-add-group-btn" onClick={handleAddGroup}>
              <Icons.Plus /> {intl.get('CONS_ADD_CHANNEL_GROUP') || 'Add Channel Group'}
            </button>
          </div>
        </div>

        {/* Small Screen Apply Button */}
        <div className="mobile-apply-bar">
          <button
            type="button"
            className="mobile-apply-btn"
            onClick={() => setMobileTab('report')}
          >
            {intl.get('CONS_APPLY_VIEW_REPORT') || 'Apply & View Report'}
          </button>
        </div>

      </ResizableSidebar>

      {/* ── Right Main Analysis View ── */}
      <div className="consumption-main-content">

        {/* ── SCREEN VIEW (Interactive single-chart view + full table) ── */}
        <div ref={reportContentRef} className="screen-only" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>

          <div className="report-header">
            <div className="report-title-section">
              <h1 className="report-main-title">{intl.get('CONS_REPORT_TITLE') || 'Energy & Consumption Report'}</h1>
              {activeGroup ? (
                <p className="report-subtitle">
                  {intl.get('CONS_ANALYZING_GROUP_PREFIX') || 'Analyzing Group'} <strong>{activeGroup.name}</strong> {intl.get('CONS_OVER_INTERVALS', {
                    period: period === 'daily'
                      ? (intl.get('CONS_PERIOD_DAILY_DESC') || 'Daily (Hourly points)')
                      : period === 'weekly'
                        ? (intl.get('CONS_PERIOD_WEEKLY_DESC') || 'Weekly (7 day points)')
                        : (intl.get('CONS_PERIOD_MONTHLY_DESC') || 'Monthly (31 day points)')
                  }) || `over ${period === 'daily' ? 'Daily (Hourly points)' : period === 'weekly' ? 'Weekly (7 day points)' : 'Monthly (31 day points)'} intervals.`}
                </p>
              ) : (
                <p className="report-subtitle">{intl.get('CONS_SELECT_GROUP_PROMPT') || 'Please select or configure a channel group on the left side.'}</p>
              )}
            </div>

            {activeGroup && pages.length > 0 && (
              <button
                className="export-pdf-btn"
                onClick={handleExportPdf}
                disabled={exportingPdf}
                style={{
                  background: 'var(--brand-primary, linear-gradient(135deg, #00ac86 0%, #007d61 100%))',
                  color: '#ffffff',
                  border: 'none',
                  padding: '10px 20px',
                  borderRadius: 'var(--brand-btn-radius, 8px)',
                  fontSize: '13px',
                  fontWeight: '700',
                  cursor: exportingPdf ? 'wait' : 'pointer',
                  opacity: exportingPdf ? 0.75 : 1,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  boxShadow: '0 4px 12px rgba(0, 172, 134, 0.2)',
                  transition: 'all 0.2s ease',
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                  <polyline points="14 2 14 8 20 8"></polyline>
                  <line x1="16" y1="13" x2="8" y2="13"></line>
                  <line x1="16" y1="17" x2="8" y2="17"></line>
                  <polyline points="10 9 9 9 8 9"></polyline>
                </svg>
                {exportingPdf ? 'Exporting...' : (intl.get('COMP_EXPORT_PDF') || 'Export PDF')}
              </button>
            )}
          </div>

          {!activeGroup ? (
            <div className="empty-state-container">
              <Icons.Chart />
              <div className="empty-state-title">{intl.get('CONS_NO_GROUP_CONFIGURED') || 'No Group Configured'}</div>
              <div className="empty-state-desc">
                {intl.get('CONS_NO_GROUP_DESC') || 'Please click "Add Channel Group" in the sidebar configurator and select some sub-channels to visualize your consumption stats.'}
              </div>
            </div>
          ) : pages.length === 0 ? (
            <div className="empty-state-container">
              <Icons.Chart />
              <div className="empty-state-title">{intl.get('CONS_NO_DATA_IN_SCOPE') || 'No Data in Selected Scope'}</div>
              <div className="empty-state-desc">
                {intl.get('CONS_NO_DATA_DESC') || 'Please expand your date filters or choose a date range containing valid logging time points.'}
              </div>
            </div>
          ) : (
            <>
              {/* Active Chart Header & Pagination */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f8fafc', padding: '10px 16px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <span style={{ fontSize: '14px', fontWeight: '800', color: '#0f172a' }}>
                  {intl.get('CONS_ACTIVE_CHART') || 'Active Chart:'} {activePage.label} <span style={{ fontWeight: 'normal', color: '#64748b', fontSize: '12px', marginLeft: '8px' }}>({formatDateRange(activePage.startMs, activePage.endMs)})</span>
                </span>

                {/* Page Navigation only for the chart */}
                <div className="pagination-controls" style={{ padding: '2px 8px', border: 'none', boxShadow: 'none', background: 'transparent' }}>
                  <button
                    className="pagination-btn"
                    disabled={activePageIndex === 0}
                    onClick={() => setActivePageIndex(activePageIndex - 1)}
                  >
                    <Icons.ChevronLeft /> {intl.get('CONS_PREV') || 'Prev'}
                  </button>
                  <span className="pagination-text" style={{ fontSize: '11px' }}>
                    {intl.get('CONS_PAGE_OF', { current: activePageIndex + 1, total: pages.length }) || `Page ${activePageIndex + 1} of ${pages.length}`}
                  </span>
                  <button
                    className="pagination-btn"
                    disabled={activePageIndex === pages.length - 1}
                    onClick={() => setActivePageIndex(activePageIndex + 1)}
                  >
                    {intl.get('NEXT') || 'Next'} <Icons.ChevronRight />
                  </button>
                </div>
              </div>

              {/* Profile Chart Card */}
              <div className="chart-card">
                <h2 className="card-title">{intl.get('CONS_PROFILE_CHART') || 'Consumption Profile Chart'}</h2>
                <ConsumptionChart
                  page={activePage}
                  activeGroup={activeGroup}
                  allRows={allRows}
                  channels={channels}
                  costPerUnit={costPerUnit}
                  currency={currency}
                  reportUnit={reportUnit}
                  height={340} // Spaced out for beautiful dashboard render
                  seriesColors={seriesColors}
                  onChangeSeriesColors={handleChangeSeriesColors}
                />
              </div>

              {/* Data Table Card (lists all data continuously) */}
              {fullReportData && (
                <div className="table-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h2 className="card-title">{intl.get('CONS_FULL_PERIOD_TABLE') || 'Full Period Consumption Data Table'}</h2>
                    <span style={{ fontSize: '11px', color: '#64748b', fontWeight: '600' }}>{intl.get('CONS_CONTINUOUS_LIST_SUBTITLE') || 'Continuous list of all intervals in report range'}</span>
                  </div>

                  <div className="report-table-wrapper">
                    <table className="report-table">
                      <thead>
                        <tr>
                          <th rowSpan={2} className="split-col" style={{ verticalAlign: 'middle' }}>
                            {intl.get('INTERVAL') || 'Interval'}
                          </th>
                          {(() => {
                            const subCols = fullReportData.columns.filter(c => !c.isMain);
                            const mainCols = fullReportData.columns.filter(c => c.isMain);
                            return (
                              <>
                                {subCols.length > 0 && (
                                  <th
                                    colSpan={subCols.length}
                                    className="group-header-cell split-col"
                                    style={{ textAlign: 'center' }}
                                  >
                                    {intl.get('CONS_SUB_BRANCHES') || 'Sub-branches'} ({activeGroup ? activeGroup.name : ''})
                                  </th>
                                )}
                                {mainCols.length > 0 && (
                                  <th
                                    colSpan={mainCols.length}
                                    className="group-header-cell"
                                    style={{ textAlign: 'center' }}
                                  >
                                    {intl.get('CONS_MAIN_CHANNEL') || 'Main Channel'}
                                  </th>
                                )}
                              </>
                            );
                          })()}
                        </tr>
                        <tr>
                          {(() => {
                            const subCols = fullReportData.columns.filter(c => !c.isMain);
                            const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                            return fullReportData.columns.map(col => {
                              const isSplit = col.key === lastSubKey;
                              return (
                                <th
                                  key={col.key}
                                  className={isSplit ? 'split-col' : ''}
                                  style={{ fontWeight: 600 }}
                                >
                                  {col.label} {col.unit ? `(${col.unit})` : ''}
                                </th>
                              );
                            });
                          })()}
                        </tr>
                      </thead>
                      <tbody>
                        {fullReportData.rows.map((row, rIdx) => {
                          const subCols = fullReportData.columns.filter(c => !c.isMain);
                          const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                          return (
                            <tr key={rIdx}>
                              <td className="split-col"><strong>{row.label}</strong></td>
                              {fullReportData.columns.map(col => {
                                const val = row.values[col.key];
                                const isSplit = col.key === lastSubKey;
                                return (
                                  <td key={col.key} className={isSplit ? 'split-col' : ''}>
                                    {val !== null && val !== undefined
                                      ? val.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 3 })
                                      : '-'}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}

                        {/* Footer Total */}
                        <tr className="footer-total-row">
                          <td className="split-col">{intl.get('CONS_TOTAL_SUM') || 'Total Sum'}</td>
                          {(() => {
                            const subCols = fullReportData.columns.filter(c => !c.isMain);
                            const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                            return fullReportData.columns.map(col => {
                              const val = fullReportData.totals[col.key];
                              const isSplit = col.key === lastSubKey;
                              return (
                                <td key={col.key} className={isSplit ? 'split-col' : ''}>
                                  {val !== null && val !== undefined
                                    ? val.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })
                                    : '-'}
                                </td>
                              );
                            });
                          })()}
                        </tr>

                        <tr className="footer-avg-row">
                          <td className="split-col">{intl.get('CONS_AVG_RATE_PER_HOUR') || 'Avg. Rate / Hour'}</td>
                          {(() => {
                            const subCols = fullReportData.columns.filter(c => !c.isMain);
                            const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                            return fullReportData.columns.map(col => {
                              const val = fullReportData.averages[col.key];
                              const isSplit = col.key === lastSubKey;
                              return (
                                <td key={col.key} className={isSplit ? 'split-col' : ''}>
                                  {val !== null && val !== undefined
                                    ? `${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${col.unit ? `${col.unit}/h` : ''}`
                                    : '-'}
                                </td>
                              );
                            });
                          })()}
                        </tr>

                        <tr className="footer-cost-row">
                          <td className="split-col">{intl.get('CONS_EST_COST') || 'Est. Cost'} ({currency})</td>
                          {(() => {
                            const subCols = fullReportData.columns.filter(c => !c.isMain);
                            const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                            return fullReportData.columns.map(col => {
                              const val = fullReportData.costs[col.key];
                              const isSplit = col.key === lastSubKey;
                              return (
                                <td key={col.key} className={isSplit ? 'split-col' : ''}>
                                  {val !== null && val !== undefined
                                    ? `${currency} ${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                    : '-'}
                                </td>
                              );
                            });
                          })()}
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* ── PRINT VIEW (sequential list of all charts one-by-one + full table, NO empty page, full size charts) ── */}
        {activeGroup && pages.length > 0 && fullReportData && (
          <div className="print-only" style={{ display: 'flex', flexDirection: 'column', gap: '30px', width: '100%' }}>

             {/* Title Header Card */}
            <div style={{ borderBottom: '1px solid #cbd5e1', paddingBottom: '6px', marginBottom: '8px', textAlign: 'center' }}>
              <h1 style={{ margin: 0, fontSize: '18px', fontWeight: '800', color: '#0f172a' }}>{intl.get('CONS_REPORT_TITLE') || 'Energy & Consumption Report'}</h1>
              <p style={{ margin: '4px 0 0 0', fontSize: '11px', color: '#475569', fontWeight: 600 }}>
                {intl.get('CONS_PRINT_GROUP') || 'Group'}: {activeGroup.name} | {intl.get('CONS_PRINT_PERIOD') || 'Period'}: {period.toUpperCase()} | {intl.get('CONS_PRINT_RANGE') || 'Range'}: {formatDateTime(startMs)} {intl.get('CONS_PRINT_TO') || 'to'} {formatDateTime(Math.max(startMs, endMs - 1))}
              </p>
            </div>

            {/* List all charts one-by-one sequentially - Maximized and spaced out */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '30px' }}>
              {pages.map((p, idx) => (
                <div key={p.label} className="chart-card" style={{ pageBreakInside: 'avoid', padding: '16px' }}>
                  <h3 style={{ margin: '0 0 12px 0', fontSize: '14px', color: '#0f172a', fontWeight: '800' }}>
                    {intl.get('CONS_PROFILE_CHART') || 'Consumption Profile Chart'} - {p.label} <span style={{ fontWeight: 'normal', color: '#64748b', fontSize: '12px', marginLeft: '8px' }}>({formatDateRange(p.startMs, p.endMs)})</span>
                  </h3>
                  <ConsumptionChart
                    page={p}
                    activeGroup={activeGroup}
                    allRows={allRows}
                    channels={channels}
                    costPerUnit={costPerUnit}
                    currency={currency}
                    reportUnit={reportUnit}
                    height={420} // Compacted beautifully to fit alongside print title on page 1!
                    isPrint={true}
                    seriesColors={seriesColors}
                  />
                </div>
              ))}
            </div>

            {/* The single continuous data table */}
            <div className="table-card" style={{ pageBreakInside: 'avoid', marginTop: '10px' }}>
              <h2 className="card-title">{intl.get('CONS_PRINT_TABLE_TITLE') || 'Full Period Periodic Consumption Table Data'}</h2>
              <div className="report-table-wrapper" style={{ overflowX: 'visible' }}>
                <table className="report-table" style={{ width: '100%', tableLayout: 'auto' }}>
                  <thead>
                    <tr>
                      <th rowSpan={2} className="split-col" style={{ verticalAlign: 'middle' }}>
                        {intl.get('INTERVAL') || 'Interval'}
                      </th>
                      {(() => {
                        const subCols = fullReportData.columns.filter(c => !c.isMain);
                        const mainCols = fullReportData.columns.filter(c => c.isMain);
                        return (
                          <>
                            {subCols.length > 0 && (
                              <th
                                colSpan={subCols.length}
                                className="group-header-cell split-col"
                                style={{ textAlign: 'center' }}
                              >
                                {intl.get('CONS_SUB_BRANCHES') || 'Sub-branches'} ({activeGroup ? activeGroup.name : ''})
                              </th>
                            )}
                            {mainCols.length > 0 && (
                              <th
                                colSpan={mainCols.length}
                                className="group-header-cell"
                                style={{ textAlign: 'center' }}
                              >
                                {intl.get('CONS_MAIN_CHANNEL') || 'Main Channel'}
                              </th>
                            )}
                          </>
                        );
                      })()}
                    </tr>
                    <tr>
                      {(() => {
                        const subCols = fullReportData.columns.filter(c => !c.isMain);
                        const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                        return fullReportData.columns.map(col => {
                          const isSplit = col.key === lastSubKey;
                          return (
                            <th
                              key={col.key}
                              className={isSplit ? 'split-col' : ''}
                              style={{ fontWeight: 600 }}
                            >
                              {col.label} {col.unit ? `(${col.unit})` : ''}
                            </th>
                          );
                        });
                      })()}
                    </tr>
                  </thead>
                  <tbody>
                    {fullReportData.rows.map((row, rIdx) => {
                      const subCols = fullReportData.columns.filter(c => !c.isMain);
                      const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                      return (
                        <tr key={rIdx}>
                          <td className="split-col"><strong>{row.label}</strong></td>
                          {fullReportData.columns.map(col => {
                            const val = row.values[col.key];
                            const isSplit = col.key === lastSubKey;
                            return (
                              <td key={col.key} className={isSplit ? 'split-col' : ''}>
                                {val !== null && val !== undefined
                                  ? val.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 3 })
                                  : '-'}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}

                    {/* Footer Total */}
                    <tr className="footer-total-row">
                      <td className="split-col">{intl.get('CONS_TOTAL_SUM') || 'Total Sum'}</td>
                      {(() => {
                        const subCols = fullReportData.columns.filter(c => !c.isMain);
                        const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                        return fullReportData.columns.map(col => {
                          const val = fullReportData.totals[col.key];
                          const isSplit = col.key === lastSubKey;
                          return (
                            <td key={col.key} className={isSplit ? 'split-col' : ''}>
                              {val !== null && val !== undefined
                                ? val.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })
                                : '-'}
                            </td>
                          );
                        });
                      })()}
                    </tr>

                    <tr className="footer-avg-row">
                      <td className="split-col">{intl.get('CONS_AVG_RATE_PER_HOUR') || 'Avg. Rate / Hour'}</td>
                      {(() => {
                        const subCols = fullReportData.columns.filter(c => !c.isMain);
                        const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                        return fullReportData.columns.map(col => {
                          const val = fullReportData.averages[col.key];
                          const isSplit = col.key === lastSubKey;
                          return (
                            <td key={col.key} className={isSplit ? 'split-col' : ''}>
                              {val !== null && val !== undefined
                                ? `${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${col.unit ? `${col.unit}/h` : ''}`
                                : '-'}
                            </td>
                          );
                        });
                      })()}
                    </tr>

                    <tr className="footer-cost-row">
                      <td className="split-col">{intl.get('CONS_EST_COST') || 'Est. Cost'} ({currency})</td>
                      {(() => {
                        const subCols = fullReportData.columns.filter(c => !c.isMain);
                        const lastSubKey = subCols.length > 0 ? subCols[subCols.length - 1].key : null;
                        return fullReportData.columns.map(col => {
                          const val = fullReportData.costs[col.key];
                          const isSplit = col.key === lastSubKey;
                          return (
                            <td key={col.key} className={isSplit ? 'split-col' : ''}>
                              {val !== null && val !== undefined
                                ? `${currency} ${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                : '-'}
                            </td>
                          );
                        });
                      })()}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

          </div>
        )}

      </div>
    </div>
  );
}
