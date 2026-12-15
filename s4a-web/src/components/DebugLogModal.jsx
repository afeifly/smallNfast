import React, { useState, useEffect, useRef } from 'react';
import intl from 'react-intl-universal';
import TauriSutoAPI from '../api/TauriSutoAPI';
import { getBrandConfig } from '../util/brand';
import { formatCommandBytes, formatCommandLog } from '../api/commandLog';
import './DebugLogModal.css';

export default function DebugLogModal({ isOpen, onClose }) {
  const [logs, setLogs] = useState([]);
  const [filterLevel, setFilterLevel] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [logFilePath, setLogFilePath] = useState('');
  const [copied, setCopied] = useState(false);
  const logContainerRef = useRef(null);

  // Load log file path on mount
  useEffect(() => {
    if (isOpen) {
      TauriSutoAPI.getLogFilePath()
        .then(path => setLogFilePath(typeof path === 'string' ? path : (path?.path || '')))
        .catch(() => {});
    }
  }, [isOpen]);

  // Polling loop when open
  useEffect(() => {
    if (!isOpen) return;

    let active = true;

    const fetchLogs = async () => {
      try {
        const fetched = await TauriSutoAPI.getLogs(0);
        if (active && Array.isArray(fetched)) {
          setLogs(fetched);
        }
      } catch (err) {
        console.error('Failed to fetch SUTO logs:', err);
      }
    };

    fetchLogs();
    const interval = setInterval(fetchLogs, 1500);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [isOpen]);

  useEffect(() => {
    if (autoScroll && logContainerRef.current) {
      logContainerRef.current.scrollTop = 0;
    }
  }, [logs, autoScroll, filterLevel]);

  if (!isOpen) return null;

  let sourceLogs = logs;
  if (filterLevel === 'COMMAND') {
    const commands = new Map();
    for (const entry of logs) {
      if (!entry.command) continue;
      const previous = commands.get(entry.command.id);
      if (!previous || previous.command.status === 'RUNNING') {
        commands.set(entry.command.id, entry);
      }
    }
    sourceLogs = [...commands.values()];
  }
  const filteredLogs = sourceLogs.filter(entry => {
    if (filterLevel === 'ERROR' && entry.level !== 'ERROR') return false;
    if (filterLevel === 'WARN' && entry.level !== 'WARN' && entry.level !== 'ERROR') return false;
    if (filterLevel === 'COMM' && !entry.tag.startsWith('USB') && !entry.tag.startsWith('TCP') && !entry.tag.startsWith('BLE') && !entry.tag.startsWith('COMM') && !entry.tag.startsWith('SUTO')) return false;
    if (filterLevel === 'FILE' && !entry.tag.startsWith('FILE') && !entry.tag.startsWith('CSD') && !entry.tag.startsWith('CSV')) return false;
    if (filterLevel === 'APP' && !entry.tag.startsWith('APP') && !entry.tag.startsWith('IPC')) return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchMsg = entry.message?.toLowerCase().includes(q);
      const matchTag = entry.tag?.toLowerCase().includes(q);
      const matchHex = entry.hex_data?.toLowerCase().includes(q);
      return matchMsg || matchTag || matchHex;
    }
    return true;
  }).reverse();

  const handleCopyAll = () => {
    const text = filteredLogs
      .map(
        l =>
          `[${l.timestamp}] [${l.level.padEnd(5)}] [${l.tag.padEnd(8)}] ${l.command ? formatCommandLog(l.command) : l.message}${
            l.hex_data ? `\n  HEX: ${l.hex_data}` : ''
          }`
      )
      .join('\n');

    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleClear = async () => {
    try {
      await TauriSutoAPI.clearLogs();
      setLogs([]);
    } catch (err) {
      console.error('Failed to clear logs:', err);
    }
  };

  return (
    <div className="debug-log-overlay" onClick={onClose}>
      <div className="debug-log-modal" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="debug-log-header">
          <div className="debug-log-header-left">
            <span className="debug-log-icon">📋</span>
            <div>
              <h3 className="debug-log-title">{intl.get('DBG_TITLE', { brand: getBrandConfig().appName }) || `${getBrandConfig().appName} System & Diagnostic Logs`}</h3>
            </div>
          </div>
          <div className="debug-log-header-right">
            <span className="debug-log-counter">{intl.get('DBG_ENTRIES_COUNT', { count: filteredLogs.length }) || `${filteredLogs.length} entries`}</span>
            <button className="debug-log-close-btn" onClick={onClose} title={intl.get('CLOSE') || 'Close'}>
              ✕
            </button>
          </div>
        </div>

        {/* File Path Banner */}
        {logFilePath && (
          <div className="debug-log-path-banner">
            <span className="path-label">{intl.get('DBG_LOG_FILE_LABEL') || 'Log File:'}</span>
            <code className="path-value">{typeof logFilePath === 'string' ? logFilePath : ''}</code>
          </div>
        )}

        {/* Controls Toolbar */}
        <div className="debug-log-toolbar">
          <div className="debug-log-filters">
            {['ALL', 'COMMAND', 'COMM', 'FILE', 'APP', 'WARN', 'ERROR'].map(lvl => (
              <button
                key={lvl}
                className={`filter-btn ${filterLevel === lvl ? 'active' : ''}`}
                onClick={() => setFilterLevel(lvl)}
              >
                {lvl === 'ALL'
                  ? (intl.get('DBG_FILTER_ALL') || 'All Logs')
                  : lvl === 'COMMAND'
                  ? (intl.get('DBG_FILTER_COMMANDS') || 'Commands Only')
                  : lvl === 'COMM'
                  ? (intl.get('DBG_FILTER_COMM') || 'Hardware & Comm')
                  : lvl === 'FILE'
                  ? (intl.get('DBG_FILTER_FILE') || 'Files (CSD/CSV)')
                  : lvl === 'APP'
                  ? (intl.get('DBG_FILTER_APP') || 'Application')
                  : lvl === 'WARN'
                  ? (intl.get('DBG_FILTER_WARN') || 'Warnings')
                  : (intl.get('DBG_FILTER_ERROR') || 'Errors')}
              </button>
            ))}
          </div>

          <div className="debug-log-search-box">
            <input
              type="text"
              placeholder={intl.get('DBG_SEARCH_PLACEHOLDER') || 'Search in logs...'}
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="debug-log-actions">
            <label className="autoscroll-toggle">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={e => setAutoScroll(e.target.checked)}
              />
              {intl.get('DBG_AUTOSCROLL') || 'Auto-scroll'}
            </label>
            <button className="action-btn copy-btn" onClick={handleCopyAll}>
              {copied ? (intl.get('DBG_COPIED') || '✓ Copied!') : (intl.get('DBG_COPY_ALL') || 'Copy All')}
            </button>
            <button className="action-btn clear-btn" onClick={handleClear}>
              {intl.get('DBG_CLEAR') || 'Clear'}
            </button>
          </div>
        </div>

        {/* Terminal Log Console */}
        <div className="debug-log-console" ref={logContainerRef}>
          {filteredLogs.length === 0 ? (
            <div className="debug-log-empty">
              {filterLevel === 'COMMAND'
                ? (intl.get('DBG_COMMAND_EMPTY') || 'No commands captured yet.')
                : (intl.get('DBG_EMPTY_STATE') || 'No logs captured yet. Try clicking "Detect & Connect Device" to begin recording USB communication.')}
            </div>
          ) : (
            filteredLogs.map(entry => {
              if (filterLevel === 'COMMAND') {
                const command = entry.command;
                const failed = command.status === 'FAILED';
                const status = command.status === 'RUNNING'
                  ? (intl.get('DBG_COMMAND_RUNNING') || 'RUNNING')
                  : failed ? (intl.get('DBG_COMMAND_FAILED') || 'FAILED') : (intl.get('DBG_COMMAND_SUCCESS') || 'SUCCESS');
                const sendState = command.send_state === 'NOT_SENT'
                  ? (intl.get('DBG_COMMAND_NOT_SENT') || 'Not sent')
                  : command.send_state === 'UNCONFIRMED' ? (intl.get('DBG_COMMAND_UNCONFIRMED') || 'Transmission not confirmed') : '';
                return (
                  <div key={command.id} className={`log-line command-log-line ${failed ? 'lvl-error' : ''}`}>
                    <span className="log-message">{command.name}</span>
                    <span className={`log-badge ${failed ? 'badge-error' : command.status === 'SUCCESS' ? 'badge-success' : 'badge-warn'}`}>
                      {status}
                    </span>
                    {failed && (
                      <div className="command-failure">
                        <strong>TX:</strong>
                        <code>{formatCommandBytes(command.tx)}{sendState ? ` (${sendState})` : ''}</code>
                        <strong>RX:</strong>
                        <code>{formatCommandBytes(command.rx) || intl.get('DBG_COMMAND_NO_RESPONSE') || 'No response'}</code>
                        <strong>{intl.get('DBG_COMMAND_REASON') || 'Reason:'}</strong>
                        <span>{command.error}</span>
                      </div>
                    )}
                  </div>
                );
              }
              const lvlClass = `lvl-${entry.level.toLowerCase()}`;
              return (
                <div key={entry.id} className={`log-line ${lvlClass}`}>
                  <span className="log-time">{entry.timestamp}</span>
                  <span className={`log-badge badge-${entry.level.toLowerCase()}`}>
                    {entry.level}
                  </span>
                  <span className="log-tag">[{entry.tag}]</span>
                  <span className="log-message">
                    {typeof entry.message === 'object' && entry.message !== null
                      ? JSON.stringify(entry.message)
                      : String(entry.message ?? '')}
                  </span>
                  {entry.hex_data && (
                    <div className="log-hex">
                      <span className="hex-prefix">HEX:</span>
                      <span className="hex-bytes">{entry.hex_data}</span>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
