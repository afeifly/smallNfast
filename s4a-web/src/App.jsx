import React from 'react';
import GraphicView from './modules/graphicview';
import TableView from './modules/tableview/TableView';
import ConsumptionReport from './modules/consumption/ConsumptionReport';
import FileInfoView from './modules/fileinfo/FileInfoView';
import CompressorAnalyze from './modules/analyze/CompressorAnalyze';
import OnlineView, { clearOnlineCache, getOnlineCache } from './modules/onlineview/OnlineView';
import LiveGraphicView from './modules/onlineview/LiveGraphicView';
import LiveTableView from './modules/onlineview/LiveTableView';
import TestAPI from './api/TestAPI';
import TauriSutoAPI from './api/TauriSutoAPI';
import Loading from './components/loading/Loading';
import DataModifierModal from './modules/modifier/DataModifierModal';
import DebugLogModal from './components/DebugLogModal';
import DeviceConnectModal from './components/DeviceConnectModal';
import DownloadAppModal from './components/DownloadAppModal';
import ReadoutView from './modules/readout/ReadoutView';
import { clearReadoutCache } from './modules/readout/readoutSession';
import ProcessScapeView from './modules/processscape/ProcessScapeView';
import SensorManagerModal from './modules/processscape/SensorManagerModal';
import ProcessScapeRecordModal from './modules/processscape/ProcessScapeRecordModal';
import AlarmCenterModal from './components/AlarmCenterModal';
import SelectSessionModal from './components/SelectSessionModal';
import { getLocations, autoReconnectSavedDevices, getSavedDevices, saveDevices, upsertDeviceList, hasAssignedChannels as hasAssignedChannelsStorage } from './modules/processscape/engine/sensorManagerStorage';
import { getAllScapes, setActiveScapeId, getActiveScapeId } from './modules/processscape/engine/scapeStorage';
import { getActiveAlarms, subscribeAlarms, evaluateLiveTelemetry, refreshAssignedChannels, loadAlarmHistory, hydrateActiveAlarms } from './modules/processscape/engine/alarmEngine';
import { subscribeLive } from './util/liveDataSource';
import './App.css';
import { isDesktop, isMobile, isWeb, checkIsWeb, checkIsDesktopHost, checkIsLanBridge, getRuntimePlatform, resolveDeviceTypeName } from './util/platform';
import { isMultiModeEnabled, isBasicMode, getBuildMode } from './util/buildMode';
import { getBrandConfig, applyBrandTheme } from './util/brand';
import * as liveRecorder from './util/liveRecorder';
import { clearLiveSelection, setLiveSelection } from './util/liveSelection';

import intl from 'react-intl-universal';
import localesEn from './locales/en-US';
import localesZh from './locales/zh-CN';
import localesDe from './locales/de-DE';

const LOCALES = {
  'en-US': localesEn,
  'zh-CN': localesZh,
  'de-DE': localesDe
};

// Synchronously initialize intl at module load so no component ever reads uninitialized locale data
try {
  const savedLang = typeof localStorage !== 'undefined' ? localStorage.getItem('app_language') : null;
  const initialLocale = savedLang === 'cn' || savedLang === 'zh-CN'
    ? 'zh-CN'
    : (savedLang === 'de' || savedLang === 'de-DE' ? 'de-DE' : 'en-US');
  intl.init({
    currentLocale: initialLocale,
    locales: LOCALES
  });
} catch (_) {}

import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import AddIcon from '@mui/icons-material/Add';
import ShareIcon from '@mui/icons-material/Share';
import DeleteIcon from '@mui/icons-material/Delete';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import ImageIcon from '@mui/icons-material/Image';
import EditIcon from '@mui/icons-material/Edit';
import LayersIcon from '@mui/icons-material/Layers';
import VisibilityIcon from '@mui/icons-material/Visibility';

const featureReport = import.meta.env.VITE_ENABLE_CONSUMPTION_REPORT === 'true';
const featureCompressor = import.meta.env.VITE_ENABLE_COMPRESSOR_ANALYZE === 'true';
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0';

const renderNotiIcon = (type) => {
  switch (type) {
    case 'error':
      return (
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#ef4444" strokeWidth="2.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
        </svg>
      );
    case 'warning':
      return (
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#f59e0b" strokeWidth="2.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
        </svg>
      );
    case 'success':
      return (
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#10b981" strokeWidth="2.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      );
    case 'info':
    default:
      return (
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#00ac86" strokeWidth="2.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      );
  }
};

const getNotiColors = (type) => {
  switch (type) {
    case 'error':
      return {
        titleColor: '#ef4444',
        bgColor: '#fef2f2',
        borderColor: '#fca5a5',
        btnColor: 'error',
        textColor: '#991b1b'
      };
    case 'warning':
      return {
        titleColor: '#d97706',
        bgColor: '#fffbeb',
        borderColor: '#fde68a',
        btnColor: 'warning',
        textColor: '#92400e'
      };
    case 'success':
      return {
        titleColor: '#059669',
        bgColor: '#ecfdf5',
        borderColor: '#a7f3d0',
        btnColor: 'success',
        textColor: '#065f46'
      };
    case 'info':
    default:
      return {
        titleColor: '#0f766e',
        bgColor: '#f0fdf4',
        borderColor: '#bbf7d0',
        btnColor: 'primary',
        textColor: '#166534'
      };
  }
};

function App() {
  const brand = getBrandConfig();
  React.useEffect(() => {
    applyBrandTheme(brand);
  }, [brand.oem]);

  const [initDone, setInitDone] = React.useState(false);
  // appMode: null (welcome screen), 'analyze' (file analyze mode), or 'monitor' (device monitor mode)
  const [appMode, setAppMode] = React.useState(null);
  const [fileLoaded, setFileLoaded] = React.useState(false);
  const [stdbAppendVersion, setStdbAppendVersion] = React.useState(0);
  const [activeTab, setActiveTab] = React.useState('graphic');
  const [recentFiles, setRecentFiles] = React.useState([]);
  const [recentDialogOpen, setRecentDialogOpen] = React.useState(false);
  const [shareMenuAnchorEl, setShareMenuAnchorEl] = React.useState(null);
  const [modifierOpen, setModifierOpen] = React.useState(false);

  // Device monitor states
  const [detectingDevice, setDetectingDevice] = React.useState(false);
  const [detectError, setDetectError] = React.useState(null);
  const [deviceInfo, setDeviceInfo] = React.useState(null);

  const isModbusConnected = Boolean(
    deviceInfo?.transportType?.startsWith('modbus') ||
    deviceInfo?.transport?.toLowerCase().includes('modbus') ||
    deviceInfo?.deviceItem?.transportType?.startsWith('modbus')
  );

  React.useEffect(() => {
    if (isModbusConnected && activeTab === 'readout') {
      setActiveTab('online');
    }
  }, [isModbusConnected, activeTab]);

  const [showDebugLogs, setShowDebugLogs] = React.useState(false);
  const [showConnectModal, setShowConnectModal] = React.useState(false);
  const [showDownloadModal, setShowDownloadModal] = React.useState(false);
  const [infoMenuAnchorEl, setInfoMenuAnchorEl] = React.useState(null);
  const [analyzingFromReadout, setAnalyzingFromReadout] = React.useState(false);

  const [currentLang, setCurrentLang] = React.useState(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('app_language');
      if (saved === 'cn' || saved === 'zh-CN') return 'cn';
      if (saved === 'de' || saved === 'de-DE') return 'de';
      if (saved === 'en' || saved === 'en-US') return 'en';
    }
    return 'en';
  });

  const handleLanguageChange = React.useCallback((langKey) => {
    const localeKey = langKey === 'cn' ? 'zh-CN' : (langKey === 'de' ? 'de-DE' : 'en-US');
    intl.init({
      currentLocale: localeKey,
      locales: LOCALES
    }).then(() => {
      setCurrentLang(langKey);
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('app_language', langKey);
      }
    });
  }, []);

  // ProcessScape states
  const [psTitle, setPsTitle] = React.useState('ProcessScape');
  const [psScreenSize, setPsScreenSize] = React.useState({ w: 1024, h: 800 });
  const [psMode, setPsMode] = React.useState('runtime');
  const [showSensorManagerModal, setShowSensorManagerModal] = React.useState(false);
  const psActionsRef = React.useRef(null);
  const currentActiveScapeIdRef = React.useRef(null);
  const [locationsList, setLocationsList] = React.useState(() => {
    try { return getLocations(); } catch (_) { return []; }
  });
  const [selectedLocationId, setSelectedLocationId] = React.useState('');

  React.useEffect(() => {
    if (appMode === 'processscape') {
      try {
        autoReconnectSavedDevices((conn) => {
          if (conn) setDeviceInfo(conn);
        }).catch(() => { });
      } catch (_) { }
      try {
        const locs = getLocations();
        const prevCount = locationsList.length;
        setLocationsList(locs);
        if (locs.length > 0) {
          const currentValid = locs.some(l => l.id === selectedLocationId);
          const activeLocId = currentValid ? selectedLocationId : locs[0].id;
          setSelectedLocationId(activeLocId);
          const activeLoc = locs.find(l => l.id === activeLocId);
          if (activeLoc?.scapeId) {
            try { setActiveScapeId(activeLoc.scapeId); } catch (_) { }
            psActionsRef.current?.switchScape?.(activeLoc.scapeId);
          } else {
            try { setActiveScapeId(''); } catch (_) { }
            psActionsRef.current?.switchScape?.('');
          }
          psActionsRef.current?.setActiveLocationId?.(activeLocId);
        } else {
          setSelectedLocationId('example_demo');
          psActionsRef.current?.setActiveLocationId?.('example_demo');
          if (prevCount > 0) {
            psActionsRef.current?.reloadActiveScape?.();
          }
        }
      } catch (_) { }
    }
  }, [appMode, showSensorManagerModal]);

  // Keep locationsList updated whenever locations are saved
  React.useEffect(() => {
    const handleLocChanged = (e) => {
      const locs = e.detail || getLocations();
      setLocationsList(locs);
      if (Array.isArray(locs) && locs.length === 0) {
        setSelectedLocationId(null);
      }
      try { refreshAssignedChannels(); } catch (_) {}
      TauriSutoAPI.pushLocalStateToLanBridge?.().catch?.(() => {});
    };
    window.addEventListener('sensor-locations-changed', handleLocChanged);
    return () => window.removeEventListener('sensor-locations-changed', handleLocChanged);
  }, []);

  // Embedded LAN Web Server (Port 9080) for Desktop App (macOS & Windows)
  const [webServerStatus, setWebServerStatus] = React.useState({
    enabled: false,
    port: 9080,
    primary_url: 'http://localhost:9080',
    urls: ['http://localhost:9080'],
  });
  const [webServerLoading, setWebServerLoading] = React.useState(false);
  const [webServerCopied, setWebServerCopied] = React.useState(false);

  // Headless Background Tray / Menu-Bar Service (Windows & macOS)
  const [serviceStatus, setServiceStatus] = React.useState({
    background_mode: false,
    tray_available: false,
    ui_window_open: true,
    connected_devices_count: 0,
    headless_polling_active: false,
  });
  const [serviceLoading, setServiceLoading] = React.useState(false);
  const sessionRestoreDoneRef = React.useRef(false);
  const lastTrayPushRef = React.useRef(0);
  const lastRecentValuesRef = React.useRef([]);

  React.useEffect(() => {
    let mounted = true;
    if (checkIsLanBridge()) {
      TauriSutoAPI.pullLanBridgeState({ ignoreCooldown: true })
        .then((changedKeys) => {
          if (!mounted) return;
          try {
            const locs = getLocations();
            setLocationsList(locs);
            refreshAssignedChannels();
            if (TestAPI.getRecentFiles) {
              setRecentFiles(TestAPI.getRecentFiles());
            }
            const session = TauriSutoAPI.getSharedSession();
            if (session) {
              if (session.deviceInfo) {
                setDeviceInfo(session.deviceInfo);
              }
              if (session.selectedLocationId) {
                setSelectedLocationId(session.selectedLocationId);
              }
              if (isMultiModeEnabled() && session.appMode === 'processscape') {
                TestAPI.setMode('processscape');
                setAppMode('processscape');
                setActiveTab('processscape');
              } else if (session.appMode === 'monitor' && session.deviceInfo) {
                TestAPI.setMode('monitor');
                setAppMode('monitor');
                setActiveTab('online');
              } else if (session.appMode === 'analyze' && session.loadedFilePath && TestAPI.loadFileFromPath) {
                TestAPI.loadFileFromPath(session.loadedFilePath).catch(() => {});
              }
            }
            if (changedKeys && (changedKeys.has('s4a_processscapes_v1') || changedKeys.has('s4a_active_scape_id_v1'))) {
              psActionsRef.current?.reloadActiveScape?.();
            }
          } catch (_) {}
        })
        .catch(() => {});
    } else if (checkIsDesktopHost()) {
      TauriSutoAPI.pushLocalStateToLanBridge?.().catch?.(() => {});
      TauriSutoAPI.getWebServerStatus?.()
        .then(async (status) => {
          if (!mounted || !status) return;
          const savedPref = typeof localStorage !== 'undefined' && localStorage.getItem('s4a_web_server_enabled') === 'true';
          if (savedPref && !status.enabled && checkIsDesktopHost()) {
            try {
              const started = await TauriSutoAPI.setWebServerEnabled(true, 9080);
              if (mounted && started) setWebServerStatus(started);
              return;
            } catch (_) {}
          }
          if (status.enabled) {
            TauriSutoAPI.pushLocalStateToLanBridge?.({ force: true }).catch?.(() => {});
          }
          setWebServerStatus(status);
        })
        .catch(() => {});

      Promise.all([
        TauriSutoAPI.getServiceStatus?.().catch(() => null),
        TauriSutoAPI.getServiceSnapshot?.().catch(() => null),
      ]).then(async ([svcStatus, snap]) => {
        if (!mounted) return;
        try {
          if (svcStatus) {
            const savedBg = typeof localStorage !== 'undefined' && localStorage.getItem('s4a_background_service_enabled') === 'true';
            if (savedBg && !svcStatus.background_mode && checkIsDesktopHost()) {
              const updatedSvc = await TauriSutoAPI.setBackgroundMode?.(true).catch(() => null);
              if (mounted && updatedSvc) setServiceStatus(updatedSvc);
            } else {
              setServiceStatus(svcStatus);
            }
          }
          if (snap && (snap.headless_active || (Array.isArray(snap.active_alarms) && snap.active_alarms.length > 0) || snap.connected_devices_count > 0)) {
            await TauriSutoAPI.pullLanBridgeState?.({ ignoreCooldown: true }).catch(() => null);
            try { loadAlarmHistory({ notify: true }); } catch (_) {}
            if (Array.isArray(snap.active_alarms) && snap.active_alarms.length > 0) {
              hydrateActiveAlarms(snap.active_alarms);
            }
            const session = TauriSutoAPI.getSharedSession?.();
            if (session) {
              TauriSutoAPI.hydrateFromSharedSession?.();
              if (session.deviceInfo) setDeviceInfo((prev) => prev || session.deviceInfo);
              if (session.selectedLocationId) setSelectedLocationId((prev) => prev || session.selectedLocationId);
              if (isMultiModeEnabled() && session.appMode === 'processscape') {
                TestAPI.setMode('processscape');
                setAppMode((prev) => prev || 'processscape');
                setActiveTab('processscape');
              } else if (session.appMode === 'monitor' && session.deviceInfo) {
                TestAPI.setMode('monitor');
                setAppMode((prev) => prev || 'monitor');
                setActiveTab('online');
              }
            }
          }
        } catch (_) {}
        sessionRestoreDoneRef.current = true;
      });
    } else {
      sessionRestoreDoneRef.current = true;
    }
    return () => { mounted = false; };
  }, []);

  // Keep shared session state synchronized across Desktop Host and LAN Web Clients
  React.useEffect(() => {
    if (!initDone) return;
    if (!appMode && !deviceInfo && (!sessionRestoreDoneRef.current || checkIsLanBridge())) return;
    const loadedFilePath = fileLoaded && TestAPI.getLoadedFilePath ? TestAPI.getLoadedFilePath() : null;
    TauriSutoAPI.updateSharedSession?.({
      appMode,
      deviceInfo,
      selectedLocationId,
      loadedFilePath,
    });
  }, [initDone, appMode, deviceInfo, selectedLocationId, fileLoaded]);

  // Periodically pull shared state updates when LAN Bridge or Web Server is active
  React.useEffect(() => {
    if (!checkIsLanBridge() && !webServerStatus.enabled) return undefined;
    const timer = setInterval(async () => {
      try {
        const changedKeys = await TauriSutoAPI.pullLanBridgeState();
        if (!changedKeys || changedKeys.size === 0) return;

        if (changedKeys.has('s4a_sensor_locations_v1')) {
          const locs = getLocations();
          setLocationsList(locs);
          try { refreshAssignedChannels(); } catch (_) {}
        }
        if (changedKeys.has('s4a_alarm_history_v1')) {
          try { loadAlarmHistory({ notify: true }); } catch (_) {}
        }
        if (changedKeys.has('recentCsdFiles') && TestAPI.getRecentFiles) {
          setRecentFiles(TestAPI.getRecentFiles());
        }
        if (
          psMode !== 'editor' &&
          (changedKeys.has('s4a_processscapes_v1') || changedKeys.has('s4a_active_scape_id_v1'))
        ) {
          if (psActionsRef.current?.reloadActiveScapeIfIdle) {
            psActionsRef.current.reloadActiveScapeIfIdle();
          } else {
            psActionsRef.current?.reloadActiveScape?.();
          }
        }
        if (changedKeys.has('s4a_shared_session_v1')) {
          const session = TauriSutoAPI.getSharedSession();
          if (session?.deviceInfo && !deviceInfo) {
            setDeviceInfo(session.deviceInfo);
          }
        }
      } catch (_) {}
    }, 3000);
    return () => clearInterval(timer);
  }, [webServerStatus.enabled, deviceInfo, psMode]);

  const handleToggleWebServer = async (e) => {
    if (e) e.stopPropagation();
    if (webServerLoading) return;
    const nextEnabled = !webServerStatus.enabled;
    setWebServerLoading(true);
    try {
      const updated = await TauriSutoAPI.setWebServerEnabled(nextEnabled, 9080);
      if (updated) {
        setWebServerStatus(updated);
      }
      if (window.showAppNotification) {
        if (nextEnabled) {
          window.showAppNotification(
            intl.get('WEB_SERVER_ENABLED_TITLE') || 'LAN Web Server Enabled (Port 9080)',
            intl.get('WEB_SERVER_ENABLED_MSG', { brand: brand.appName, url: updated?.primary_url || 'http://localhost:9080' }) ||
              `Other PCs on your LAN can now access all ${brand.appName} features at:\n${updated?.primary_url || 'http://localhost:9080'}`,
            'success'
          );
        } else {
          window.showAppNotification(
            intl.get('WEB_SERVER_DISABLED_TITLE') || 'LAN Web Server Stopped',
            intl.get('WEB_SERVER_DISABLED_MSG') || 'Port 9080 web server has been turned off.',
            'info'
          );
        }
      }
    } catch (err) {
      if (window.showAppNotification) {
        window.showAppNotification(
          intl.get('WEB_SERVER_ERROR_TITLE') || 'Web Server Error',
          err?.message || String(err),
          'error'
        );
      }
    } finally {
      setWebServerLoading(false);
    }
  };

  const handleCopyWebServerUrl = (e) => {
    if (e) e.stopPropagation();
    const url = webServerStatus.primary_url || `http://localhost:${webServerStatus.port || 9080}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).catch(() => {});
    }
    setWebServerCopied(true);
    setTimeout(() => setWebServerCopied(false), 1800);
  };

  const handleToggleBackgroundService = async (e) => {
    if (e) e.stopPropagation();
    if (serviceLoading) return;
    const nextEnabled = !serviceStatus.background_mode;
    setServiceLoading(true);
    try {
      const updated = await TauriSutoAPI.setBackgroundMode?.(nextEnabled);
      if (updated) setServiceStatus(updated);
      if (window.showAppNotification) {
        window.showAppNotification(
          nextEnabled
            ? (intl.get('BACKGROUND_TRAY_ENABLED_TITLE') || 'Background Tray Service Enabled')
            : (intl.get('BACKGROUND_TRAY_DISABLED_TITLE') || 'Background Tray Service Disabled'),
          nextEnabled
            ? (intl.get('BACKGROUND_TRAY_ENABLED_MSG') || 'Closing the window will destroy the UI to save memory while keeping the service, alarms, and tray status running.')
            : (intl.get('BACKGROUND_TRAY_DISABLED_MSG') || 'Closing the window will exit the application completely.'),
          nextEnabled ? 'success' : 'info'
        );
      }
    } catch (err) {
      if (window.showAppNotification) {
        window.showAppNotification('Background Service Error', err?.message || String(err), 'error');
      }
    } finally {
      setServiceLoading(false);
    }
  };

  const handleEnterHeadlessMode = async (e) => {
    if (e) e.stopPropagation();
    setInfoMenuAnchorEl(null);
    if (liveRecorder.getRecorderState().recording) {
      setExitConfirm({ action: 'close' });
      return;
    }
    try {
      await TauriSutoAPI.enterHeadlessMode?.();
    } catch (err) {
      if (window.showAppNotification) {
        window.showAppNotification('Tray Service Error', err?.message || String(err), 'error');
      }
    }
  };

  // System-wide alarm monitoring and active alarms badge
  const [showAlarmCenterModal, setShowAlarmCenterModal] = React.useState(false);
  const [alarmCenterInitialTab, setAlarmCenterInitialTab] = React.useState('active');
  const [activeAlarmsCount, setActiveAlarmsCount] = React.useState(() => getActiveAlarms().length);
  const [unackedAlarmsCount, setUnackedAlarmsCount] = React.useState(
    () => getActiveAlarms().filter(a => !a.acknowledged).length
  );

  const deviceInfoRef = React.useRef(deviceInfo);
  deviceInfoRef.current = deviceInfo;

  const pushSnapshotToTray = React.useCallback((alarmsOverride = null, force = false) => {
    if (!checkIsDesktopHost()) return;
    const now = Date.now();
    if (!force && now - lastTrayPushRef.current < 1500) return;
    lastTrayPushRef.current = now;
    const devCount = TauriSutoAPI.getConnectedDeviceCount?.() || (deviceInfoRef.current ? 1 : 0);
    const alarms = alarmsOverride || getActiveAlarms() || [];
    TauriSutoAPI.updateServiceSnapshot?.({
      connectedDevicesCount: devCount,
      recentValues: lastRecentValuesRef.current,
      activeAlarms: alarms,
    }).catch?.(() => {});
  }, []);

  React.useEffect(() => {
    pushSnapshotToTray(null, true);
  }, [deviceInfo, pushSnapshotToTray]);

  React.useEffect(() => {
    const unsubLive = subscribeLive((data) => {
      evaluateLiveTelemetry(data);
      const list = Array.isArray(data) ? data : (Array.isArray(data?.channels) ? data.channels : []);
      if (list.length > 0) {
        lastRecentValuesRef.current = list.slice(0, 12).map((ch) => {
          const val = ch.current_value ?? ch.value;
          const res = typeof ch.resolution === 'number' ? ch.resolution : 2;
          const valText = (val === null || val === undefined || Number.isNaN(Number(val)))
            ? '--.-'
            : Number(val).toFixed(Math.min(Math.max(0, res), 4));
          return {
            channel_id: String(ch.channel_id ?? ch.id ?? ''),
            name: String(ch.channel_name || ch.name || ch.description || `Ch ${ch.channel_id ?? ch.id ?? ''}`),
            value_text: valText,
            unit: String(ch.unit || ''),
            device_name: String(ch.device || ''),
            status: String(ch.status ?? 'normal'),
          };
        });
        pushSnapshotToTray(null, false);
      }
    });
    const unsubAlarms = isMultiModeEnabled() ? subscribeAlarms(({ activeAlarms }) => {
      setActiveAlarmsCount(activeAlarms.length);
      setUnackedAlarmsCount(activeAlarms.filter(a => !a.acknowledged).length);
      pushSnapshotToTray(activeAlarms, true);
    }) : () => {};
    if (isMultiModeEnabled()) {
      try { refreshAssignedChannels(); } catch (_) {}
    }
    return () => {
      unsubLive();
      unsubAlarms();
    };
  }, [pushSnapshotToTray]);

  const hasAssignedChannels = React.useMemo(() => {
    return hasAssignedChannelsStorage(locationsList);
  }, [locationsList]);

  const locationOptions = React.useMemo(() => {
    if (locationsList.length > 0) {
      return locationsList.map(l => ({ id: l.id, name: l.name, scapeId: l.scapeId }));
    }
    return [{ id: 'example_demo', name: 'Example: Main Compressor Station (Demo)' }];
  }, [locationsList]);

  const handleLocationSelectChange = (e) => {
    const locId = e.target.value;
    setSelectedLocationId(locId);
    if (locId === 'example_demo') {
      psActionsRef.current?.setActiveLocationId?.('example_demo');
      psActionsRef.current?.reloadActiveScape?.();
      return;
    }
    const found = locationOptions.find(o => o.id === locId);
    if (found?.scapeId) {
      try { setActiveScapeId(found.scapeId); } catch (_) { }
      psActionsRef.current?.switchScape?.(found.scapeId);
    } else {
      try { setActiveScapeId(''); } catch (_) { }
      psActionsRef.current?.switchScape?.('');
    }
    psActionsRef.current?.setActiveLocationId?.(locId);
  };

  const handleGoToAlarmLocation = (alarm) => {
    setShowAlarmCenterModal(false);
    if (alarm?.locationId) {
      if (appMode !== 'processscape') {
        setAppMode('processscape');
        setActiveTab('processscape');
      }
      setPsMode('runtime');
      handleLocationSelectChange({ target: { value: alarm.locationId } });
    }
  };

  // Live value recording (header REC button)
  const [recState, setRecState] = React.useState(() => liveRecorder.getRecorderState());
  const [recNow, setRecNow] = React.useState(0);
  const [recStartOpen, setRecStartOpen] = React.useState(false);
  const [showPsRecordModal, setShowPsRecordModal] = React.useState(false);
  const [recIntervalInput, setRecIntervalInput] = React.useState('10');
  // { action: 'home' | 'close' } while a recording blocks leaving the app
  const [exitConfirm, setExitConfirm] = React.useState(null);
  React.useEffect(
    () =>
      liveRecorder.subscribe((s) => {
        setRecState({ ...s });
        if (s.recording) setRecNow(Date.now());
      }),
    []
  );
  React.useEffect(() => {
    if (!recState.recording) return undefined;
    const t = setInterval(() => {
      if (document.visibilityState === 'hidden') return; // self-corrects on show
      setRecNow(Date.now());
    }, 1000);
    return () => clearInterval(t);
  }, [recState.recording]);

  // Web fallback: browsers ask before leaving while a recording is running.
  React.useEffect(() => {
    if (!recState.recording) return undefined;
    const handler = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [recState.recording]);

  // Header horizontal swipe/drag container ref and active tab auto-scroll
  const headerScrollRef = React.useRef(null);
  const dragInfoRef = React.useRef({ isDown: false, startX: 0, scrollLeft: 0 });

  const handleHeaderMouseDown = (e) => {
    if (e.button !== 0 || !headerScrollRef.current) return;
    dragInfoRef.current = {
      isDown: true,
      startX: e.pageX - headerScrollRef.current.offsetLeft,
      scrollLeft: headerScrollRef.current.scrollLeft,
    };
  };

  const handleHeaderMouseMove = (e) => {
    if (!dragInfoRef.current.isDown || !headerScrollRef.current) return;
    const x = e.pageX - headerScrollRef.current.offsetLeft;
    const walk = x - dragInfoRef.current.startX;
    if (Math.abs(walk) > 3) {
      headerScrollRef.current.scrollLeft = dragInfoRef.current.scrollLeft - walk;
    }
  };

  const handleHeaderMouseUp = () => {
    dragInfoRef.current.isDown = false;
  };

  React.useEffect(() => {
    if (headerScrollRef.current) {
      const activeEl = headerScrollRef.current.querySelector('.tab-btn.active');
      if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    }
  }, [activeTab]);

  // Desktop app: intercept the window close while recording, ask first.
  React.useEffect(() => {
    if (!recState.recording || !TauriSutoAPI.isAvailable()) return undefined;
    let unlisten = null;
    let disposed = false;
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().onCloseRequested((event) => {
          event.preventDefault();
          setExitConfirm({ action: 'close' });
        })
      )
      .then((fn) => {
        if (disposed && typeof fn === 'function') fn();
        else unlisten = fn;
      })
      .catch((e) => console.warn('[Recorder] window close interception unavailable:', e));
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [recState.recording]);

  // Loading indicator refs
  const globalLoadingRef = React.useRef(null);

  // File loading progress states
  const [fileLoading, setFileLoading] = React.useState(false);
  const [fileLoadingProgress, setFileLoadingProgress] = React.useState(0);
  const [loadingFilename, setLoadingFilename] = React.useState('');
  const [loadedFilename, setLoadedFilename] = React.useState('');

  // Global premium notification states
  const [notiOpen, setNotiOpen] = React.useState(false);
  const [notiTitle, setNotiTitle] = React.useState('');
  const [notiMsg, setNotiMsg] = React.useState('');
  const [notiType, setNotiType] = React.useState('info'); // 'info', 'warning', 'error', 'success'

  // Global premium confirmation dialog states
  const [confirmDialogState, setConfirmDialogState] = React.useState({
    open: false,
    title: '',
    message: '',
    confirmText: 'Confirm',
    cancelText: 'Cancel',
    type: 'warning',
    onResolve: null
  });

  // CSD Export gap-confirmation dialog
  const [csdGapDialogOpen, setCsdGapDialogOpen] = React.useState(false);
  const [csdGapSummary, setCsdGapSummary] = React.useState(null);

  // Large-CSV size-warning dialog
  const [largeCsvDialogOpen, setLargeCsvDialogOpen] = React.useState(false);
  const [largeCsvInfo, setLargeCsvInfo] = React.useState(null); // { filename, sizeMB, sizeGB }

  // Header-repair dialog (offered automatically after opening a broken CSD file)
  const [repairInfo, setRepairInfo] = React.useState(null);

  React.useEffect(() => {
    if (typeof localStorage !== 'undefined') {
      const existingUser = localStorage.getItem('username');
      if (!existingUser || existingUser === 'admin') {
        localStorage.setItem('username', 'local');
      }
    }

    const localeKey = currentLang === 'cn' ? 'zh-CN' : (currentLang === 'de' ? 'de-DE' : 'en-US');
    intl.init({
      currentLocale: localeKey,
      locales: LOCALES
    }).then(() => {
      setInitDone(true);
    });
  }, []);

  React.useEffect(() => {
    if (!initDone) return;

    if (TestAPI.isFileLoaded && TestAPI.isFileLoaded()) {
      setFileLoaded(true);
      setAppMode('analyze');
      if (TestAPI.getLoadedFileName) {
        setLoadedFilename(TestAPI.getLoadedFileName());
      }
    }

    if (TestAPI.onFileLoaded) {
      TestAPI.onFileLoaded(() => {
        setFileLoaded(true);
        setAppMode('analyze');
        if (TestAPI.getLoadedFileName) {
          setLoadedFilename(TestAPI.getLoadedFileName());
        }
        if (TestAPI.getRecentFiles) {
          setRecentFiles(TestAPI.getRecentFiles());
        }
        // Offer to write the header repair back to the file.
        if (TestAPI.needsRepair) {
          setRepairInfo(TestAPI.needsRepair());
        }
      });
    }

    if (TestAPI.getRecentFiles) {
      setRecentFiles(TestAPI.getRecentFiles());
    }
    if (TestAPI.syncDesktopRecentFiles) {
      TestAPI.syncDesktopRecentFiles().then((list) => {
        if (Array.isArray(list) && list.length > 0) {
          setRecentFiles(list);
        }
      }).catch(() => { });
    }
  }, [initDone]);

  const handleCsdExportConfirmed = async () => {
    setCsdGapDialogOpen(false);
    if (globalLoadingRef.current) globalLoadingRef.current.showWithMessage(intl.get('APP_EXPORTING_CSD_PROGRESS', { pct: 0 }) || 'Exporting to CSD... 0%');
    try {
      await TestAPI.exportToCsd((p) => {
        const pct = Math.round(p * 100);
        if (globalLoadingRef.current) globalLoadingRef.current.showWithMessage(intl.get('APP_EXPORTING_CSD_PROGRESS', { pct }) || `Exporting to CSD... ${pct}%`);
      });
      window.showAppNotification(intl.get('APP_EXPORT_COMPLETE') || 'Export Complete', intl.get('APP_CSD_EXPORT_SUCCESS') || 'CSD file exported successfully.', 'success');
    } catch (e) {
      console.error(e);
      window.showAppNotification(intl.get('APP_EXPORT_FAILED') || 'Export Failed', (intl.get('APP_EXPORT_CSD_FAILED') || 'Failed to export data to CSD: ') + e.message, 'error');
    } finally {
      if (globalLoadingRef.current) globalLoadingRef.current.hide();
    }
  };

  React.useEffect(() => {
    const handleStdbAppend = () => {
      clearReadoutCache();
      setActiveTab(tab => tab === 'analyze' ? 'graphic' : tab);
      setStdbAppendVersion(version => version + 1);
    };
    window.addEventListener('stdbSessionAppended', handleStdbAppend);
    return () => window.removeEventListener('stdbSessionAppended', handleStdbAppend);
  }, []);

  React.useEffect(() => {
    const handleStart = (e) => {
      setFileLoaded(false);
      localStorage.removeItem('selectedChannels');
      setLoadingFilename(e.detail.filename);
      setFileLoading(true);
      setFileLoadingProgress(0);
      TestAPI.setMode('analyze');
      setAppMode('analyze');
      setActiveTab('graphic');
    };

    const handleProgress = (e) => {
      setFileLoadingProgress(e.detail.progress);
      if (e.detail.progress >= 1.0) {
        setTimeout(() => {
          setFileLoading(false);
        }, 600);
      }
      if (e.detail.error) {
        setFileLoading(false);
        const errMsg = e.detail.errorMessage ? e.detail.errorMessage : (intl.get('APP_UNKNOWN_LOAD_ERROR') || 'An unknown error occurred while loading the file.');
        if (window.showAppNotification) {
          window.showAppNotification(
            intl.get('APP_FILE_LOAD_FAILED') || "File Load Failed",
            intl.get('APP_FILE_LOAD_FAILED_MSG', { errMsg }) || `There was a problem loading your file. The file header format verification failed:\n\n${errMsg}`,
            "error"
          );
        }
      }
    };

    const handleNotification = (e) => {
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      const { title, message, type } = e.detail;
      setNotiTitle(title || (intl.get('APP_NOTIFICATION') || 'Notification'));
      setNotiMsg(message || '');
      setNotiType(type || 'info');
      setNotiOpen(true);
    };

    const handleConfirmDialog = (e) => {
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      const { title, message, confirmText, cancelText, type, onResolve } = e.detail || {};
      setConfirmDialogState({
        open: true,
        title: title || (intl.get('APP_CONFIRM') || 'Confirm'),
        message: message || '',
        confirmText: confirmText || (intl.get('CONFIRM') || 'Confirm'),
        cancelText: cancelText || (intl.get('CANCEL') || 'Cancel'),
        type: type || 'warning',
        onResolve
      });
    };

    // Large CSV detected — pause loading and show size-warning dialog
    const handleLargeCsvDetected = (e) => {
      setLargeCsvInfo(e.detail);
      setLargeCsvDialogOpen(true);
    };

    // CSV finished loading and user had chosen "Convert to CSD"
    const handleCsvLoadedPendingConvert = () => {
      const summary = TestAPI.getGapSummary ? TestAPI.getGapSummary() : { gapCount: 0, gaps: [], segments: [] };
      // No gaps — export directly, no dialog needed
      if (!summary.gapCount) {
        handleCsdExportConfirmed();
        return;
      }
      setCsdGapSummary(summary);
      setCsdGapDialogOpen(true);
    };

    const handleOpenDownloadModal = () => {
      setShowDownloadModal(true);
    };

    window.addEventListener('fileLoadStart', handleStart);
    window.addEventListener('fileLoadProgress', handleProgress);
    window.addEventListener('appNotification', handleNotification);
    window.addEventListener('appConfirmDialog', handleConfirmDialog);
    window.addEventListener('largeCsvDetected', handleLargeCsvDetected);
    window.addEventListener('csvLoadedPendingConvert', handleCsvLoadedPendingConvert);
    window.addEventListener('open-download-modal', handleOpenDownloadModal);

    return () => {
      window.removeEventListener('fileLoadStart', handleStart);
      window.removeEventListener('fileLoadProgress', handleProgress);
      window.removeEventListener('appNotification', handleNotification);
      window.removeEventListener('appConfirmDialog', handleConfirmDialog);
      window.removeEventListener('largeCsvDetected', handleLargeCsvDetected);
      window.removeEventListener('csvLoadedPendingConvert', handleCsvLoadedPendingConvert);
      window.removeEventListener('open-download-modal', handleOpenDownloadModal);
    };
  }, []);

  const handleDeviceConnected = (conn) => {
    clearReadoutCache();
    clearOnlineCache();
    setAnalyzingFromReadout(false);
    setDeviceInfo(conn);
    // SensorManager multi-device storage is strictly scoped to multi mode (processscape)
    if (conn?.deviceItem && appMode === 'processscape') {
      try {
        const currentDevs = getSavedDevices() || [];
        const updated = upsertDeviceList(currentDevs, [conn.deviceItem]);
        saveDevices(updated);
      } catch (_) {}
    }
    TestAPI.setMode('monitor');
    setAppMode('monitor');
    setActiveTab('online');
    TauriSutoAPI.logClientEvent('INFO', 'APP', `Device connected via ${conn.transport || 'SUTO'} (${conn.device || conn.host || 'active'})`);
  };

  const saveRecordingResult = async (result) => {
    if (!result) return;
    try {
      let saved = false;
      if (TauriSutoAPI.isAvailable()) {
        const bytes = new TextEncoder().encode(result.csvText);
        const savedPath = await TauriSutoAPI.saveBinaryFile(result.filename, bytes);
        if (savedPath) {
          saved = true;
          TauriSutoAPI.logClientEvent('INFO', 'RECORDER', `Live recording saved (${result.rowCount} rows): ${savedPath}`);
          if (window.showAppNotification) {
            window.showAppNotification(
              intl.get('APP_RECORDING_SAVED') || 'Recording Saved',
              intl.get('APP_REC_SAVED_PATH_MSG', { rows: result.rowCount, path: savedPath }) || `Live recording successfully saved (${result.rowCount} rows):\n${savedPath}`,
              'success'
            );
          }
        }
      }
      if (!saved) {
        const blob = new Blob([result.csvText], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = result.filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        if (window.showAppNotification) {
          window.showAppNotification(
            intl.get('APP_RECORDING_SAVED') || 'Recording Saved',
            intl.get('APP_REC_DOWNLOADED_MSG', { rows: result.rowCount, filename: result.filename }) || `Live recording (${result.rowCount} rows) downloaded: ${result.filename}`,
            'success'
          );
        }
      }
    } catch (err) {
      console.error('[Recorder] Save failed:', err);
      TauriSutoAPI.logClientEvent('ERROR', 'RECORDER', `Saving live recording failed: ${err?.message || err}`);
      if (window.showAppNotification) {
        window.showAppNotification(intl.get('APP_SAVE_FAILED') || 'Save Failed', (intl.get('APP_REC_SAVE_FAILED_MSG') || 'Could not save live recording: ') + `${err?.message || err}`, 'error');
      }
    }
  };

  const handleToggleRecording = async () => {
    if (liveRecorder.getRecorderState().recording) {
      const result = liveRecorder.stop();
      if (appMode === 'processscape') {
        setActiveTab('processscape');
      }
      if (!result) {
        TauriSutoAPI.logClientEvent('WARN', 'RECORDER', 'Recording stopped but no samples had been captured');
        if (window.showAppNotification) {
          window.showAppNotification(
            intl.get('APP_RECORDING_STOPPED') || 'Recording Stopped',
            intl.get('APP_REC_NO_SAMPLES_MSG') || 'Recording stopped, but no measurement samples were captured yet.',
            'warning'
          );
        }
        return;
      }
      await saveRecordingResult(result);
    } else {
      if (appMode === 'processscape') {
        if (!hasAssignedChannels) {
          if (window.showAppNotification) {
            window.showAppNotification(
              intl.get('APP_NO_ASSIGNED_CHANNELS') || 'No Assigned Channels',
              intl.get('APP_NO_ASSIGNED_CHANNELS_MSG') || 'No location or measurement point channels are assigned to record.',
              'warning'
            );
          }
          return;
        }
        setShowPsRecordModal(true);
      } else {
        // Ask for the sampling interval first (default 10 s).
        setRecIntervalInput('10');
        setRecStartOpen(true);
      }
    }
  };

  React.useEffect(() => {
    if (appMode === 'processscape' && !recState.recording && (activeTab === 'livegraphic' || activeTab === 'livetable')) {
      setActiveTab('processscape');
    }
  }, [appMode, recState.recording, activeTab]);

  const handleStartPsRecording = ({ intervalSec, selectedChannels }) => {
    setShowPsRecordModal(false);
    const channelKeys = (selectedChannels || []).map((ch, idx) => ch.key || ch.id || ch.channel_id || `ch_${idx + 1}`);
    setLiveSelection(channelKeys);
    liveRecorder.start({
      deviceName: 'ProcessScape',
      selectedChannels,
      intervalSec,
    });
    TauriSutoAPI.logClientEvent(
      'INFO',
      'RECORDER',
      `ProcessScape live recording started with ${selectedChannels.length} channels (interval ${intervalSec}s)`
    );
    // Switch to graphic view on start so live curves are immediately visible
    setActiveTab('livegraphic');
  };

  const handleStartRecordingFromDialog = async () => {
    const intervalSec = Math.max(1, Math.min(3600, Math.round(Number(recIntervalInput) || 10)));
    setRecStartOpen(false);
    const cache = getOnlineCache();
    const deviceName = resolveDeviceTypeName(cache?.sysInfo, deviceInfo)
      || deviceInfo?.device
      || `${brand.shortVendor} Device`;
    liveRecorder.start({
      deviceName,
      getChannels: () => getOnlineCache()?.channels || [],
      intervalSec,
    });
    TauriSutoAPI.logClientEvent('INFO', 'RECORDER', `Live recording started on ${deviceName} (interval ${intervalSec}s)`);
    // Jump straight to the live chart so the curves are visible immediately
    setActiveTab('livegraphic');
  };

  const handleDisconnectMonitor = async () => {
    // A running recording would silently lose its data source — stop & save it
    if (liveRecorder.getRecorderState().recording) {
      const result = liveRecorder.stop();
      if (result) await saveRecordingResult(result);
    }
    // Drop the frozen session buffer so the live Graphic/Table tabs disappear
    liveRecorder.clearSession();
    clearLiveSelection();
    TauriSutoAPI.logClientEvent('INFO', 'APP', 'Disconnecting monitor session');
    clearReadoutCache();
    clearOnlineCache();
    try {
      await TauriSutoAPI.disconnect();
    } catch (e) {
      console.warn(e);
    }
    setDeviceInfo(null);
    TestAPI.setMode('analyze');
    setAppMode(null);
    setActiveTab('graphic');
  };

  const handleAnalyzeLoggerCsv = async (csvFile) => {
    TauriSutoAPI.logClientEvent('INFO', 'APP', `Analyzing read logger CSV: ${csvFile.name}`);
    setAnalyzingFromReadout(true);
    TestAPI.setMode('analyze');
    setAppMode('analyze');
    setActiveTab('graphic');
    if (TestAPI.loadFile) {
      await TestAPI.loadFile(csvFile);
    }
  };

  const handleBackToReadout = () => {
    setAnalyzingFromReadout(false);
    if (!deviceInfo) {
      handleReturnHome();
      return;
    }
    TauriSutoAPI.logClientEvent('INFO', 'APP', 'Navigated back to Readout view from analysis');
    TestAPI.setMode('monitor');
    setAppMode('monitor');
    setActiveTab('readout');
  };

  const switchTab = (tab) => {
    TauriSutoAPI.logClientEvent('INFO', 'APP', `View switched: ${tab}`);
    setActiveTab(tab);
  };

  const performReturnHome = () => {
    TauriSutoAPI.logClientEvent('INFO', 'APP', 'Navigated back to Welcome Home');
    setAnalyzingFromReadout(false);
    if (appMode === 'monitor' || appMode === 'processscape') {
      // Same session teardown as the Disconnect button — returning home ends
      // the live session, so the live Graphic/Table views reset fully.
      if (liveRecorder.getRecorderState().recording) {
        const result = liveRecorder.stop();
        if (result) saveRecordingResult(result);
      }
      liveRecorder.clearSession();
      clearLiveSelection();
      clearReadoutCache();
      clearOnlineCache();
      if (!checkIsLanBridge()) {
        TauriSutoAPI.disconnect().catch(console.warn);
      }
      TestAPI.setMode('analyze');
      setDeviceInfo(null);
    }
    setAppMode(null);
  };

  const handleReturnHome = () => {
    // Never silently drop a running recording.
    if (liveRecorder.getRecorderState().recording) {
      setExitConfirm({ action: 'home' });
      return;
    }
    performReturnHome();
  };

  /** Stop & save the running recording, then perform the blocked action. */
  const handleExitConfirmProceed = async () => {
    const action = exitConfirm ? exitConfirm.action : null;
    TauriSutoAPI.logClientEvent('INFO', 'APP', `Exit confirmed while recording — stop & save, then ${action === 'close' ? 'close app' : 'return home'}`);
    setExitConfirm(null);
    if (liveRecorder.getRecorderState().recording) {
      const result = liveRecorder.stop();
      if (result) await saveRecordingResult(result);
    }
    if (action === 'home') {
      performReturnHome();
    } else if (action === 'close') {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        await getCurrentWindow().destroy();
      } catch {
        window.close();
      }
    }
  };

  const handleRemoveRecentFile = async (file, e) => {
    if (e) e.stopPropagation();
    if (TestAPI.removeRecentFile) {
      const updated = await TestAPI.removeRecentFile(file.name);
      setRecentFiles(updated);
      TauriSutoAPI.logClientEvent('INFO', 'FILE', `Removed recent file: ${file.name}`);
    }
  };

  const handleOpenFile = () => {
    TauriSutoAPI.logClientEvent('INFO', 'FILE', 'Triggered Open File action');
    setAnalyzingFromReadout(false);
    if (TestAPI.openFile) {
      TestAPI.openFile();
    }
  };

  const handleSaveRepairedCopy = async () => {
    const res = await TestAPI.saveRepairedCopy();
    setRepairInfo(null);
    if (res && res.saved) {
      window.showAppNotification(intl.get('APP_REPAIRED_COPY_SAVED') || 'Repaired Copy Saved', intl.get('APP_REPAIRED_COPY_SAVED_MSG') || 'A repaired copy was saved. The original file was not modified.', 'success');
    } else {
      window.showAppNotification(intl.get('APP_SAVE_CANCELLED') || 'Save Cancelled', intl.get('APP_SAVE_CANCELLED_MSG') || 'No repaired copy was saved.', 'info');
    }
  };

  const handleDismissRepair = () => setRepairInfo(null);

  const handleHeaderOpenCsd = () => {
    TauriSutoAPI.logClientEvent('INFO', 'FILE', 'Open file requested (analyze mode)');
    const list = TestAPI.getRecentFiles ? TestAPI.getRecentFiles() : [];
    if (list.length > 0) {
      setRecentFiles(list);
      setRecentDialogOpen(true);
    } else {
      if (TestAPI.openFile) {
        TestAPI.openFile();
      }
    }
  };

  const handleAppendCsd = () => {
    TauriSutoAPI.logClientEvent('INFO', 'FILE', 'Append file requested');
    if (TestAPI.openAppend) {
      TestAPI.openAppend();
    }
  };

  const handleLoadRecentFile = async (file) => {
    if (!file) return;
    TauriSutoAPI.logClientEvent('INFO', 'FILE', `Recent file opened: ${file.name || 'unknown'}`);

    let filePath = file.path;
    if (!filePath && TauriSutoAPI.isAvailable()) {
      try {
        const desktopList = await TauriSutoAPI.getRecentFiles();
        const found = desktopList.find(d => d.name === file.name || d.path?.endsWith(file.name));
        if (found?.path) filePath = found.path;
      } catch (e) {
        console.warn('Error querying desktop recent files:', e);
      }
    }

    let loadSuccess = false;

    if (filePath && TestAPI.loadFileFromPath) {
      loadSuccess = await TestAPI.loadFileFromPath(filePath);
      if (!loadSuccess && window.showAppNotification) {
        window.showAppNotification(intl.get('APP_FILE_NOT_FOUND') || "File Not Found", intl.get('APP_FILE_NOT_FOUND_PATH', { path: filePath }) || `Could not open file at: ${filePath}`, "error");
      }
    } else if (TestAPI.getHandleForFile && TestAPI.loadFileFromHandle) {
      const handle = await TestAPI.getHandleForFile(file.name);
      if (handle) {
        loadSuccess = await TestAPI.loadFileFromHandle(handle);
      } else if (TestAPI.openFile) {
        TestAPI.openFile();
        return;
      } else {
        if (window.showAppNotification) {
          window.showAppNotification(intl.get('APP_FILE_NOT_FOUND') || "File Not Found", intl.get('APP_FILE_NOT_FOUND_NAME', { name: file.name }) || `The requested file "${file.name}" could not be found.`, "error");
        }
      }
    } else if (TestAPI.openFile) {
      TestAPI.openFile();
      return;
    }

    if (loadSuccess) {
      setAnalyzingFromReadout(false);
      localStorage.removeItem('selectedChannels');
      TestAPI.setMode('analyze');
      setAppMode('analyze');
    }
  };

  const handleShareClick = (event) => {
    setShareMenuAnchorEl(event.currentTarget);
  };

  const handleShareClose = () => {
    setShareMenuAnchorEl(null);
  };

  const handleExportCsvOption = async () => {
    TauriSutoAPI.logClientEvent('INFO', 'EXPORT', `Export started: all channels to CSV`);
    handleShareClose();
    if (!TestAPI.isFileLoaded || !TestAPI.isFileLoaded()) {
      window.showAppNotification(intl.get('APP_EXPORT_ABORTED') || "Export Aborted", intl.get('FILEINFO_NO_FILE') || "No file is currently loaded.", "warning");
      return;
    }
    if (globalLoadingRef.current) {
      globalLoadingRef.current.showWithMessage(intl.get('APP_EXPORTING_CSV_PROGRESS', { pct: 0 }) || "Exporting to CSV... 0%");
    }
    try {
      await TestAPI.exportAllChannelsToCsv((progress) => {
        if (globalLoadingRef.current) {
          const pct = Math.round(progress * 100);
          globalLoadingRef.current.showWithMessage(intl.get('APP_EXPORTING_CSV_PROGRESS', { pct }) || `Exporting to CSV... ${pct}%`);
        }
      });
    } catch (e) {
      console.error(e);
      window.showAppNotification(intl.get('APP_EXPORT_FAILED') || "Export Failed", (intl.get('APP_EXPORT_CSV_FAILED') || "Failed to export data to CSV: ") + e.message, "error");
    } finally {
      if (globalLoadingRef.current) {
        globalLoadingRef.current.hide();
      }
    }
  };

  const handleExportCsdOption = async () => {
    TauriSutoAPI.logClientEvent('INFO', 'EXPORT', `Export started: CSV to CSD`);
    handleShareClose();
    if (!TestAPI.isFileLoaded || !TestAPI.isFileLoaded()) {
      window.showAppNotification(intl.get('APP_EXPORT_ABORTED') || 'Export Aborted', intl.get('FILEINFO_NO_FILE') || 'No file is currently loaded.', 'warning');
      return;
    }
    if (!TestAPI.isCsvMode || !TestAPI.isCsvMode()) {
      window.showAppNotification(intl.get('APP_EXPORT_ABORTED') || 'Export Aborted', intl.get('APP_EXPORT_CSD_ONLY_CSV') || 'Export to CSD is only available when a CSV file is loaded.', 'warning');
      return;
    }
    const summary = TestAPI.getGapSummary ? TestAPI.getGapSummary() : { gapCount: 0, gaps: [] };
    // No gaps — skip dialog and export directly
    if (!summary.gapCount) {
      return handleCsdExportConfirmed();
    }
    setCsdGapSummary(summary);
    setCsdGapDialogOpen(true);
  };

  const handleCsdExportSplit = async () => {
    setCsdGapDialogOpen(false);
    const segCount = csdGapSummary?.segments?.length ?? 1;
    if (globalLoadingRef.current) globalLoadingRef.current.showWithMessage(intl.get('APP_EXPORTING_SPLIT_CSD_PROGRESS', { count: segCount, pct: 0 }) || `Exporting ${segCount} CSD files... 0%`);
    try {
      await TestAPI.exportToCsdSplit((p) => {
        const pct = Math.round(p * 100);
        if (globalLoadingRef.current) globalLoadingRef.current.showWithMessage(intl.get('APP_EXPORTING_SPLIT_CSD_PROGRESS', { count: segCount, pct }) || `Exporting ${segCount} CSD files... ${pct}%`);
      });
      window.showAppNotification(intl.get('APP_EXPORT_COMPLETE') || 'Export Complete', intl.get('APP_SPLIT_CSD_EXPORT_SUCCESS', { count: segCount }) || `${segCount} CSD file(s) exported successfully.`, 'success');
    } catch (e) {
      console.error(e);
      window.showAppNotification(intl.get('APP_EXPORT_FAILED') || 'Export Failed', (intl.get('APP_SPLIT_CSD_EXPORT_FAILED') || 'Failed to split-export CSD files: ') + e.message, 'error');
    } finally {
      if (globalLoadingRef.current) globalLoadingRef.current.hide();
    }
  };

  const handleExportExcelOption = async () => {
    TauriSutoAPI.logClientEvent('INFO', 'EXPORT', `Export started: all channels to Excel`);
    handleShareClose();
    if (!TestAPI.isFileLoaded || !TestAPI.isFileLoaded()) {
      window.showAppNotification(intl.get('APP_EXPORT_ABORTED') || "Export Aborted", intl.get('FILEINFO_NO_FILE') || "No file is currently loaded.", "warning");
      return;
    }
    if (globalLoadingRef.current) {
      globalLoadingRef.current.showWithMessage(intl.get('APP_EXPORTING_EXCEL_PROGRESS', { pct: 0 }) || "Exporting to Excel... 0%");
    }
    try {
      await TestAPI.exportAllChannelsToExcel((progress) => {
        if (globalLoadingRef.current) {
          const pct = Math.round(progress * 100);
          globalLoadingRef.current.showWithMessage(intl.get('APP_EXPORTING_EXCEL_PROGRESS', { pct }) || `Exporting to Excel... ${pct}%`);
        }
      });
    } catch (e) {
      console.error(e);
      window.showAppNotification(intl.get('APP_EXPORT_FAILED') || "Export Failed", (intl.get('APP_EXPORT_EXCEL_FAILED') || "Failed to export data to Excel: ") + e.message, "error");
    } finally {
      if (globalLoadingRef.current) {
        globalLoadingRef.current.hide();
      }
    }
  };

  if (!initDone) {
    return <div className="loading-screen">{intl.get('APP_LOADING') || 'Loading...'}</div>;
  }

  return (
    <div className="App flex-column-layout">
      {/* Header Bar */}
      <header className="app-header">
        <div className="header-left">
          {/* Logo */}
          {brand.logoSrc ? (
            <img
              src={brand.logoSrc}
              alt={brand.vendorName}
              className="header-logo header-brand-logo"
              style={{ height: `${brand.logoHeight}px` }}
            />
          ) : (
            <svg className="header-logo" viewBox="0 0 24 24" width="28" height="28">
              <path
                fill="none"
                stroke="url(#logo-grad)"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 17l6-6 4 4 8-8"
              />
              <defs>
                <linearGradient id="logo-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#00ac86" />
                  <stop offset="100%" stopColor="#007d61" />
                </linearGradient>
              </defs>
            </svg>
          )}
          <span className="app-title">{brand.shortAppName}</span>
          {appMode && (
            <button
              className="header-home-btn"
              onClick={() => {
                if (appMode === 'processscape' && psMode === 'editor') {
                  // In modify scape mode, back button returns to live scape instead of directly to home
                  if (psActionsRef.current?.handleSaveAndExit) {
                    psActionsRef.current.handleSaveAndExit();
                  } else {
                    setPsMode('runtime');
                    psActionsRef.current?.setScapeMode?.('runtime');
                  }
                  return;
                }
                if (analyzingFromReadout) {
                  handleBackToReadout();
                } else {
                  handleReturnHome();
                }
              }}
              title={
                appMode === 'processscape' && psMode === 'editor'
                  ? (intl.get('APP_BACK_TO_LIVE_SCAPE') || "Back to Live Scape")
                  : (analyzingFromReadout ? (intl.get('APP_BACK_TO_READOUT') || "Back to Readout") : (intl.get('APP_BACK_TO_HOME') || "Back to Home"))
              }
              aria-label={
                appMode === 'processscape' && psMode === 'editor'
                  ? (intl.get('APP_BACK_TO_LIVE_SCAPE') || "Back to Live Scape")
                  : (analyzingFromReadout ? (intl.get('APP_BACK_TO_READOUT') || "Back to Readout") : (intl.get('APP_BACK_TO_HOME') || "Back to Home"))
              }
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
              </svg>
            </button>
          )}
          {appMode === 'analyze' && (
            <span className="header-mode-indicator analyze">{intl.get('FILE_ANALYSIS_BADGE') || 'File Analysis'}</span>
          )}
          {appMode === 'monitor' && (
            <span className="header-mode-indicator monitor">{intl.get('APP_DEVICE_STUDIO') || 'Device Studio'}</span>
          )}
          {isMultiModeEnabled() && appMode === 'processscape' && (
            <button
              type="button"
              className={`header-mode-indicator processscape ${activeTab === 'processscape' ? 'is-active active' : ''}`}
              onClick={() => switchTab('processscape')}
              title={intl.get('APP_CLICK_VIEW_PS_CANVAS') || "Click to view ProcessScape canvas"}
            >
              {intl.get('PROCESS_SCAPE') || 'ProcessScape'}
            </button>
          )}
        </div>

        {/* Unified Scrollable Strip: Tabs + Action Items */}
        <div
          className="header-scroll-container"
          ref={headerScrollRef}
          onMouseDown={handleHeaderMouseDown}
          onMouseMove={handleHeaderMouseMove}
          onMouseUp={handleHeaderMouseUp}
          onMouseLeave={handleHeaderMouseUp}
        >
          {/* View Switcher Tabs */}
          {isMultiModeEnabled() && appMode === 'processscape' && psMode !== 'editor' ? (
            <div className="header-tabs" style={{ display: 'flex', alignItems: 'center' }}>
              <button
                className="tab-btn"
                onClick={() => setShowSensorManagerModal(true)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}
                title={recState.recording
                  ? (intl.get('APP_LOC_SENSORS_READONLY_TITLE') || "Location & sensors (Read-only during recording, alarms configurable)")
                  : (intl.get('APP_LOC_SENSORS_TITLE') || "Location & sensors (Detect Devices, Locations, Measurement Points, Channels)")}
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4.93 19.07a10 10 0 0 1 0-14.14M2.1 21.9a14 14 0 0 1 0-19.8M19.07 4.93a10 10 0 0 1 0 14.14M21.9 2.1a14 14 0 0 1 0 19.8M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" />
                </svg>
                {intl.get('APP_LOCATION_AND_SENSORS') || 'Location & sensors'}
              </button>
              {recState.recording && (
                <>
                  <button
                    className={`tab-btn ${activeTab === 'livegraphic' ? 'active' : ''}`}
                    onClick={() => switchTab('livegraphic')}
                  >
                    {intl.get('GRAPHIC_VIEW') || 'Graphic View'}
                  </button>
                  <button
                    className={`tab-btn ${activeTab === 'livetable' ? 'active' : ''}`}
                    onClick={() => switchTab('livetable')}
                  >
                    {intl.get('TABLE_VIEW') || 'Table View'}
                  </button>
                </>
              )}
            </div>
          ) : appMode === 'monitor' ? (
            <div className="header-tabs">
              <button
                className={`tab-btn ${activeTab === 'online' ? 'active' : ''}`}
                onClick={() => switchTab('online')}
              >
                {intl.get('ONLINE_VIEW') || 'Online View'}
              </button>
              {recState.hasSession && (
                <button
                  className={`tab-btn ${activeTab === 'livegraphic' ? 'active' : ''}`}
                  onClick={() => switchTab('livegraphic')}
                >
                  {intl.get('GRAPHIC_VIEW') || 'Graphic View'}
                </button>
              )}
              {recState.hasSession && (
                <button
                  className={`tab-btn ${activeTab === 'livetable' ? 'active' : ''}`}
                  onClick={() => switchTab('livetable')}
                >
                  {intl.get('TABLE_VIEW') || 'Table View'}
                </button>
              )}
              {/* Readout hammers the device — never offered while recording, or when a Modbus device is connected */}
              {!recState.recording && !isModbusConnected && (
                <button
                  className={`tab-btn ${activeTab === 'readout' ? 'active' : ''}`}
                  onClick={() => {
                    clearReadoutCache();
                    setActiveTab('readout');
                  }}
                >
                  {intl.get('READOUT') || 'Readout'}
                </button>
              )}
            </div>
          ) : (appMode === 'analyze' && fileLoaded) ? (
            <div className="header-tabs">
              <button
                className={`tab-btn ${activeTab === 'fileinfo' ? 'active' : ''}`}
                onClick={() => switchTab('fileinfo')}
              >
                {intl.get('FILE_INFO') || 'File Info'}
              </button>
              <button
                className={`tab-btn ${activeTab === 'graphic' ? 'active' : ''}`}
                onClick={() => switchTab('graphic')}
              >
                {intl.get('GRAPHIC_VIEW') || 'Graphic View'}
              </button>
              <button
                className={`tab-btn ${activeTab === 'table' ? 'active' : ''}`}
                onClick={() => switchTab('table')}
              >
                {intl.get('TABLE_VIEW') || 'Table View'}
              </button>
              {featureReport && !(TestAPI.isStdbMode && TestAPI.isStdbMode()) && (
                <button
                  className={`tab-btn ${activeTab === 'report' ? 'active' : ''}`}
                  onClick={() => switchTab('report')}
                >
                  {intl.get('CONSUMPTION_REPORT') || 'Consumption Report'}
                </button>
              )}
              {featureCompressor && !(TestAPI.isStdbMode?.() && TestAPI.getNumLoadedFiles?.() > 1) && (
                <button
                  className={`tab-btn ${activeTab === 'analyze' ? 'active' : ''}`}
                  onClick={() => switchTab('analyze')}
                >
                  {intl.get('COMPRESSOR_ANALYZE') || 'Compressor Analyze'}
                </button>
              )}
            </div>
          ) : null}

          <div className="header-right">

            {isMultiModeEnabled() && appMode === 'processscape' && (
              <div className="ps-header-actions" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {/* Record button shown directly to the left of Location only when assigned channels exist or currently recording */}
                {psMode !== 'editor' && (recState.recording || hasAssignedChannels) && (
                  <Tooltip
                    title={recState.recording
                      ? `Stop recording & save CSV (${recState.samples} samples, ${recState.channels} channels)`
                      : (intl.get('REC_PS_LIVE_CSV') || 'Record ProcessScape live values to CSV')}
                  >
                    <button
                      className={`header-rec-btn ${recState.recording ? 'is-recording' : ''}`}
                      onClick={handleToggleRecording}
                    >
                      {recState.recording ? (
                        <>
                          <span className="rec-pulse-dot" />
                          <span className="rec-btn-time">
                            REC&nbsp;
                            {String(Math.floor(Math.max(0, recNow - recState.startedAt) / 60000)).padStart(2, '0')}
                            :
                            {String(Math.floor(Math.max(0, recNow - recState.startedAt) / 1000) % 60).padStart(2, '0')}
                          </span>
                          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
                            <rect x="5" y="5" width="14" height="14" rx="2" />
                          </svg>
                        </>
                      ) : (
                        <>
                          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
                            <path d="M8 5v14l11-7z" />
                          </svg>
                          {intl.get('RECORD') || 'Record'}
                        </>
                      )}
                    </button>
                  </Tooltip>
              )}

              {/* Only show Live Runtime View button when actively in Editor mode to return to runtime */}
              {psMode === 'editor' && (
                <Tooltip title={intl.get('LIVE_RUNTIME_VIEW') || 'Live Runtime View (Save & Exit Editor)'}>
                  <IconButton
                    className="header-icon-btn"
                    onClick={() => {
                      if (psActionsRef.current?.handleSaveAndExit) {
                        psActionsRef.current.handleSaveAndExit();
                      } else {
                        setPsMode('runtime');
                        psActionsRef.current?.setScapeMode?.('runtime');
                      }
                    }}
                    style={{ color: '#00ac86' }}
                    aria-label="Live Runtime View"
                  >
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                      <polyline points="17 21 17 13 7 13 7 21" />
                      <polyline points="7 3 7 8 15 8" />
                    </svg>
                  </IconButton>
                </Tooltip>
              )}
              </div>
            )}

            {appMode === 'monitor' && (
              <Tooltip
                title={recState.recording
                  ? `Stop recording & save CSV (${recState.samples} samples)`
                  : (intl.get('REC_LIVE_CSV') || 'Record live values to CSV')}
              >
                <button
                  className={`header-rec-btn ${recState.recording ? 'is-recording' : ''}`}
                  onClick={handleToggleRecording}
                >
                  {recState.recording ? (
                    <>
                      <span className="rec-pulse-dot" />
                      <span className="rec-btn-time">
                        REC&nbsp;
                        {String(Math.floor(Math.max(0, recNow - recState.startedAt) / 60000)).padStart(2, '0')}
                        :
                        {String(Math.floor(Math.max(0, recNow - recState.startedAt) / 1000) % 60).padStart(2, '0')}
                      </span>
                      <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
                        <rect x="5" y="5" width="14" height="14" rx="2" />
                      </svg>
                    </>
                  ) : (
                    <>
                      <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
                        <path d="M8 5v14l11-7z" />
                      </svg>
                      {intl.get('RECORD') || 'Record'}
                    </>
                  )}
                </button>
              </Tooltip>
            )}

            {appMode === 'analyze' && fileLoaded && (
              <>
                <Tooltip title={intl.get('OPEN_FILE') || 'Open File'}>
                  <IconButton className="header-icon-btn" onClick={handleHeaderOpenCsd} style={{ color: '#0f172a' }}>
                    <FolderOpenIcon />
                  </IconButton>
                </Tooltip>

                <Tooltip title={intl.get('APPEND_FILE') || 'Append File'}>
                  <span>
                    <IconButton className="header-icon-btn" onClick={handleAppendCsd} style={{ color: '#0f172a' }}>
                      <AddIcon />
                    </IconButton>
                  </span>
                </Tooltip>

                <Tooltip title={intl.get('EXPORT_DATA') || 'Export Data'}>
                  <IconButton className="header-icon-btn" onClick={handleShareClick} style={{ color: '#0f172a' }}>
                    <ShareIcon />
                  </IconButton>
                </Tooltip>
                <Menu
                  anchorEl={shareMenuAnchorEl}
                  open={Boolean(shareMenuAnchorEl)}
                  onClose={handleShareClose}
                >
                  {TestAPI.isCsvMode && TestAPI.isCsvMode() && (
                    <MenuItem onClick={handleExportCsdOption}>
                      {intl.get('EXPORT_CSV_TO_CSD') || 'Export CSV to CSD'}
                    </MenuItem>
                  )}
                  <MenuItem
                    onClick={handleExportCsvOption}
                    disabled={Boolean(TestAPI.isCsvMode && TestAPI.isCsvMode())}
                  >
                    {intl.get('EXPORT_ALL_TO_CSV') || 'Export all to CSV'}
                  </MenuItem>
                  <MenuItem onClick={handleExportExcelOption}>
                    {intl.get('EXPORT_ALL_TO_EXCEL') || 'Export all to Excel'}
                  </MenuItem>
                </Menu>
              </>
            )}

            {/* Alarm Center Bell Button (only shown when Active Alarms count > 0 in Multi Mode) */}
            {isMultiModeEnabled() && activeAlarmsCount > 0 && (
              <Tooltip
                title={
                  unackedAlarmsCount > 0
                    ? `Alarm Center (${unackedAlarmsCount} unacknowledged alarm${unackedAlarmsCount > 1 ? 's' : ''})`
                    : `Alarm Center (${activeAlarmsCount} acknowledged alarm${activeAlarmsCount > 1 ? 's' : ''} active)`
                }
              >
                <IconButton
                  className={`header-icon-btn header-alarm-btn ${unackedAlarmsCount > 0 ? 'has-unacked-alarms' : 'has-acked-alarms'}`}
                  onClick={() => {
                    setAlarmCenterInitialTab('active');
                    setShowAlarmCenterModal(true);
                  }}
                  style={{
                    color: unackedAlarmsCount > 0 ? '#dc2626' : '#b91c1c',
                    padding: '6px',
                    position: 'relative'
                  }}
                  aria-label="Alarm Center"
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                  </svg>
                  {unackedAlarmsCount > 0 && (
                    <span className="header-alarm-badge">{unackedAlarmsCount}</span>
                  )}
                </IconButton>
              </Tooltip>
            )}

            {checkIsWeb() && !appMode && (
              <Tooltip title={intl.get('ABOUT_S4A', { brand: brand.appName }) || `About ${brand.appName} & Download App`}>
                <button
                  type="button"
                  className="try-desktop-link"
                  onClick={() => setShowDownloadModal(true)}
                >
                  Try App
                </button>
              </Tooltip>
            )}

            {/* Info Icon Button (Opens Dropdown Menu for Language, Diagnostic Logs & About) */}
            <Tooltip title={intl.get('ABOUT_S4A', { brand: brand.appName }) || 'System Information'}>
              <IconButton
                className="header-icon-btn header-info-btn"
                onClick={(e) => setInfoMenuAnchorEl(e.currentTarget)}
                style={{ color: brand.headerText || '#334155', padding: '6px' }}
                aria-label={intl.get('ABOUT_S4A', { brand: brand.appName }) || 'System Information'}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="16" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12.01" y2="8" strokeWidth="3" />
                </svg>
              </IconButton>
            </Tooltip>

            {/* Dropdown Menu Containing: Language, Diagnostic Logs, About */}
            <Menu
              anchorEl={infoMenuAnchorEl}
              open={Boolean(infoMenuAnchorEl)}
              onClose={() => setInfoMenuAnchorEl(null)}
              anchorOrigin={{
                vertical: 'bottom',
                horizontal: 'right',
              }}
              transformOrigin={{
                vertical: 'top',
                horizontal: 'right',
              }}
              PaperProps={{
                elevation: 3,
                style: {
                  borderRadius: '10px',
                  minWidth: '220px',
                  padding: '4px 0',
                  border: '1px solid #e2e8f0',
                  boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)'
                }
              }}
            >
              {/* 1. Language Toggle Row */}
              <div style={{ padding: '8px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                <span style={{ fontSize: '12.5px', fontWeight: 600, color: '#64748b', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span>🌐</span>
                  <span>{intl.get('LANGUAGE') || 'Language'}</span>
                </span>
                <div className="header-lang-pill">
                  <button
                    type="button"
                    className={`header-lang-btn ${currentLang === 'en' ? 'active' : ''}`}
                    onClick={(e) => { e.stopPropagation(); handleLanguageChange('en'); }}
                  >
                    EN
                  </button>
                  <button
                    type="button"
                    className={`header-lang-btn ${currentLang === 'cn' ? 'active' : ''}`}
                    onClick={(e) => { e.stopPropagation(); handleLanguageChange('cn'); }}
                  >
                    中文
                  </button>
                  <button
                    type="button"
                    className={`header-lang-btn ${currentLang === 'de' ? 'active' : ''}`}
                    onClick={(e) => { e.stopPropagation(); handleLanguageChange('de'); }}
                  >
                    DE
                  </button>
                </div>
              </div>

              <hr style={{ margin: '4px 0', border: 'none', borderTop: '1px solid #e2e8f0' }} />

              {/* 2. Enable Web Server (Port 9080) for Desktop App (macOS & Windows) */}
              {checkIsLanBridge() ? (
                <div style={{ padding: '8px 16px 12px', borderBottom: '1px solid #e2e8f0', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#059669', fontWeight: 600 }}>
                  <span>🖧</span>
                  <span>{intl.get('LAN_CLIENT_CONNECTED') || 'Connected via LAN Web Server (:9080)'}</span>
                </div>
              ) : checkIsDesktopHost() ? (
                <div
                  style={{ padding: '8px 16px 12px', borderBottom: '1px solid #e2e8f0', marginBottom: '4px', display: 'flex', flexDirection: 'column', gap: '6px' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', cursor: 'pointer' }}
                    onClick={handleToggleWebServer}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '15px' }}>🖧</span>
                      <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <span style={{ fontSize: '13px', fontWeight: 600, color: '#1e293b' }}>
                          {intl.get('ENABLE_WEB_SERVER') || 'Enable Web Server'}
                        </span>
                        <span style={{ fontSize: '11px', color: '#64748b' }}>
                          {intl.get('WEB_SERVER_PORT_HINT') || 'LAN Access · Port 9080'}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={webServerStatus.enabled}
                      disabled={webServerLoading}
                      onClick={handleToggleWebServer}
                      style={{
                        width: '38px',
                        height: '22px',
                        borderRadius: '999px',
                        border: 'none',
                        padding: '2px',
                        cursor: webServerLoading ? 'wait' : 'pointer',
                        backgroundColor: webServerStatus.enabled ? '#00ac86' : '#cbd5e1',
                        transition: 'background-color 0.2s ease',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: webServerStatus.enabled ? 'flex-end' : 'flex-start',
                        flexShrink: 0,
                      }}
                      title={intl.get('ENABLE_WEB_SERVER') || 'Enable Web Server'}
                    >
                      <span
                        style={{
                          width: '18px',
                          height: '18px',
                          borderRadius: '50%',
                          backgroundColor: '#ffffff',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                          transition: 'transform 0.2s ease',
                        }}
                      />
                    </button>
                  </div>

                  {webServerStatus.enabled && (
                    <div
                      style={{
                        marginTop: '2px',
                        padding: '6px 8px',
                        borderRadius: '6px',
                        backgroundColor: '#f0fdf4',
                        border: '1px solid #bbf7d0',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                      }}
                    >
                      <a
                        href={webServerStatus.primary_url}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          fontSize: '11.5px',
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace',
                          color: '#047857',
                          fontWeight: 700,
                          textDecoration: 'none',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={webServerStatus.primary_url}
                      >
                        ● {webServerStatus.primary_url}
                      </a>
                      <button
                        type="button"
                        onClick={handleCopyWebServerUrl}
                        style={{
                          border: '1px solid #86efac',
                          backgroundColor: '#ffffff',
                          color: '#065f46',
                          borderRadius: '4px',
                          padding: '2px 6px',
                          fontSize: '10.5px',
                          fontWeight: 700,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {webServerCopied
                          ? (intl.get('WEB_SERVER_COPIED') || '✓ Copied')
                          : (intl.get('WEB_SERVER_COPY_URL') || 'Copy')}
                      </button>
                    </div>
                  )}

                  {/* 2b. Headless Background Tray / Menu Bar Service (Windows & macOS) */}
                  <div
                    style={{
                      marginTop: '6px',
                      paddingTop: '8px',
                      borderTop: '1px dashed #e2e8f0',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <div
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', cursor: 'pointer' }}
                      onClick={handleToggleBackgroundService}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '15px' }}>🧩</span>
                        <div style={{ display: 'flex', flexDirection: 'column' }}>
                          <span style={{ fontSize: '13px', fontWeight: 600, color: '#1e293b' }}>
                            {intl.get('BACKGROUND_TRAY_SERVICE') || 'Background Tray Service'}
                          </span>
                          <span style={{ fontSize: '11px', color: '#64748b' }}>
                            {intl.get('BACKGROUND_TRAY_HINT') || 'Headless on close · Tray / Menu Bar'}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={serviceStatus.background_mode}
                        disabled={serviceLoading}
                        onClick={handleToggleBackgroundService}
                        style={{
                          width: '38px',
                          height: '22px',
                          borderRadius: '999px',
                          border: 'none',
                          padding: '2px',
                          cursor: serviceLoading ? 'wait' : 'pointer',
                          backgroundColor: serviceStatus.background_mode ? '#00ac86' : '#cbd5e1',
                          transition: 'background-color 0.2s ease',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: serviceStatus.background_mode ? 'flex-end' : 'flex-start',
                          flexShrink: 0,
                        }}
                        title={intl.get('BACKGROUND_TRAY_SERVICE') || 'Background Tray Service'}
                      >
                        <span
                          style={{
                            width: '18px',
                            height: '18px',
                            borderRadius: '50%',
                            backgroundColor: '#ffffff',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                            transition: 'transform 0.2s ease',
                          }}
                        />
                      </button>
                    </div>

                    {serviceStatus.background_mode && checkIsDesktopHost() && (
                      <button
                        type="button"
                        onClick={handleEnterHeadlessMode}
                        style={{
                          marginTop: '2px',
                          padding: '5px 10px',
                          borderRadius: '6px',
                          border: '1px solid #cbd5e1',
                          backgroundColor: '#f8fafc',
                          color: '#0f172a',
                          fontSize: '12px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          textAlign: 'center',
                        }}
                      >
                        {intl.get('SWITCH_TO_TRAY_UI') || 'Close UI to Tray (Free Memory)'}
                      </button>
                    )}
                  </div>
                </div>
              ) : null}

              {/* 3. Alarm History (Multi Mode only) */}
              {isMultiModeEnabled() && appMode === 'processscape' && (
                <MenuItem
                  onClick={() => {
                    setInfoMenuAnchorEl(null);
                    setAlarmCenterInitialTab('history');
                    setShowAlarmCenterModal(true);
                  }}
                  style={{ fontSize: '13px', fontWeight: 500, color: '#1e293b', gap: '10px', padding: '9px 16px' }}
                >
                  <span style={{ fontSize: '15px' }}>🔔</span>
                  <span>{intl.get('ALARM_HISTORY') || 'Alarm History'}</span>
                </MenuItem>
              )}

              {/* 4. System Diagnostic Logs */}
              <MenuItem
                onClick={() => {
                  setInfoMenuAnchorEl(null);
                  setShowDebugLogs(true);
                }}
                style={{ fontSize: '13px', fontWeight: 500, color: '#1e293b', gap: '10px', padding: '9px 16px' }}
              >
                <span style={{ fontSize: '15px' }}>📋</span>
                <span>{intl.get('SYSTEM_DIAGNOSTIC_LOGS') || 'System Diagnostic Logs'}</span>
              </MenuItem>

              {/* 5. About Brand (Version & Multi-Platform) */}
              <MenuItem
                onClick={() => {
                  setInfoMenuAnchorEl(null);
                  setShowDownloadModal(true);
                }}
                style={{ fontSize: '13px', fontWeight: 500, color: '#1e293b', gap: '10px', padding: '9px 16px' }}
              >
                <span style={{ fontSize: '15px' }}>ℹ️</span>
                <span>{intl.get('ABOUT_S4A', { brand: brand.appName }) || `About ${brand.appName}`} (v{APP_VERSION})</span>
              </MenuItem>
            </Menu>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="app-main-content">
        {isMultiModeEnabled() && appMode === 'processscape' ? (
          <div className="view-content-wrapper" style={{ height: '100%', overflow: 'hidden' }}>
            {recState.recording && activeTab === 'livegraphic' && <LiveGraphicView />}
            {recState.recording && activeTab === 'livetable' && <LiveTableView />}
            <div style={{ height: '100%', display: (recState.recording && (activeTab === 'livegraphic' || activeTab === 'livetable')) ? 'none' : 'block' }}>
              <ProcessScapeView
                initialMode="runtime"
                activeLocationId={selectedLocationId}
                onLocationChange={(locId) => handleLocationSelectChange({ target: { value: locId } })}
                onBackToLanding={() => {
                  TestAPI.setMode('analyze');
                  setAppMode(null);
                  clearOnlineCache();
                  clearReadoutCache();
                  TauriSutoAPI.disconnect().catch(console.warn);
                }}
                onRegisterActions={(actions) => { psActionsRef.current = actions; }}
                onOpenSensorManager={() => {
                  setShowSensorManagerModal(true);
                }}
                onDeviceConnected={(conn) => {
                  if (conn) setDeviceInfo(conn);
                }}
                onStateChange={({ screenSize, projectTitle, scapeMode, activeScapeId: newActiveScapeId }) => {
                  if (screenSize) setPsScreenSize(screenSize);
                  if (projectTitle != null) setPsTitle(projectTitle);
                  if (scapeMode) setPsMode(scapeMode);
                  if (newActiveScapeId !== undefined && newActiveScapeId !== currentActiveScapeIdRef.current) {
                    currentActiveScapeIdRef.current = newActiveScapeId || '';
                    if (newActiveScapeId) {
                      const locs = getLocations();
                      const hasValidSelectedLoc = locs.some(l => l.id === selectedLocationId);
                      if (!hasValidSelectedLoc) {
                        const matchedLoc = locs.find(l => l.scapeId === newActiveScapeId);
                        if (matchedLoc) {
                          setSelectedLocationId(matchedLoc.id);
                          psActionsRef.current?.setActiveLocationId?.(matchedLoc.id);
                        }
                      }
                    }
                  }
                }}
              />
            </div>
          </div>
        ) : !appMode ? (
          /* Welcome Landing Page with 3 modes (or 2 modes in basic build mode) */
          <div className="landing-container">
            <div className="landing-wrapper">
              <div className={`landing-modes-grid ${!isMultiModeEnabled() ? 'basic-mode' : ''}`}>
                {/* Mode Card 1: File Analyze Mode */}
                <div className="landing-mode-card">
                  <span className="mode-card-badge badge-analyze">{intl.get('FILE_ANALYSIS_BADGE') || 'File Analysis'}</span>
                  <div className="mode-icon-box mode-icon-analyze">
                    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                  </div>
                  <h2 className="mode-card-title">{intl.get('FILE_ANALYZE_MODE') || 'File Analyze Mode'}</h2>
                  <p className="mode-card-desc">
                    {intl.get('FILE_ANALYZE_DESC') || 'Open and inspect recorded CSD and CSV log files. Perform deep graphic trends, table lookups, and compressor/consumption reporting.'}
                  </p>

                  <button className="landing-cta-btn" onClick={handleOpenFile}>
                    <FolderOpenIcon style={{ fontSize: 20 }} />
                    {intl.get('OPEN_FILE') || 'Open File'}
                  </button>

                  {recentFiles.length > 0 && (
                    <div className="recent-files-section">
                      <h3 className="recent-files-title">{intl.get('RECENT_FILES') || 'Recent Files'}</h3>
                      <div className="recent-files-list">
                        {recentFiles.map((file, idx) => (
                          <div
                            key={idx}
                            className="recent-file-item"
                            onClick={() => handleLoadRecentFile(file)}
                            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', position: 'relative' }}
                          >
                            <div className="recent-file-info" style={{ flex: 1 }}>
                              <span className="recent-file-name">{file.name}</span>
                              <span className="recent-file-meta">
                                {file.path || (file.size ? `${(file.size / 1024 / 1024).toFixed(2)} MB` : '')}
                              </span>
                            </div>
                            <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }} onClick={e => e.stopPropagation()}>
                              <IconButton
                                size="small"
                                onClick={(e) => handleRemoveRecentFile(file, e)}
                                style={{ color: '#94a3b8' }}
                                className="recent-file-delete-btn"
                              >
                                <DeleteIcon fontSize="small" />
                              </IconButton>
                              <svg className="recent-file-arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                              </svg>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Mode Card 2: Device connection */}
                <div className="landing-mode-card">
                  <span className="mode-card-badge badge-monitor">{intl.get('REALTIME_HARDWARE_BADGE', { vendor: brand.shortVendor }) || `Real-time ${brand.shortVendor} Hardware`}</span>
                  <div className="mode-icon-box mode-icon-monitor">
                    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                  </div>
                  <h2 className="mode-card-title">{intl.get('DEVICE_CONNECTION') || 'Device connection'}</h2>
                  <p className="mode-card-desc">
                    {intl.get('DEVICE_CONNECTION_DESC') || 'Connect to devices via direct USB driver or other communication for real-time monitoring and graphing.'}
                  </p>

                  <button
                    className="landing-cta-btn landing-cta-monitor"
                    onClick={() => { TauriSutoAPI.logClientEvent('INFO', 'DEVICE', 'Device connect dialog opened'); setShowConnectModal(true); }}
                  >
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                    {intl.get('DETECT_CONNECT_DEVICE') || 'Detect & Connect Device'}
                  </button>

                  {detectError && (
                    <div style={{ marginTop: '14px', padding: '10px 14px', background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '8px', color: '#991b1b', fontSize: '13px' }}>
                      ⚠ {detectError}
                    </div>
                  )}

                  <div style={{ marginTop: 'auto', paddingTop: '16px', borderTop: '1px solid #f1f5f9', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ fontSize: '12px', fontWeight: 600, color: '#475569' }}>{intl.get('SUPPORTED_TRANSPORTS') || 'Supported Transports:'}</div>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '11px', background: '#f1f5f9', padding: '2px 8px', borderRadius: '4px', color: '#334155', fontWeight: 600 }}>{intl.get('DIRECT_USB') || 'Direct USB'}</span>
                      <span style={{ fontSize: '11px', background: '#f1f5f9', padding: '2px 8px', borderRadius: '4px', color: '#0369a1', fontWeight: 600 }}>{intl.get('ETHERNET_TCP') || 'Ethernet TCP'}</span>
                      <span style={{ fontSize: '11px', background: '#f1f5f9', padding: '2px 8px', borderRadius: '4px', color: '#15803d', fontWeight: 600 }}>{intl.get('BLUETOOTH_BLE') || 'Bluetooth (BLE)'}</span>
                    </div>
                  </div>
                </div>

                {/* Mode Card 3: ProcessScape (Multi-Device Plant SCADA) */}
                {isMultiModeEnabled() && (
                  <div className="landing-mode-card">
                    <span className="mode-card-badge badge-processscape">{intl.get('MULTI_DEVICE_BADGE') || 'Multi Device · Plant SCADA'}</span>
                    <div className="mode-icon-box mode-icon-processscape">
                      <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                      </svg>
                    </div>
                    <h2 className="mode-card-title">{intl.get('PROCESS_SCAPE') || 'ProcessScape'}</h2>
                    <p className="mode-card-desc">
                      {intl.get('PROCESS_SCAPE_DESC') || 'Multi-device plant pipeline visualizer, equipment topology, compressors, buffer tanks, chillers, and distributed live telemetry cards.'}
                    </p>

                    <button
                      className="landing-cta-btn landing-cta-processscape"
                      onClick={() => {
                        TauriSutoAPI.logClientEvent('INFO', 'APP', 'ProcessScape mode activated');
                        autoReconnectSavedDevices((conn) => {
                          if (conn) setDeviceInfo(conn);
                        }).catch(() => { });
                        TestAPI.setMode('processscape');
                        setActiveTab('processscape');
                        setAppMode('processscape');
                      }}
                    >
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                      </svg>
                      {intl.get('OPEN_PROCESS_SCAPE') || 'Open ProcessScape'}
                    </button>

                    <div style={{ marginTop: 'auto', paddingTop: '16px', borderTop: '1px solid #f1f5f9', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <div style={{ fontSize: '12px', fontWeight: 600, color: '#475569' }}>{intl.get('SCADA_ARCHITECTURE') || 'SCADA Architecture:'}</div>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '11px', background: '#f0fdf4', padding: '2px 8px', borderRadius: '4px', color: '#15803d', fontWeight: 600 }}>{intl.get('PIPING_FLOW') || 'Piping Flow'}</span>
                        <span style={{ fontSize: '11px', background: '#f0fdf4', padding: '2px 8px', borderRadius: '4px', color: '#b45309', fontWeight: 600 }}>{intl.get('LIVE_TELEMETRY') || 'Live Telemetry'}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : appMode === 'monitor' ? (
          /* Monitor Mode: Online View or dedicated Readout View */
          <div className="view-content-wrapper">
            <div style={{ display: activeTab === 'online' ? 'contents' : 'none' }}>
              <OnlineView
                onDisconnect={handleDisconnectMonitor}
                deviceInfo={deviceInfo}
                isPaused={activeTab !== 'online'}
              />
            </div>
            {activeTab === 'readout' && (
              <ReadoutView
                deviceInfo={deviceInfo}
                onAnalyzeCsv={handleAnalyzeLoggerCsv}
                onBackToOnline={() => setActiveTab('online')}
              />
            )}
            {recState.hasSession && activeTab === 'livegraphic' && <LiveGraphicView />}
            {recState.hasSession && activeTab === 'livetable' && <LiveTableView />}
          </div>
        ) : !fileLoaded ? (
          /* File Analyze Mode with no file loaded yet */
          <div className="landing-container">
            <div className="landing-wrapper">
              <div className="landing-card" style={{ maxWidth: 520, margin: '0 auto' }}>
                <h2 className="landing-title">{intl.get('FILE_ANALYZE_MODE') || 'File Analyze Mode'}</h2>
                <p className="landing-subtitle">
                  {intl.get('FILE_ANALYZE_EMPTY_SUBTITLE') || 'Select a CSD, CSV or STDB file to begin analysis, or pick from recent files below.'}
                </p>
                <button className="landing-cta-btn" onClick={handleOpenFile}>
                  <FolderOpenIcon style={{ fontSize: 20 }} />
                  {intl.get('OPEN_FILE') || 'Open File'}
                </button>
                {recentFiles.length > 0 && (
                  <div className="recent-files-section">
                    <h3 className="recent-files-title">{intl.get('RECENT_FILES') || 'Recent Files'}</h3>
                    <div className="recent-files-list">
                      {recentFiles.map((file, idx) => (
                        <div
                          key={idx}
                          className="recent-file-item"
                          onClick={() => handleLoadRecentFile(file)}
                          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                        >
                          <div className="recent-file-info" style={{ flex: 1 }}>
                            <span className="recent-file-name">{file.name}</span>
                            <span className="recent-file-meta">
                              {file.path || (file.size ? `${(file.size / 1024 / 1024).toFixed(2)} MB` : '')}
                            </span>
                          </div>
                          <IconButton
                            size="small"
                            onClick={(e) => handleRemoveRecentFile(file, e)}
                            style={{ color: '#94a3b8' }}
                          >
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* File Analyze Mode with loaded file */
          <div className="view-content-wrapper" key={stdbAppendVersion}>
            {activeTab === 'fileinfo' ? (
              <FileInfoView
                onOpenDataStudio={() => {
                  if (TestAPI.isStdbMode && TestAPI.isStdbMode()) return;
                  TauriSutoAPI.logClientEvent('INFO', 'FILE', 'Data modifier opened');
                  setModifierOpen(true);
                }}
              />
            ) : activeTab === 'graphic' ? (
              <GraphicView />
            ) : activeTab === 'table' ? (
              <TableView />
            ) : activeTab === 'analyze' ? (
              <CompressorAnalyze />
            ) : (
              <ConsumptionReport />
            )}
          </div>
        )}
      </main>

      {/* Global Recent Files Dialog */}
      <Dialog
        maxWidth='xs'
        fullWidth
        onClose={() => setRecentDialogOpen(false)}
        open={recentDialogOpen}
        PaperProps={{
          style: {
            borderRadius: '16px',
            margin: '16px',
            maxWidth: '420px',
            width: 'calc(100% - 32px)',
            boxSizing: 'border-box'
          }
        }}
      >
        <DialogTitle className="dialog-title" onClose={() => setRecentDialogOpen(false)}>
          {intl.get('RECENT_FILES') || 'Recent Files'}
        </DialogTitle>
        <DialogContent style={{ padding: '8px 16px' }}>
          <List style={{ width: '100%', maxHeight: '50vh', overflow: 'auto', boxSizing: 'border-box' }}>
            {recentFiles.map((file, idx) => (
              <ListItem
                disablePadding
                key={idx}
                secondaryAction={
                  <IconButton
                    edge="end"
                    aria-label="delete"
                    onClick={(e) => handleRemoveRecentFile(file, e)}
                    style={{ color: '#94a3b8' }}
                  >
                    <DeleteIcon />
                  </IconButton>
                }
              >
                <ListItemButton onClick={() => {
                  setRecentDialogOpen(false);
                  handleLoadRecentFile(file);
                }}>
                  <ListItemText
                    primary={file.name}
                    secondary={file.path || (file.size ? `${(file.size / 1024 / 1024).toFixed(2)} MB` : '')}
                    primaryTypographyProps={{ style: { fontWeight: 'bold', fontSize: '13px', wordBreak: 'break-all' } }}
                    secondaryTypographyProps={{ style: { fontSize: '11px', wordBreak: 'break-all' } }}
                  />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
        </DialogContent>
        <DialogActions className="dialog-footer" style={{ flexWrap: 'wrap', gap: '8px', padding: '12px 16px' }}>
          <Button onClick={() => {
            setRecentDialogOpen(false);
            handleOpenFile();
          }} color="primary" variant="contained">
            {intl.get('APP_OPEN_NEW_FILE') || 'Open New File...'}
          </Button>
          <Button onClick={() => setRecentDialogOpen(false)}>
            {intl.get('CANCEL') || 'Cancel'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Global Notification Dialog */}
      <Dialog
        maxWidth='sm'
        onClose={() => setNotiOpen(false)}
        open={notiOpen}
        disableRestoreFocus
        PaperProps={{
          style: {
            borderRadius: '16px',
            padding: '12px',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)'
          }
        }}
      >
        <DialogTitle className="dialog-title" style={{ display: 'flex', alignItems: 'center', gap: '8px', color: notiOpen ? getNotiColors(notiType).titleColor : '#0f172a', fontWeight: '800' }}>
          {notiOpen && renderNotiIcon(notiType)}
          {notiTitle}
        </DialogTitle>
        <DialogContent style={{ paddingTop: '8px' }}>
          <div style={{
            padding: '16px 20px',
            backgroundColor: notiOpen ? getNotiColors(notiType).bgColor : '#f8fafc',
            borderLeft: `4px solid ${notiOpen ? getNotiColors(notiType).titleColor : '#cbd5e1'}`,
            borderRadius: '6px',
            fontSize: '14px',
            fontWeight: '600',
            color: notiOpen ? getNotiColors(notiType).textColor : '#0f172a',
            wordBreak: 'break-word',
            whiteSpace: 'pre-line',
            lineHeight: '1.6'
          }}>
            {notiMsg}
          </div>
        </DialogContent>
        <DialogActions style={{ padding: '8px 24px 16px 24px' }}>
          <Button onClick={() => setNotiOpen(false)} color={notiOpen ? getNotiColors(notiType).btnColor : 'primary'} variant="contained" style={{ borderRadius: '8px', fontWeight: '700' }}>
            {intl.get('APP_DISMISS') || 'Dismiss'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Global Confirmation Dialog */}
      <Dialog
        maxWidth='sm'
        onClose={() => {
          confirmDialogState.onResolve?.(false);
          setConfirmDialogState((prev) => ({ ...prev, open: false }));
        }}
        open={confirmDialogState.open}
        disableRestoreFocus
        PaperProps={{
          style: {
            borderRadius: '16px',
            padding: '12px',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)'
          }
        }}
      >
        <DialogTitle className="dialog-title" style={{ display: 'flex', alignItems: 'center', gap: '8px', color: confirmDialogState.open ? getNotiColors(confirmDialogState.type).titleColor : '#0f172a', fontWeight: '800' }}>
          {confirmDialogState.open && renderNotiIcon(confirmDialogState.type)}
          {confirmDialogState.title}
        </DialogTitle>
        <DialogContent style={{ paddingTop: '8px' }}>
          <div style={{
            padding: '16px 20px',
            backgroundColor: confirmDialogState.open ? getNotiColors(confirmDialogState.type).bgColor : '#f8fafc',
            borderLeft: `4px solid ${confirmDialogState.open ? getNotiColors(confirmDialogState.type).titleColor : '#cbd5e1'}`,
            borderRadius: '6px',
            fontSize: '14px',
            fontWeight: '600',
            color: confirmDialogState.open ? getNotiColors(confirmDialogState.type).textColor : '#0f172a',
            wordBreak: 'break-word',
            whiteSpace: 'pre-line',
            lineHeight: '1.6'
          }}>
            {confirmDialogState.message}
          </div>
        </DialogContent>
        <DialogActions style={{ padding: '8px 24px 16px 24px', gap: '12px' }}>
          <Button
            onClick={() => {
              confirmDialogState.onResolve?.(false);
              setConfirmDialogState((prev) => ({ ...prev, open: false }));
            }}
            variant="outlined"
            style={{ borderRadius: '8px', fontWeight: '700', color: '#64748b', borderColor: '#cbd5e1' }}
          >
            {confirmDialogState.cancelText}
          </Button>
          <Button
            onClick={() => {
              confirmDialogState.onResolve?.(true);
              setConfirmDialogState((prev) => ({ ...prev, open: false }));
            }}
            color={confirmDialogState.open ? getNotiColors(confirmDialogState.type).btnColor : 'primary'}
            variant="contained"
            style={{ borderRadius: '8px', fontWeight: '700' }}
          >
            {confirmDialogState.confirmText}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ═══ Large CSV Size Warning Dialog ═══ */}
      <Dialog
        maxWidth="sm"
        fullWidth
        open={largeCsvDialogOpen}
        onClose={() => {
          setLargeCsvDialogOpen(false);
          TestAPI.resolveLargeCsvChoice && TestAPI.resolveLargeCsvChoice('cancel');
        }}
        PaperProps={{ style: { borderRadius: '16px', overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.35)', margin: '16px', width: 'calc(100% - 32px)' } }}
      >
        {/* Header */}
        <DialogTitle style={{
          background: 'linear-gradient(135deg, #78350f 0%, #92400e 100%)',
          color: '#fef3c7',
          padding: '20px 24px',
          display: 'flex', alignItems: 'center', gap: '12px',
          fontWeight: '800', fontSize: '16px',
        }}>
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#fcd34d" strokeWidth="2.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          {intl.get('APP_LARGE_CSV_TITLE') || 'Large CSV File Detected'}
        </DialogTitle>

        <DialogContent style={{ padding: '0', background: '#fff' }}>
          {largeCsvInfo && (
            <div>
              {/* File size badge */}
              <div style={{
                display: 'flex', alignItems: 'center', gap: '16px',
                padding: '20px 24px 16px',
                borderBottom: '1px solid #fde68a',
                background: '#fffbeb',
              }}>
                <div style={{
                  width: '52px', height: '52px', borderRadius: '12px',
                  background: 'linear-gradient(135deg, #f59e0b, #d97706)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: '26px', flexShrink: 0,
                }}>📄</div>
                <div>
                  <div style={{ fontWeight: '800', fontSize: '14px', color: '#0f172a', wordBreak: 'break-all' }}>
                    {largeCsvInfo.filename}
                  </div>
                  <div style={{ marginTop: '4px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{
                      background: '#fef3c7', border: '1px solid #fcd34d',
                      borderRadius: '999px', padding: '2px 10px',
                      fontSize: '12px', fontWeight: '800', color: '#92400e',
                    }}>
                      {parseFloat(largeCsvInfo.sizeMB) >= 1024
                        ? `${largeCsvInfo.sizeGB} GB`
                        : `${largeCsvInfo.sizeMB} MB`}
                    </span>
                    <span style={{ fontSize: '12px', color: '#92400e', fontWeight: '600' }}>≥ 800 MB</span>
                  </div>
                </div>
              </div>

              {/* Message */}
              <div style={{ padding: '20px 24px', fontSize: '13.5px', color: '#334155', lineHeight: '1.7' }}>
                <p style={{ margin: '0 0 14px', fontWeight: '500' }}>
                  {intl.get('APP_LARGE_CSV_DESC') || 'The csv file size is too huge, convert to CSD file will have more effective analyze data.'}
                </p>
                <div style={{
                  background: '#ecfdf5', border: '1px solid #a7f3d0',
                  borderRadius: '10px', padding: '14px 16px',
                  fontSize: '12.5px', color: '#065f46',
                }}>
                  <div style={{ fontWeight: '800', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>✨</span> {intl.get('APP_LARGE_CSV_OFFERS') || 'Converting to CSD format offers:'}
                  </div>
                  <ul style={{ margin: '0', paddingLeft: '18px', lineHeight: '1.9' }}>
                    <li>{intl.get('APP_LARGE_CSV_BENEFIT_1') || 'Fast binary access — no re-parsing on every load'}</li>
                    <li>{intl.get('APP_LARGE_CSV_BENEFIT_2') || 'Native slider, zoom, and channel rendering'}</li>
                    <li>{intl.get('APP_LARGE_CSV_BENEFIT_3') || 'Much smaller memory footprint'}</li>
                    <li>{intl.get('APP_LARGE_CSV_BENEFIT_4') || 'Support for min/max range per channel'}</li>
                  </ul>
                </div>
              </div>
            </div>
          )}
        </DialogContent>

        <DialogActions style={{
          padding: '16px 20px', background: '#fafafa',
          borderTop: '1px solid #e2e8f0',
          display: 'flex', gap: '8px', justifyContent: 'flex-end',
          flexWrap: 'wrap'
        }}>
          {/* Cancel */}
          <Button
            onClick={() => {
              setLargeCsvDialogOpen(false);
              TestAPI.resolveLargeCsvChoice && TestAPI.resolveLargeCsvChoice('cancel');
            }}
            variant="outlined"
            style={{ borderRadius: '8px', fontWeight: '700', color: '#64748b', borderColor: '#cbd5e1', textTransform: 'none' }}
          >
            {intl.get('CANCEL') || 'Cancel'}
          </Button>

          {/* Open as CSV anyway */}
          <Button
            onClick={() => {
              setLargeCsvDialogOpen(false);
              TestAPI.resolveLargeCsvChoice && TestAPI.resolveLargeCsvChoice('open');
            }}
            variant="outlined"
            style={{ borderRadius: '8px', fontWeight: '700', color: '#92400e', borderColor: '#f59e0b', textTransform: 'none' }}
          >
            {intl.get('APP_OPEN_CSV_ANYWAY') || 'Open as CSV Anyway'}
          </Button>

          {/* Convert to CSD — primary action */}
          <Button
            onClick={() => {
              setLargeCsvDialogOpen(false);
              TestAPI.resolveLargeCsvChoice && TestAPI.resolveLargeCsvChoice('convert');
            }}
            variant="contained"
            style={{
              borderRadius: '8px', fontWeight: '800', textTransform: 'none',
              background: 'linear-gradient(135deg, #00ac86, #007d61)',
              color: '#fff', padding: '8px 20px',
            }}
          >
            {intl.get('APP_CONVERT_TO_CSD_BTN') || '✨ Convert to CSD'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ═══ CSD Export — Gap Analysis & Choice Dialog ═══ */}

      <Dialog
        maxWidth="md"
        fullWidth
        onClose={() => setCsdGapDialogOpen(false)}
        open={csdGapDialogOpen}
        PaperProps={{ style: { borderRadius: '16px', overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' } }}
      >
        <DialogTitle style={{
          background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
          color: '#f8fafc', padding: '20px 24px',
          display: 'flex', alignItems: 'center', gap: '12px',
          fontWeight: '800', fontSize: '17px',
        }}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#f59e0b" strokeWidth="2.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          {intl.get('APP_CSD_GAP_TITLE') || 'Export Data Analysis'}
        </DialogTitle>

        <DialogContent style={{ padding: '0', background: '#f8fafc' }}>
          {csdGapSummary && (() => {
            const fmt = (ms) => {
              const d = new Date(ms), p = n => String(n).padStart(2, '0');
              return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
            };
            const fmtDur = (ms) => {
              const s = Math.round(ms / 1000);
              if (s < 60) return `${s}s`;
              if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
              return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
            };
            const naPercent = csdGapSummary.naPercent ?? 0;
            const gapCount = csdGapSummary.gapCount ?? 0;
            const segCount = (csdGapSummary.segments ?? []).length;

            return (
              <div>
                {/* ── Stats strip ── */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1px', background: '#e2e8f0', borderBottom: '1px solid #e2e8f0' }}>
                  {[
                    { label: intl.get('APP_GAP_STAT_GAPS') || 'Gaps Found', value: gapCount, color: gapCount > 0 ? '#f59e0b' : '#10b981' },
                    { label: intl.get('APP_GAP_STAT_REAL') || 'Real Samples', value: (csdGapSummary.totalRealSamples ?? 0).toLocaleString(), color: '#00ac86' },
                    { label: intl.get('APP_GAP_STAT_NA_SLOTS') || 'N/A Slots', value: (csdGapSummary.totalMissingSamples ?? 0).toLocaleString(), color: gapCount > 0 ? '#ef4444' : '#10b981' },
                    { label: intl.get('APP_GAP_STAT_NA_RATIO') || 'N/A Ratio', value: `${naPercent.toFixed(1)}%`, color: naPercent > 20 ? '#ef4444' : naPercent > 5 ? '#f59e0b' : '#10b981' },
                  ].map((s, i) => (
                    <div key={i} style={{ background: '#fff', padding: '14px 16px', textAlign: 'center' }}>
                      <div style={{ fontSize: '20px', fontWeight: '800', color: s.color }}>{s.value}</div>
                      <div style={{ fontSize: '10px', color: '#64748b', fontWeight: '700', marginTop: '3px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{s.label}</div>
                    </div>
                  ))}
                </div>

                {/* ── Meta row ── */}
                <div style={{ padding: '9px 20px', background: '#fff', borderBottom: '1px solid #e2e8f0', display: 'flex', gap: '20px', flexWrap: 'wrap', fontSize: '11.5px', color: '#475569', fontWeight: '600' }}>
                  <span>⏱ {intl.get('INTERVAL') || 'Interval'}: <strong style={{ color: '#0f172a' }}>{csdGapSummary.detectedIntervalSec}s</strong></span>
                  <span>🕐 {intl.get('START_TIME') || 'Start'}: <strong style={{ color: '#0f172a' }}>{csdGapSummary.startTimeMs ? fmt(csdGapSummary.startTimeMs) : '—'}</strong></span>
                  <span>🔚 {intl.get('END_TIME') || 'End'}: <strong style={{ color: '#0f172a' }}>{csdGapSummary.stopTimeMs ? fmt(csdGapSummary.stopTimeMs) : '—'}</strong></span>
                  <span>📂 {intl.get('APP_GAP_CONTINUOUS_SEGMENTS') || 'Continuous segments'}: <strong style={{ color: '#0f172a' }}>{segCount}</strong></span>
                </div>

                {/* ── Two-choice cards ── */}
                {gapCount > 0 ? (
                  <div style={{ padding: '16px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    {/* Option A — Single file */}
                    <div style={{
                      border: '2px solid #f59e0b', borderRadius: '12px', background: '#fffbeb',
                      padding: '18px', display: 'flex', flexDirection: 'column', gap: '10px',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '24px' }}>📦</span>
                        <div>
                          <div style={{ fontWeight: '800', fontSize: '14px', color: '#92400e' }}>{intl.get('APP_GAP_SINGLE_CSD_TITLE') || 'Single CSD File'}</div>
                          <div style={{ fontSize: '11px', color: '#b45309' }}>{intl.get('APP_GAP_SINGLE_CSD_SUB') || 'Full timeline preserved'}</div>
                        </div>
                      </div>
                      <div style={{ fontSize: '12px', color: '#78350f', lineHeight: '1.6', background: '#fef3c7', borderRadius: '6px', padding: '10px 12px' }}>
                        {intl.get('APP_GAP_SINGLE_CSD_DESC', {
                          gapCount,
                          missingSlots: (csdGapSummary.totalMissingSamples ?? 0).toLocaleString(),
                          naPercent: naPercent.toFixed(1),
                          totalSlots: (csdGapSummary.totalCsdSamples ?? 0).toLocaleString()
                        }) || `The CSV has ${gapCount} timestamp gap${gapCount > 1 ? 's' : ''}. CSD requires a uniform grid, so ${(csdGapSummary.totalMissingSamples ?? 0).toLocaleString()} missing slots will be filled with −9999 (N/A). The resulting file will contain ${naPercent.toFixed(1)}% N/A data out of ${(csdGapSummary.totalCsdSamples ?? 0).toLocaleString()} total slots.`}
                      </div>
                      <Button
                        onClick={handleCsdExportConfirmed}
                        variant="contained"
                        fullWidth
                        style={{ background: 'linear-gradient(135deg,#f59e0b,#d97706)', color: '#fff', borderRadius: '8px', fontWeight: '800', fontSize: '13px', textTransform: 'none', padding: '10px' }}
                      >
                        {intl.get('APP_GAP_SAVE_1_CSD_BTN', { pct: naPercent.toFixed(1) }) || `Save as 1 CSD File (${naPercent.toFixed(1)}% N/A)`}
                      </Button>
                    </div>

                    {/* Option B — Split files */}
                    <div style={{
                      border: '2px solid #00ac86', borderRadius: '12px', background: '#ecfdf5',
                      padding: '18px', display: 'flex', flexDirection: 'column', gap: '10px',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '24px' }}>🗂</span>
                        <div>
                          <div style={{ fontWeight: '800', fontSize: '14px', color: '#065f46' }}>{intl.get('APP_GAP_SPLIT_CSD_TITLE', { count: segCount }) || `Split into ${segCount} CSD Files`}</div>
                          <div style={{ fontSize: '11px', color: '#047857' }}>{intl.get('APP_GAP_SPLIT_CSD_SUB') || 'Zero N/A — pure real data'}</div>
                        </div>
                      </div>
                      <div style={{ fontSize: '12px', color: '#064e3b', lineHeight: '1.6', background: '#d1fae5', borderRadius: '6px', padding: '10px 12px' }}>
                        {intl.get('APP_GAP_SPLIT_CSD_DESC', { count: segCount }) || `Each continuous period becomes its own independent CSD file — no N/A padding. Files are named name_part01.csd, name_part02.csd … You will receive ${segCount} file${segCount > 1 ? 's' : ''}, each containing 100% real data.`}
                      </div>
                      <Button
                        onClick={handleCsdExportSplit}
                        variant="contained"
                        fullWidth
                        style={{ background: 'linear-gradient(135deg,#00ac86,#007d61)', color: '#fff', borderRadius: '8px', fontWeight: '800', fontSize: '13px', textTransform: 'none', padding: '10px' }}
                      >
                        {intl.get('APP_GAP_SPLIT_CSD_BTN', { count: segCount }) || `Split into ${segCount} CSD File${segCount > 1 ? 's' : ''} (0% N/A)`}
                      </Button>
                    </div>
                  </div>
                ) : (
                  /* No gaps — single clean export */
                  <div style={{ padding: '16px' }}>
                    <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '8px', padding: '14px 16px', fontSize: '13px', color: '#065f46', marginBottom: '12px' }}>
                      {intl.get('APP_GAP_NO_GAPS_MSG') || '✅ No timestamp gaps detected. This CSV is fully continuous — the CSD output will be an exact 1-to-1 conversion with 0% N/A data.'}
                    </div>
                    <Button onClick={handleCsdExportConfirmed} variant="contained" fullWidth
                      style={{ background: 'linear-gradient(135deg,#00ac86,#007d61)', color: '#fff', borderRadius: '8px', fontWeight: '800', fontSize: '14px', textTransform: 'none', padding: '12px' }}>
                      {intl.get('APP_EXPORT_TO_CSD_BTN') || 'Export to CSD'}
                    </Button>
                  </div>
                )}

                {/* ── Gap detail table ── */}
                {gapCount > 0 && (
                  <div style={{ padding: '0 16px 16px' }}>
                    <div style={{ fontSize: '11px', fontWeight: '700', color: '#64748b', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                      {intl.get('APP_GAP_DETAILS_HEADER', { count: gapCount }) || `Gap details (${gapCount} gaps)`}
                    </div>
                    <div style={{ maxHeight: '170px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px', background: '#fff' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.5px' }}>
                        <thead>
                          <tr style={{ background: '#f1f5f9', position: 'sticky', top: 0 }}>
                            {['#', intl.get('APP_GAP_TH_START') || 'Gap Start', intl.get('APP_GAP_TH_RESUME') || 'Resume At', intl.get('DURATION') || 'Duration', intl.get('APP_GAP_TH_MISSING') || 'Missing Samples'].map((h, i) => (
                              <th key={i} style={{ padding: '7px 10px', textAlign: i === 0 ? 'center' : i === 4 ? 'right' : 'left', fontWeight: '700', color: '#334155', borderBottom: '1px solid #e2e8f0', whiteSpace: 'nowrap' }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {csdGapSummary.gaps.map((gap, i) => (
                            <tr key={i} style={{ borderBottom: '1px solid #f1f5f9', background: i % 2 ? '#fafafa' : '#fff' }}>
                              <td style={{ padding: '6px 10px', textAlign: 'center', color: '#94a3b8', fontWeight: '700' }}>{i + 1}</td>
                              <td style={{ padding: '6px 10px', fontFamily: 'monospace', color: '#0f172a' }}>{fmt(gap.from)}</td>
                              <td style={{ padding: '6px 10px', fontFamily: 'monospace', color: '#0f172a' }}>{fmt(gap.to)}</td>
                              <td style={{ padding: '6px 10px', color: '#f59e0b', fontWeight: '700' }}>{fmtDur(gap.deltaMs)}</td>
                              <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: '800', color: '#ef4444' }}>{gap.missingSamples.toLocaleString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </DialogContent>

        <DialogActions style={{ padding: '12px 20px', background: '#f1f5f9', borderTop: '1px solid #e2e8f0' }}>
          <Button onClick={() => setCsdGapDialogOpen(false)} variant="outlined"
            style={{ borderRadius: '8px', fontWeight: '700', color: '#475569', borderColor: '#cbd5e1', textTransform: 'none' }}>
            {intl.get('CANCEL') || 'Cancel'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Header-repair dialog (offered when the opened CSD needed a repair) */}
      <Dialog open={Boolean(repairInfo)} onClose={handleDismissRepair} maxWidth="sm">
        <DialogTitle className="dialog-title" style={{ background: 'linear-gradient(135deg,#0f766e,#00ac86)', color: '#fff' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#ffe000" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
            <span>{intl.get('APP_REPAIR_HEADER_TITLE') || 'Repair Header And Save?'}</span>
          </div>
        </DialogTitle>
        <DialogContent style={{ padding: '20px 24px' }}>
          {(() => {
            const parts = [];
            if (repairInfo && repairInfo.stopTime) parts.push('stop time');
            if (repairInfo && repairInfo.sampleCount) parts.push('sample count');
            if (repairInfo && repairInfo.startTime) parts.push('start time');
            if (repairInfo && repairInfo.sampleRateFactor) parts.push('sample rate');
            if (repairInfo && repairInfo.dataPointer) parts.push('data pointer');
            if (repairInfo && repairInfo.channelNumbers) parts.push('channel numbers');
            const what = parts.length > 0 ? parts.join(', ') : 'header';
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ fontSize: '13px', color: '#0f172a', lineHeight: '1.6' }}>
                  {intl.get('APP_REPAIR_HEADER_DESC', { what, file: repairInfo && repairInfo.fileName ? ` (${repairInfo.fileName})` : '' }) || `This file has an invalid ${what} in its header${repairInfo && repairInfo.fileName ? ` (${repairInfo.fileName})` : ''}. The data has been read using a repaired header, but your local file is still broken.`}
                </div>
                <div style={{ fontSize: '12px', color: '#475569', lineHeight: '1.6', background: '#f1f5f9', borderRadius: '8px', padding: '10px 12px' }}>
                  {intl.get('APP_REPAIR_HEADER_NOTE') || 'A repaired copy will be saved as name_repaired.csd. The original file is never modified.'}
                </div>
              </div>
            );
          })()}
        </DialogContent>
        <DialogActions style={{ padding: '12px 20px', background: '#f1f5f9', borderTop: '1px solid #e2e8f0', gap: '8px' }}>
          <Button onClick={handleDismissRepair} variant="outlined"
            style={{ borderRadius: '8px', fontWeight: '700', color: '#64748b', borderColor: '#cbd5e1', textTransform: 'none' }}>
            {intl.get('APP_DISMISS') || 'Dismiss'}
          </Button>
          <Button onClick={handleSaveRepairedCopy} variant="contained" color="primary"
            style={{ background: 'var(--brand-primary, linear-gradient(135deg,#00ac86,#007d61))', color: '#fff', borderRadius: 'var(--brand-btn-radius, 8px)', fontWeight: '800', textTransform: 'none' }}>
            {intl.get('APP_SAVE_REPAIRED_COPY') || 'Save Repaired Copy'}
          </Button>
        </DialogActions>
      </Dialog>

      <Loading ref={globalLoadingRef} />

      {/* Recording start: sampling interval */}
      <Dialog open={recStartOpen} onClose={() => setRecStartOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{intl.get('APP_START_LIVE_REC_TITLE') || 'Start Live Recording'}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            label={intl.get('APP_SAMPLING_INTERVAL_SEC') || "Sampling interval (seconds)"}
            type="number"
            fullWidth
            value={recIntervalInput}
            onChange={(e) => setRecIntervalInput(e.target.value)}
            inputProps={{ min: 1, max: 3600 }}
            helperText={intl.get('APP_SAMPLING_INTERVAL_HELP') || "The first sample is taken immediately, the next after each interval — e.g. 10 s: 09:00:01, 09:00:11, 09:00:21…"}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { TauriSutoAPI.logClientEvent('INFO', 'RECORDER', 'Recording start cancelled'); setRecStartOpen(false); }}>{intl.get('CANCEL') || 'Cancel'}</Button>
          <Button variant="contained" onClick={handleStartRecordingFromDialog}>
            {intl.get('APP_START_RECORDING') || 'Start Recording'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* A recording is still running — confirm before leaving */}
      <Dialog open={Boolean(exitConfirm)} onClose={() => setExitConfirm(null)} maxWidth="xs">
        <DialogTitle>{intl.get('APP_REC_IN_PROGRESS_TITLE') || 'Recording in progress'}</DialogTitle>
        <DialogContent>
          <div style={{ fontSize: 14, color: '#334155' }}>
            {exitConfirm && exitConfirm.action === 'close'
              ? (intl.get('APP_REC_EXIT_CLOSE_MSG') || 'A live recording is still running. Stop it and save the CSV before closing the app?')
              : (intl.get('APP_REC_EXIT_HOME_MSG') || 'A live recording is still running. Stop it and save the CSV before returning to home?')}
          </div>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { TauriSutoAPI.logClientEvent('INFO', 'APP', 'Exit cancelled — recording continues'); setExitConfirm(null); }}>{intl.get('APP_KEEP_RECORDING') || 'Keep Recording'}</Button>
          <Button variant="contained" onClick={handleExitConfirmProceed}>
            {intl.get('APP_STOP_AND_SAVE') || 'Stop & Save'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ProcessScape Multi-Device Recording Setup Modal */}
      {isMultiModeEnabled() && (
        <ProcessScapeRecordModal
          isOpen={showPsRecordModal}
          onClose={() => setShowPsRecordModal(false)}
          onStart={handleStartPsRecording}
          onOpenSensorManager={() => setShowSensorManagerModal(true)}
        />
      )}


      {/* Status Bar */}
      <footer className="app-status-bar">
        <div className="status-bar-left">
          <div className="status-indicator">
            <span className={`status-dot ${appMode === 'monitor' || fileLoaded ? 'active' : ''}`}></span>
            <span className="status-text">
              {appMode === 'monitor'
                ? (intl.get('APP_STATUS_MONITOR', { device: deviceInfo?.device || (intl.get('APP_LIVE_SUTO_SENSOR', { vendor: brand.shortVendor }) || `Live ${brand.shortVendor} Sensor`) }) || `Monitor: ${deviceInfo?.device || `Live ${brand.shortVendor} Sensor`}`)
                : fileLoaded
                  ? (intl.get('APP_STATUS_DATA_LOADED') || 'Data Loaded')
                  : (intl.get('APP_STATUS_READY') || 'Ready')}
            </span>
          </div>
          {appMode === 'analyze' && fileLoaded && loadedFilename && (
            <>
              <span className="status-separator">|</span>
              <div className="current-file-display" title={intl.get('APP_CURRENT_OPENED_FILE') || "Current Opened File"}>
                <svg className="file-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <span className="filename-text">{loadedFilename}</span>
              </div>
            </>
          )}
        </div>
        <div className="status-bar-right">
          {appMode === 'monitor' && (
            <span className="status-badge" style={{ color: '#10b981', borderColor: '#059669' }}>
              {intl.get('APP_ONLINE_MONITOR_BADGE') || 'ONLINE MONITOR'}
            </span>
          )}
          {appMode === 'analyze' && fileLoaded && TestAPI.isCsvMode && (
            <span className="status-badge">
              {TestAPI.isStdbMode?.() ? (intl.get('APP_STDB_FILE_BADGE') || 'STDB File · Read-only') : TestAPI.isCsvMode() ? (intl.get('APP_CSV_FILE_BADGE') || 'CSV File') : (intl.get('APP_CSD_FILE_BADGE') || 'CSD File')}
            </span>
          )}
          <span className="status-timestamp">
            {(() => {
              const d = new Date();
              const pad = (n) => String(n).padStart(2, '0');
              return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
            })()}
          </span>
        </div>
      </footer>

      {/* Global File Loading Overlay */}
      {fileLoading && (
        <div className="file-loading-overlay">
          <div className="file-loading-card">
            <div className="file-loading-logo-box">
              <svg className="file-loading-spinner" viewBox="0 0 24 24" width="36" height="36">
                <path
                  fill="none"
                  stroke="#00ac86"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3 17l6-6 4 4 8-8"
                />
              </svg>
            </div>
            <h2 className="file-loading-title">
              {intl.get('APP_LOADING_FILE') || 'Loading File...'}
            </h2>
            <p className="file-loading-subtitle">
              {intl.get('APP_READING_SLICES_FOR') || 'Reading binary slices for'} <strong className="file-loading-filename">{loadingFilename}</strong>
            </p>

            <div className="file-loading-bar-track">
              <div
                className="file-loading-bar-fill"
                style={{ width: `${Math.round(fileLoadingProgress * 100)}%` }}
              />
            </div>
            <div className="file-loading-pct">
              {intl.get('APP_PCT_COMPLETED', { pct: Math.round(fileLoadingProgress * 100) }) || `${Math.round(fileLoadingProgress * 100)}% Completed`}
            </div>
          </div>
        </div>
      )}

      {/* Data Modification & Synthesis Studio Modal */}
      <SelectSessionModal />
      <DataModifierModal
        open={modifierOpen}
        onClose={() => setModifierOpen(false)}
        onFileReloaded={(name) => {
          if (name) setLoadedFilename(name);
        }}
      />

      {/* SUTO Hardware & USB Diagnostic Log Modal */}
      <DebugLogModal
        isOpen={showDebugLogs}
        onClose={() => setShowDebugLogs(false)}
      />

      {/* SUTO Multi-Transport Device Connect Modal (USB, TCP, BLE) */}
      <DeviceConnectModal
        isOpen={showConnectModal}
        onClose={() => setShowConnectModal(false)}
        onConnected={handleDeviceConnected}
        onOpenDownloadModal={() => setShowDownloadModal(true)}
      />

      {/* Platform App Download & About S4A Dialog (Windows, macOS, Android) */}
      <DownloadAppModal
        isOpen={showDownloadModal}
        onClose={() => setShowDownloadModal(false)}
        version={APP_VERSION}
      />

      {/* SUTO Sensor Manager Modal (Devices, Locations, Measurement Points, Channels) */}
      {isMultiModeEnabled() && (
        <SensorManagerModal
          isOpen={showSensorManagerModal}
          onClose={() => setShowSensorManagerModal(false)}
          readOnly={Boolean(recState.recording)}
          activeLocationId={selectedLocationId}
          onSyncToScape={(targetScapeId, targetLocId) => {
            if (targetLocId) {
              setSelectedLocationId(targetLocId);
              psActionsRef.current?.setActiveLocationId?.(targetLocId);
            } else if (targetScapeId === '') {
              setSelectedLocationId(null);
            }
            if (targetScapeId === '') {
              try { setActiveScapeId(''); } catch (_) { }
              psActionsRef.current?.switchScape?.('');
              psActionsRef.current?.reloadActiveScape?.('');
              return;
            }
            if (targetScapeId) {
              try { setActiveScapeId(targetScapeId); } catch (_) { }
              psActionsRef.current?.switchScape?.(targetScapeId);
              psActionsRef.current?.reloadActiveScape?.(targetScapeId);
            } else {
              psActionsRef.current?.reloadActiveScape?.();
            }
          }}
          activeDeviceInfo={deviceInfo}
          onDeviceConnected={(conn) => {
            // Keep user in ProcessScape / Sensor Manager; do not navigate to online view
            setDeviceInfo(conn);
            TauriSutoAPI.logClientEvent('INFO', 'APP', `Hardware sensor collected in Sensor Manager via ${conn?.transport || 'SUTO'}`);
          }}
        />
      )}

      {/* System-wide Telemetry Alarm Center Modal */}
      {isMultiModeEnabled() && (
        <AlarmCenterModal
          isOpen={showAlarmCenterModal}
          onClose={() => setShowAlarmCenterModal(false)}
          onGoToLocation={handleGoToAlarmLocation}
          initialTab={alarmCenterInitialTab}
        />
      )}
    </div>
  );
}

export default App;
