import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import intl from 'react-intl-universal';
import TauriSutoAPI from '../../api/TauriSutoAPI';
import DebugLogModal from '../../components/DebugLogModal';
import UserCalibrationDialog from './UserCalibrationDialog';
import './OnlineView.css';

import { resolveChannelResolution, formatChannelValue } from '../../util/resolution';
import { resolveDeviceTypeName, isMetadataOnlyDevice } from '../../util/platform';
import { getBrandConfig } from '../../util/brand';
import { subscribeLive, setViewDemand, pollOnce, pausePolling, resumePolling } from '../../util/liveDataSource';

function hasNumericValue(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return false;
  return Number.isFinite(Number(value));
}

function formatValue(val, resolution = 2) {
  if (!hasNumericValue(val) || Number(val) === -8888 || Number(val) === -9999) {
    return '--.-';
  }
  return formatChannelValue(val, resolution);
}

function formatDateTime(d) {
  if (!d || isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function calibrationDeviceInfo(sysInfo, deviceInfo) {
  const rawId = sysInfo?.device_id ?? deviceInfo?.deviceId ?? deviceInfo?.device_id;
  const id = typeof rawId === 'string' && /^(?:1203|123[0-5])$/i.test(rawId.trim())
    ? parseInt(rawId, 16)
    : Number(rawId);
  const names = [sysInfo?.device_name, sysInfo?.model, deviceInfo?.device, deviceInfo?.name, deviceInfo?.device_description]
    .filter((name) => typeof name === 'string');
  return {
    supported: [401, 421, 403, 423, 450, 451, 453, 0x1014, 0x1203, 0x1230, 0x1231, 0x1232, 0x1233, 0x1234, 0x1235].includes(id)
      || names.some((name) => /\bS\s?(?:401|421|403|423|450|451|453)(?!\d)/i.test(name)),
    vacuum: [0x1232, 0x1233, 0x1235].includes(id)
      || names.some((name) => /\bS\s?(?:403|423)[-\s]?V(?:\b|[-_])/i.test(name)),
  };
}

// Session cache for preserving sensor-channel structure across view navigation
let _onlineSessionCache = {
  deviceKey: null,
  hasFetched: false,
  channels: [],
  sysInfo: null,
  layoutPoints: [],
};

export function clearOnlineCache() {
  _onlineSessionCache = {
    deviceKey: null,
    hasFetched: false,
    channels: [],
    sysInfo: null,
    layoutPoints: [],
  };
}

export function getOnlineCache() {
  return _onlineSessionCache;
}

export default function OnlineView({ onDisconnect, deviceInfo, isPaused = false }) {
  const deviceKey = deviceInfo
    ? `${deviceInfo.transport || ''}_${deviceInfo.device || ''}_${deviceInfo.host || ''}_${deviceInfo.port || ''}_${deviceInfo.address ?? ''}`
    : 'default_device';

  const hasCachedData = _onlineSessionCache.deviceKey === deviceKey && _onlineSessionCache.hasFetched;

  const [loadingInitial, setLoadingInitial] = useState(!hasCachedData);
  const [channels, setChannels] = useState(() => (hasCachedData ? _onlineSessionCache.channels : []));
  const [layoutPoints, setLayoutPoints] = useState(() => (hasCachedData ? (_onlineSessionCache.layoutPoints || []) : []));
  const [sysInfo, setSysInfo] = useState(() => (hasCachedData ? _onlineSessionCache.sysInfo : null));
  const [isLive, setIsLive] = useState(true);
  const [lastUpdate, setLastUpdate] = useState(null);
  const [error, setError] = useState(null);
  const [showLogs, setShowLogs] = useState(false);
  const [showDeviceSettings, setShowDeviceSettings] = useState(false);
  const isMountedRef = useRef(true);
  const viewActiveRef = useRef(false);
  const unavailableValuesRef = useRef(new Set());

  const deviceDisplayName = resolveDeviceTypeName(sysInfo, deviceInfo);
  const hardwareId = sysInfo?.device_id ?? deviceInfo?.device_id ?? deviceInfo?.deviceId;
  const metadataOnly = isMetadataOnlyDevice(hardwareId);
  const calibrationDevice = calibrationDeviceInfo(sysInfo, deviceInfo);
  const supportsDeviceSettings = calibrationDevice.supported;
  const isEthernet = deviceInfo?.transport === 'TCP' || deviceInfo?.transport === 'API' || TauriSutoAPI.getActiveTransport() === 'TCP' || TauriSutoAPI.getActiveTransport() === 'API' || Boolean(deviceInfo?.host);
  const rawIp = deviceInfo?.host || deviceInfo?.ip || sysInfo?.ip || null;
  const ethernetIp = isEthernet && rawIp
    ? String(rawIp).replace(/^https?:\/\//i, '').replace(/:\d+$/, '').trim()
    : null;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    unavailableValuesRef.current.clear();
  }, [deviceKey]);

  // Apply one live poll result to the view state. Shared with the Live
  // Recorder through util/liveDataSource, which owns the single poll loop.
  const applyLiveResult = useCallback((data) => {
    if (!isMountedRef.current) return;
    if (data && data.length) {
      const valMap = new Map();
      for (const d of data) {
        const id = d.channel_id ?? d.id;
        if (id !== undefined && id !== null) {
          valMap.set(id, d);
          valMap.set(String(id), d);
          valMap.set(Number(id), d);
          const value = d.current_value !== undefined ? d.current_value : d.value;
          const key = String(id);
          if (hasNumericValue(value)) {
            unavailableValuesRef.current.delete(key);
          } else if (!unavailableValuesRef.current.has(key)) {
            unavailableValuesRef.current.add(key);
            const raw = typeof value === 'string' ? JSON.stringify(value) : String(value);
            TauriSutoAPI.logClientEvent('WARN', 'ONLINE_VAL',
              `Device ${deviceKey}, channel ${id}: no usable numeric measurement; value=${raw}, status=${d.status ?? 'unknown'}. Showing --.-. Repeats are suppressed until a numeric reading returns.`
            ).catch((error) => {
              console.error('Failed to record measurement diagnostics:', error);
              window.showAppNotification?.('Measurement diagnostics', error.message, 'error');
            });
          }
        }
      }
      setChannels((prevChannels) => {
        const updated = prevChannels.map((ch) => {
          const chId = ch.channel_id ?? ch.id;
          const v = valMap.get(chId)
            || (ch.sensor_channel_id !== undefined ? valMap.get(ch.sensor_channel_id) : null)
            || valMap.get(Number(chId))
            || valMap.get(String(chId));
          if (v) {
            const effRes = (typeof v.resolution === 'number' && v.resolution >= 0)
              ? v.resolution
              : ((typeof ch.resolution === 'number' && ch.resolution >= 0)
                ? ch.resolution
                : resolveChannelResolution(ch));
            return {
              ...ch,
              current_value: v.current_value !== undefined ? v.current_value : v.value,
              status: v.status,
              unit: v.unit || ch.unit,
              resolution: effRes,
            };
          }
          return ch;
        });
        if (_onlineSessionCache.deviceKey === deviceKey) {
          _onlineSessionCache.channels = updated;
        }
        return updated;
      });
      const hasLiveSample = data.some((d) => d.status !== 'timeout');
      if (hasLiveSample) {
        setLastUpdate(new Date());
      }
      setError(null);
    }
  }, [deviceKey]);

  // Consume the shared data source; ignore samples while this view is paused
  // (the recorder may legitimately keep the poll loop alive in that case).
  useEffect(() => {
    const off = subscribeLive((res) => {
      if (viewActiveRef.current) applyLiveResult(res);
    });
    return off;
  }, [applyLiveResult]);

  const loadInitialData = useCallback(async (force = false) => {
    // If we already have the sensor-channel structure cached for this device, keep it and do not re-query
    if (!force && _onlineSessionCache.deviceKey === deviceKey && _onlineSessionCache.hasFetched) {
      setChannels(_onlineSessionCache.channels);
      setLayoutPoints(_onlineSessionCache.layoutPoints || []);
      if (_onlineSessionCache.sysInfo) {
        setSysInfo(_onlineSessionCache.sysInfo);
      }
      setLoadingInitial(false);
      return;
    }

    setLoadingInitial(true);
    try {
      // Query channels, layout, and system info concurrently, awaiting all before rendering the device view
      const [chs, layout, fetchedSysInfo] = await Promise.all([
        metadataOnly ? Promise.resolve([]) : TauriSutoAPI.getChannels(),
        !metadataOnly && TauriSutoAPI.getLayoutInfo ? TauriSutoAPI.getLayoutInfo() : Promise.resolve([]),
        TauriSutoAPI.getSystemInfo ? TauriSutoAPI.getSystemInfo().catch((e) => {
          console.warn('[OnlineView] System info not available:', e);
          return null;
        }) : Promise.resolve(null),
      ]);
      if (!isMountedRef.current) return;
      const safeChs = (Array.isArray(chs) ? chs : []).map((ch) => ({
        ...ch,
        resolution: (typeof ch.resolution === 'number' && ch.resolution >= 0)
          ? ch.resolution
          : resolveChannelResolution(ch),
      }));
      const safeLayout = Array.isArray(layout) ? layout : [];
      setChannels(safeChs);
      setLayoutPoints(safeLayout);
      setSysInfo(fetchedSysInfo || null);
      setLastUpdate(new Date());

      // Store in session cache
      _onlineSessionCache = {
        deviceKey,
        hasFetched: true,
        channels: safeChs,
        layoutPoints: safeLayout,
        sysInfo: fetchedSysInfo || null,
      };
    } catch (err) {
      if (isMountedRef.current) {
        setError(err?.message || (intl.get('ONLINE_LOAD_DEVICE_ERROR') || 'Failed to load device information'));
      }
    } finally {
      if (isMountedRef.current) {
        setLoadingInitial(false);
      }
    }
  }, [deviceKey, metadataOnly]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const shouldPoll = isLive && !isPaused && !showDeviceSettings && !metadataOnly;

  useEffect(() => {
    if (!showDeviceSettings) return;
    pausePolling();
    return () => resumePolling();
  }, [showDeviceSettings]);

  // Declare view demand to the shared data source. While paused / on another
  // tab this view stops consuming, but the poll loop keeps running whenever
  // another consumer (e.g. the Live Recorder) still needs data.
  useEffect(() => {
    viewActiveRef.current = shouldPoll;
    setViewDemand(shouldPoll);
    return () => {
      viewActiveRef.current = false;
      setViewDemand(false);
    };
  }, [shouldPoll]);

  const toggleLive = () => {
    TauriSutoAPI.logClientEvent('INFO', 'ONLINE', isLive ? 'Online polling paused' : 'Online polling resumed');
    setIsLive((prev) => !prev);
  };

  const handleRescan = async () => {
    TauriSutoAPI.logClientEvent('INFO', 'ONLINE', 'Rescan channels requested');
    await loadInitialData(true);
    await pollOnce();
  };

  // One card per Measurement Point (when layout available, mirroring S332 screen),
  // or one card per physical SENSOR as default fallback.
  const sensorCards = useMemo(() => {
    if (!channels || channels.length === 0) return [];

    if (layoutPoints && layoutPoints.length > 0) {
      const cards = [];
      for (const pt of layoutPoints) {
        const pointChannelsSet = new Set((pt.channels || []).map(String));
        const matchedChannels = channels.filter((ch) => {
          const createTime = String(ch.channel_create_time || ch.raw?.ChannelCreateTime || '');
          return pointChannelsSet.has(createTime) && ch.active !== false;
        });

        if (matchedChannels.length > 0) {
          const loc = pt.location?.trim() || '';
          const mea = pt.meapoint?.trim() || '';
          const cardTitle = loc && mea ? `${loc} / ${mea}` : (loc || mea || (intl.get('ONLINE_POINT_NUM', { num: pt.index + 1 }) || `Point ${pt.index + 1}`));

          cards.push({
            key: `point_${pt.index}_${cardTitle}`,
            sensorName: cardTitle,
            location: loc,
            meapoint: mea,
            isMeasurementPoint: true,
            channels: matchedChannels,
          });
        }
      }
      if (cards.length > 0) {
        return cards;
      }
    }

    const cardMap = new Map();
    for (const ch of channels) {
      const devName = ch.device_description?.trim()
        || sysInfo?.device_name
        || `${getBrandConfig().shortVendor} DS310 Main Unit`;
      const sensorKey = ch.sensor_key
        || `${ch.slaver_type ?? ''}&${ch.slaver_addr ?? ''}&${ch.sub_device_id ?? ''}&${ch.sensor_id ?? ''}`;
      const cardKey = `${devName}__${sensorKey}`;
      if (!cardMap.has(cardKey)) {
        cardMap.set(cardKey, {
          key: cardKey,
          deviceName: devName,
          sensorId: ch.sensor_id,
          sensorName: ch.sensor_name || ch.sensor_description?.trim() || '',
          channels: [],
        });
      }
      cardMap.get(cardKey).channels.push(ch);
    }
    const cards = Array.from(cardMap.values());
    let idx = 1;
    for (const c of cards) {
      if (!c.sensorName) c.sensorName = intl.get('ONLINE_SENSOR_NUM', { num: idx }) || `Sensor ${idx}`;
      idx += 1;
    }
    return cards;
  }, [channels, layoutPoints, sysInfo]);

  if (loadingInitial && !hasCachedData) {
    return (
      <div className="online-view-container online-loading-state">
        <div className="online-loading-card">
          <div className="online-loading-spinner" />
          <div className="online-loading-text">
            {intl.get('ONLINE_CONNECTING_DEVICE') || 'Connecting and reading device information...'}
          </div>
          <div className="online-loading-subtext">
            {intl.get('ONLINE_CONNECTING_DEVICE_SUB') || 'Fetching channel configuration and system details'}
          </div>
          {onDisconnect && (
            <button
              type="button"
              className="online-btn"
              onClick={onDisconnect}
              style={{ marginTop: '16px', color: '#ef4444' }}
            >
              {intl.get('ONLINE_DISCONNECT') || 'Disconnect'}
            </button>
          )}
        </div>
      </div>
    );
  }

  const isTimedOut = isLive && channels.length > 0 && channels.every((ch) => ch.status === 'timeout');
  const statusBadgeClass = metadataOnly || !isLive
    ? 'status-badge-paused'
    : (isTimedOut ? 'status-badge-timeout' : 'status-badge-live');
  const statusBadgeLabel = metadataOnly
    ? (intl.get('ONLINE_METADATA_ONLY') || 'METADATA ONLY')
    : !isLive
    ? (intl.get('ONLINE_PAUSED') || 'PAUSED')
    : (isTimedOut
      ? (intl.get('ONLINE_TIMEOUT') || 'TIMEOUT')
      : (intl.get('ONLINE_LIVE') || 'LIVE'));

  return (
    <div className="online-view-container">
      {/* Top Device Status Panel */}
      <div className="online-top-panel">
        <div className="online-device-info">
          <div className="device-avatar-icon">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <div className="device-text-group">
            <h2 className="device-title">
              {deviceDisplayName}
              <span className={`online-status-badge ${statusBadgeClass}`}>
                {!metadataOnly && <span className="status-pulse-dot" />}
                {statusBadgeLabel}
              </span>
            </h2>
            <div className="device-meta-row">
              {metadataOnly && (
                <span className="device-meta-item">
                  ID: <strong>{`0x${Number(hardwareId).toString(16).toUpperCase().padStart(4, '0')}`}</strong>
                </span>
              )}
              {ethernetIp && (
                <span className="device-meta-item">
                  IP: <strong>{ethernetIp}</strong>
                </span>
              )}
              {sysInfo?.serial_number && (
                <span className="device-meta-item">
                  SN: {supportsDeviceSettings ? (
                    <button
                      type="button"
                      className="device-serial-trigger"
                      onClick={(event) => {
                        if (event.shiftKey) setShowDeviceSettings(true);
                      }}
                    >
                      <strong>{sysInfo.serial_number}</strong>
                    </button>
                  ) : <strong>{sysInfo.serial_number}</strong>}
                </span>
              )}
              {sysInfo?.firmware_version && (
                <span className="device-meta-item">
                  FW: <strong>{sysInfo.firmware_version}</strong>
                </span>
              )}
              {lastUpdate && (
                <span className="device-meta-item">
                  {intl.get('ONLINE_LAST_UPDATED') || 'Last Updated:'} <strong>{formatDateTime(lastUpdate)}</strong>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="online-controls">
          {!metadataOnly && (
            <button className="online-btn" onClick={toggleLive}>
              {isLive ? (intl.get('ONLINE_PAUSE_POLLING') || 'Pause Polling') : (intl.get('ONLINE_RESUME_POLLING') || 'Resume Polling')}
            </button>
          )}
          {onDisconnect && (
            <button className="online-btn" onClick={onDisconnect} style={{ color: '#ef4444' }}>
              {intl.get('ONLINE_DISCONNECT') || 'Disconnect'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div style={{ padding: '12px 16px', background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', borderRadius: '8px', marginBottom: '20px' }}>
          ⚠ {error}
        </div>
      )}

      {/* Grid of Sensor Telemetry Cards */}
      {!metadataOnly && <div className="suto-devices-grid">
        {sensorCards.map((sensor) => (
          <div key={sensor.key} className="suto-device-card">
            {/* Sensor Header Bar */}
            <div className="suto-device-header">
              <div className="suto-device-title-box">
                <span className="suto-sensor-icon" />
                <span className="suto-device-name" title={sensor.sensorName}>
                  {sensor.sensorName}
                </span>
                {sensor.isMeasurementPoint ? (
                  <span className="suto-sensor-chip">{intl.get('ONLINE_POINT') || 'Point'}</span>
                ) : (
                  sensor.sensorId !== undefined && sensor.sensorId !== null && (
                    <span className="suto-sensor-chip">{intl.get('ONLINE_SENSOR_HASH', { id: sensor.sensorId }) || `sensor #${sensor.sensorId}`}</span>
                  )
                )}
              </div>
              <div className="suto-device-header-meta">
                <span className="suto-ch-count-badge">
                  {sensor.channels.length} {sensor.channels.length === 1 ? (intl.get('CHANNEL') || 'Channel') : (intl.get('ONLINE_CHANNELS') || 'Channels')}
                </span>
                <span className={`suto-live-dot ${sensor.channels.length > 0 && sensor.channels.every((c) => c.status === 'timeout') ? 'is-timeout' : ''}`} />
              </div>
            </div>

            {/* Channels List */}
            <div className="suto-channel-list">
              {sensor.channels.map((ch) => {
                const isBlank = !hasNumericValue(ch.current_value);
                const defaultChLabel = intl.get('ONLINE_CHANNEL_NUM', { id: ch.channel_id }) || `Channel ${ch.channel_id}`;
                return (
                  <div key={ch.channel_id} className="suto-channel-row">
                    {/* Left: Channel Name */}
                    <div className="suto-channel-left">
                      <span className="suto-channel-name" title={ch.channel_name || defaultChLabel}>
                        {ch.channel_name || ch.sensor_description || defaultChLabel}
                      </span>
                    </div>

                    {/* Right: Value & Unit */}
                    <div className="suto-channel-right">
                      <span className={`suto-channel-value ${isBlank ? 'is-blank' : ''}`}>
                        {formatValue(
                          ch.current_value,
                          (typeof ch.resolution === 'number' && ch.resolution >= 0)
                            ? ch.resolution
                            : resolveChannelResolution(ch)
                        )}
                      </span>
                      <span className="suto-channel-unit">
                        {ch.unit || ''}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>}

      {/* Embedded Diagnostic Log Modal */}
      <DebugLogModal isOpen={showLogs} onClose={() => setShowLogs(false)} />
      {showDeviceSettings && supportsDeviceSettings && sysInfo?.serial_number && (
        <UserCalibrationDialog key={`${deviceKey}_${sysInfo.serial_number}`} isVacuum={calibrationDevice.vacuum} onClose={() => setShowDeviceSettings(false)} />
      )}
    </div>
  );
}
