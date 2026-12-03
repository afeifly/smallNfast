import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../api/TauriSutoAPI', () => ({
  default: {
    getMeasurementData: vi.fn(async () => [
      { channel_id: 1, current_value: 42.5, unit: 'm³/h', resolution: 1, status: 'normal' },
    ]),
  },
}));

import {
  subscribeLive,
  setViewDemand,
  setRecordingDemand,
  setActiveLocationChannels,
  setRecordingChannels,
  setAlarmChannels,
  getDemandedChannels,
  pausePolling,
  resumePolling,
  isPolling,
  pollOnce,
  POLL_INTERVAL_MS,
} from './liveDataSource';
import TauriSutoAPI from '../api/TauriSutoAPI';

describe('liveDataSource', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resumePolling();
    setViewDemand(false);
    setRecordingDemand(false);
    setActiveLocationChannels(null);
    setRecordingChannels(null);
    setAlarmChannels(null);
    vi.clearAllMocks();
  });

  afterEach(() => {
    resumePolling();
    setViewDemand(false);
    setRecordingDemand(false);
    setActiveLocationChannels(null);
    setRecordingChannels(null);
    setAlarmChannels(null);
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('starts polling when the view demands data and dispatches results', async () => {
    const seen = [];
    const off = subscribeLive((res) => seen.push(res));
    setViewDemand(true);
    expect(isPolling()).toBe(true);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    // immediate first poll + at least one interval tick
    expect(TauriSutoAPI.getMeasurementData.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[0][0].channel_id).toBe(1);
    off();
  });

  it('keeps polling while only the recorder demands data', async () => {
    setViewDemand(true);
    setViewDemand(false);
    expect(isPolling()).toBe(false);

    setRecordingDemand(true);
    expect(isPolling()).toBe(true);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(TauriSutoAPI.getMeasurementData.mock.calls.length).toBeGreaterThanOrEqual(1);

    setRecordingDemand(false);
    expect(isPolling()).toBe(false);
  });

  it('unsubscribes cleanly', async () => {
    const seen = [];
    const off = subscribeLive((res) => seen.push(res));
    off();
    await pollOnce();
    expect(seen).toHaveLength(0);
  });

  it('keeps Online View polling unrestricted (null) even when ProcessScape alarmChannels are set', async () => {
    // Background ProcessScape alarm channels saved from another device
    setAlarmChannels([{ id: 'ch_saved_usb_1', deviceId: 'dev_usb_1' }]);
    expect(getDemandedChannels()).toEqual([{ id: 'ch_saved_usb_1', deviceId: 'dev_usb_1' }]);
    expect(isPolling()).toBe(true);
    vi.clearAllMocks();

    // User opens Online View (unrestricted viewDemand with activeLocationChannels === null)
    setViewDemand(true);
    expect(getDemandedChannels()).toBeNull();

    // Must trigger an immediate poll with demandedChannels: null so newly connected
    // devices (e.g. Modbus TCP) update immediately without being filtered out
    await vi.advanceTimersByTimeAsync(0);
    expect(TauriSutoAPI.getMeasurementData).toHaveBeenCalledWith(null, { demandedChannels: null });
  });

  it('preserves ProcessScape scoped demand when activeLocationChannels is an array alongside alarmChannels', () => {
    setAlarmChannels([{ id: 'ch_alarm_1', deviceId: 'dev_a' }]);
    setActiveLocationChannels([{ id: 'ch_loc_1', deviceId: 'dev_b' }]);
    setViewDemand(true);

    expect(getDemandedChannels()).toEqual([
      { id: 'ch_loc_1', deviceId: 'dev_b' },
      { id: 'ch_alarm_1', deviceId: 'dev_a' },
    ]);
  });

  it('keeps single-device recording unrestricted even when alarmChannels are set', () => {
    setAlarmChannels([{ id: 'ch_alarm_1', deviceId: 'dev_a' }]);
    setRecordingChannels(null);
    setRecordingDemand(true);

    expect(getDemandedChannels()).toBeNull();
  });

  it('triggers an immediate poll upon resumePolling when poller is active', async () => {
    pausePolling();
    setViewDemand(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(TauriSutoAPI.getMeasurementData).not.toHaveBeenCalled();

    resumePolling();
    await vi.advanceTimersByTimeAsync(0);
    expect(TauriSutoAPI.getMeasurementData).toHaveBeenCalledTimes(1);
    expect(TauriSutoAPI.getMeasurementData).toHaveBeenCalledWith(null, { demandedChannels: null });
  });
});
