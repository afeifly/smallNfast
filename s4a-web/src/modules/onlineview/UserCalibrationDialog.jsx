import React, { useEffect, useRef, useState } from 'react';
import intl from 'react-intl-universal';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import Switch from '@mui/material/Switch';
import CircularProgress from '@mui/material/CircularProgress';
import { getDefaultUnitResolution } from '../../util/resolution';
import {
  loadUserCalibration,
  readCalibrationFlow,
  setUserCalibrationEnabled,
  writeUserCalibration,
} from './userCalibration';
import './UserCalibrationDialog.css';

const text = (key, fallback, options) => intl.get(key, options) || fallback;

export default function UserCalibrationDialog({ onClose, isVacuum = false }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState(null);
  const [flow, setFlow] = useState(null);
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const [flowError, setFlowError] = useState('');
  const [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [needsReload, setNeedsReload] = useState(false);
  const [reload, setReload] = useState(0);
  const active = useRef(false);
  const busyRef = useRef(false);
  const controllerRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    let timer;
    const controller = new AbortController();
    controllerRef.current = controller;
    active.current = true;
    const initialize = async () => {
      try {
        const loaded = await loadUserCalibration(controller.signal, isVacuum);
        if (cancelled) return;
        setData(loaded);
        setNeedsReload(false);
        setDirty(false);
        const poll = async () => {
          if (cancelled) return;
          if (!busyRef.current) {
            try {
              const value = await readCalibrationFlow(loaded.bidirectional, controller.signal);
              if (!cancelled && !busyRef.current) {
                setFlow(value);
                setFlowError('');
              }
            } catch (err) {
              if (!cancelled && !busyRef.current) {
                setFlow(null);
                setFlowError(err.message);
              }
            }
          }
          if (!cancelled) timer = setTimeout(poll, 2500);
        };
        poll();
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    initialize();
    return () => {
      cancelled = true;
      active.current = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [reload, isVacuum]);

  const reloadDevice = () => {
    setLoading(true);
    setError('');
    setFlowError('');
    setNotice('');
    setFlow(null);
    setData(null);
    setReload((value) => value + 1);
  };

  const format = (value) => value.toFixed(getDefaultUnitResolution(data.unit, data.unitIndex));

  const addPoint = () => {
    const input = reference.trim();
    const value = Number(input);
    if (!input || !Number.isFinite(value)) {
      setError(text('UC_INVALID_REFERENCE', 'Enter a valid reference flow.'));
      return;
    }
    if (flow === null) {
      setError(text('UC_NO_FLOW', 'Wait for a valid actual flow reading.'));
      return;
    }
    if (data.points.length >= 15) {
      setError(text('UC_MAX_POINTS', 'A maximum of 15 points is allowed.'));
      return;
    }
    const actual = Number(format(flow));
    if (data.points.some((point) => Math.abs(point.actual - actual) + 1e-9 < 0.1)) {
      setError(text('UC_FLOW_CLOSE', 'Actual flow values must differ by at least 0.1.'));
      return;
    }
    setData({ ...data, points: [...data.points, { actual, reference: value }].sort((a, b) => a.reference - b.reference) });
    setDirty(true);
    setReference('');
    setError('');
    setNotice('');
  };

  const runOperation = async (operation, uncertainOnFailure = false) => {
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await operation();
    } catch (err) {
      if (active.current) {
        setError(err.message);
        if (uncertainOnFailure) setNeedsReload(true);
      } else if (uncertainOnFailure) {
        if (typeof window.showAppNotification === 'function') {
          window.showAppNotification(text('UC_TITLE', 'User Calibration'), err.message, 'error');
        } else {
          console.error('User calibration operation failed:', err);
        }
      }
    } finally {
      busyRef.current = false;
      if (active.current) setBusy(false);
    }
  };

  const toggle = (enabled) => {
    if (dirty || data.points.length < 2) {
      setData({ ...data, enabled });
      setNotice(text('UC_PENDING_TOGGLE', 'This selection will be applied when the points are saved.'));
      return;
    }
    setConfirmation({ type: 'toggle', enabled });
  };

  const confirm = () => {
    const action = confirmation;
    setConfirmation(null);
    if (action.type === 'delete') {
      setData({ ...data, points: data.points.filter((_, i) => i !== action.index) });
      setDirty(true);
      return;
    }
    if (action.type === 'toggle') {
      runOperation(async () => {
        await setUserCalibrationEnabled(action.enabled, controllerRef.current?.signal);
        if (active.current) {
          setData((current) => ({ ...current, enabled: action.enabled }));
          setNotice(text('UC_SAVED', 'Calibration settings saved to the device.'));
        }
      }, true);
      return;
    }
    runOperation(async () => {
      await writeUserCalibration(data.points, data.enabled, controllerRef.current?.signal);
      if (active.current) {
        setDirty(false);
        setNotice(text('UC_SAVED', 'Calibration settings saved to the device.'));
      }
    }, true);
  };

  const confirmationMessage = confirmation?.type === 'save'
    ? text('UC_CONFIRM_SAVE', 'Write these calibration points to the device?')
    : confirmation?.type === 'delete'
      ? text('UC_CONFIRM_DELETE', 'Remove this calibration point?')
      : confirmation?.enabled
        ? text('UC_CONFIRM_ENABLE', 'Enable user calibration on the device?')
        : text('UC_CONFIRM_DISABLE', 'Disable user calibration on the device?');

  return (
    <>
      <Dialog open disableEscapeKeyDown className="uc-dialog" aria-labelledby="user-calibration-title" fullWidth maxWidth="md">
        <DialogTitle id="user-calibration-title">{text('UC_TITLE', 'User Calibration')}</DialogTitle>
        <DialogContent>
          {loading && <div className="uc-loading"><CircularProgress size={24} /> {text('UC_LOADING', 'Loading calibration...')}</div>}
          {error && <div className="uc-error" role="alert">{error}</div>}
          {flowError && <div className="uc-error" role="alert">{flowError}</div>}
          {notice && <div className="uc-notice" role="status">{notice}</div>}
          {!loading && !data && (
            <Button onClick={reloadDevice}>{text('UC_RETRY', 'Retry')}</Button>
          )}
          {data && (
            <div className="uc-body">
              <label className="uc-toggle">
                <span>{text('UC_APPLY', 'Apply user calibration')}</span>
                <Switch checked={data.enabled} disabled={busy || needsReload} onChange={(event) => toggle(event.target.checked)} />
              </label>
              <p>{text('UC_INSTRUCTIONS', 'Add 2 to 15 points using the current flow and a reference flow, then save them to the device.')}</p>
              <div className="uc-input-grid">
                <label>{text('UC_ACTUAL', 'Actual flow')} ({data.unit})</label>
                <output>{flow === null ? '---' : format(flow)}</output>
                <label htmlFor="uc-reference">{text('UC_REFERENCE', 'Reference flow')} ({data.unit})</label>
                <input id="uc-reference" type="number" step="any" value={reference} disabled={busy || needsReload} onChange={(event) => setReference(event.target.value)} />
                <Button className="uc-add-point" onClick={addPoint} disabled={busy || needsReload || data.points.length >= 15}>{text('UC_ADD', 'Add point')}</Button>
              </div>
              {data.points.length > 0 && (
                <table className="uc-points">
                  <thead><tr><th>#</th><th>{text('UC_ACTUAL', 'Actual flow')}</th><th>{text('UC_REFERENCE', 'Reference flow')}</th><th /></tr></thead>
                  <tbody>
                    {data.points.map((point, index) => (
                      <tr key={index}>
                        <td>{index + 1}</td><td>{format(point.actual)}</td><td>{format(point.reference)}</td>
                        <td><Button disabled={busy || needsReload} onClick={() => setConfirmation({ type: 'delete', index })}>{text('UC_REMOVE', 'Remove')}</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {needsReload && <Button onClick={reloadDevice}>{text('UC_RELOAD', 'Reload device data')}</Button>}
            </div>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>{text('CLOSE', 'Close')}</Button>
          <Button variant="contained" disabled={!data || busy || needsReload || data.points.length < 2} onClick={() => setConfirmation({ type: 'save' })}>
            {busy ? <CircularProgress size={20} /> : text('UC_SAVE', 'Save to device')}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={Boolean(confirmation)} onClose={() => setConfirmation(null)} aria-labelledby="uc-confirm-title">
        <DialogTitle id="uc-confirm-title">{text('UC_CONFIRM_TITLE', 'Confirm')}</DialogTitle>
        <DialogContent>{confirmationMessage}</DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmation(null)}>{text('CANCEL', 'Cancel')}</Button>
          <Button onClick={confirm}>{text('OK', 'OK')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
