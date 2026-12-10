/**
 * CompressorAnalyze.jsx
 *
 * Port of the CAA desktop app's statistics report & configuration dialogs to the web.
 * Supports:
 *   - Flow Analyses (flow-only multi-channel mode)
 *   - Compressor Analyses (Load/Unload & Variable Frequency with optional per-compressor flow)
 *   - System Analyses (y (x) side-by-side comparison of main system flow sensor vs compressor sum)
 *   - O(1)-memory streaming page-by-page execution (`createStreamingAnalyzer`)
 *   - Dual Peak/Off-Peak electricity tariff, global Flow Unit selector, custom 8-point VFD curve,
 *     Copy Settings To, Power Meter A+kW pairing, environmental Pressure/Dew-Point extremes,
 *     and interactive D3 ThresholdPickerDialog.
 */

import React, { useState, useEffect, useRef } from 'react';
import * as d3 from 'd3';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import intl from 'react-intl-universal';
import TestAPI from '../../api/TestAPI';
import { getBrandConfig } from '../../util/brand';
import { getDefaultUnitResolution, resolveChannelResolution } from '../../util/resolution';
import {
  COMPRESSOR_TYPE_LOAD_UNLOAD,
  COMPRESSOR_TYPE_VARIABLE_FREQUENCY,
  UNLOAD_THRESHOLD_RATIO,
  discoverCompressorsFromChannels,
  validateVFCurve,
} from '../../analysis/CompressorEngine.js';
import {
  validateDualTariff,
  classifyChannel,
  recomputeReportFromSnapshot,
} from '../../analysis/LeakEngine.js';
import {
  AIR_DELIVERY_UNIT,
  convertFlowRate,
} from '../../analysis/MeasurementUnit.js';
import AnalysisStore from '../../analysis/AnalysisStore.js';
import TauriSutoAPI from '../../api/TauriSutoAPI.js';
import AnalyzeWorkerClient from '../../analysis/AnalyzeWorkerClient.js';
import { exportReportToPdf } from '../../util/reportPdfExport.js';
import { renderMainTrendGraphCanvas } from '../../util/reportTrendGraph.js';
import AnalyzeTrendChart from './AnalyzeTrendChart.jsx';
import ThresholdPickerDialog from './ThresholdPickerDialog.jsx';
import ReportSetupDialog from './ReportSetupDialog.jsx';
import ReportCoverPage from './ReportCoverPage.jsx';
import ResizableSidebar from '../../components/ResizableSidebar.jsx';
import './Analyze.css';

// Material-UI dialog and form components (line-by-line imports per GEMINI.md)
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import FormControl from '@mui/material/FormControl';
import InputLabel from '@mui/material/InputLabel';
import Switch from '@mui/material/Switch';
import FormControlLabel from '@mui/material/FormControlLabel';

// ── SVG Icons ────────────────────────────────────────────────────────────────

const Icons = {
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
  Clock: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10"></circle>
      <polyline points="12 6 12 12 16 14"></polyline>
    </svg>
  ),
  Droplet: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"></path>
    </svg>
  ),
  FlowWave: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 12c2-4 4-4 6 0s4 4 6 0 4-4 6 0"></path>
      <path d="M2 17c2-4 4-4 6 0s4 4 6 0 4-4 6 0"></path>
    </svg>
  ),
  Compressor: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3"></circle>
      <path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"></path>
    </svg>
  ),
};

// ── Helpers ──────────────────────────────────────────────────────────────────

const NO_LEAK_DASH = '---';
const SHOW_ANALYSIS_JSON_ACTIONS = false;

const notifyApp = (title, message, type = 'info') => {
  if (typeof window !== 'undefined' && typeof window.showAppNotification === 'function') {
    window.showAppNotification(title, message, type);
  }
};

const fmt = (n, decimals = 1) => {
  if (n == null || !isFinite(n)) return '—';
  return Number(n).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
};

const fmtHrs = (h) => fmt(h, 1) + ' h';
const fmtKwh = (k) => fmt(k, 1) + ' kWh';
const fmtPct = (p) => (p * 100).toFixed(1) + '%';
const fmtFlow = (v, res = 2) => fmt(v, typeof res === 'number' ? Math.max(0, Math.min(6, res)) : 2);
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

const formatDateTime = (ms) => {
  if (!ms || !isFinite(ms)) return '';
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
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

const CHART_COLORS = ['#00ac86', '#f59e0b', '#ef4444', '#3b82f6', '#8b5cf6', '#ec4899'];

// ── Main Component ───────────────────────────────────────────────────────────

export default function CompressorAnalyze() {
  const [compressors, setCompressors] = useState([]);
  const [systemResult, setSystemResult] = useState(null);
  const [systemFlowResult, setSystemFlowResult] = useState(null);
  const [systemComparison, setSystemComparison] = useState(null);
  const [flowReport, setFlowReport] = useState(null);
  const [envStats, setEnvStats] = useState(null);

  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState(null);

  // Global settings (shared across all CSD files via AnalysisStore)
  const initialGlobal = AnalysisStore.getGlobalSettings();

  // Analyze mode: 'flow' | 'compressor' | 'system'
  const [analyzeMode, setAnalyzeMode] = useState('compressor');
  const [airDeliveryUnit, setAirDeliveryUnit] = useState(initialGlobal.airDeliveryUnit);

  // Discovered channels
  const [flowChannels, setFlowChannels] = useState([]);
  const [hasElecChannels, setHasElecChannels] = useState(false);
  const [channelsReady, setChannelsReady] = useState(false);
  const [selectedFlowChannelIds, setSelectedFlowChannelIds] = useState([]);
  const [systemFlowChannelId, setSystemFlowChannelId] = useState(null);

  // Pricing & Electricity Tariff Settings (Global — Flat or Dual Time-of-Use)
  const [currency, setCurrency] = useState(initialGlobal.currency);
  const [costPerM3, setCostPerM3] = useState(initialGlobal.costPerM3);
  const [energyCost, setEnergyCost] = useState(initialGlobal.energyCost);
  const [dualTariff, setDualTariff] = useState(initialGlobal.dualTariff);
  const [tariff1StartHour, setTariff1StartHour] = useState(initialGlobal.tariff1StartHour);
  const [tariff1EndHour, setTariff1EndHour] = useState(initialGlobal.tariff1EndHour);
  const [tariff1Cost, setTariff1Cost] = useState(initialGlobal.tariff1Cost);
  const [tariff2StartHour, setTariff2StartHour] = useState(initialGlobal.tariff2StartHour);
  const [tariff2EndHour, setTariff2EndHour] = useState(initialGlobal.tariff2EndHour);
  const [tariff2Cost, setTariff2Cost] = useState(initialGlobal.tariff2Cost);

  // Electrical & Audit Parameters (Global except per-file leakThreshold & time period)
  const [voltage, setVoltage] = useState(initialGlobal.voltage);
  const [leakThreshold, setLeakThreshold] = useState(0);
  const [co2PerKwh, setCo2PerKwh] = useState(initialGlobal.co2PerKwh);
  const [showCO2, setShowCO2] = useState(initialGlobal.showCO2);
  const [workHourPerYear, setWorkHourPerYear] = useState(initialGlobal.workHourPerYear);
  const [pdfOrientation, setPdfOrientation] = useState(initialGlobal.pdfOrientation || 'landscape');
  const [includeCoverPage, setIncludeCoverPage] = useState(initialGlobal.includeCoverPage !== false);
  const [includeTrendGraph, setIncludeTrendGraph] = useState(initialGlobal.includeTrendGraph !== false);
  const [serviceCompany, setServiceCompany] = useState(initialGlobal.serviceCompany || {});
  const [customerCompany, setCustomerCompany] = useState({});
  const [commentTitle, setCommentTitle] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [reportSetupOpen, setReportSetupOpen] = useState(false);
  const [startTimeStr, setStartTimeStr] = useState('');
  const [stopTimeStr, setStopTimeStr] = useState('');
  const [fileTimeRange, setFileTimeRange] = useState(null);
  const autoRanRef = useRef(false);

  const fmtCost = (c) => (currency || '\u20AC') + fmt(c, 2);

  // Compressor Config Modal Dialog state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editingCompressors, setEditingCompressors] = useState([]);
  const [selectedCompIdx, setSelectedCompIdx] = useState(0);
  const [copyTargetValue, setCopyTargetValue] = useState('all');
  const [thresholdPickerOpen, setThresholdPickerOpen] = useState(false);

  // Mobile view switcher ('config' | 'report') & Report detail density ('compact' | 'detailed')
  const [mobileTab, setMobileTab] = useState('config');
  const [reportDetailMode, setReportDetailMode] = useState('compact');
  const [exportingPdf, setExportingPdf] = useState(false);
  const [allChannels, setAllChannels] = useState([]);
  const [scanSnapshot, setScanSnapshot] = useState(null);
  const [snapshotConfig, setSnapshotConfig] = useState(null);
  const [annotations, setAnnotations] = useState([]);
  const [curveColors, setCurveColors] = useState({});
  const abortRef = useRef(null);
  const runIdRef = useRef(0);
  const trendChartRef = useRef(null);

  // Refs for d3 charts & printable report container
  const pieRef = useRef(null);
  const barRef = useRef(null);
  const flowBarRef = useRef(null);
  const reportContentRef = useRef(null);
  const coverPageRef = useRef(null);
  const importJsonRef = useRef(null);

  useEffect(() => {
    if (!scanSnapshot) return;
    const tariff = dualTariff ? {
      dualTariff,
      tariff1StartHour,
      tariff1EndHour,
      tariff1Cost,
      tariff2StartHour,
      tariff2EndHour,
      tariff2Cost,
    } : null;
    const out = recomputeReportFromSnapshot(scanSnapshot, {
      energyCostPerKwh: energyCost,
      tariff,
      airUnitCost: costPerM3,
      co2EmissionPerKWh: co2PerKwh,
      workHourPerYear,
      targetFlowUnit: airDeliveryUnit,
      leakThreshold,
    });
    if (!out) return;
    setEnvStats(out.envStats);
    if (out.mode === 'flow') {
      setFlowReport(out.flowReport);
      setSystemResult(null);
      setSystemFlowResult(null);
      setSystemComparison(null);
    } else {
      setCompressors((previous) => {
        const selectedById = new Map(out.compressors.map((c) => [c.getInputChannelId(), c]));
        return previous.map((c) => selectedById.get(c.getInputChannelId()) || c);
      });
      setSystemResult(out.system);
      setSystemFlowResult(out.systemFlow);
      setSystemComparison(out.systemComparison);
      setFlowReport(null);
    }
  }, [scanSnapshot, energyCost, dualTariff, tariff1StartHour, tariff1EndHour, tariff1Cost,
    tariff2StartHour, tariff2EndHour, tariff2Cost, costPerM3, co2PerKwh,
    workHourPerYear, airDeliveryUnit, leakThreshold]);

  // Draw compressor charts when results change
  useEffect(() => {
    if (analyzeMode !== 'flow' && systemResult && compressors.length > 0) {
      drawPieChart();
      drawBarChart();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analyzeMode, systemResult, compressors]);

  // Draw flow-channel bar chart in 'flow' mode
  useEffect(() => {
    if (analyzeMode === 'flow' && flowReport && flowReport.channels.length > 0) {
      drawFlowBarChart();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analyzeMode, flowReport]);

  // Auto-persist global preferences across all CSD files
  useEffect(() => {
    AnalysisStore.saveGlobalSettings({
      currency,
      costPerM3,
      energyCost,
      dualTariff,
      tariff1StartHour,
      tariff1EndHour,
      tariff1Cost,
      tariff2StartHour,
      tariff2EndHour,
      tariff2Cost,
      voltage,
      co2PerKwh,
      showCO2,
      workHourPerYear,
      airDeliveryUnit,
      pdfOrientation,
      includeCoverPage,
      includeTrendGraph,
      serviceCompany,
    });
  }, [
    currency, costPerM3, energyCost, dualTariff,
    tariff1StartHour, tariff1EndHour, tariff1Cost,
    tariff2StartHour, tariff2EndHour, tariff2Cost,
    voltage, co2PerKwh, showCO2, workHourPerYear,
    airDeliveryUnit, pdfOrientation, includeCoverPage, includeTrendGraph, serviceCompany,
  ]);

  // Discover channels & hydrate per-file AnalysisStore state for the active file
  useEffect(() => {
    let cancelled = false;
    if (!TestAPI.isFileLoaded || !TestAPI.isFileLoaded()) return undefined;

    const fileKey = (TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || '';
    const saved = fileKey ? AnalysisStore.getAnalysisState(fileKey) : null;

    if (saved) {
      if (saved.analyzeMode) setAnalyzeMode(saved.analyzeMode);
      if (saved.leakThreshold != null) setLeakThreshold(saved.leakThreshold);
      if (saved.startTimeStr) setStartTimeStr(saved.startTimeStr);
      if (saved.stopTimeStr) setStopTimeStr(saved.stopTimeStr);
      if (saved.systemFlowChannelId != null) setSystemFlowChannelId(saved.systemFlowChannelId);
      if (Array.isArray(saved.selectedFlowChannelIds) && saved.selectedFlowChannelIds.length > 0) {
        setSelectedFlowChannelIds(saved.selectedFlowChannelIds);
      }
      if (Array.isArray(saved.compressors) && saved.compressors.length > 0) {
        setCompressors(saved.compressors);
      }
      if (saved.customerCompany) setCustomerCompany(saved.customerCompany);
      if (saved.commentTitle != null) setCommentTitle(saved.commentTitle);
      if (saved.commentBody != null) setCommentBody(saved.commentBody);
      if (Array.isArray(saved.annotations)) setAnnotations(saved.annotations);
      if (saved.curveColors && typeof saved.curveColors === 'object' && !Array.isArray(saved.curveColors)) {
        setCurveColors(saved.curveColors);
      }
    }

    let initStartStr = saved?.startTimeStr || '';
    let initStopStr = saved?.stopTimeStr || '';
    if (TestAPI.getFileTimeRange) {
      const range = TestAPI.getFileTimeRange();
      if (range && range.start && range.stop) {
        setFileTimeRange({ start: range.start, stop: range.stop });
        const defRange = AnalysisStore.computeDefaultAnalysisRange(range.start, range.stop);
        if (!initStartStr) initStartStr = formatDateTime(defRange.startMs);
        if (!initStopStr) initStopStr = formatDateTime(defRange.stopMs);
        setStartTimeStr((prev) => prev || initStartStr);
        setStopTimeStr((prev) => prev || initStopStr);
      }
    }

    TestAPI.getChannels((res) => {
      if (cancelled) return;
      const chs = res ? res.logging_chs || [] : [];
      setAllChannels(chs);
      const flows = chs.filter((ch) => classifyChannel(ch.unit_in_ascii) === 'flow');
      const elecCount = chs.filter((ch) => {
        const kind = classifyChannel(ch.unit_in_ascii);
        return kind === 'current' || kind === 'power';
      }).length;

      setFlowChannels(flows);
      setHasElecChannels(elecCount > 0);
      setChannelsReady(true);

      const initSysFlowId = saved?.systemFlowChannelId ?? (flows.length > 0 ? flows[0].channel_id : null);
      const initFlowIds = (Array.isArray(saved?.selectedFlowChannelIds) && saved.selectedFlowChannelIds.length > 0)
        ? saved.selectedFlowChannelIds
        : flows.map((f) => f.channel_id);

      if (flows.length > 0) {
        setSystemFlowChannelId((prev) => prev ?? initSysFlowId);
        setSelectedFlowChannelIds((prev) => (prev.length > 0 ? prev : initFlowIds));
      }

      const isModeSupported = (m) => (
        m === 'flow' ? flows.length > 0
          : m === 'system' ? (elecCount > 0 && flows.length > 0)
            : elecCount > 0
      );
      let initMode = saved?.analyzeMode && isModeSupported(saved.analyzeMode)
        ? saved.analyzeMode
        : (elecCount > 0 ? 'compressor' : (flows.length > 0 ? 'flow' : 'compressor'));
      setAnalyzeMode(initMode);

      // Automatically run initial analysis over the default 1-2 week window so the report is populated immediately
      if (!autoRanRef.current && (elecCount > 0 || flows.length > 0)) {
        autoRanRef.current = true;
        const initComps = (Array.isArray(saved?.compressors) && saved.compressors.length > 0)
          ? saved.compressors
          : null;
        runAnalysis(initComps, {
          mode: initMode,
          startTimeStr: initStartStr,
          stopTimeStr: initStopStr,
          systemFlowChannelId: initSysFlowId,
          selectedFlowChannelIds: initFlowIds,
          leakThreshold: saved?.leakThreshold ?? 0,
        });
      }
    });

    const unsub = AnalysisStore.subscribe((evt) => {
      if (cancelled) return;
      if (evt.fileKey !== (fileKey || '__default__')) return;
      if (evt.type === 'clear') {
        setCompressors([]);
        setSystemResult(null);
        setSystemFlowResult(null);
        setSystemComparison(null);
        setFlowReport(null);
        setLeakThreshold(0);
        setCurveColors({});
      } else if (evt.type === 'update' && evt.state && evt.state.leakThreshold != null) {
        setLeakThreshold(evt.state.leakThreshold);
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  const persistCurrentAnalysisState = (overrides = {}) => {
    const fileKey = (TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || '';
    if (!fileKey) return;
    AnalysisStore.saveAnalysisState(fileKey, {
      hasAnalysis: true,
      analyzeMode,
      leakThreshold,
      startTimeStr,
      stopTimeStr,
      systemFlowChannelId,
      selectedFlowChannelIds,
      compressors,
      customerCompany,
      commentTitle,
      commentBody,
      annotations,
      ...overrides,
    });
  };

  const handleCurveColorsChange = (nextColors) => {
    setCurveColors(nextColors);
    const fileKey = (TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || '';
    if (fileKey) AnalysisStore.saveAnalysisState(fileKey, { curveColors: nextColors, leakThreshold });
  };

  const downloadTextFile = async (filename, text, mimeType) => {
    const bytes = new TextEncoder().encode(text);
    if (TauriSutoAPI.isAvailable?.()) {
      const saved = await TauriSutoAPI.saveBinaryFile(filename, bytes);
      if (!saved) throw new Error('Save cancelled.');
      return;
    }
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const handleExportJson = async () => {
    const fileKey = (TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || '';
    try {
      const json = AnalysisStore.exportAnalysisJson(fileKey);
      if (!json) throw new Error('No saved analysis state.');
      await downloadTextFile(`${fileKey || 'analysis'}.s4a-analyze.json`, json, 'application/json');
      notifyApp(intl.get('COMP_EXPORT_JSON') || 'Export JSON', 'Analysis exported.', 'success');
    } catch (e) {
      notifyApp(intl.get('COMP_EXPORT_JSON') || 'Export JSON', e.message, 'error');
    }
  };

  const handleImportJson = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const fileKey = (TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || '';
    try {
      const text = await file.text();
      const state = AnalysisStore.importAnalysisJson(fileKey, text);
      if (state?.leakThreshold != null) setLeakThreshold(state.leakThreshold);
      if (state?.compressors) setCompressors(state.compressors);
      if (Array.isArray(state?.annotations)) setAnnotations(state.annotations);
      if (state?.curveColors && typeof state.curveColors === 'object' && !Array.isArray(state.curveColors)) {
        setCurveColors(state.curveColors);
      } else {
        setCurveColors({});
      }
      if (state?.analyzeMode) setAnalyzeMode(state.analyzeMode);
      notifyApp(intl.get('COMP_IMPORT_JSON') || 'Import JSON', 'Analysis imported.', 'success');
    } catch (e) {
      notifyApp(intl.get('COMP_IMPORT_JSON') || 'Import JSON', e.message, 'error');
    }
  };

  const handleExportCsv = async () => {
    try {
      let rows;
      let filename;
      if (analyzeMode === 'flow' && flowReport) {
        const flowU = flowReport.flowUnit || airDeliveryUnit;
        const volU = flowReport.consumptionUnit || 'm\u00B3';
        rows = [[
          'Channel', 'Source Unit', 'Valid Hours',
          `Avg Flow (${flowU})`, `Max Flow (${flowU})`, `Min Flow (${flowU})`,
          `Total Delivery (${volU})`, `1-Yr Delivery (${volU})`,
          `Total Cost (${currency})`, `1-Yr Cost (${currency})`,
        ]];
        (flowReport.channels || []).forEach((ch) => {
          const chRes = typeof ch.resolution === 'number' ? ch.resolution : 2;
          rows.push([
            ch.name || '',
            ch.sourceUnit || '',
            (ch.validHours ?? 0).toFixed(2),
            (ch.averageFlow ?? 0).toFixed(chRes),
            (ch.maxFlow ?? 0).toFixed(chRes),
            (ch.minFlow ?? 0).toFixed(chRes),
            (ch.totalAirDelivery ?? 0).toFixed(2),
            (ch.totalAirDeliveryOneYear ?? 0).toFixed(2),
            (ch.totalCost ?? 0).toFixed(2),
            (ch.totalCostOneYear ?? 0).toFixed(2),
          ]);
        });
        const totalFlowRes = typeof flowReport.flowResolution === 'number' ? flowReport.flowResolution : 2;
        rows.push([
          'Total',
          '',
          (flowReport.validHours ?? 0).toFixed(2),
          (flowReport.averageFlow ?? 0).toFixed(totalFlowRes),
          (flowReport.maxFlow ?? 0).toFixed(totalFlowRes),
          (flowReport.minFlow ?? 0).toFixed(totalFlowRes),
          (flowReport.totalAirDelivery ?? 0).toFixed(2),
          (flowReport.totalAirDeliveryOneYear ?? 0).toFixed(2),
          (flowReport.totalCost ?? 0).toFixed(2),
          (flowReport.totalCostOneYear ?? 0).toFixed(2),
        ]);
        filename = 'flow-analysis.csv';
      } else {
        const volU = systemResult?.consumptionUnit || 'm\u00B3';
        rows = [[
          'Compressor', 'State', 'Full Load (h)', 'Unload (h)', 'Stopped (h)',
          'Energy (kWh)', `Cost (${currency})`, `Air Delivery (${volU})`, `Specific Power (kWh/${volU})`,
        ]];
        compressors.forEach((comp) => {
          rows.push([
            comp.Description || '',
            comp.Selected ? 'Selected' : 'Unselected',
            (comp.FullLoadHours ?? 0).toFixed(2),
            (comp.UnLoadHours ?? 0).toFixed(2),
            (comp.NoLoadHours ?? 0).toFixed(2),
            (comp.TotalEnergyConsumption ?? 0).toFixed(2),
            (comp.TotalCost ?? 0).toFixed(2),
            (comp.TotalAirDeliveryAmount ?? 0).toFixed(2),
            (comp.SpecificPower ?? 0).toFixed(4),
          ]);
        });
        if (systemResult) {
          rows.push([
            'Total',
            '',
            (systemResult.totalFullLoadHours ?? 0).toFixed(2),
            (systemResult.totalUnLoadHours ?? 0).toFixed(2),
            (systemResult.totalNoLoadHours ?? 0).toFixed(2),
            (systemResult.totalEnergyConsumption ?? 0).toFixed(2),
            (systemResult.totalCost ?? 0).toFixed(2),
            (systemResult.totalAirDelivery ?? 0).toFixed(2),
            (systemResult.specificPower ?? 0).toFixed(4),
          ]);
        }
        filename = 'compressor-analysis.csv';
      }
      const csv = '\uFEFF' + rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      await downloadTextFile(filename, csv, 'text/csv;charset=utf-8');
      notifyApp(intl.get('COMP_EXPORT_CSV') || 'Export CSV', 'CSV exported.', 'success');
    } catch (e) {
      notifyApp(intl.get('COMP_EXPORT_CSV') || 'Export CSV', e.message, 'error');
    }
  };

  const handleSaveReportSetup = (setup) => {
    if (setup.pdfOrientation) setPdfOrientation(setup.pdfOrientation);
    setIncludeCoverPage(setup.includeCoverPage);
    setIncludeTrendGraph(setup.includeTrendGraph);
    setServiceCompany(setup.serviceCompany);
    setCustomerCompany(setup.customerCompany);
    setCommentTitle(setup.commentTitle);
    setCommentBody(setup.commentBody);
    persistCurrentAnalysisState({
      customerCompany: setup.customerCompany,
      commentTitle: setup.commentTitle,
      commentBody: setup.commentBody,
    });
  };

  const toggleFlowChannelSelection = (chId) => {
    setSelectedFlowChannelIds((prev) => (
      prev.includes(chId) ? prev.filter((id) => id !== chId) : [...prev, chId]
    ));
  };

  // ── Compressor Configuration Modal Handlers ────────────────────────────────

  const handleOpenSettings = async () => {
    try {
      const channels = await new Promise((resolve) => {
        TestAPI.getChannels((res) => resolve(res ? res.logging_chs || [] : []));
      });
      setFlowChannels(channels.filter((ch) => classifyChannel(ch.unit_in_ascii) === 'flow'));
      const discovered = discoverCompressorsFromChannels(channels, compressors, {
        voltage,
        airDeliveryUnit,
      });
      setEditingCompressors(discovered);
    } catch (e) {
      setEditingCompressors(compressors.map((c) => c.clone()));
    }
    setSelectedCompIdx(0);
    setCopyTargetValue('all');
    setSettingsOpen(true);
  };

  const getEditingVFValidation = (comp) => {
    if (!comp || comp.Type !== COMPRESSOR_TYPE_VARIABLE_FREQUENCY) return { valid: true };
    return validateVFCurve({
      powerMin: comp.VFPowerMin,
      powerP2: comp.VFPowerP2,
      powerP3: comp.VFPowerP3,
      powerMax: comp.VFPowerMax,
      airMin: comp.VFAirDeliveryMin,
      airP2: comp.VFAirDeliveryP2,
      airP3: comp.VFAirDeliveryP3,
      airMax: comp.VFAirDeliveryMax,
    });
  };

  const handleSaveSettings = () => {
    for (let i = 0; i < editingCompressors.length; i++) {
      const check = getEditingVFValidation(editingCompressors[i]);
      if (!check.valid) {
        setSelectedCompIdx(i);
        notifyApp(
          intl.get('COMP_VF_INVALID_TITLE') || 'Invalid VFD Curve',
          intl.get('COMP_VF_INVALID_MSG') || 'All 4 VFD Power (kW) and Air Delivery (m³/min) points must be > 0 and strictly increasing (Min < P2 < P3 < Max).',
          'warning'
        );
        return;
      }
    }
    setSettingsOpen(false);
    runAnalysis(editingCompressors);
  };

  const handleUpdateEditingComp = (field, value) => {
    const updated = [...editingCompressors];
    const comp = updated[selectedCompIdx];
    if (!comp) return;

    if (field === 'Type') {
      comp.Type = value;
      if (value === COMPRESSOR_TYPE_VARIABLE_FREQUENCY) {
        if (!comp.VFCustomCurve) comp._initVFVariables();
        else comp._calculateVFAmpAndLinearCoefficiency();
      } else {
        comp.resetStatisticsValues();
      }
    } else if (field === 'VFMotorPower') {
      comp.setMotorPower(value);
    } else if (field === 'VFSystemPressure') {
      comp.setSystemPressure(value);
    } else if (field === 'FullLoadCurrentThreshold') {
      comp.syncThresholds(value, comp.NoLoadCurrentThreshold, true);
    } else if (field === 'NoLoadCurrentThreshold') {
      comp.syncThresholds(comp.FullLoadCurrentThreshold, value, true);
    } else if (field === 'AirDeliveryUnit') {
      const oldUnit = comp.AirDeliveryUnit || 'm\u00B3/h';
      if (comp.FullLoadAirDelivery > 0 && oldUnit !== value) {
        comp.FullLoadAirDelivery = round2(convertFlowRate(comp.FullLoadAirDelivery, oldUnit, value));
      }
      comp.AirDeliveryUnit = value;
    } else if (field === 'VFCosPhi') {
      comp.VFCosPhi = Math.max(0.1, Math.min(1, Number(value) || 0.96));
      comp._calculateVFAmpAndLinearCoefficiency();
    } else if (field === 'UseCustomVoltage') {
      comp.UseCustomVoltage = Boolean(value);
      comp._calculateVFAmpAndLinearCoefficiency();
    } else if (field === 'SupplyVoltage') {
      comp.SupplyVoltage = Math.max(100, Number(value) || 400);
      comp._calculateVFAmpAndLinearCoefficiency();
    } else {
      comp[field] = value;
    }

    setEditingCompressors(updated);
  };

  const handleUpdateVFCurvePoint = (pointField, numericVal) => {
    const updated = [...editingCompressors];
    const comp = updated[selectedCompIdx];
    if (!comp) return;

    if (pointField.startsWith('VFAirDelivery')) {
      comp[pointField] = convertFlowRate(numericVal, airDeliveryUnit, 'm\u00B3/min');
    } else {
      comp[pointField] = numericVal;
    }
    comp.VFCustomCurve = true;
    const check = getEditingVFValidation(comp);
    if (check.valid) {
      comp._calculateVFAmpAndLinearCoefficiency();
    }
    setEditingCompressors(updated);
  };

  const handleResetVFPreset = () => {
    const updated = [...editingCompressors];
    const comp = updated[selectedCompIdx];
    if (!comp) return;
    comp.resetVFToPreset();
    setEditingCompressors(updated);
  };

  const handleSyncNominalFromThresholds = () => {
    const updated = [...editingCompressors];
    const comp = updated[selectedCompIdx];
    if (!comp) return;
    comp.syncThresholds(comp.FullLoadCurrentThreshold, comp.NoLoadCurrentThreshold, true);
    setEditingCompressors(updated);
  };

  const handleCopySettingsTo = () => {
    const updated = [...editingCompressors];
    const src = updated[selectedCompIdx];
    if (!src) return;

    let copiedCount = 0;
    if (copyTargetValue === 'all') {
      updated.forEach((target, idx) => {
        if (idx !== selectedCompIdx && target.copyConfigFrom(src)) {
          copiedCount++;
        }
      });
    } else {
      const targetIdx = parseInt(copyTargetValue, 10);
      if (Number.isInteger(targetIdx) && updated[targetIdx] && updated[targetIdx].copyConfigFrom(src)) {
        copiedCount = 1;
      }
    }

    if (copiedCount > 0) {
      setEditingCompressors(updated);
      notifyApp(
        intl.get('COMP_COPY_SUCCESS_TITLE') || 'Settings Copied',
        intl.get('COMP_COPY_SUCCESS_MSG', { count: copiedCount }) || `Copied configuration to ${copiedCount} compatible compressor(s).`,
        'success'
      );
    }
  };

  const handleApplyGraphThresholds = ({ fullLoadThreshold, noLoadThreshold }) => {
    const updated = [...editingCompressors];
    const comp = updated[selectedCompIdx];
    if (!comp) return;
    comp.syncThresholds(fullLoadThreshold, noLoadThreshold, true);
    setEditingCompressors(updated);
  };

  // ── Streaming Analysis Execution (O(1) Memory per Page) ────────────────────

  const runAnalysis = async (customComps = null, overrides = null) => {
    const reqMode = overrides?.mode ?? analyzeMode;
    const reqStartStr = overrides?.startTimeStr !== undefined ? overrides.startTimeStr : startTimeStr;
    const reqStopStr = overrides?.stopTimeStr !== undefined ? overrides.stopTimeStr : stopTimeStr;
    const reqSysFlowId = overrides?.systemFlowChannelId !== undefined ? overrides.systemFlowChannelId : systemFlowChannelId;
    const reqSelectedFlowIds = overrides?.selectedFlowChannelIds !== undefined ? overrides.selectedFlowChannelIds : selectedFlowChannelIds;
    const reqLeakThreshold = overrides?.leakThreshold !== undefined ? overrides.leakThreshold : leakThreshold;

    // 1. Validate dual electricity tariff before scanning pages
    const tariffConfig = {
      dualTariff,
      tariff1StartHour,
      tariff1EndHour,
      tariff1Cost,
      tariff2StartHour,
      tariff2EndHour,
      tariff2Cost,
    };
    if (reqMode !== 'flow' && dualTariff) {
      const tariffCheck = validateDualTariff(tariffConfig);
      if (!tariffCheck.valid) {
        const msg = intl.get('COMP_ERR_INVALID_TARIFF') || 'Invalid Time-of-Use tariff: Period 1 and Period 2 hours must partition 24 hours (e.g. 06:00–20:00 and 20:00–06:00).';
        setError(msg);
        notifyApp(intl.get('COMP_TARIFF_WARN_TITLE') || 'Invalid Tariff Schedule', msg, 'warning');
        return;
      }
    }

    setLoading(true);
    setProgress(0);
    setError(null);
    setMobileTab('report');

    try {
      const channels = await new Promise((resolve) => {
        TestAPI.getChannels((res) => resolve(res ? res.logging_chs || [] : []));
      });
      setProgress(0.05);

      if (!channels || channels.length === 0) {
        setError(intl.get('COMP_ERR_NO_CHANNELS') || 'No channels found in the loaded file.');
        setLoading(false);
        return;
      }

      const flowChs = channels.filter((ch) => classifyChannel(ch.unit_in_ascii) === 'flow');
      setFlowChannels(flowChs);

      let effectiveSysFlowId = reqSysFlowId;
      if (flowChs.length > 0 && effectiveSysFlowId == null) {
        effectiveSysFlowId = flowChs[0].channel_id;
        setSystemFlowChannelId(effectiveSysFlowId);
      }

      // Discover electrical compressors (with Power Meter 0x3510 pairing + smart thresholds)
      let comps = discoverCompressorsFromChannels(channels, customComps || compressors, {
        voltage,
        airDeliveryUnit,
      });

      // Attach CO2 & optional flowChannelUnit metadata WITHOUT overwriting electrical channel
      for (const comp of comps) {
        comp.CO2EmmisionPerKWh = co2PerKwh;
        if (comp.flowChannelId != null) {
          const fCh = channels.find((c) => c.channel_id === comp.flowChannelId);
          comp.flowChannelUnit = fCh ? fCh.unit_in_ascii : null;
        } else {
          comp.flowChannelUnit = null;
        }
      }

      // Determine effective mode (auto-switch to 'flow' if file only has flow channels)
      let effectiveMode = reqMode;
      if (effectiveMode === 'compressor' && comps.length === 0 && flowChs.length > 0) {
        effectiveMode = 'flow';
        setAnalyzeMode('flow');
      }

      if (effectiveMode === 'flow') {
        const activeIds = reqSelectedFlowIds.length > 0
          ? reqSelectedFlowIds.filter((id) => flowChs.some((f) => f.channel_id === id))
          : flowChs.map((f) => f.channel_id);

        if (flowChs.length === 0 || activeIds.length === 0) {
          const msg = intl.get('COMP_ERR_SELECT_FLOW_CHANNEL') || 'Select at least one flow channel to run Flow Analysis.';
          setError(msg);
          notifyApp(intl.get('COMP_FLOW_ANALYSES') || 'Flow Analyses', msg, 'warning');
          setLoading(false);
          return;
        }
        if (reqSelectedFlowIds.length === 0) {
          setSelectedFlowChannelIds(activeIds);
        }
      } else if (effectiveMode === 'system') {
        if (comps.length === 0 || flowChs.length === 0 || effectiveSysFlowId == null) {
          const msg = intl.get('COMP_ERR_SYSTEM_REQUIRES_BOTH') || 'System Analysis requires both compressor electrical channels (A/kW) and a main system flow channel.';
          setError(msg);
          notifyApp(intl.get('COMP_SYSTEM_ANALYSES') || 'System Analyses', msg, 'warning');
          setLoading(false);
          return;
        }
      } else if (comps.length === 0) {
        setError(intl.get('COMP_ERR_NO_VALID_CHANNELS') || 'No current (A), power (kW), or flow channels found. Cannot run compressor analysis.');
        setLoading(false);
        return;
      }

      const activeFlowIds = reqSelectedFlowIds.length > 0
        ? reqSelectedFlowIds.filter((id) => flowChs.some((f) => f.channel_id === id))
        : flowChs.map((f) => f.channel_id);

      // Build minimal channel ID set for paged reads
      const neededIdSet = new Set();
      if (effectiveMode === 'flow') {
        activeFlowIds.forEach((id) => neededIdSet.add(id));
      } else {
        for (const comp of comps) {
          if (!comp.Selected) continue;
          neededIdSet.add(comp.getInputChannelId());
          if (comp.flowChannelId != null) neededIdSet.add(comp.flowChannelId);
        }
        if (effectiveMode === 'system' && effectiveSysFlowId != null) {
          neededIdSet.add(effectiveSysFlowId);
        }
      }
      for (const ch of channels) {
        const kind = classifyChannel(ch.unit_in_ascii);
        if (kind === 'pressure' || kind === 'dewpoint') {
          neededIdSet.add(ch.channel_id);
        }
      }
      const neededChannelIds = Array.from(neededIdSet);

      const sampleRate = TestAPI.getSampleRate ? TestAPI.getSampleRate() : 1;
      const sampleIntervalSec = sampleRate > 0 ? 1 / sampleRate : 1;

      const startMs = reqStartStr ? (parseDateTimeStr(reqStartStr, false)?.getTime() ?? null) : null;
      const stopMs = reqStopStr ? (parseDateTimeStr(reqStopStr, true)?.getTime() ?? null) : null;

      if (abortRef.current) abortRef.current.close();
      const client = new AnalyzeWorkerClient();
      abortRef.current = client;
      const runId = ++runIdRef.current;

      await client.init({
        mode: effectiveMode,
        compressors: comps,
        channels,
        selectedFlowChannelIds: activeFlowIds,
        systemFlowChannelId: effectiveSysFlowId,
        sampleIntervalSec,
        startTimeMs: startMs,
        stopTimeMs: stopMs,
        options: {
          energyCostPerKwh: energyCost,
          tariff: tariffConfig,
          voltage,
          leakThreshold: reqLeakThreshold,
          targetFlowUnit: airDeliveryUnit,
          airUnitCost: costPerM3,
          workHourPerYear,
        },
      });

      const totalSamples = TestAPI.getNumOfSamples ? TestAPI.getNumOfSamples() : 0;
      const pageSize = Math.min(5000, totalSamples || 5000);
      const numPages = totalSamples > 0 ? Math.ceil(totalSamples / pageSize) : 1;

      // Restrict page scan to the selected time window (with ±1 page buffer) so 1-2 week analyses stay fast
      let startPage = 0;
      let endPage = numPages - 1;
      const fRange = TestAPI.getFileTimeRange ? TestAPI.getFileTimeRange() : null;
      if (fRange && fRange.stop > fRange.start && numPages > 2) {
        const span = fRange.stop - fRange.start;
        if (startMs != null && startMs > fRange.start) {
          const fracStart = Math.max(0, Math.min(1, (startMs - fRange.start) / span));
          startPage = Math.max(0, Math.floor(fracStart * numPages) - 1);
        }
        if (stopMs != null && stopMs < fRange.stop) {
          const fracStop = Math.max(0, Math.min(1, (stopMs - fRange.start) / span));
          endPage = Math.min(numPages - 1, Math.ceil(fracStop * numPages) + 1);
        }
      }
      const totalPagesToScan = Math.max(1, endPage - startPage + 1);

      for (let page = startPage; page <= endPage; page++) {
        if (runId !== runIdRef.current) throw new Error('Analysis cancelled');
        const res = await new Promise((resolve) => {
          TestAPI.getTablePage(page, pageSize, neededChannelIds, (val) => resolve(val || { rows: [] }));
        });
        const rows = res.rows || [];
        if (rows.length > 0) {
          if (stopMs != null && rows[0].timestampMs > stopMs) {
            setProgress(1);
            break;
          }
          await client.feedRows(rows);
        }
        setProgress(0.05 + 0.95 * ((page - startPage + 1) / totalPagesToScan));
      }

      if (runId !== runIdRef.current) throw new Error('Analysis cancelled');
      const { snapshot } = await client.finalize();
      setScanSnapshot(snapshot);
      setSnapshotConfig({
        mode: effectiveMode,
        startTimeStr: reqStartStr,
        stopTimeStr: reqStopStr,
        systemFlowChannelId: effectiveSysFlowId,
        selectedFlowChannelIds: activeFlowIds,
        voltage,
        compressors: comps.map((c) => c.toJSON ? c.toJSON() : c),
      });
      const finalOut = recomputeReportFromSnapshot(snapshot, {
        energyCostPerKwh: energyCost,
        tariff: dualTariff ? tariffConfig : null,
        airUnitCost: costPerM3,
        co2EmissionPerKWh: co2PerKwh,
        workHourPerYear,
        targetFlowUnit: airDeliveryUnit,
        leakThreshold: reqLeakThreshold,
      });
      if (!finalOut) throw new Error('Unable to build analysis snapshot.');
      setEnvStats(finalOut.envStats);

      if (effectiveMode === 'flow') {
        setFlowReport(finalOut.flowReport);
        setSystemResult(null);
        setSystemFlowResult(null);
        setSystemComparison(null);
      } else {
        // Keep full compressor list (including unselected ones) with updated stats on selected ones
        setCompressors(comps);
        setSystemResult(finalOut.system);
        setSystemFlowResult(finalOut.systemFlow);
        setSystemComparison(finalOut.systemComparison);
        setFlowReport(null);
      }

      // Persist active analysis configuration so GraphicView unlocks Analyze Overlay & syncs leakage
      persistCurrentAnalysisState({
        analyzeMode: effectiveMode,
        startTimeStr: reqStartStr,
        stopTimeStr: reqStopStr,
        leakThreshold: reqLeakThreshold,
        systemFlowChannelId: effectiveSysFlowId,
        selectedFlowChannelIds: activeFlowIds,
        compressors: comps,
      });

    } catch (e) {
      if (e?.message === 'Analysis cancelled') {
        setLoading(false);
        return;
      }
      console.error('Analysis error:', e);
      setError((intl.get('COMP_ERR_ANALYSIS_FAILED') || 'Analysis failed: ') + e.message);
    }

    setLoading(false);
  };

  // ── d3 Pie Chart: Load Distribution ────────────────────────────────────────

  const drawPieChart = () => {
    const svgEl = pieRef.current;
    if (!svgEl) return;

    const width = 440;
    const height = 220;
    const radius = 94;
    const cx = 114;
    const cy = height / 2;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();
    svg.attr('viewBox', `0 0 ${width} ${height}`);

    const g = svg.append('g').attr('transform', `translate(${cx}, ${cy})`);

    const activeComps = compressors.filter((c) => c.Selected);
    const compCount = activeComps.length || 1;
    // Normalize per-state hours by number of selected compressors so slices and percentages
    // represent fleet-average utilization over the measurement period (always summing to 100%).
    const pieData = [
      { label: intl.get('COMP_FULL_LOAD') || 'Full Load', value: activeComps.reduce((s, c) => s + c.FullLoadHours, 0) / compCount, color: '#00ac86' },
      { label: intl.get('COMP_UNLOAD') || 'Unload', value: activeComps.reduce((s, c) => s + c.UnLoadHours, 0) / compCount, color: '#f59e0b' },
      { label: intl.get('COMP_NO_LOAD') || 'Stopped', value: activeComps.reduce((s, c) => s + c.NoLoadHours, 0) / compCount, color: '#ef4444' },
    ].filter((d) => d.value > 0);

    if (pieData.length === 0) return;

    const pieSum = pieData.reduce((s, d) => s + d.value, 0) || 1;
    const periodHours = systemResult?.validHours || pieSum;
    const pie = d3.pie().value((d) => d.value).sort(null);
    const arc = d3.arc().innerRadius(42).outerRadius(radius);
    const arcHover = d3.arc().innerRadius(42).outerRadius(radius + 6);

    g.selectAll('path')
      .data(pie(pieData))
      .enter()
      .append('path')
      .attr('d', arc)
      .attr('fill', (d) => d.data.color)
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 2)
      .on('mouseenter', function () {
        d3.select(this).transition().duration(180).attr('d', arcHover);
      })
      .on('mouseleave', function () {
        d3.select(this).transition().duration(180).attr('d', arc);
      });

    // Center audit period duration readout inside donut
    g.append('text')
      .attr('text-anchor', 'middle')
      .attr('y', -2)
      .attr('font-size', 14)
      .attr('font-weight', 800)
      .attr('fill', '#0f172a')
      .text(fmtHrs(periodHours));
    g.append('text')
      .attr('text-anchor', 'middle')
      .attr('y', 14)
      .attr('font-size', 10)
      .attr('font-weight', 600)
      .attr('fill', '#64748b')
      .text(intl.get('COMP_TOTAL') || 'Total');

    // Vertical legend aligned cleanly on the right side
    const rowHeight = 40;
    const legendStartY = Math.max(18, (height - pieData.length * rowHeight) / 2 + 4);
    const legend = svg.append('g').attr('transform', `translate(232, ${legendStartY})`);
    pieData.forEach((d, i) => {
      const pct = ((d.value / pieSum) * 100).toFixed(1);
      const leg = legend.append('g').attr('transform', `translate(0, ${i * rowHeight})`);
      leg.append('rect').attr('width', 12).attr('height', 12).attr('y', 1).attr('fill', d.color).attr('rx', 2);
      leg.append('text')
        .attr('x', 19)
        .attr('y', 11)
        .attr('font-size', 12)
        .attr('font-weight', 700)
        .attr('fill', '#0f172a')
        .text(d.label);
      leg.append('text')
        .attr('x', 19)
        .attr('y', 26)
        .attr('font-size', 11)
        .attr('fill', '#475569')
        .text(`${fmtHrs(d.value)} (${pct}%)`);
    });
  };

  // ── d3 Bar Chart: Energy by Compressor ─────────────────────────────────────

  const drawBarChart = () => {
    const svgEl = barRef.current;
    if (!svgEl) return;

    const width = 620;
    const height = 220;
    const margin = { top: 20, right: 112, bottom: 56, left: 54 };

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();
    svg.attr('viewBox', `0 0 ${width} ${height}`);

    const formatBarLabel = (desc, maxLen = 16) => {
      const s = String(desc || '');
      if (s.length <= maxLen) return s;
      const head = Math.floor((maxLen - 1) / 2);
      const tail = maxLen - 1 - head;
      return `${s.slice(0, head)}…${s.slice(-tail)}`;
    };

    const data = compressors.filter((c) => c.Selected).map((c, i) => ({
      id: String(i),
      label: formatBarLabel(c.Description, 16),
      full: c.FullLoadEnergyConsumption,
      unload: c.UnLoadEnergyConsumption,
      noload: c.NoLoadEnergyConsumption,
      total: c.TotalEnergyConsumption,
      color: CHART_COLORS[i % CHART_COLORS.length],
    }));

    if (data.length === 0) return;

    const x0 = d3.scaleBand().domain(data.map((d) => d.id)).range([margin.left, width - margin.right]).padding(0.18);
    const yMax = Math.max(1, (d3.max(data, (d) => d.full + d.unload + d.noload) || 1) * 1.15);
    const y = d3.scaleLinear().domain([0, yMax]).range([height - margin.bottom, margin.top]);

    // Subtle horizontal gridlines
    const yTicks = y.ticks(5);
    yTicks.forEach((tv) => {
      svg.append('line')
        .attr('x1', margin.left)
        .attr('x2', width - margin.right)
        .attr('y1', y(tv))
        .attr('y2', y(tv))
        .attr('stroke', '#e2e8f0')
        .attr('stroke-width', 0.8);
    });

    const colorMap = { full: '#00ac86', unload: '#f59e0b', noload: '#ef4444' };

    data.forEach((d) => {
      let cumulative = 0;
      ['full', 'unload', 'noload'].forEach((key) => {
        if (d[key] <= 0) return;
        const y0 = cumulative;
        cumulative += d[key];
        const rect = svg.append('rect')
          .attr('x', x0(d.id))
          .attr('y', y(cumulative))
          .attr('width', x0.bandwidth())
          .attr('height', Math.max(0, y(y0) - y(cumulative)))
          .attr('fill', colorMap[key])
          .attr('rx', 2.5);
        rect.append('title').text(`${key}: ${fmt(d[key], 1)} kWh`);
      });
      svg.append('text')
        .attr('x', x0(d.id) + x0.bandwidth() / 2)
        .attr('y', y(d.full + d.unload + d.noload) - 6)
        .attr('text-anchor', 'middle')
        .attr('font-size', 10)
        .attr('font-weight', 800)
        .attr('fill', '#0f172a')
        .text(fmt(d.total, 1) + ' kWh');
    });

    // Explicit bottom X-axis & left Y-axis with concrete stroke colors (so html2canvas always renders them crisply)
    const xAxis = d3.axisBottom(x0).tickFormat((id) => {
      const item = data[Number(id)];
      return item ? item.label : id;
    });
    const xAxisG = svg.append('g')
      .attr('transform', `translate(0, ${height - margin.bottom})`)
      .call(xAxis);
    xAxisG.select('.domain').attr('stroke', '#475569').attr('stroke-width', 1.3);
    xAxisG.selectAll('.tick line').attr('stroke', '#475569');
    xAxisG.selectAll('text')
      .attr('transform', 'rotate(-24)')
      .style('text-anchor', 'end')
      .attr('dx', '-.5em')
      .attr('dy', '.5em')
      .attr('font-size', 10)
      .attr('fill', '#334155');

    const yAxis = d3.axisLeft(y).ticks(5);
    const yAxisG = svg.append('g')
      .attr('transform', `translate(${margin.left}, 0)`)
      .call(yAxis);
    yAxisG.select('.domain').attr('stroke', '#475569').attr('stroke-width', 1.3);
    yAxisG.selectAll('.tick line').attr('stroke', '#475569');
    yAxisG.selectAll('text').attr('font-size', 10).attr('fill', '#334155');

    svg.append('text')
      .attr('x', margin.left + 6)
      .attr('y', 14)
      .attr('font-size', 11)
      .attr('font-weight', 700)
      .attr('fill', '#475569')
      .text('kWh');

    // Vertical legend on the right side
    const legData = [
      { label: intl.get('COMP_FULL_LOAD') || 'Full Load', color: '#00ac86' },
      { label: intl.get('COMP_UNLOAD') || 'Unload', color: '#f59e0b' },
      { label: intl.get('COMP_NO_LOAD') || 'Stopped', color: '#ef4444' },
    ];
    const legend = svg.append('g').attr('transform', `translate(${width - margin.right + 16}, ${margin.top + 12})`);
    legData.forEach((d, i) => {
      const g = legend.append('g').attr('transform', `translate(0, ${i * 26})`);
      g.append('rect').attr('width', 12).attr('height', 12).attr('fill', d.color).attr('rx', 2);
      g.append('text')
        .attr('x', 18)
        .attr('y', 10)
        .attr('font-size', 11)
        .attr('font-weight', 600)
        .attr('fill', '#334155')
        .text(d.label);
    });
  };

  // ── d3 Bar Chart: Air Delivery by Flow Channel (Flow Analyses mode) ────────

  const drawFlowBarChart = () => {
    const svgEl = flowBarRef.current;
    if (!svgEl || !flowReport) return;

    const width = 680;
    const height = 300;
    const margin = { top: 24, right: 24, bottom: 75, left: 68 };

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();
    svg.attr('viewBox', `0 0 ${width} ${height}`);

    const data = flowReport.channels.map((ch, idx) => ({
      id: String(idx),
      label: ch.name.length > 18 ? `${ch.name.slice(0, 9)}…${ch.name.slice(-8)}` : ch.name,
      value: ch.totalAirDelivery,
      color: CHART_COLORS[idx % CHART_COLORS.length],
    }));
    if (data.length === 0) return;

    const x = d3.scaleBand().domain(data.map((d) => d.id)).range([margin.left, width - margin.right]).padding(0.25);
    const yMax = Math.max(1, (d3.max(data, (d) => d.value) || 1) * 1.15);
    const y = d3.scaleLinear().domain([0, yMax]).range([height - margin.bottom, margin.top]);

    data.forEach((d) => {
      svg.append('rect')
        .attr('x', x(d.id))
        .attr('y', y(d.value))
        .attr('width', x.bandwidth())
        .attr('height', Math.max(0, y(0) - y(d.value)))
        .attr('fill', d.color)
        .attr('rx', 4);
    });

    const xAxisG = svg.append('g')
      .attr('transform', `translate(0, ${height - margin.bottom})`)
      .call(d3.axisBottom(x).tickFormat((id) => (data[Number(id)] ? data[Number(id)].label : id)));
    xAxisG.select('.domain').attr('stroke', '#475569').attr('stroke-width', 1.3);
    xAxisG.selectAll('.tick line').attr('stroke', '#475569');
    xAxisG.selectAll('text')
      .attr('transform', 'rotate(-20)')
      .style('text-anchor', 'end')
      .attr('font-size', 10.5)
      .attr('fill', '#334155');

    const yAxisG = svg.append('g')
      .attr('transform', `translate(${margin.left}, 0)`)
      .call(d3.axisLeft(y).ticks(6));
    yAxisG.select('.domain').attr('stroke', '#475569').attr('stroke-width', 1.3);
    yAxisG.selectAll('.tick line').attr('stroke', '#475569');
    yAxisG.selectAll('text').attr('font-size', 10).attr('fill', '#334155');

    svg.append('text')
      .attr('x', margin.left + 8)
      .attr('y', 15)
      .attr('font-size', 11)
      .attr('font-weight', 700)
      .attr('fill', '#475569')
      .text(flowReport.consumptionUnit);
  };

  // ── Environmental Extremes Rows Helper ─────────────────────────────────────

  const renderEnvExtremeRows = () => {
    if (!envStats) return null;
    const p = envStats.pressure;
    const d = envStats.dewpoint;
    if (!p?.available && !d?.available) return null;

    const unitWarn = intl.get('COMP_ENV_UNIT_MISMATCH') || 'Different channel units';

    return (
      <>
        {p?.available && (
          <tr style={{ borderTop: '1.5px solid #cbd5e1' }}>
            <td><strong>{intl.get('COMP_MAX_PRESSURE') || 'Max Pressure'}</strong></td>
            <td className="mono-num">{p.unitMismatch ? unitWarn : `${fmt(p.max, getDefaultUnitResolution(p.unit))} ${p.unit}`}</td>
            <td><strong>{intl.get('COMP_MIN_PRESSURE') || 'Min Pressure'}</strong></td>
            <td className="mono-num">{p.unitMismatch ? unitWarn : `${fmt(p.min, getDefaultUnitResolution(p.unit))} ${p.unit}`}</td>
          </tr>
        )}
        {d?.available && (
          <tr style={!p?.available ? { borderTop: '1.5px solid #cbd5e1' } : undefined}>
            <td><strong>{intl.get('COMP_MAX_DEWPOINT') || 'Max Dew Point'}</strong></td>
            <td className="mono-num">{d.unitMismatch ? unitWarn : `${fmt(d.max, getDefaultUnitResolution(d.unit))} ${d.unit}`}</td>
            <td><strong>{intl.get('COMP_MIN_DEWPOINT') || 'Min Dew Point'}</strong></td>
            <td className="mono-num">{d.unitMismatch ? unitWarn : `${fmt(d.min, getDefaultUnitResolution(d.unit))} ${d.unit}`}</td>
          </tr>
        )}
      </>
    );
  };

  const handleExportPdf = async (overrideSetup = null) => {
    if (exportingPdf) return;
    setExportingPdf(true);
    try {
      const effOrientation = overrideSetup?.pdfOrientation ?? pdfOrientation;
      const effCover = overrideSetup?.includeCoverPage ?? includeCoverPage;
      const effTrend = overrideSetup?.includeTrendGraph ?? includeTrendGraph;

      // Allow React to flush freshly saved Cover Page fields/Logo into the DOM before capture
      if (overrideSetup) {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }

      const brandPrefix = getBrandConfig().shortAppName;
      const prefix = analyzeMode === 'flow'
        ? `${brandPrefix}_Flow_Report`
        : analyzeMode === 'system'
          ? `${brandPrefix}_System_Report`
          : `${brandPrefix}_Compressor_Report`;

      let trendGraphCanvas = null;
      if (effTrend) {
        const startMs = startTimeStr ? (parseDateTimeStr(startTimeStr, false)?.getTime() ?? null) : null;
        const stopMs = stopTimeStr ? (parseDateTimeStr(stopTimeStr, true)?.getTime() ?? null) : null;
        trendGraphCanvas = await trendChartRef.current?.exportToCanvas(2);
        if (!trendGraphCanvas) {
          trendGraphCanvas = await renderMainTrendGraphCanvas({
            mode: analyzeMode,
            channels: allChannels,
            compressors,
            selectedFlowChannelIds,
            systemFlowChannelId,
            startTimeMs: startMs,
            stopTimeMs: stopMs,
            flowUnit: airDeliveryUnit,
            leakThreshold,
            title: intl.get('COMP_TREND_GRAPH_PAGE_TITLE') || 'Measurement Trend Graph',
            orientation: effOrientation,
          });
        }
      }

      const res = await exportReportToPdf(reportContentRef.current, prefix, {
        orientation: effOrientation,
        coverElement: effCover ? coverPageRef.current : null,
        trendGraphCanvas,
      });
      if (res && res.method === 'tauri-pdf' && res.saved) {
        notifyApp(
          intl.get('COMP_EXPORT_PDF') || 'Export PDF',
          res.path ? `Saved PDF: ${res.path}` : 'PDF exported successfully.',
          'success'
        );
      }
    } catch (err) {
      console.error('[CompressorAnalyze] PDF export failed:', err);
      notifyApp(
        intl.get('COMP_EXPORT_PDF') || 'Export PDF',
        err?.message || String(err),
        'error'
      );
    } finally {
      setExportingPdf(false);
    }
  };

  // ── Render ──

  if (!TestAPI.isFileLoaded || !TestAPI.isFileLoaded()) {
    return (
      <div className="analyze-container">
        <div className="empty-state-container">
          <Icons.Compressor />
          <h3 className="empty-state-title">{intl.get('COMP_TITLE') || 'Compressor Analysis'}</h3>
          <p className="empty-state-desc">{intl.get('COMP_OPEN_FILE_HINT') || 'Open a CSD file to run compressor analysis.'}</p>
        </div>
      </div>
    );
  }

  const currentEditingComp = editingCompressors[selectedCompIdx] || null;
  const compatibleTargets = currentEditingComp
    ? editingCompressors
      .map((c, idx) => ({ c, idx }))
      .filter(({ c, idx }) => idx !== selectedCompIdx && Boolean(c.hasPowerChannel) === Boolean(currentEditingComp.hasPowerChannel))
    : [];
  const currentVFCheck = getEditingVFValidation(currentEditingComp);

  const activeReportReady = analyzeMode === 'flow' ? Boolean(flowReport) : Boolean(systemResult);
  const reportTitleText = analyzeMode === 'flow'
    ? (intl.get('COMP_FLOW_REPORT_TITLE') || 'Flow Analysis Report')
    : analyzeMode === 'system'
      ? (intl.get('COMP_SYSTEM_REPORT_TITLE') || 'System Analysis Report')
      : (intl.get('COMP_REPORT_TITLE') || 'Compressor Analysis Report');
  const reportSubtitleText = analyzeMode === 'flow'
    ? (intl.get('COMP_FLOW_REPORT_SUBTITLE') || 'Multi-channel compressed air flow, consumption, and leakage statistics')
    : analyzeMode === 'system'
      ? (intl.get('COMP_SYSTEM_REPORT_SUBTITLE') || 'System flow + compressor efficiency statistics')
      : (intl.get('COMP_REPORT_SUBTITLE') || 'System analysis details and efficiency statistics');

  const selectedComps = compressors.filter((c) => c.Selected);

  const flowDisplayRes = (() => {
    if (flowReport && typeof flowReport.flowResolution === 'number') {
      return flowReport.flowResolution;
    }
    const sysCh = systemFlowChannelId != null
      ? allChannels.find((c) => c.channel_id === systemFlowChannelId)
      : null;
    if (sysCh && (sysCh.unit_in_ascii || airDeliveryUnit) === airDeliveryUnit) {
      return resolveChannelResolution({
        unit: sysCh.unit ?? sysCh.unit_in_ascii,
        unit_index: sysCh.unit_index,
        resolution: sysCh.resolution,
      });
    }
    const compFlowResolutions = selectedComps
      .map((comp) => (comp.flowChannelId != null ? allChannels.find((c) => c.channel_id === comp.flowChannelId) : null))
      .filter((ch) => ch && (ch.unit_in_ascii || airDeliveryUnit) === airDeliveryUnit)
      .map((ch) => resolveChannelResolution({
        unit: ch.unit ?? ch.unit_in_ascii,
        unit_index: ch.unit_index,
        resolution: ch.resolution,
      }));
    if (compFlowResolutions.length > 0) {
      return Math.max(...compFlowResolutions);
    }
    return getDefaultUnitResolution(airDeliveryUnit);
  })();

  const hasFlowChannels = flowChannels.length > 0;
  const canRunFlow = hasFlowChannels;
  const canRunCompressor = hasElecChannels;
  const canRunSystem = hasElecChannels && hasFlowChannels;
  const hasAnyAnalyzableChannel = canRunFlow || canRunCompressor;
  const canRunCurrentMode = analyzeMode === 'flow'
    ? canRunFlow
    : analyzeMode === 'system'
      ? canRunSystem
      : canRunCompressor;

  const handleAnalyzeModeChange = (nextMode) => {
    setAnalyzeMode(nextMode);
    setSystemResult(null);
    setSystemFlowResult(null);
    setSystemComparison(null);
    setFlowReport(null);
    setScanSnapshot(null);
    setSnapshotConfig(null);
    setError(null);
  };

  return (
    <div className={`analyze-container mobile-tab-${mobileTab}`}>
      {/* Small Screen View Switcher (Hidden on Desktop via CSS) */}
      <div className="analyze-mobile-switcher">
        <button
          type="button"
          className={`analyze-mobile-btn ${mobileTab === 'config' ? 'active' : ''}`}
          onClick={() => setMobileTab('config')}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
          <span>{intl.get('COMP_PARAMETERS') || 'Parameters'}</span>
        </button>
        <button
          type="button"
          className={`analyze-mobile-btn ${mobileTab === 'report' ? 'active' : ''}`}
          onClick={() => setMobileTab('report')}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 20V10M12 20V4M6 20v-6" /></svg>
          <span>{intl.get('COMP_ANALYSIS_RESULTS') || 'Analysis Results'}</span>
        </button>
      </div>

      {/* Sidebar Settings */}
      <ResizableSidebar
        className="analyze-sidebar"
        storageKey="analyze"
        defaultWidth={280}
        minWidth={220}
        maxWidth={520}
      >
        <h3 className="sidebar-section-title">{intl.get('COMP_SETTINGS') || 'Settings'}</h3>

        <div className="sidebar-input-group">
          <label className="sidebar-label">{intl.get('COMP_ANALYZE_TYPE') || 'Analyze Type'}</label>
          <select
            className="sidebar-input"
            value={analyzeMode}
            onChange={(e) => handleAnalyzeModeChange(e.target.value)}
            disabled={channelsReady && !hasAnyAnalyzableChannel}
          >
            <option value="flow" disabled={channelsReady && !canRunFlow}>
              {intl.get('COMP_FLOW_ANALYSES') || 'Flow Analyses'}
            </option>
            <option value="compressor" disabled={channelsReady && !canRunCompressor}>
              {intl.get('COMP_COMPRESSOR_ANALYSES') || 'Compressor Analyses'}
            </option>
            <option value="system" disabled={channelsReady && !canRunSystem}>
              {intl.get('COMP_SYSTEM_ANALYSES') || 'System Analyses'}
            </option>
          </select>
        </div>

        {/* Flow Analyses: multi-channel selection checklist */}
        {analyzeMode === 'flow' && (
          <div className="sidebar-input-group">
            <label className="sidebar-label">{intl.get('COMP_FLOW_CHANNELS') || 'Flow Channels'}</label>
            <div className="sidebar-subcard">
              {flowChannels.length === 0 ? (
                <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                  {intl.get('COMP_NO_FLOW_CHANNELS') || 'No flow channels'}
                </span>
              ) : (
                <div className="flow-checklist">
                  {flowChannels.map((ch) => {
                    const checked = selectedFlowChannelIds.includes(ch.channel_id);
                    const label = ch.full_channel_name || ch.logic_channel_description || ch.channel_id;
                    return (
                      <label key={ch.channel_id} className="flow-checklist-item">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleFlowChannelSelection(ch.channel_id)}
                        />
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {label}
                        </span>
                        <span className="mono-num" style={{ fontSize: '10px', color: '#64748b' }}>
                          {ch.unit_in_ascii}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* System Analyses: designated system flow channel */}
        {analyzeMode === 'system' && (
          <div className="sidebar-input-group">
            <label className="sidebar-label">{intl.get('COMP_SYSTEM_FLOW_CHANNEL') || 'System Flow Channel'}</label>
            <select
              className="sidebar-input"
              value={systemFlowChannelId ?? ''}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '') {
                  setSystemFlowChannelId(null);
                } else {
                  const matched = flowChannels.find((f) => String(f.channel_id) === val);
                  const nextSysId = matched ? matched.channel_id : val;
                  setSystemFlowChannelId(nextSysId);
                  // Prevent the same flow sensor from being simultaneously bound to a compressor
                  setCompressors((prev) => {
                    const hasConflict = prev.some((c) => c.flowChannelId != null && String(c.flowChannelId) === String(nextSysId));
                    if (!hasConflict) return prev;
                    return prev.map((c) => {
                      if (c.flowChannelId != null && String(c.flowChannelId) === String(nextSysId)) {
                        const cloned = c.clone();
                        cloned.flowChannelId = null;
                        return cloned;
                      }
                      return c;
                    });
                  });
                }
              }}
            >
              {flowChannels.length === 0 && <option value="">{intl.get('COMP_NO_FLOW_CHANNELS') || 'No flow channels'}</option>}
              {flowChannels.map((ch) => (
                <option key={ch.channel_id} value={ch.channel_id}>
                  {ch.full_channel_name || ch.logic_channel_description || ch.channel_id}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Global Air Delivery / Flow Unit Selector */}
        <div className="sidebar-input-group">
          <label className="sidebar-label">{intl.get('COMP_FLOW_DISPLAY_UNIT') || 'Air Delivery Unit'}</label>
          <select
            className="sidebar-input mono-num"
            value={airDeliveryUnit}
            onChange={(e) => setAirDeliveryUnit(e.target.value)}
          >
            {AIR_DELIVERY_UNIT.map((u) => (
              <option key={u} value={u}>{u}</option>
            ))}
          </select>
        </div>

        <div className="sidebar-input-group">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
            <label className="sidebar-label" style={{ marginBottom: 0 }}>
              {intl.get('COMP_ANALYSIS_TIME_PERIOD') || 'Analysis Time Period'}
            </label>
            {fileTimeRange && (
              <button
                type="button"
                onClick={() => {
                  setStartTimeStr(formatDateTime(fileTimeRange.start));
                  setStopTimeStr(formatDateTime(fileTimeRange.stop));
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: '0 2px',
                  fontSize: '11px',
                  fontWeight: 700,
                  color: '#00ac86',
                  cursor: 'pointer',
                }}
              >
                {intl.get('COMP_FULL_RANGE') || 'Full Range'}
              </button>
            )}
          </div>
          <DatePicker
            className="sidebar-input"
            selected={parseDateTimeStr(startTimeStr, false)}
            onChange={(date) => setStartTimeStr(date ? formatDateTime(date.getTime()) : '')}
            dateFormat="yyyy-MM-dd HH:mm:ss"
            timeInputLabel={intl.get('GV_START_TIME_COLON') || 'Start Time:'}
            showMonthDropdown
            useShortMonthInDropdown
            showTimeInput
            placeholderText={intl.get('COMP_START') || 'YYYY-MM-DD HH:mm:ss'}
          />
          <div style={{ marginTop: '6px' }}>
            <DatePicker
              className="sidebar-input"
              selected={parseDateTimeStr(stopTimeStr, true)}
              onChange={(date) => setStopTimeStr(date ? formatDateTime(date.getTime()) : '')}
              dateFormat="yyyy-MM-dd HH:mm:ss"
              timeInputLabel={intl.get('GV_END_TIME_COLON') || 'End Time:'}
              showMonthDropdown
              useShortMonthInDropdown
              showTimeInput
              placeholderText={intl.get('COMP_END') || 'YYYY-MM-DD HH:mm:ss'}
            />
          </div>
        </div>

        <div className="sidebar-input-group">
          <label className="sidebar-label">{intl.get('COMP_CURRENCY') || 'Currency'}</label>
          <input
            className="sidebar-input"
            type="text"
            value={currency}
            onChange={(e) => setCurrency(e.target.value || '\u20AC')}
          />
        </div>

        {(analyzeMode === 'flow' || analyzeMode === 'system') && (
          <div className="sidebar-input-group">
            <label className="sidebar-label">{intl.get('COMP_COST_PER_M3_AIR') || 'Cost per m³ (air)'}</label>
            <input
              className="sidebar-input mono-num"
              type="number"
              step="0.001"
              min="0"
              value={costPerM3}
              onChange={(e) => setCostPerM3(parseFloat(e.target.value) || 0)}
            />
          </div>
        )}

        {/* Electricity Tariff (Compressor & System modes) */}
        {analyzeMode !== 'flow' && (
          <>
            <div className="sidebar-input-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                <label className="sidebar-label" style={{ margin: 0 }}>
                  {intl.get('COMP_ENERGY_COST') || `Energy Cost (${currency}/kWh)`}
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: '#00ac86', fontWeight: 700, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={dualTariff}
                    onChange={(e) => setDualTariff(e.target.checked)}
                  />
                  <span>{intl.get('COMP_DUAL_TARIFF_SHORT') || 'Peak/Off-Peak'}</span>
                </label>
              </div>

              {!dualTariff ? (
                <input
                  className="sidebar-input mono-num"
                  type="number"
                  step="0.01"
                  min="0"
                  value={energyCost}
                  onChange={(e) => setEnergyCost(parseFloat(e.target.value) || 0)}
                />
              ) : (
                <div className="sidebar-subcard">
                  <div className="tariff-period-row">
                    <span className="tariff-period-title">
                      {intl.get('COMP_TARIFF_PERIOD_1') || 'Period 1 (h → h / Rate)'}
                    </span>
                    <div className="tariff-period-grid">
                      <input
                        className="sidebar-input"
                        type="number"
                        min="0"
                        max="24"
                        aria-label="Period 1 start hour"
                        value={tariff1StartHour}
                        onChange={(e) => setTariff1StartHour(parseInt(e.target.value, 10) || 0)}
                      />
                      <span style={{ fontSize: '11px', color: '#64748b' }}>→</span>
                      <input
                        className="sidebar-input"
                        type="number"
                        min="0"
                        max="24"
                        aria-label="Period 1 end hour"
                        value={tariff1EndHour}
                        onChange={(e) => setTariff1EndHour(parseInt(e.target.value, 10) || 0)}
                      />
                      <input
                        className="sidebar-input"
                        type="number"
                        step="0.01"
                        min="0"
                        aria-label="Period 1 rate"
                        value={tariff1Cost}
                        onChange={(e) => setTariff1Cost(parseFloat(e.target.value) || 0)}
                      />
                    </div>
                  </div>

                  <div className="tariff-period-row">
                    <span className="tariff-period-title">
                      {intl.get('COMP_TARIFF_PERIOD_2') || 'Period 2 (h → h / Rate)'}
                    </span>
                    <div className="tariff-period-grid">
                      <input
                        className="sidebar-input"
                        type="number"
                        min="0"
                        max="24"
                        aria-label="Period 2 start hour"
                        value={tariff2StartHour}
                        onChange={(e) => setTariff2StartHour(parseInt(e.target.value, 10) || 0)}
                      />
                      <span style={{ fontSize: '11px', color: '#64748b' }}>→</span>
                      <input
                        className="sidebar-input"
                        type="number"
                        min="0"
                        max="24"
                        aria-label="Period 2 end hour"
                        value={tariff2EndHour}
                        onChange={(e) => setTariff2EndHour(parseInt(e.target.value, 10) || 0)}
                      />
                      <input
                        className="sidebar-input"
                        type="number"
                        step="0.01"
                        min="0"
                        aria-label="Period 2 rate"
                        value={tariff2Cost}
                        onChange={(e) => setTariff2Cost(parseFloat(e.target.value) || 0)}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="sidebar-input-group">
              <label className="sidebar-label">{intl.get('COMP_SUPPLY_VOLTAGE') || 'Supply Voltage (V)'}</label>
              <input
                className="sidebar-input mono-num"
                type="number"
                step="10"
                min="100"
                value={voltage}
                onChange={(e) => setVoltage(parseFloat(e.target.value) || 400)}
              />
            </div>
          </>
        )}

        <div className="sidebar-input-group">
          <label className="sidebar-label">
            {`${intl.get('COMP_LEAK_THRESHOLD_FLOW') || 'Leak Threshold Flow'} (${airDeliveryUnit})`}
          </label>
          <input
            className="sidebar-input mono-num"
            type="number"
            step="0.1"
            min="0"
            value={leakThreshold}
            onChange={(e) => setLeakThreshold(parseFloat(e.target.value) || 0)}
          />
        </div>

        {analyzeMode !== 'flow' && (
          <div className="sidebar-input-group">
            <label className="sidebar-label">{intl.get('COMP_CO2_EMISSION') || 'CO₂ Emission (kg/kWh)'}</label>
            <input
              className="sidebar-input mono-num"
              type="number"
              step="0.01"
              min="0"
              value={co2PerKwh}
              onChange={(e) => setCo2PerKwh(parseFloat(e.target.value) || 0)}
            />
          </div>
        )}

        <div className="sidebar-input-group">
          <label className="sidebar-label">{intl.get('COMP_WORKING_HOUR_PER_YEAR') || 'Working Hour / Year'}</label>
          <input
            className="sidebar-input mono-num"
            type="number"
            step="100"
            min="1"
            value={workHourPerYear}
            onChange={(e) => setWorkHourPerYear(parseInt(e.target.value, 10) || 8760)}
          />
        </div>

        {analyzeMode !== 'flow' && (
          <div className="sidebar-input-group" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <input
              type="checkbox"
              id="showCO2"
              checked={showCO2}
              onChange={(e) => setShowCO2(e.target.checked)}
            />
            <label htmlFor="showCO2" className="sidebar-label" style={{ margin: 0 }}>
              {intl.get('COMP_DISPLAY_CO2_IN_REPORT') || 'Display CO₂ in report'}
            </label>
          </div>
        )}

        <button
          className="sidebar-reload-btn"
          onClick={() => runAnalysis()}
          disabled={loading || (channelsReady && !canRunCurrentMode)}
        >
          {loading ? (intl.get('COMP_ANALYZING_BTN') || 'Analyzing...') : (intl.get('COMP_RUN_ANALYSIS') || 'Run Analysis')}
        </button>

        {analyzeMode !== 'flow' && (
          <button
            className="sidebar-settings-btn"
            onClick={handleOpenSettings}
            style={{
              width: '100%',
              padding: '12px',
              marginTop: '4px',
              backgroundColor: '#f1f5f9',
              color: '#475569',
              border: '1px solid #cbd5e1',
              borderRadius: '6px',
              fontWeight: '700',
              fontSize: '13px',
              cursor: 'pointer',
              transition: 'all 0.2s',
              outline: 'none',
            }}
          >
            {intl.get('COMP_CONFIGURE_COMPRESSORS') || 'Configure Compressors'}
          </button>
        )}

        {error && <div className="analyze-error">{error}</div>}
      </ResizableSidebar>

      {/* Main Content */}
      <main className="analyze-main-content">
        {loading ? (
          <div className="empty-state-container" style={{ height: '80vh' }}>
            <div className="empty-state-title">{intl.get('COMP_ANALYZING_DATA') || 'Analyzing & Compiling Compressor Data...'}</div>
            <div className="empty-state-desc" style={{ width: '300px' }}>
              <div style={{ width: '100%', height: '8px', background: '#cbd5e1', borderRadius: '4px', overflow: 'hidden', marginTop: '12px' }}>
                <div style={{ width: `${Math.round(progress * 100)}%`, height: '100%', background: '#00ac86', transition: 'width 0.1s ease' }} />
              </div>
              <div className="mono-num" style={{ fontSize: '11px', marginTop: '6px', color: '#64748b' }}>
                {intl.get('COMP_PERCENT_LOADED', { percent: (progress * 100).toFixed(0) }) || `${(progress * 100).toFixed(0)}% loaded`}
              </div>
              <button
                type="button"
                className="sidebar-reload-btn"
                style={{ marginTop: '12px' }}
                onClick={() => {
                  ++runIdRef.current;
                  abortRef.current?.close();
                  setLoading(false);
                }}
              >
                {intl.get('COMP_CANCEL_ANALYSIS') || 'Cancel Analysis'}
              </button>
            </div>
          </div>
        ) : activeReportReady ? (
          <div ref={reportContentRef} className="analyze-fade-in" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Report Header */}
            <div className="report-header screen-only" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="report-title-section" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <h2 className="report-main-title" style={{ fontSize: '22px', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                  {reportTitleText}
                </h2>
                <p className="report-subtitle" style={{ fontSize: '12px', color: '#64748b', margin: 0 }}>
                  {reportSubtitleText}
                </p>
              </div>
              <div className="report-header-actions">
                {SHOW_ANALYSIS_JSON_ACTIONS && (
                  <>
                    <input
                      ref={importJsonRef}
                      type="file"
                      accept=".json"
                      hidden
                      onChange={handleImportJson}
                    />
                    <button type="button" className="atc-chip-btn no-print" onClick={handleExportJson}>
                      {intl.get('COMP_EXPORT_JSON') || 'Export JSON'}
                    </button>
                    <button type="button" className="atc-chip-btn no-print" onClick={() => importJsonRef.current?.click()}>
                      {intl.get('COMP_IMPORT_JSON') || 'Import JSON'}
                    </button>
                  </>
                )}
                <button type="button" className="atc-chip-btn no-print" onClick={handleExportCsv}>
                  {intl.get('COMP_EXPORT_CSV') || 'Export CSV'}
                </button>
                {analyzeMode !== 'flow' && (
                  <div className="report-view-toggle" role="group" aria-label={intl.get('COMP_REPORT_VIEW_MODE') || 'Report Detail Level'}>
                    <button
                      type="button"
                      className={`report-view-toggle-btn ${reportDetailMode === 'compact' ? 'active' : ''}`}
                      onClick={() => setReportDetailMode('compact')}
                    >
                      {intl.get('COMP_VIEW_COMPACT') || 'Compact View'}
                    </button>
                    <button
                      type="button"
                      className={`report-view-toggle-btn ${reportDetailMode === 'detailed' ? 'active' : ''}`}
                      onClick={() => setReportDetailMode('detailed')}
                    >
                      {intl.get('COMP_VIEW_FULL_CAA') || 'Full CAA Details'}
                    </button>
                  </div>
                )}
                <button
                  className="export-pdf-btn"
                  onClick={() => setReportSetupOpen(true)}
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
              </div>
            </div>

            {/* Print Header */}
            <div className="print-only" style={{ marginBottom: '24px' }}>
              <h2 style={{ fontSize: '26px', fontWeight: '800', color: '#0f172a', margin: '0 0 6px 0' }}>{reportTitleText}</h2>
              <p style={{ fontSize: '14px', color: '#64748b', margin: 0 }}>
                {reportSubtitleText} — {intl.get('COMP_GENERATED_ON') || 'Generated on'} {formatDateTime(Date.now())}
              </p>
            </div>

            {snapshotConfig && (
              snapshotConfig.mode !== analyzeMode ||
              snapshotConfig.startTimeStr !== startTimeStr ||
              snapshotConfig.stopTimeStr !== stopTimeStr ||
              snapshotConfig.systemFlowChannelId !== systemFlowChannelId ||
              snapshotConfig.voltage !== voltage ||
              JSON.stringify(snapshotConfig.selectedFlowChannelIds) !== JSON.stringify(selectedFlowChannelIds) ||
              (analyzeMode !== 'flow' && JSON.stringify(snapshotConfig.compressors) !== JSON.stringify(compressors.map((c) => (c.toJSON ? c.toJSON() : c))))
            ) && (
              <div className="no-print" style={{ padding: '8px 12px', background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', borderRadius: '8px', fontWeight: 700, fontSize: 12 }}>
                {intl.get('COMP_SETTINGS_CHANGED_RERUN') || 'Settings changed — Run Analysis'}
              </div>
            )}

            <AnalyzeTrendChart
              ref={trendChartRef}
              mode={analyzeMode}
              compressors={compressors}
              channels={allChannels}
              selectedFlowChannelIds={selectedFlowChannelIds}
              systemFlowChannelId={systemFlowChannelId}
              startTimeMs={startTimeStr ? parseDateTimeStr(startTimeStr, false)?.getTime() ?? null : null}
              stopTimeMs={stopTimeStr ? parseDateTimeStr(stopTimeStr, true)?.getTime() ?? null : null}
              flowUnit={airDeliveryUnit}
              leakThreshold={leakThreshold}
              onChangeLeakThreshold={(value) => setLeakThreshold(Math.round((Number(value) || 0) * 100) / 100)}
              annotations={annotations}
              onChangeAnnotations={setAnnotations}
              seriesColors={curveColors}
              onChangeSeriesColors={handleCurveColorsChange}
            />

            {/* ── MODE A: FLOW ANALYSES REPORT ── */}
            {analyzeMode === 'flow' && flowReport && (
              <>
                <div className="metrics-grid">
                  <div className="metric-card">
                    <div className="metric-icon-wrap primary"><Icons.FlowWave /></div>
                    <div className="metric-info">
                      <span className="metric-label">{intl.get('COMP_TOTAL_AIR_DELIVERY') || 'Total Air Delivery'}</span>
                      <span className="metric-value mono-num">{fmt(flowReport.totalAirDelivery, 1)} {flowReport.consumptionUnit}</span>
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-icon-wrap warning"><Icons.Dollar /></div>
                    <div className="metric-info">
                      <span className="metric-label">{intl.get('COMP_TOTAL_COST') || 'Total Cost'}</span>
                      <span className="metric-value mono-num">{fmtCost(flowReport.totalCost)}</span>
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-icon-wrap info"><Icons.Clock /></div>
                    <div className="metric-info">
                      <span className="metric-label">{intl.get('COMP_AVERAGE_FLOW') || 'Average Flow'}</span>
                      <span className="metric-value mono-num">{fmtFlow(flowReport.averageFlow, flowReport.flowResolution)} {flowReport.flowUnit}</span>
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-icon-wrap warning"><Icons.Droplet /></div>
                    <div className="metric-info">
                      <span className="metric-label">{intl.get('COMP_TOTAL_LEAKAGE') || 'Total Leakage'}</span>
                      <span className="metric-value mono-num">
                        {flowReport.hasLeakBaseline ? `${fmt(flowReport.totalLeakage, 1)} ${flowReport.consumptionUnit}` : NO_LEAK_DASH}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="table-card">
                  <h4 className="card-title">{intl.get('COMP_FLOW_SYSTEM_SUMMARY') || 'Flow & System Summary'}</h4>
                  <div className="report-table-wrapper">
                    <table className="report-table">
                      <tbody>
                        <tr>
                          <td><strong>{intl.get('COMP_AVERAGE_FLOW') || 'Average Flow'}</strong></td>
                          <td className="mono-num">{fmtFlow(flowReport.averageFlow, flowReport.flowResolution)} {flowReport.flowUnit}</td>
                          <td><strong>{intl.get('COMP_MAX_FLOW') || 'Max Flow'}</strong></td>
                          <td className="mono-num">{fmtFlow(flowReport.maxFlow, flowReport.flowResolution)} {flowReport.flowUnit}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_MIN_FLOW') || 'Min Flow'}</strong></td>
                          <td className="mono-num">{fmtFlow(flowReport.minFlow, flowReport.flowResolution)} {flowReport.flowUnit}</td>
                          <td><strong>{intl.get('COMP_VALID_RECORD_TIME') || 'Valid Record Time'}</strong></td>
                          <td className="mono-num">{fmtHrs(flowReport.validHours)}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_TOTAL_AIR_DELIVERY') || 'Total Air Delivery'}</strong></td>
                          <td className="mono-num">{fmt(flowReport.totalAirDelivery, 1)} {flowReport.consumptionUnit}</td>
                          <td><strong>{intl.get('COMP_TOTAL_AIR_DELIVERY_1YR') || 'Total Air Delivery (1 yr)'}</strong></td>
                          <td className="mono-num">{fmt(flowReport.totalAirDeliveryOneYear, 0)} {flowReport.consumptionUnit}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_COST_PER_M3') || 'Cost per m³'}</strong></td>
                          <td className="mono-num">{fmtCost(flowReport.costPerM3)}/m³</td>
                          <td><strong>{intl.get('COMP_TOTAL_COST') || 'Total Cost'}</strong></td>
                          <td className="mono-num">{fmtCost(flowReport.totalCost)}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_TOTAL_COST_1YR') || 'Total Cost (1 yr)'}</strong></td>
                          <td className="mono-num">{fmtCost(flowReport.totalCostOneYear)}</td>
                          <td></td>
                          <td></td>
                        </tr>
                        <tr style={{ borderTop: '1.5px solid #cbd5e1' }}>
                          <td><strong>{intl.get('COMP_AVERAGE_LEAKAGE') || 'Average Leakage'}</strong></td>
                          <td className="mono-num">
                            {flowReport.hasLeakBaseline ? `${fmtFlow(flowReport.averageLeakage, flowReport.flowResolution)} ${flowReport.flowUnit}` : NO_LEAK_DASH}
                          </td>
                          <td><strong>{intl.get('COMP_TOTAL_LEAKAGE') || 'Total Leakage'}</strong></td>
                          <td className="mono-num">
                            {flowReport.hasLeakBaseline ? `${fmt(flowReport.totalLeakage, 1)} ${flowReport.consumptionUnit}` : NO_LEAK_DASH}
                          </td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_LEAKAGE_RATE') || 'Leakage Rate'}</strong></td>
                          <td className="mono-num">{flowReport.hasLeakBaseline ? fmtPct(flowReport.leakageRate) : NO_LEAK_DASH}</td>
                          <td><strong>{intl.get('COMP_LEAKAGE_COST') || 'Leakage Cost'}</strong></td>
                          <td className="mono-num">{flowReport.hasLeakBaseline ? fmtCost(flowReport.leakageCost) : NO_LEAK_DASH}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_TOTAL_LEAKAGE_1YR') || 'Total Leakage (1 yr)'}</strong></td>
                          <td className="mono-num">
                            {flowReport.hasLeakBaseline ? `${fmt(flowReport.totalLeakageOneYear, 1)} ${flowReport.consumptionUnit}` : NO_LEAK_DASH}
                          </td>
                          <td><strong>{intl.get('COMP_LEAKAGE_COST_1YR') || 'Leakage Cost (1 yr)'}</strong></td>
                          <td className="mono-num">{flowReport.hasLeakBaseline ? fmtCost(flowReport.leakageCostOneYear) : NO_LEAK_DASH}</td>
                        </tr>
                        {renderEnvExtremeRows()}
                      </tbody>
                    </table>
                  </div>
                </div>

                {flowReport.channels.length > 0 && (
                  <div className="charts-row">
                    <div className="chart-card" style={{ flex: 1 }}>
                      <h4 className="card-title">{intl.get('COMP_AIR_DELIVERY_BY_CHANNEL') || 'Air Delivery by Flow Channel'}</h4>
                      <svg ref={flowBarRef} width="100%" height="300" />
                    </div>
                  </div>
                )}

                <div className="table-card">
                  <h4 className="card-title">{intl.get('COMP_FLOW_CHANNEL_DETAILS') || 'Flow Channel Details'}</h4>
                  <div className="report-table-wrapper">
                    <table className="report-table">
                      <thead>
                        <tr>
                          <th>{intl.get('COMP_TH_FLOW_CHANNEL') || 'Channel'}</th>
                          <th>{intl.get('COMP_TH_TOTAL_H') || 'Total (h)'}</th>
                          <th>{`${intl.get('COMP_TH_AVG_FLOW') || 'Avg Flow'} (${flowReport.flowUnit})`}</th>
                          <th>{`${intl.get('COMP_MAX_FLOW') || 'Max Flow'} (${flowReport.flowUnit})`}</th>
                          <th>{`${intl.get('COMP_MIN_FLOW') || 'Min Flow'} (${flowReport.flowUnit})`}</th>
                          <th>{`${intl.get('COMP_TOTAL_AIR_DELIVERY') || 'Total Air Delivery'} (${flowReport.consumptionUnit})`}</th>
                          <th>{`${intl.get('COMP_TOTAL_AIR_DELIVERY_1YR') || 'Air Delivery (1 yr)'} (${flowReport.consumptionUnit})`}</th>
                          <th>{`${intl.get('COMP_TOTAL_COST') || 'Cost'} (${currency})`}</th>
                          <th>{`${intl.get('COMP_TOTAL_COST_1YR') || 'Cost (1 yr)'} (${currency})`}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {flowReport.channels.map((ch) => (
                          <tr key={ch.channelId}>
                            <td><strong>{ch.name}</strong></td>
                            <td className="mono-num">{fmtHrs(ch.validHours)}</td>
                            <td className="mono-num">{fmtFlow(ch.averageFlow, ch.resolution)}</td>
                            <td className="mono-num">{fmtFlow(ch.maxFlow, ch.resolution)}</td>
                            <td className="mono-num">{fmtFlow(ch.minFlow, ch.resolution)}</td>
                            <td className="mono-num">{fmt(ch.totalAirDelivery, 1)}</td>
                            <td className="mono-num">{fmt(ch.totalAirDeliveryOneYear, 0)}</td>
                            <td className="mono-num">{fmtCost(ch.totalCost)}</td>
                            <td className="mono-num">{fmtCost(ch.totalCostOneYear)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="footer-total-row">
                          <td><strong>{intl.get('COMP_TOTAL') || 'Total'}</strong></td>
                          <td className="mono-num">{fmtHrs(flowReport.validHours)}</td>
                          <td className="mono-num">{fmtFlow(flowReport.averageFlow, flowReport.flowResolution)}</td>
                          <td className="mono-num">{fmtFlow(flowReport.maxFlow, flowReport.flowResolution)}</td>
                          <td className="mono-num">{fmtFlow(flowReport.minFlow, flowReport.flowResolution)}</td>
                          <td className="mono-num">{fmt(flowReport.totalAirDelivery, 1)}</td>
                          <td className="mono-num">{fmt(flowReport.totalAirDeliveryOneYear, 0)}</td>
                          <td className="mono-num">{fmtCost(flowReport.totalCost)}</td>
                          <td className="mono-num">{fmtCost(flowReport.totalCostOneYear)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              </>
            )}

            {/* ── MODE B & C: COMPRESSOR / SYSTEM ANALYSES REPORT ── */}
            {analyzeMode !== 'flow' && systemResult && (
              <>
                {(() => {
                  const unconfiguredCount = selectedComps.filter(
                    (c) => c.Type === COMPRESSOR_TYPE_LOAD_UNLOAD && !c.isFlowChannel && c.flowChannelId == null && !(c.FullLoadAirDelivery > 0)
                  ).length;
                  if (unconfiguredCount === 0) return null;
                  return (
                    <div
                      className="no-print"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        padding: '10px 14px',
                        marginBottom: '12px',
                        borderRadius: '8px',
                        backgroundColor: '#fffbeb',
                        border: '1px solid #fcd34d',
                        color: '#92400e',
                        fontSize: '12px',
                      }}
                    >
                      <span>
                        {intl.get('COMP_UNCONFIGURED_FAD_NOTICE', { count: unconfiguredCount })
                          || `${unconfiguredCount} fixed-speed compressor(s) have Air Delivery (FAD) set to 0. Enter nameplate FAD in Configure Compressors to calculate air delivery and specific power.`}
                      </span>
                      <button
                        type="button"
                        onClick={handleOpenSettings}
                        style={{
                          flexShrink: 0,
                          padding: '5px 10px',
                          borderRadius: '6px',
                          border: '1px solid #f59e0b',
                          backgroundColor: '#ffffff',
                          color: '#92400e',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {intl.get('COMP_CONFIGURE_COMPRESSORS') || 'Configure Compressors'}
                      </button>
                    </div>
                  );
                })()}
                <div className="metrics-grid">
                  <div className="metric-card">
                    <div className="metric-icon-wrap primary"><Icons.Energy /></div>
                    <div className="metric-info">
                      <span className="metric-label">{intl.get('COMP_TOTAL_ENERGY') || 'Total Energy'}</span>
                      <span className="metric-value mono-num">{fmtKwh(systemResult.totalEnergyConsumption)}</span>
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-icon-wrap warning"><Icons.Dollar /></div>
                    <div className="metric-info">
                      <span className="metric-label">{intl.get('COMP_TOTAL_COST') || 'Total Cost'}</span>
                      <span className="metric-value mono-num">{fmtCost(systemResult.totalCost)}</span>
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-icon-wrap info"><Icons.Clock /></div>
                    <div className="metric-info">
                      <span className="metric-label">{intl.get('COMP_FULL_LOAD_HOURS') || 'Full Load Hours'}</span>
                      <span className="metric-value mono-num">{fmtHrs(systemResult.totalFullLoadHours)}</span>
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-icon-wrap warning"><Icons.Droplet /></div>
                    <div className="metric-info">
                      <span className="metric-label">{intl.get('COMP_TOTAL_LEAKAGE') || 'Total Leakage'}</span>
                      <span className="metric-value mono-num">
                        {analyzeMode === 'system' && systemComparison
                          ? (systemComparison.hasLeakBaseline ? `${fmt(systemComparison.totalLeakage, 1)} ${systemComparison.consumptionUnit}` : NO_LEAK_DASH)
                          : (systemResult.hasLeakBaseline ? `${fmt(systemResult.totalLeakage, 1)} ${systemResult.consumptionUnit}` : NO_LEAK_DASH)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* System Analyze — CAA y (x) Side-by-Side Comparison Table */}
                {analyzeMode === 'system' && systemFlowResult && systemComparison && (
                  <div className="table-card">
                    <h4 className="card-title">
                      {intl.get('COMP_SYSTEM_COMPARISON_TITLE') || 'System vs. Compressor Comparison — y (x)'}
                    </h4>
                    <div className="comparison-legend-bar">
                      <span>
                        <strong style={{ color: '#0f172a' }}>y</strong> = {intl.get('COMP_YX_MEASURED_SENSOR') || 'Measured Main System Flow Sensor'}
                      </span>
                      <span>|</span>
                      <span>
                        <strong style={{ color: '#475569' }}>(x)</strong> = {intl.get('COMP_YX_COMPRESSOR_SUM') || 'Calculated Sum of Compressors'}
                      </span>
                      {systemComparison.airDeliveryDeltaPct != null && (
                        <span className={`delta-badge ${Math.abs(systemComparison.airDeliveryDeltaPct) > 0.15 ? 'warn' : ''}`}>
                          Δ {(systemComparison.airDeliveryDeltaPct >= 0 ? '+' : '') + (systemComparison.airDeliveryDeltaPct * 100).toFixed(1)}%
                        </span>
                      )}
                    </div>
                    <div className="report-table-wrapper">
                      <table className="report-table">
                        <tbody>
                          <tr>
                            <td><strong>{intl.get('COMP_AVERAGE_FLOW') || 'Average Flow'}</strong></td>
                            <td>
                              <span className="yx-primary">{fmtFlow(systemComparison.measuredAverageFlow, flowDisplayRes)}</span>
                              <span className="yx-secondary">({fmtFlow(systemComparison.compressorAverageFlow, flowDisplayRes)}) {systemComparison.flowUnit}</span>
                            </td>
                            <td><strong>{intl.get('COMP_MAX_FLOW') || 'Max Flow'}</strong></td>
                            <td>
                              <span className="yx-primary">{fmtFlow(systemComparison.measuredMaxFlow, flowDisplayRes)}</span>
                              <span className="yx-secondary">({fmtFlow(systemComparison.compressorMaxFlow, flowDisplayRes)}) {systemComparison.flowUnit}</span>
                            </td>
                          </tr>
                          <tr>
                            <td><strong>{intl.get('COMP_MIN_FLOW') || 'Min Flow'}</strong></td>
                            <td className="mono-num">{fmtFlow(systemComparison.measuredMinFlow, flowDisplayRes)} {systemComparison.flowUnit}</td>
                            <td><strong>{intl.get('COMP_VALID_RECORD_TIME') || 'Valid Record Time'}</strong></td>
                            <td className="mono-num">{fmtHrs(systemComparison.validHours)}</td>
                          </tr>
                          <tr>
                            <td><strong>{intl.get('COMP_TOTAL_AIR_DELIVERY') || 'Total Air Delivery'}</strong></td>
                            <td>
                              <span className="yx-primary">{fmt(systemComparison.measuredTotalAirDelivery, 1)}</span>
                              <span className="yx-secondary">({fmt(systemComparison.compressorTotalAirDelivery, 1)}) {systemComparison.consumptionUnit}</span>
                            </td>
                            <td><strong>{intl.get('COMP_TOTAL_AIR_DELIVERY_1YR') || 'Total Air Delivery (1 yr)'}</strong></td>
                            <td>
                              <span className="yx-primary">{fmt(systemComparison.measuredTotalAirDeliveryOneYear, 0)}</span>
                              <span className="yx-secondary">({fmt(systemComparison.compressorTotalAirDeliveryOneYear, 0)}) {systemComparison.consumptionUnit}</span>
                            </td>
                          </tr>
                          <tr>
                            <td><strong>{intl.get('COMP_SYSTEM_SPECIFIC_POWER') || 'System Specific Power'}</strong></td>
                            <td>
                              <span className="yx-primary">{fmt(systemComparison.systemSpecificPower, 4)}</span>
                              <span className="yx-secondary">({fmt(systemComparison.compressorSpecificPower, 4)}) kWh/{systemComparison.consumptionUnit}</span>
                            </td>
                            <td><strong>{intl.get('COMP_AIR_UNIT_COST') || `Cost per ${systemComparison.consumptionUnit}`}</strong></td>
                            <td>
                              <span className="yx-primary">{fmtCost(systemComparison.systemCostPerVolumeUnit)}</span>
                              <span className="yx-secondary">({fmtCost(systemComparison.compressorCostPerVolumeUnit)})/{systemComparison.consumptionUnit}</span>
                            </td>
                          </tr>
                          <tr style={{ borderTop: '1.5px solid #cbd5e1' }}>
                            <td><strong>{intl.get('COMP_AVERAGE_LEAKAGE') || 'Average Leakage'}</strong></td>
                            <td className="mono-num">
                              {systemComparison.hasLeakBaseline ? `${fmtFlow(systemComparison.averageLeakage, flowDisplayRes)} ${systemComparison.flowUnit}` : NO_LEAK_DASH}
                            </td>
                            <td><strong>{intl.get('COMP_TOTAL_LEAKAGE') || 'Total Leakage'}</strong></td>
                            <td className="mono-num">
                              {systemComparison.hasLeakBaseline ? `${fmt(systemComparison.totalLeakage, 1)} ${systemComparison.consumptionUnit}` : NO_LEAK_DASH}
                            </td>
                          </tr>
                          <tr>
                            <td><strong>{intl.get('COMP_LEAKAGE_RATE') || 'Leakage Rate'}</strong></td>
                            <td className="mono-num">{systemComparison.hasLeakBaseline ? fmtPct(systemComparison.leakageRate) : NO_LEAK_DASH}</td>
                            <td><strong>{intl.get('COMP_LEAKAGE_COST') || 'Leakage Cost'}</strong></td>
                            <td className="mono-num">{systemComparison.hasLeakBaseline ? fmtCost(systemComparison.leakageCost) : NO_LEAK_DASH}</td>
                          </tr>
                          <tr>
                            <td><strong>{intl.get('COMP_TOTAL_LEAKAGE_1YR') || 'Total Leakage (1 yr)'}</strong></td>
                            <td className="mono-num">
                              {systemComparison.hasLeakBaseline ? `${fmt(systemComparison.totalLeakageOneYear, 1)} ${systemComparison.consumptionUnit}` : NO_LEAK_DASH}
                            </td>
                            <td><strong>{intl.get('COMP_LEAKAGE_COST_1YR') || 'Leakage Cost (1 yr)'}</strong></td>
                            <td className="mono-num">{systemComparison.hasLeakBaseline ? fmtCost(systemComparison.leakageCostOneYear) : NO_LEAK_DASH}</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Flow & System Summary Table */}
                <div className="table-card">
                  <h4 className="card-title">{intl.get('COMP_FLOW_SYSTEM_SUMMARY') || 'Flow & System Summary'}</h4>
                  <div className="report-table-wrapper">
                    <table className="report-table">
                      <tbody>
                        <tr>
                          <td><strong>{intl.get('COMP_AVERAGE_FLOW') || 'Average Flow'}</strong></td>
                          <td className="mono-num">{fmtFlow(systemResult.averageFlow, flowDisplayRes)} {systemResult.flowUnit}</td>
                          <td><strong>{intl.get('COMP_MAX_FLOW') || 'Max Flow'}</strong></td>
                          <td className="mono-num">{fmtFlow(systemResult.maxFlow, flowDisplayRes)} {systemResult.flowUnit}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_MIN_FLOW') || 'Min Flow'}</strong></td>
                          <td className="mono-num">{fmtFlow(systemResult.minFlow, flowDisplayRes)} {systemResult.flowUnit}</td>
                          <td><strong>{intl.get('COMP_TOTAL_AIR_DELIVERY') || 'Total Air Delivery'}</strong></td>
                          <td className="mono-num">{fmt(systemResult.totalAirDelivery, 1)} {systemResult.consumptionUnit}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_TOTAL_AIR_DELIVERY_1YR') || 'Total Air Delivery (1 yr)'}</strong></td>
                          <td className="mono-num">{fmt(systemResult.totalAirDeliveryOneYear, 0)} {systemResult.consumptionUnit}</td>
                          <td><strong>{intl.get('COMP_TH_SPEC_POWER') || 'Spec. Power'}</strong></td>
                          <td className="mono-num">{fmt(systemResult.specificPower, 4)} kWh/{systemResult.consumptionUnit}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_TOTAL_COST') || 'Total Cost'}</strong></td>
                          <td className="mono-num">{fmtCost(systemResult.totalCost)}</td>
                          <td><strong>{intl.get('COMP_TOTAL_COST_1YR') || 'Total Cost (1 yr)'}</strong></td>
                          <td className="mono-num">{fmtCost(systemResult.totalCostOneYear)}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_AIR_UNIT_COST') || `Cost per ${systemResult.consumptionUnit}`}</strong></td>
                          <td className="mono-num">{fmtCost(systemResult.costPerVolumeUnit)}/{systemResult.consumptionUnit}</td>
                          <td><strong>{intl.get('COMP_VALID_RECORD_TIME') || 'Valid Record Time'}</strong></td>
                          <td className="mono-num">{fmtHrs(systemResult.validHours)}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_NUMBER_OF_COMPRESSORS') || 'Number of Compressors'}</strong></td>
                          <td className="mono-num">{systemResult.numCompressorsSelected} / {systemResult.numCompressors}</td>
                          <td></td>
                          <td></td>
                        </tr>
                        <tr style={{ borderTop: '1.5px solid #cbd5e1' }}>
                          <td><strong>{intl.get('COMP_AVERAGE_LEAKAGE') || 'Average Leakage'}</strong></td>
                          <td className="mono-num">
                            {systemResult.hasLeakBaseline ? `${fmtFlow(systemResult.averageLeakage, flowDisplayRes)} ${systemResult.flowUnit}` : NO_LEAK_DASH}
                          </td>
                          <td><strong>{intl.get('COMP_TOTAL_LEAKAGE') || 'Total Leakage'}</strong></td>
                          <td className="mono-num">
                            {systemResult.hasLeakBaseline ? `${fmt(systemResult.totalLeakage, 1)} ${systemResult.consumptionUnit}` : NO_LEAK_DASH}
                          </td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_LEAKAGE_RATE') || 'Leakage Rate'}</strong></td>
                          <td className="mono-num">{systemResult.hasLeakBaseline ? fmtPct(systemResult.leakageRate) : NO_LEAK_DASH}</td>
                          <td><strong>{intl.get('COMP_LEAKAGE_COST') || 'Leakage Cost'}</strong></td>
                          <td className="mono-num">{systemResult.hasLeakBaseline ? fmtCost(systemResult.leakageCost) : NO_LEAK_DASH}</td>
                        </tr>
                        <tr>
                          <td><strong>{intl.get('COMP_LEAKAGE_COST_1YR') || 'Leakage Cost (1 yr)'}</strong></td>
                          <td className="mono-num">{systemResult.hasLeakBaseline ? fmtCost(systemResult.leakageCostOneYear) : NO_LEAK_DASH}</td>
                          <td><strong>{intl.get('COMP_TOTAL_LEAKAGE_1YR') || 'Total Leakage (1 yr)'}</strong></td>
                          <td className="mono-num">
                            {systemResult.hasLeakBaseline ? `${fmt(systemResult.totalLeakageOneYear, 1)} ${systemResult.consumptionUnit}` : NO_LEAK_DASH}
                          </td>
                        </tr>
                        {showCO2 && (
                          <tr style={{ borderTop: '1.5px solid #cbd5e1' }}>
                            <td><strong>{intl.get('COMP_TOTAL_CO2') || 'Total CO₂'}</strong></td>
                            <td className="mono-num">{fmt(systemResult.totalCO2Emmision, 2)} kg</td>
                            <td><strong>{intl.get('COMP_TOTAL_CO2_1YR') || 'Total CO₂ (1 yr)'}</strong></td>
                            <td className="mono-num">{fmt(systemResult.totalCO2EmmisionOneYear, 2)} kg</td>
                          </tr>
                        )}
                        {renderEnvExtremeRows()}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Charts */}
                <div className="charts-row">
                  <div className="chart-card" style={{ flex: 1 }}>
                    <h4 className="card-title">{intl.get('COMP_LOAD_DISTRIBUTION') || 'Load Distribution'}</h4>
                    <svg ref={pieRef} style={{ width: '100%', height: 'auto', display: 'block', aspectRatio: '440 / 220' }} />
                  </div>
                  <div className="chart-card" style={{ flex: 1.4 }}>
                    <h4 className="card-title">{intl.get('COMP_ENERGY_BY_COMPRESSOR') || 'Energy by Compressor'}</h4>
                    <svg ref={barRef} style={{ width: '100%', height: 'auto', display: 'block', aspectRatio: '620 / 220' }} />
                  </div>
                </div>

                {/* Per-Compressor & 1-Year Projection Tables (Compact OR Full CAA Breakdown) */}
                {reportDetailMode === 'detailed' ? (
                  <>
                    {/* Full CAA Breakdown — Measurement Period (transposed: rows = metrics, cols = compressors + Total) */}
                    <div className="table-card">
                      <h4 className="card-title">{intl.get('COMP_FULL_CAA_PERIOD_TITLE') || 'Full CAA Breakdown — Measurement Period'}</h4>
                      <div className="report-table-wrapper">
                        <table className="report-table caa-detail-table">
                          <thead>
                            <tr>
                              <th>{intl.get('COMP_TH_PARAMETER') || 'Parameter'}</th>
                              {selectedComps.map((c, i) => (
                                <th key={i}>{c.Description}</th>
                              ))}
                              <th className="caa-total-col">{intl.get('COMP_TOTAL') || 'Total'}</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr>
                              <td><strong>{intl.get('COMP_TH_TYPE') || 'Type'}</strong></td>
                              {selectedComps.map((c, i) => (
                                <td key={i}>{c.Type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY ? 'VF' : 'L/U'}</td>
                              ))}
                              <td className="caa-total-col">—</td>
                            </tr>
                            <tr>
                              <td><strong>{intl.get('COMP_VALID_RECORD_TIME') || 'Valid Record Time'}</strong></td>
                              {selectedComps.map((c, i) => (
                                <td key={i} className="mono-num">{fmtHrs(c.TotalHours)}</td>
                              ))}
                              <td className="mono-num caa-total-col">{fmtHrs(systemResult.validHours)}</td>
                            </tr>

                            <tr className="caa-section-row">
                              <td colSpan={selectedComps.length + 2}>{intl.get('COMP_SEC_OPERATING_TIME') || 'Operating Time & Cycles'}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_FULL_LOAD_H') || 'Full Load (h)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtHrs(c.FullLoadHours)}</td>)}
                              <td className="mono-num caa-total-col">{fmtHrs(systemResult.totalFullLoadHours)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_FULL_PCT') || 'Full (%)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtPct(c.FullLoadPercentageMeasurementInterval)}</td>)}
                              <td className="mono-num caa-total-col">—</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_UNLOAD_H') || 'Unload (h)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtHrs(c.UnLoadHours)}</td>)}
                              <td className="mono-num caa-total-col">{fmtHrs(systemResult.totalUnLoadHours)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_UNLOAD_PCT') || 'Unload (%)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtPct(c.UnLoadPercentageMeasurementInterval)}</td>)}
                              <td className="mono-num caa-total-col">—</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_NO_LOAD_H') || 'Stopped (h)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtHrs(c.NoLoadHours)}</td>)}
                              <td className="mono-num caa-total-col">{fmtHrs(systemResult.totalNoLoadHours)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_NO_LOAD_PCT') || 'Stopped (%)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtPct(c.NoLoadPercentageMeasurementInterval)}</td>)}
                              <td className="mono-num caa-total-col">—</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_STARTS') || 'Starts (#)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.NumStarts, 0)}</td>)}
                              <td className="mono-num caa-total-col">{fmt(selectedComps.reduce((s, c) => s + c.NumStarts, 0), 0)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_CYCLES') || 'Cycles (#)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.NumOfLoad_UnloadChanges, 0)}</td>)}
                              <td className="mono-num caa-total-col">{fmt(selectedComps.reduce((s, c) => s + c.NumOfLoad_UnloadChanges, 0), 0)}</td>
                            </tr>

                            <tr className="caa-section-row">
                              <td colSpan={selectedComps.length + 2}>{intl.get('COMP_SEC_ENERGY_COST') || 'Energy Consumption & Cost Breakdown'}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_FULL_LOAD_ENERGY') || 'Full Load Energy (kWh)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtKwh(c.FullLoadEnergyConsumption)}</td>)}
                              <td className="mono-num caa-total-col">{fmtKwh(systemResult.totalFullLoadEnergy)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_UNLOAD_ENERGY') || 'Unload Energy (kWh)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtKwh(c.UnLoadEnergyConsumption)}</td>)}
                              <td className="mono-num caa-total-col">{fmtKwh(systemResult.totalUnLoadEnergy)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_NO_LOAD_ENERGY') || 'Stopped Energy (kWh)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtKwh(c.NoLoadEnergyConsumption)}</td>)}
                              <td className="mono-num caa-total-col">{fmtKwh(systemResult.totalNoLoadEnergy)}</td>
                            </tr>
                            <tr className="caa-highlight-row">
                              <td>{intl.get('COMP_TOTAL_ENERGY') || 'Total Energy'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtKwh(c.TotalEnergyConsumption)}</td>)}
                              <td className="mono-num caa-total-col">{fmtKwh(systemResult.totalEnergyConsumption)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_FULL_LOAD_COST') || 'Full Load Cost'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.FullLoadEnergyCost)}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(systemResult.totalFullLoadCost)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_UNLOAD_COST') || 'Unload Cost'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.UnLoadEnergyCost)}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(systemResult.totalUnLoadCost)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_NO_LOAD_COST') || 'Stopped Cost'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.NoLoadEnergyCost)}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(systemResult.totalNoLoadCost)}</td>
                            </tr>
                            <tr className="caa-highlight-row">
                              <td>{intl.get('COMP_TOTAL_COST') || 'Total Cost'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.TotalCost)}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(systemResult.totalCost)}</td>
                            </tr>

                            <tr className="caa-section-row">
                              <td colSpan={selectedComps.length + 2}>{intl.get('COMP_SEC_AIR_EFFICIENCY') || 'Air Delivery & Efficiency'}</td>
                            </tr>
                            <tr>
                              <td>{`${intl.get('COMP_MAX_FLOW') || 'Max Flow'} (${systemResult.flowUnit})`}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtFlow(c.MaxFlow, flowDisplayRes)}</td>)}
                              <td className="mono-num caa-total-col">{fmtFlow(systemResult.maxFlow, flowDisplayRes)}</td>
                            </tr>
                            <tr>
                              <td>{`${intl.get('COMP_AVERAGE_FLOW') || 'Average Flow'} (${systemResult.flowUnit})`}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtFlow(c.AverageFlow, flowDisplayRes)}</td>)}
                              <td className="mono-num caa-total-col">{fmtFlow(systemResult.averageFlow, flowDisplayRes)}</td>
                            </tr>
                            <tr>
                              <td>{`${intl.get('COMP_TOTAL_AIR_DELIVERY') || 'Total Air Delivery'} (${systemResult.consumptionUnit})`}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.TotalAirDeliveryAmount, 1)}</td>)}
                              <td className="mono-num caa-total-col">{fmt(systemResult.totalAirDelivery, 1)}</td>
                            </tr>
                            <tr>
                              <td>{`${intl.get('COMP_TH_SPEC_POWER') || 'Spec. Power'} (kWh/${systemResult.consumptionUnit})`}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.SpecificPower, 4)}</td>)}
                              <td className="mono-num caa-total-col">{fmt(systemResult.specificPower, 4)}</td>
                            </tr>
                            <tr>
                              <td>{`${intl.get('COMP_AIR_UNIT_COST') || 'Air Unit Cost'} (${currency}/${systemResult.consumptionUnit})`}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.AirUnitCost)}/{systemResult.consumptionUnit}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(systemResult.costPerVolumeUnit)}/{systemResult.consumptionUnit}</td>
                            </tr>
                            {showCO2 && (
                              <tr>
                                <td>{intl.get('COMP_TOTAL_CO2') || 'Total CO₂'}</td>
                                {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.CO2Emmision, 2)} kg</td>)}
                                <td className="mono-num caa-total-col">{fmt(systemResult.totalCO2Emmision, 2)} kg</td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Full CAA Breakdown — 1-Year Cumulative Projection */}
                    <div className="table-card">
                      <h4 className="card-title">{intl.get('COMP_FULL_CAA_1YR_TITLE') || 'Full CAA Breakdown — 1-Year Projection'}</h4>
                      <div className="report-table-wrapper">
                        <table className="report-table caa-detail-table">
                          <thead>
                            <tr>
                              <th>{intl.get('COMP_TH_PARAMETER') || 'Parameter'}</th>
                              {selectedComps.map((c, i) => (
                                <th key={i}>{c.Description}</th>
                              ))}
                              <th className="caa-total-col">{intl.get('COMP_TOTAL') || 'Total'}</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr>
                              <td>{intl.get('COMP_TH_FULL_LOAD_H') || 'Full Load (h)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtHrs(c.FullLoadHoursOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtHrs(selectedComps.reduce((s, c) => s + c.FullLoadHoursOneYear, 0))}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_UNLOAD_H') || 'Unload (h)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtHrs(c.UnLoadHoursOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtHrs(selectedComps.reduce((s, c) => s + c.UnLoadHoursOneYear, 0))}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TH_NO_LOAD_H') || 'Stopped (h)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtHrs(c.NoLoadHoursOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtHrs(selectedComps.reduce((s, c) => s + c.NoLoadHoursOneYear, 0))}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_STARTS_1YR') || 'Starts (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.NumStartsOneYear, 0)}</td>)}
                              <td className="mono-num caa-total-col">{fmt(selectedComps.reduce((s, c) => s + c.NumStartsOneYear, 0), 0)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_CYCLES_1YR') || 'Load/Unload Cycles (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.NumOfLoad_UnloadChangesOneYear, 0)}</td>)}
                              <td className="mono-num caa-total-col">{fmt(selectedComps.reduce((s, c) => s + c.NumOfLoad_UnloadChangesOneYear, 0), 0)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_FULL_LOAD_ENERGY_1YR') || 'Full Load Energy (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtKwh(c.FullLoadEnergyConsumptionOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtKwh(selectedComps.reduce((s, c) => s + c.FullLoadEnergyConsumptionOneYear, 0))}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_UNLOAD_ENERGY_1YR') || 'Unload Energy (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtKwh(c.UnLoadEnergyConsumptionOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtKwh(selectedComps.reduce((s, c) => s + c.UnLoadEnergyConsumptionOneYear, 0))}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_NO_LOAD_ENERGY_1YR') || 'Stopped Energy (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtKwh(c.NoLoadEnergyConsumptionOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtKwh(selectedComps.reduce((s, c) => s + c.NoLoadEnergyConsumptionOneYear, 0))}</td>
                            </tr>
                            <tr className="caa-highlight-row">
                              <td>{intl.get('COMP_TOTAL_ENERGY_1YR') || 'Total Energy (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtKwh(c.TotalEnergyConsumptionOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtKwh(systemResult.totalEnergyConsumptionOneYear)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_FULL_LOAD_COST_1YR') || 'Full Load Cost (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.FullLoadEnergyCostOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(selectedComps.reduce((s, c) => s + c.FullLoadEnergyCostOneYear, 0))}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_UNLOAD_COST_1YR') || 'Unload Cost (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.UnLoadEnergyCostOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(selectedComps.reduce((s, c) => s + c.UnLoadEnergyCostOneYear, 0))}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_NO_LOAD_COST_1YR') || 'Stopped Cost (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.NoLoadEnergyCostOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(selectedComps.reduce((s, c) => s + c.NoLoadEnergyCostOneYear, 0))}</td>
                            </tr>
                            <tr className="caa-highlight-row">
                              <td>{intl.get('COMP_TOTAL_COST_1YR') || 'Total Cost (1 yr)'}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmtCost(c.TotalCostOneYear)}</td>)}
                              <td className="mono-num caa-total-col">{fmtCost(systemResult.totalCostOneYear)}</td>
                            </tr>
                            <tr>
                              <td>{`${intl.get('COMP_TOTAL_AIR_DELIVERY_1YR') || 'Total Air Delivery (1 yr)'} (${systemResult.consumptionUnit})`}</td>
                              {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.TotalAirDeliveryAmountOneYear, 0)}</td>)}
                              <td className="mono-num caa-total-col">{fmt(systemResult.totalAirDeliveryOneYear, 0)}</td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_TOTAL_LEAKAGE_1YR') || 'Total Leakage (1 yr)'}</td>
                              {selectedComps.map((_, i) => <td key={i} className="mono-num">—</td>)}
                              <td className="mono-num caa-total-col">
                                {analyzeMode === 'system' && systemComparison
                                  ? (systemComparison.hasLeakBaseline ? `${fmt(systemComparison.totalLeakageOneYear, 1)} ${systemComparison.consumptionUnit}` : NO_LEAK_DASH)
                                  : (systemResult.hasLeakBaseline ? `${fmt(systemResult.totalLeakageOneYear, 1)} ${systemResult.consumptionUnit}` : NO_LEAK_DASH)}
                              </td>
                            </tr>
                            <tr>
                              <td>{intl.get('COMP_LEAKAGE_COST_1YR') || 'Leakage Cost (1 yr)'}</td>
                              {selectedComps.map((_, i) => <td key={i} className="mono-num">—</td>)}
                              <td className="mono-num caa-total-col">
                                {analyzeMode === 'system' && systemComparison
                                  ? (systemComparison.hasLeakBaseline ? fmtCost(systemComparison.leakageCostOneYear) : NO_LEAK_DASH)
                                  : (systemResult.hasLeakBaseline ? fmtCost(systemResult.leakageCostOneYear) : NO_LEAK_DASH)}
                              </td>
                            </tr>
                            {showCO2 && (
                              <tr>
                                <td>{intl.get('COMP_TOTAL_CO2_1YR') || 'Total CO₂ (1 yr)'}</td>
                                {selectedComps.map((c, i) => <td key={i} className="mono-num">{fmt(c.CO2EmmisionOneYear, 2)} kg</td>)}
                                <td className="mono-num caa-total-col">{fmt(systemResult.totalCO2EmmisionOneYear, 2)} kg</td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    {/* Compact Per-Compressor Table */}
                    <div className="table-card">
                      <h4 className="card-title">{intl.get('COMP_COMPRESSOR_DETAILS') || 'Compressor Details'}</h4>
                      <div className="report-table-wrapper">
                        <table className="report-table">
                          <thead>
                            <tr>
                              <th>{intl.get('COMP_TH_COMPRESSOR') || 'Compressor'}</th>
                              <th>{intl.get('COMP_TH_TYPE') || 'Type'}</th>
                              <th>{intl.get('COMP_TH_FULL_LOAD_H') || 'Full Load (h)'}</th>
                              <th>{intl.get('COMP_TH_FULL_PCT') || 'Full (%)'}</th>
                              <th>{intl.get('COMP_TH_UNLOAD_H') || 'Unload (h)'}</th>
                              <th>{intl.get('COMP_TH_UNLOAD_PCT') || 'Unload (%)'}</th>
                              <th>{intl.get('COMP_TH_NO_LOAD_H') || 'Stopped (h)'}</th>
                              <th>{intl.get('COMP_TH_TOTAL_H') || 'Total (h)'}</th>
                              <th>{intl.get('COMP_TH_STARTS') || 'Starts (#)'}</th>
                              <th>{intl.get('COMP_TH_CYCLES') || 'Cycles (#)'}</th>
                              <th>{intl.get('COMP_TH_ENERGY_KWH') || 'Energy (kWh)'}</th>
                              <th>{`${intl.get('COMP_TOTAL_COST') || 'Cost'} (${currency})`}</th>
                              <th>{`${intl.get('COMP_MAX_FLOW') || 'Max Flow'} (${systemResult.flowUnit})`}</th>
                              <th>{`${intl.get('COMP_TH_AVG_FLOW') || 'Avg Flow'} (${systemResult.flowUnit})`}</th>
                              <th>{`${intl.get('COMP_TH_SPEC_POWER') || 'Spec. Power'} (kWh/${systemResult.consumptionUnit})`}</th>
                              {showCO2 && <th>{intl.get('COMP_TH_CO2_KG') || 'CO₂ (kg)'}</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {selectedComps.map((c, i) => (
                              <tr key={i}>
                                <td><strong>{c.Description}</strong></td>
                                <td>{c.Type === COMPRESSOR_TYPE_VARIABLE_FREQUENCY ? 'VF' : 'L/U'}</td>
                                <td className="mono-num">{fmtHrs(c.FullLoadHours)}</td>
                                <td className="mono-num">{fmtPct(c.FullLoadPercentageMeasurementInterval)}</td>
                                <td className="mono-num">{fmtHrs(c.UnLoadHours)}</td>
                                <td className="mono-num">{fmtPct(c.UnLoadPercentageMeasurementInterval)}</td>
                                <td className="mono-num">{fmtHrs(c.NoLoadHours)}</td>
                                <td className="mono-num">{fmtHrs(c.TotalHours)}</td>
                                <td className="mono-num">{fmt(c.NumStarts, 0)}</td>
                                <td className="mono-num">{fmt(c.NumOfLoad_UnloadChanges, 0)}</td>
                                <td className="mono-num">{fmtKwh(c.TotalEnergyConsumption)}</td>
                                <td className="mono-num">{fmtCost(c.TotalCost)}</td>
                                <td className="mono-num">{fmtFlow(c.MaxFlow, flowDisplayRes)}</td>
                                <td className="mono-num">{fmtFlow(c.AverageFlow, flowDisplayRes)}</td>
                                <td className="mono-num">{fmt(c.SpecificPower, 4)}</td>
                                {showCO2 && <td className="mono-num">{fmt(c.CO2Emmision, 2)}</td>}
                              </tr>
                            ))}
                          </tbody>
                          <tfoot>
                            <tr className="footer-total-row">
                              <td><strong>{intl.get('COMP_TOTAL') || 'Total'}</strong></td>
                              <td></td>
                              <td className="mono-num">{fmtHrs(selectedComps.reduce((s, c) => s + c.FullLoadHours, 0))}</td>
                              <td></td>
                              <td className="mono-num">{fmtHrs(selectedComps.reduce((s, c) => s + c.UnLoadHours, 0))}</td>
                              <td></td>
                              <td className="mono-num">{fmtHrs(selectedComps.reduce((s, c) => s + c.NoLoadHours, 0))}</td>
                              <td className="mono-num">{fmtHrs(selectedComps.reduce((s, c) => s + c.TotalHours, 0))}</td>
                              <td className="mono-num">{fmt(selectedComps.reduce((s, c) => s + c.NumStarts, 0), 0)}</td>
                              <td className="mono-num">{fmt(selectedComps.reduce((s, c) => s + c.NumOfLoad_UnloadChanges, 0), 0)}</td>
                              <td className="mono-num">{fmtKwh(systemResult.totalEnergyConsumption)}</td>
                              <td className="mono-num">{fmtCost(systemResult.totalCost)}</td>
                              <td className="mono-num">{fmtFlow(systemResult.maxFlow, flowDisplayRes)}</td>
                              <td className="mono-num">{fmtFlow(systemResult.averageFlow, flowDisplayRes)}</td>
                              <td className="mono-num">{fmt(systemResult.specificPower, 4)}</td>
                              {showCO2 && <td className="mono-num">{fmt(systemResult.totalCO2Emmision, 2)}</td>}
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    </div>

                    {/* Compact 1-Year Projection Table */}
                    <div className="table-card">
                      <h4 className="card-title">{intl.get('COMP_1YR_PROJECTION') || '1-Year Projection'}</h4>
                      <div className="report-table-wrapper">
                        <table className="report-table">
                          <thead>
                            <tr>
                              <th>{intl.get('COMP_TH_COMPRESSOR') || 'Compressor'}</th>
                              <th>{intl.get('COMP_TH_ENERGY_KWH') || 'Energy (kWh)'}</th>
                              <th>{`${intl.get('COMP_TOTAL_COST') || 'Cost'} (${currency})`}</th>
                              <th>{`${intl.get('COMP_TOTAL_AIR_DELIVERY_1YR') || 'Air Delivery (1 yr)'} (${systemResult.consumptionUnit})`}</th>
                              <th>{intl.get('COMP_TH_FULL_LOAD_H') || 'Full Load (h)'}</th>
                              <th>{intl.get('COMP_TH_UNLOAD_H') || 'Unload (h)'}</th>
                              <th>{intl.get('COMP_TH_NO_LOAD_H') || 'Stopped (h)'}</th>
                              <th>{intl.get('COMP_STARTS_1YR') || 'Starts (1 yr)'}</th>
                              <th>{intl.get('COMP_CYCLES_1YR') || 'Cycles (1 yr)'}</th>
                              {showCO2 && <th>{intl.get('COMP_TH_CO2_KG') || 'CO₂ (kg)'}</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {selectedComps.map((c, i) => (
                              <tr key={i}>
                                <td><strong>{c.Description}</strong></td>
                                <td className="mono-num">{fmtKwh(c.TotalEnergyConsumptionOneYear)}</td>
                                <td className="mono-num">{fmtCost(c.TotalCostOneYear)}</td>
                                <td className="mono-num">{fmt(c.TotalAirDeliveryAmountOneYear, 0)}</td>
                                <td className="mono-num">{fmtHrs(c.FullLoadHoursOneYear)}</td>
                                <td className="mono-num">{fmtHrs(c.UnLoadHoursOneYear)}</td>
                                <td className="mono-num">{fmtHrs(c.NoLoadHoursOneYear)}</td>
                                <td className="mono-num">{fmt(c.NumStartsOneYear, 0)}</td>
                                <td className="mono-num">{fmt(c.NumOfLoad_UnloadChangesOneYear, 0)}</td>
                                {showCO2 && <td className="mono-num">{fmt(c.CO2EmmisionOneYear, 2)}</td>}
                              </tr>
                            ))}
                          </tbody>
                          <tfoot>
                            <tr className="footer-total-row">
                              <td><strong>{intl.get('COMP_TOTAL') || 'Total'}</strong></td>
                              <td className="mono-num">{fmtKwh(systemResult.totalEnergyConsumptionOneYear)}</td>
                              <td className="mono-num">{fmtCost(systemResult.totalCostOneYear)}</td>
                              <td className="mono-num">{fmt(systemResult.totalAirDeliveryOneYear, 0)}</td>
                              <td className="mono-num">{fmtHrs(selectedComps.reduce((s, c) => s + c.FullLoadHoursOneYear, 0))}</td>
                              <td className="mono-num">{fmtHrs(selectedComps.reduce((s, c) => s + c.UnLoadHoursOneYear, 0))}</td>
                              <td className="mono-num">{fmtHrs(selectedComps.reduce((s, c) => s + c.NoLoadHoursOneYear, 0))}</td>
                              <td className="mono-num">{fmt(selectedComps.reduce((s, c) => s + c.NumStartsOneYear, 0), 0)}</td>
                              <td className="mono-num">{fmt(selectedComps.reduce((s, c) => s + c.NumOfLoad_UnloadChangesOneYear, 0), 0)}</td>
                              {showCO2 && <td className="mono-num">{fmt(systemResult.totalCO2EmmisionOneYear, 2)}</td>}
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        ) : channelsReady && !hasAnyAnalyzableChannel ? (
          <div className="empty-state-container">
            <Icons.Compressor />
            <h3 className="empty-state-title">{intl.get('COMP_TITLE') || 'Compressor Analysis'}</h3>
            <p className="empty-state-desc">
              {intl.get('COMP_ERR_NO_VALID_CHANNELS') || 'No current (A), power (kW), or flow channels found. Cannot run compressor analysis.'}
            </p>
          </div>
        ) : (
          <div className="empty-state-container">
            <p>{intl.get('COMP_CLICK_RUN_TO_START') || 'Click "Run Analysis" to start.'}</p>
          </div>
        )}
      </main>

      {/* Per-Compressor Configuration Dialog */}
      <Dialog maxWidth="md" fullWidth open={settingsOpen} onClose={() => setSettingsOpen(false)} className="compressor-settings-dialog">
        <DialogTitle style={{ fontWeight: '800', color: '#0f172a' }}>
          {intl.get('COMP_CONFIGURE_COMPRESSORS') || 'Configure Compressors'}
        </DialogTitle>
        <DialogContent dividers>
          {editingCompressors.length > 0 ? (
            <div className="compressor-dialog-body" style={{ display: 'flex', gap: '20px', minHeight: '420px' }}>
              {/* Left pane: Selector */}
              <div style={{ width: '230px', borderRight: '1px solid #e2e8f0', paddingRight: '16px' }}>
                <div style={{ fontWeight: '700', fontSize: '11px', color: '#94a3b8', textTransform: 'uppercase', marginBottom: '10px', letterSpacing: '0.05em' }}>
                  {intl.get('COMP_COMPRESSOR_LIST') || 'Compressor List'}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {editingCompressors.map((c, idx) => (
                    <button
                      type="button"
                      key={idx}
                      onClick={() => setSelectedCompIdx(idx)}
                      className={`comp-list-btn ${selectedCompIdx === idx ? 'active' : ''}`}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {c.Description || `Compressor ${c.getInputChannelId()}`}
                        </span>
                        <span className="mono-num" style={{ fontSize: '10px', color: '#64748b', marginLeft: '6px' }}>
                          {c.hasPowerChannel ? 'kW' : 'A'}
                        </span>
                      </div>
                      {c.pairedCurrentChannelId != null && (
                        <span className="comp-paired-badge">
                          {intl.get('COMP_POWER_METER_PAIRED') || 'Power Meter Paired'}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              {/* Right pane: Form Fields */}
              <div style={{ flex: 1, paddingLeft: '4px' }}>
                {currentEditingComp && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, fontWeight: '800', fontSize: '15px', color: '#0f172a' }}>
                        {intl.get('COMP_SETTINGS_FOR') || 'Settings for'} {currentEditingComp.Description || `Compressor ${currentEditingComp.getInputChannelId()}`}
                      </h4>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={currentEditingComp.Selected}
                            onChange={(e) => handleUpdateEditingComp('Selected', e.target.checked)}
                            color="primary"
                          />
                        }
                        label={<span style={{ fontWeight: '700', fontSize: '13px', color: '#475569' }}>{intl.get('COMP_INCLUDE_IN_ANALYSIS') || 'Include in analysis'}</span>}
                      />
                    </div>

                    {/* Copy Settings To Compatible Compressors */}
                    {compatibleTargets.length > 0 && (
                      <div className="copy-config-bar">
                        <span style={{ fontSize: '12px', fontWeight: 700, color: '#475569' }}>
                          {intl.get('COMP_COPY_SETTINGS_TO') || 'Copy Settings To:'}
                        </span>
                        <select
                          className="sidebar-input"
                          style={{ flex: 1, padding: '6px 8px', fontSize: '12px' }}
                          value={copyTargetValue}
                          onChange={(e) => setCopyTargetValue(e.target.value)}
                        >
                          <option value="all">
                            {intl.get('COMP_ALL_COMPATIBLE') || `All Compatible (${currentEditingComp.hasPowerChannel ? 'kW' : 'A'})`}
                          </option>
                          {compatibleTargets.map(({ c, idx }) => (
                            <option key={idx} value={String(idx)}>
                              {c.Description || `Compressor ${c.getInputChannelId()}`}
                            </option>
                          ))}
                        </select>
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={handleCopySettingsTo}
                          style={{ textTransform: 'none', fontWeight: 700, borderColor: '#00ac86', color: '#00ac86' }}
                        >
                          {intl.get('COMP_COPY_BTN') || 'Copy'}
                        </Button>
                      </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                      <TextField
                        label={intl.get('COMP_DESCRIPTION') || 'Description'}
                        value={currentEditingComp.Description}
                        onChange={(e) => handleUpdateEditingComp('Description', e.target.value)}
                        fullWidth
                        size="small"
                      />
                      <FormControl fullWidth size="small">
                        <InputLabel>{intl.get('COMP_COMPRESSOR_TYPE') || 'Compressor Type'}</InputLabel>
                        <Select
                          value={currentEditingComp.Type}
                          label={intl.get('COMP_COMPRESSOR_TYPE') || 'Compressor Type'}
                          onChange={(e) => handleUpdateEditingComp('Type', e.target.value)}
                        >
                          <MenuItem value={COMPRESSOR_TYPE_LOAD_UNLOAD}>{intl.get('COMP_LOAD_UNLOAD') || 'Load / Unload'}</MenuItem>
                          <MenuItem value={COMPRESSOR_TYPE_VARIABLE_FREQUENCY}>{intl.get('COMP_VARIABLE_FREQUENCY') || 'Variable Frequency'}</MenuItem>
                        </Select>
                      </FormControl>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                      <FormControl fullWidth size="small">
                        <InputLabel>{intl.get('COMP_FLOW_CHANNEL_OPTIONAL') || 'Flow Channel (optional)'}</InputLabel>
                        <Select
                          value={currentEditingComp.flowChannelId ?? ''}
                          label={intl.get('COMP_FLOW_CHANNEL_OPTIONAL') || 'Flow Channel (optional)'}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '') {
                              handleUpdateEditingComp('flowChannelId', null);
                            } else {
                              const matched = flowChannels.find((f) => String(f.channel_id) === String(val));
                              handleUpdateEditingComp('flowChannelId', matched ? matched.channel_id : val);
                            }
                          }}
                        >
                          <MenuItem value="">{intl.get('COMP_NONE') || 'None'}</MenuItem>
                          {flowChannels.map((ch) => {
                            const usedByOther = editingCompressors.some(
                              (other, idx) => idx !== selectedCompIdx && other.flowChannelId != null && String(other.flowChannelId) === String(ch.channel_id)
                            );
                            const usedBySystem = analyzeMode === 'system'
                              && systemFlowChannelId != null
                              && String(systemFlowChannelId) === String(ch.channel_id);
                            const isCurrent = currentEditingComp.flowChannelId != null
                              && String(currentEditingComp.flowChannelId) === String(ch.channel_id);
                            const disabled = !isCurrent && (usedByOther || usedBySystem);
                            const suffix = usedBySystem
                              ? ` (${intl.get('COMP_FLOW_USED_BY_SYSTEM') || 'System Flow'})`
                              : (usedByOther ? ` (${intl.get('COMP_FLOW_IN_USE') || 'In Use'})` : '');
                            return (
                              <MenuItem key={ch.channel_id} value={ch.channel_id} disabled={disabled}>
                                {(ch.full_channel_name || ch.logic_channel_description || ch.channel_id) + suffix}
                              </MenuItem>
                            );
                          })}
                        </Select>
                      </FormControl>
                    </div>

                    {currentEditingComp.Type === COMPRESSOR_TYPE_LOAD_UNLOAD ? (
                      /* Load / Unload Settings */
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '4px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
                          <span style={{ fontWeight: '800', fontSize: '12px', color: '#00ac86', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                            {intl.get('COMP_FIXED_SPEED_CONFIG') || 'Fixed Speed Configuration'}
                          </span>
                          <Button
                            size="small"
                            variant="outlined"
                            onClick={() => setThresholdPickerOpen(true)}
                            style={{ textTransform: 'none', fontWeight: 700, fontSize: '12px', borderColor: '#00ac86', color: '#00ac86' }}
                          >
                            {intl.get('COMP_PICK_ON_GRAPH') || 'Pick Thresholds on Graph'}
                          </Button>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '14px' }}>
                          <TextField
                            label={`${intl.get('COMP_AIR_DELIVERY') || 'Air Delivery'} (${currentEditingComp.AirDeliveryUnit || 'm³/h'})`}
                            type="number"
                            value={currentEditingComp.FullLoadAirDelivery}
                            onChange={(e) => handleUpdateEditingComp('FullLoadAirDelivery', parseFloat(e.target.value) || 0)}
                            size="small"
                            fullWidth
                          />
                          <FormControl fullWidth size="small">
                            <InputLabel>{intl.get('COMP_FLOW_DISPLAY_UNIT') || 'Air Delivery Unit'}</InputLabel>
                            <Select
                              value={currentEditingComp.AirDeliveryUnit || 'm\u00B3/h'}
                              label={intl.get('COMP_FLOW_DISPLAY_UNIT') || 'Air Delivery Unit'}
                              onChange={(e) => handleUpdateEditingComp('AirDeliveryUnit', e.target.value)}
                            >
                              {AIR_DELIVERY_UNIT.map((u) => (
                                <MenuItem key={u} value={u}>{u}</MenuItem>
                              ))}
                            </Select>
                          </FormControl>
                        </div>

                        <div className="threshold-inputs-grid">
                          <TextField
                            label={`${intl.get('COMP_LOAD_THRESHOLD') || 'Load Threshold'} (${currentEditingComp.hasPowerChannel ? 'kW' : 'A'})`}
                            type="number"
                            value={currentEditingComp.FullLoadCurrentThreshold}
                            onChange={(e) => handleUpdateEditingComp('FullLoadCurrentThreshold', parseFloat(e.target.value) || 0)}
                            size="small"
                            fullWidth
                            helperText={intl.get('COMP_LOAD_THRESHOLD_HELP') || 'Above this value is classified as Full Load'}
                          />
                          <TextField
                            label={`${intl.get('COMP_UNLOAD_REF_55') || 'Unload Reference (55%)'} (${currentEditingComp.hasPowerChannel ? 'kW' : 'A'})`}
                            type="number"
                            value={round2(currentEditingComp.FullLoadCurrentThreshold * UNLOAD_THRESHOLD_RATIO)}
                            disabled
                            size="small"
                            fullWidth
                            helperText={intl.get('COMP_UNLOAD_REF_HELP') || '55% reference of Full Load'}
                          />
                          <TextField
                            label={`${intl.get('COMP_UNLOAD_STOP_THRESHOLD') || 'Unload/Stop Threshold'} (${currentEditingComp.hasPowerChannel ? 'kW' : 'A'})`}
                            type="number"
                            value={currentEditingComp.NoLoadCurrentThreshold}
                            onChange={(e) => handleUpdateEditingComp('NoLoadCurrentThreshold', parseFloat(e.target.value) || 0)}
                            size="small"
                            fullWidth
                            helperText={intl.get('COMP_UNLOAD_STOP_THRESHOLD_HELP') || 'Below this value is classified as stopped/no-load'}
                          />
                        </div>

                        {!currentEditingComp.hasPowerChannel && (
                          <>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px', borderBottom: '1px solid #e2e8f0', paddingBottom: '4px' }}>
                              <span style={{ fontWeight: '800', fontSize: '12px', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                {intl.get('COMP_NOMINAL_CURRENT_COSPHI') || 'Nominal Current & Cos Phi Parameters'}
                              </span>
                              <Button
                                size="small"
                                onClick={handleSyncNominalFromThresholds}
                                style={{ textTransform: 'none', fontSize: '11px', fontWeight: 700, color: '#00ac86' }}
                              >
                                {intl.get('COMP_SYNC_FROM_THRESHOLDS') || 'Sync from Thresholds'}
                              </Button>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '12px' }}>
                              <TextField
                                label={intl.get('COMP_FULL_LOAD_A') || 'Full Load (A)'}
                                type="number"
                                value={currentEditingComp.FullLoadCurrent}
                                onChange={(e) => handleUpdateEditingComp('FullLoadCurrent', parseFloat(e.target.value) || 0)}
                                size="small"
                              />
                              <TextField
                                label={intl.get('COMP_UNLOAD_A') || 'Unload (A)'}
                                type="number"
                                value={currentEditingComp.UnLoadCurrent}
                                onChange={(e) => handleUpdateEditingComp('UnLoadCurrent', parseFloat(e.target.value) || 0)}
                                size="small"
                              />
                              <TextField
                                label={intl.get('COMP_FULL_COS_PHI') || 'Full Cos Phi'}
                                type="number"
                                inputProps={{ step: '0.01', min: '0', max: '1' }}
                                value={currentEditingComp.FullLoadCosP}
                                onChange={(e) => handleUpdateEditingComp('FullLoadCosP', parseFloat(e.target.value) || 0.86)}
                                size="small"
                              />
                              <TextField
                                label={intl.get('COMP_UNLOAD_COS_PHI') || 'Unload Cos Phi'}
                                type="number"
                                inputProps={{ step: '0.01', min: '0', max: '1' }}
                                value={currentEditingComp.UnLoadCosP}
                                onChange={(e) => handleUpdateEditingComp('UnLoadCosP', parseFloat(e.target.value) || 0.5)}
                                size="small"
                              />
                            </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '8px' }}>
                                <FormControlLabel
                                  control={
                                    <Switch
                                      checked={Boolean(currentEditingComp.UseCustomVoltage)}
                                      onChange={(e) => handleUpdateEditingComp('UseCustomVoltage', e.target.checked)}
                                      color="primary"
                                    />
                                  }
                                  label={intl.get('COMP_USE_CUSTOM_VOLTAGE') || 'Use custom voltage'}
                                />
                                {currentEditingComp.UseCustomVoltage && (
                                  <TextField
                                    label={intl.get('COMP_SUPPLY_VOLTAGE') || 'Supply Voltage (V)'}
                                    type="number"
                                    size="small"
                                    value={currentEditingComp.SupplyVoltage}
                                    inputProps={{ min: '100', step: '10' }}
                                    onChange={(e) => handleUpdateEditingComp('SupplyVoltage', Number(e.target.value) || 400)}
                                  />
                                )}
                              </div>
                          </>
                        )}
                      </div>
                    ) : (
                      /* Variable Frequency Settings (Preset + Editable 8-Point Curve) */
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '4px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={Boolean(currentEditingComp.UseCustomVoltage)}
                                onChange={(e) => handleUpdateEditingComp('UseCustomVoltage', e.target.checked)}
                                color="primary"
                              />
                            }
                            label={intl.get('COMP_USE_CUSTOM_VOLTAGE') || 'Use custom voltage'}
                          />
                          {currentEditingComp.UseCustomVoltage && (
                            <TextField
                              label={intl.get('COMP_SUPPLY_VOLTAGE') || 'Supply Voltage (V)'}
                              type="number"
                              size="small"
                              value={currentEditingComp.SupplyVoltage}
                              inputProps={{ min: '100', step: '10' }}
                              onChange={(e) => handleUpdateEditingComp('SupplyVoltage', Number(e.target.value) || 400)}
                            />
                          )}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
                          <span style={{ fontWeight: '800', fontSize: '12px', color: '#00ac86', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                            {intl.get('COMP_VFD_PRESETS') || 'Variable Frequency Drive Presets'}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span className="comp-paired-badge">
                              {currentEditingComp.VFCustomCurve
                                ? (intl.get('COMP_VF_CUSTOM_BADGE') || 'Custom Curve')
                                : (intl.get('COMP_VF_PRESET_BADGE') || 'Standard Preset')}
                            </span>
                            <Button
                              size="small"
                              variant="outlined"
                              onClick={handleResetVFPreset}
                              style={{ textTransform: 'none', fontSize: '11px', fontWeight: 700 }}
                            >
                              {intl.get('COMP_RESET_PRESET') || 'Reset Default'}
                            </Button>
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                          <TextField
                            label={intl.get('COMP_MOTOR_POWER_KW') || 'Motor Power (kW)'}
                            type="number"
                            size="small"
                            value={currentEditingComp.VFMotorPower}
                            inputProps={{ min: '0.1', step: '0.5', list: 'vf-motor-powers' }}
                            onChange={(e) => handleUpdateEditingComp('VFMotorPower', Number(e.target.value) || 0)}
                            helperText="7.5, 11, 15, 22, 30, 55, 75, 110, 160, 250, 315, 400"
                          />
                          <datalist id="vf-motor-powers">
                            {[7.5, 11, 15, 18.5, 22, 30, 37, 45, 55, 75, 90, 110, 132, 160, 200, 250, 315, 355, 400].map((v) => (
                              <option key={v} value={v} />
                            ))}
                          </datalist>
                          <TextField
                            label={intl.get('COMP_SYSTEM_PRESSURE_BAR') || 'System Pressure (bar)'}
                            type="number"
                            size="small"
                            value={currentEditingComp.VFSystemPressure}
                            inputProps={{ min: '0.1', step: '0.1', list: 'vf-system-pressures' }}
                            onChange={(e) => handleUpdateEditingComp('VFSystemPressure', Number(e.target.value) || 0)}
                            helperText="5.5, 6, 7, 7.5, 8, 8.5, 10, 13"
                          />
                          <datalist id="vf-system-pressures">
                            {[5.5, 6, 7, 7.5, 8, 8.5, 10, 13].map((v) => (
                              <option key={v} value={v} />
                            ))}
                          </datalist>
                          <TextField
                            label={intl.get('COMP_VF_COS_PHI') || 'VFD Cos Phi'}
                            type="number"
                            size="small"
                            inputProps={{ step: '0.01', min: '0.1', max: '1' }}
                            value={currentEditingComp.VFCosPhi}
                            onChange={(e) => handleUpdateEditingComp('VFCosPhi', parseFloat(e.target.value) || 0.96)}
                          />
                        </div>

                        <div className="vf-curve-editor">
                          <div style={{ fontWeight: '700', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.05em', color: '#0f172a' }}>
                            {intl.get('COMP_EDITABLE_VF_CURVE') || '8-Point VFD Power & Air Delivery Curve (Min < P2 < P3 < Max)'}
                          </div>

                          <div className="vf-curve-grid">
                            <TextField
                              label={intl.get('COMP_VF_POWER_MIN') || 'Min Power (kW)'}
                              type="number"
                              size="small"
                              inputProps={{ step: '0.1', min: '0.1' }}
                              value={currentEditingComp.VFPowerMin}
                              onChange={(e) => handleUpdateVFCurvePoint('VFPowerMin', parseFloat(e.target.value) || 0)}
                            />
                            <TextField
                              label={intl.get('COMP_VF_POWER_P2') || 'P2 Power (kW)'}
                              type="number"
                              size="small"
                              inputProps={{ step: '0.1', min: '0.1' }}
                              value={currentEditingComp.VFPowerP2}
                              onChange={(e) => handleUpdateVFCurvePoint('VFPowerP2', parseFloat(e.target.value) || 0)}
                            />
                            <TextField
                              label={intl.get('COMP_VF_POWER_P3') || 'P3 Power (kW)'}
                              type="number"
                              size="small"
                              inputProps={{ step: '0.1', min: '0.1' }}
                              value={currentEditingComp.VFPowerP3}
                              onChange={(e) => handleUpdateVFCurvePoint('VFPowerP3', parseFloat(e.target.value) || 0)}
                            />
                            <TextField
                              label={intl.get('COMP_VF_POWER_MAX') || 'Max Power (kW)'}
                              type="number"
                              size="small"
                              inputProps={{ step: '0.1', min: '0.1' }}
                              value={currentEditingComp.VFPowerMax}
                              onChange={(e) => handleUpdateVFCurvePoint('VFPowerMax', parseFloat(e.target.value) || 0)}
                            />
                          </div>

                          <div className="vf-curve-grid">
                            {[
                              { key: 'VFAirDeliveryMin', loc: 'COMP_VF_AIR_MIN', fallback: 'Min Flow' },
                              { key: 'VFAirDeliveryP2', loc: 'COMP_VF_AIR_P2', fallback: 'P2 Flow' },
                              { key: 'VFAirDeliveryP3', loc: 'COMP_VF_AIR_P3', fallback: 'P3 Flow' },
                              { key: 'VFAirDeliveryMax', loc: 'COMP_VF_AIR_MAX', fallback: 'Max Flow' },
                            ].map(({ key, loc, fallback }) => {
                              const baseLabel = (intl.get(loc) || fallback).replace(/\s*\([^)]*\)\s*$/, '');
                              return (
                                <TextField
                                  key={key}
                                  label={`${baseLabel} (${airDeliveryUnit})`}
                                  type="number"
                                  size="small"
                                  inputProps={{ step: '0.05', min: '0.01' }}
                                  value={round2(convertFlowRate(currentEditingComp[key], 'm\u00B3/min', airDeliveryUnit))}
                                  onChange={(e) => handleUpdateVFCurvePoint(key, parseFloat(e.target.value) || 0)}
                                />
                              );
                            })}
                          </div>

                          {/* Live 4-point kW vs. Flow curve preview */}
                          {(() => {
                            const pts = [
                              { name: 'Min', p: Number(currentEditingComp.VFPowerMin) || 0, f: convertFlowRate(Number(currentEditingComp.VFAirDeliveryMin) || 0, 'm\u00B3/min', airDeliveryUnit) },
                              { name: 'P2', p: Number(currentEditingComp.VFPowerP2) || 0, f: convertFlowRate(Number(currentEditingComp.VFAirDeliveryP2) || 0, 'm\u00B3/min', airDeliveryUnit) },
                              { name: 'P3', p: Number(currentEditingComp.VFPowerP3) || 0, f: convertFlowRate(Number(currentEditingComp.VFAirDeliveryP3) || 0, 'm\u00B3/min', airDeliveryUnit) },
                              { name: 'Max', p: Number(currentEditingComp.VFPowerMax) || 0, f: convertFlowRate(Number(currentEditingComp.VFAirDeliveryMax) || 0, 'm\u00B3/min', airDeliveryUnit) },
                            ];
                            const maxP = Math.max(1, ...pts.map((pt) => pt.p));
                            const maxF = Math.max(1, ...pts.map((pt) => pt.f));
                            const w = 280;
                            const h = 104;
                            const m = { top: 14, right: 16, bottom: 22, left: 38 };
                            const pw = w - m.left - m.right;
                            const ph = h - m.top - m.bottom;
                            const sx = (p) => m.left + (p / (maxP * 1.1)) * pw;
                            const sy = (f) => m.top + ph - (f / (maxF * 1.15)) * ph;
                            const strokeColor = currentVFCheck.valid ? '#00ac86' : '#ef4444';
                            const poly = pts.map((pt) => `${sx(pt.p).toFixed(1)},${sy(pt.f).toFixed(1)}`).join(' ');
                            return (
                              <div style={{ display: 'flex', justifyContent: 'center', paddingTop: '4px' }}>
                                <svg
                                  className="vf-curve-preview-svg"
                                  viewBox={`0 0 ${w} ${h}`}
                                  width={w}
                                  height={h}
                                  style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '6px' }}
                                >
                                  <line x1={m.left} y1={m.top} x2={m.left} y2={m.top + ph} stroke="#94a3b8" strokeWidth={1} />
                                  <line x1={m.left} y1={m.top + ph} x2={m.left + pw} y2={m.top + ph} stroke="#94a3b8" strokeWidth={1} />
                                  <text x={m.left - 4} y={m.top + 6} textAnchor="end" fontSize="9" fill="#64748b" fontFamily="ui-monospace, monospace">
                                    {airDeliveryUnit}
                                  </text>
                                  <text x={m.left + pw} y={h - 5} textAnchor="end" fontSize="9" fill="#64748b" fontFamily="ui-monospace, monospace">
                                    Power (kW)
                                  </text>
                                  <polyline fill="none" stroke={strokeColor} strokeWidth={2} points={poly} />
                                  {pts.map((pt) => (
                                    <g key={pt.name}>
                                      <circle cx={sx(pt.p)} cy={sy(pt.f)} r={3.5} fill={strokeColor} stroke="#ffffff" strokeWidth={1.2}>
                                        <title>{`${pt.name}: ${pt.p} kW → ${round2(pt.f)} ${airDeliveryUnit}`}</title>
                                      </circle>
                                      <text x={sx(pt.p)} y={sy(pt.f) - 6} textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#334155">
                                        {pt.name}
                                      </text>
                                    </g>
                                  ))}
                                </svg>
                              </div>
                            );
                          })()}

                          {!currentVFCheck.valid && (
                            <div className="vf-validation-warn">
                              {intl.get('COMP_VF_INVALID_MSG') || 'All 4 VFD Power (kW) and Air Delivery (m³/min) points must be > 0 and strictly increasing (Min < P2 < P3 < Max).'}
                            </div>
                          )}

                          {!currentEditingComp.hasPowerChannel && currentVFCheck.valid && (
                            <div className="vf-curve-grid mono-num" style={{ fontSize: '11px', color: '#475569', paddingTop: '4px', borderTop: '1px dashed #cbd5e1' }}>
                              <div>Min Amp: <strong>{currentEditingComp.VFAmpMin.toFixed(1)} A</strong></div>
                              <div>P2 Amp: <strong>{currentEditingComp.VFAmpP2.toFixed(1)} A</strong></div>
                              <div>P3 Amp: <strong>{currentEditingComp.VFAmpP3.toFixed(1)} A</strong></div>
                              <div>Max Amp: <strong>{currentEditingComp.VFAmpMax.toFixed(1)} A</strong></div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
              {intl.get('COMP_NO_COMPRESSORS_DISCOVERED') || 'No compressors discovered in the loaded file yet. Run analysis once to populate.'}
            </div>
          )}
        </DialogContent>
        <DialogActions style={{ padding: '16px 24px' }}>
          <Button onClick={() => setSettingsOpen(false)}>{intl.get('CANCEL') || 'Cancel'}</Button>
          <Button
            onClick={handleSaveSettings}
            color="primary"
            variant="contained"
            disabled={editingCompressors.length === 0}
            style={{ fontWeight: '700', borderRadius: '6px' }}
          >
            {intl.get('COMP_APPLY_CONFIGURATIONS') || 'Apply Configurations'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Off-screen Printable Audit Cover Page (Page 1 when includeCoverPage is enabled) */}
      {activeReportReady && includeCoverPage && (
        <div className="cover-capture-host">
          <ReportCoverPage
            coverRef={coverPageRef}
            reportTitle={reportTitleText}
            reportSubtitle={reportSubtitleText}
            fileName={(TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || ''}
            startTimeStr={startTimeStr}
            stopTimeStr={stopTimeStr}
            generatedAtStr={formatDateTime(Date.now())}
            serviceCompany={serviceCompany}
            customerCompany={customerCompany}
            commentTitle={commentTitle}
            commentBody={commentBody}
          />
        </div>
      )}

      {/* Report Setup & Export PDF Dialog (Orientation, Cover Page, Logo, Customer Info, Trend Graph) */}
      {reportSetupOpen && (
        <ReportSetupDialog
          open
          onClose={() => setReportSetupOpen(false)}
          onSave={handleSaveReportSetup}
          onExport={handleExportPdf}
          pdfOrientation={pdfOrientation}
          includeCoverPage={includeCoverPage}
          includeTrendGraph={includeTrendGraph}
          serviceCompany={serviceCompany}
          customerCompany={customerCompany}
          commentTitle={commentTitle}
          commentBody={commentBody}
        />
      )}

      {/* Interactive D3 Waveform Threshold Picker Dialog */}
      {currentEditingComp && (
        <ThresholdPickerDialog
          open={thresholdPickerOpen}
          onClose={() => setThresholdPickerOpen(false)}
          onApply={handleApplyGraphThresholds}
          channelId={currentEditingComp.getInputChannelId()}
          compressorName={currentEditingComp.Description}
          unitLabel={currentEditingComp.hasPowerChannel ? 'kW' : 'A'}
          initialFullLoad={currentEditingComp.FullLoadCurrentThreshold}
          initialNoLoad={currentEditingComp.NoLoadCurrentThreshold}
          startTimeMs={startTimeStr ? (parseDateTimeStr(startTimeStr, false)?.getTime() ?? null) : null}
          stopTimeMs={stopTimeStr ? (parseDateTimeStr(stopTimeStr, true)?.getTime() ?? null) : null}
        />
      )}
    </div>
  );
}
