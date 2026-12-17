import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import OnlineView, { clearOnlineCache } from './OnlineView';
import TauriSutoAPI from '../../api/TauriSutoAPI';
import * as liveDataSource from '../../util/liveDataSource';
import * as calibration from './userCalibration';

describe('OnlineView Component', () => {
  beforeEach(() => {
    clearOnlineCache();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    liveDataSource.setRecordingDemand(false);
    clearOnlineCache();
  });

  it.each([false, true])('pauses polling for calibration and restores the previous paused=%s state', async (paused) => {
    vi.spyOn(TauriSutoAPI, 'getChannels').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getLayoutInfo').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getSystemInfo').mockResolvedValue({
      device_id: 0x1231, serial_number: '12345678',
    });
    const measurement = vi.spyOn(TauriSutoAPI, 'getMeasurementData').mockResolvedValue([]);
    vi.spyOn(calibration, 'loadUserCalibration').mockReturnValue(new Promise(() => {}));
    render(<OnlineView deviceInfo={{ transport: 'BLE' }} />);
    const serial = await screen.findByText('12345678');
    if (paused) fireEvent.click(screen.getByRole('button', { name: 'Pause Polling' }));

    // Recording demand must not keep the shared poller issuing commands during calibration.
    liveDataSource.setRecordingDemand(true);
    await waitFor(() => expect(measurement).toHaveBeenCalled());
    measurement.mockClear();
    fireEvent.click(serial, { shiftKey: true });
    await liveDataSource.pollOnce();
    expect(measurement).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(measurement).toHaveBeenCalled());
    liveDataSource.setRecordingDemand(false);
    expect(liveDataSource.isPolling()).toBe(!paused);
    expect(screen.getByRole('button', { name: paused ? 'Resume Polling' : 'Pause Polling' })).toBeInTheDocument();
  });

  it.each([450, 451, 453, 0x1014])('shows only metadata without channel or polling demand for device ID %i', async (id) => {
    const name = id === 0x1014 ? 'S453' : `S${id}`;
    const channels = vi.spyOn(TauriSutoAPI, 'getChannels').mockResolvedValue([]);
    const layout = vi.spyOn(TauriSutoAPI, 'getLayoutInfo').mockResolvedValue([]);
    const measurement = vi.spyOn(TauriSutoAPI, 'getMeasurementData').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getSystemInfo').mockResolvedValue({
      device_id: id, device_name: name, serial_number: '12345678', firmware_version: '2.05',
    });
    const { container } = render(<OnlineView deviceInfo={{ transport: 'BLE', device_id: id }} />);
    expect(await screen.findByText('METADATA ONLY')).toBeInTheDocument();
    expect(screen.getByText(name)).toBeInTheDocument();
    expect(screen.getByText(`0x${id.toString(16).toUpperCase().padStart(4, '0')}`)).toBeInTheDocument();
    expect(screen.getByText('12345678')).toBeInTheDocument();
    expect(screen.getByText('2.05')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Polling/ })).toBeNull();
    expect(container.querySelector('.suto-devices-grid')).toBeNull();
    expect(channels).not.toHaveBeenCalled();
    expect(layout).not.toHaveBeenCalled();
    expect(measurement).not.toHaveBeenCalled();
    expect(liveDataSource.isPolling()).toBe(false);
  });

  it('displays clean loading state initially without showing premature device panel or fallback names', async () => {
    let resolveChannels;
    let resolveSysInfo;

    const channelsPromise = new Promise((resolve) => {
      resolveChannels = resolve;
    });
    const sysInfoPromise = new Promise((resolve) => {
      resolveSysInfo = resolve;
    });

    vi.spyOn(TauriSutoAPI, 'getChannels').mockImplementation(() => channelsPromise);
    vi.spyOn(TauriSutoAPI, 'getLayoutInfo').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getSystemInfo').mockImplementation(() => sysInfoPromise);

    const onDisconnect = vi.fn();
    const deviceInfo = {
      transport: 'BLE',
      device: 'S423-12345678',
      name: 'S423-12345678',
      deviceId: 2, // Would previously trigger SUTO_MODEL_TYPES[2] -> 'FA 300'
    };

    const { container } = render(
      <OnlineView deviceInfo={deviceInfo} onDisconnect={onDisconnect} />
    );

    // 1. Initial State: clean loading screen is visible
    expect(container.querySelector('.online-loading-state')).not.toBeNull();
    expect(container.querySelector('.online-loading-spinner')).not.toBeNull();
    expect(screen.getByText('Connecting and reading device information...')).toBeDefined();

    // The top device panel and any premature fallback names (e.g. FA 300) are NOT displayed
    expect(container.querySelector('.online-top-panel')).toBeNull();
    expect(screen.queryByText('FA 300')).toBeNull();

    // 2. Resolve data from device
    resolveChannels([
      { channel_id: 1, channel_name: 'Flow', current_value: 12.5, unit: 'm³/h' }
    ]);
    resolveSysInfo({
      device_id: 0x1231,
      device_name: 'S423',
      serial_number: '12345678',
      firmware_version: 'v1.2',
    });

    // 3. Device panel is now revealed with true device name
    await waitFor(() => {
      expect(container.querySelector('.online-loading-state')).toBeNull();
      expect(container.querySelector('.online-top-panel')).not.toBeNull();
    });

    expect(screen.getByText('S423')).toBeDefined();
    expect(screen.queryByText('FA 300')).toBeNull();
    expect(screen.getByText('Flow')).toBeDefined();
    expect(screen.getByText('12.5')).toBeDefined();
  });

  it.each([
    ['S403 hardware ID', { device_id: 0x1230 }],
    ['S423-V hardware ID', { device_id: '0x1233' }],
    ['S403-D hardware ID', { device_id: 0x1234 }],
    ['S403-V-D unprefixed hardware ID', { device_id: '1235' }],
    ['decimal model ID', { device_id: '423' }],
    ['device name', { device_name: 'S 403-V' }],
    ['S401 name', { device_name: 'S401' }],
    ['S401 model number', { device_id: 401 }],
    ['S421 hardware ID', { device_id: 0x1203 }],
    ['S453 hardware ID', { device_id: 0x1014 }],
    ['S421 hexadecimal hardware ID', { device_id: '0x1203' }],
    ['S421 unprefixed hardware ID', { device_id: '1203' }],
    ['S421 decimal hardware ID', { device_id: '4611' }],
    ['S421 model number', { device_id: 421 }],
    ['S421 name', { device_name: 'S 421 - 35188554' }],
    ...[450, 451, 453].flatMap(model => [
      [`S${model} model number`, { device_id: model }],
      [`S${model} decimal model string`, { device_id: String(model) }],
      [`S${model} advertised name`, { device_name: `S ${model} - 12345678` }],
    ]),
  ])('opens and closes the hidden dialog for %s only on Shift-click', async (_label, sysInfo) => {
    vi.spyOn(TauriSutoAPI, 'getChannels').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getLayoutInfo').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getSystemInfo').mockResolvedValue({ ...sysInfo, serial_number: '12345678' });

    render(<OnlineView deviceInfo={{ transport: 'BLE' }} isPaused />);
    const serial = await screen.findByText('12345678');

    fireEvent.click(serial);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(serial, { shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'User Calibration' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not treat the ambiguous 0x1049 ID alone as an S401', async () => {
    vi.spyOn(TauriSutoAPI, 'getChannels').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getLayoutInfo').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getSystemInfo').mockResolvedValue({
      device_id: 0x1049,
      device_name: 'S132',
      serial_number: '12345678',
    });

    render(<OnlineView deviceInfo={{ transport: 'BLE' }} isPaused />);
    fireEvent.click(await screen.findByText('12345678'), { shiftKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['S418', 0x120e],
    ['S461', 0x1300],
    ['S4500', 0],
  ])('does not open the dialog for %s even on Shift-click', async (deviceName, deviceId) => {
    vi.spyOn(TauriSutoAPI, 'getChannels').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getLayoutInfo').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getSystemInfo').mockResolvedValue({
      device_id: deviceId,
      device_name: deviceName,
      serial_number: '12345678',
    });

    render(<OnlineView deviceInfo={{ transport: 'BLE' }} isPaused />);
    fireEvent.click(await screen.findByText('12345678'), { shiftKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([0x1230, 0x1231])('displays TIMEOUT and restores live values for normal sensor ID %i', async (id) => {
    vi.spyOn(TauriSutoAPI, 'getChannels').mockResolvedValue([
      { channel_id: 1, channel_name: 'Flow', current_value: 12.5, unit: 'm³/h', resolution: 1 },
    ]);
    vi.spyOn(TauriSutoAPI, 'getLayoutInfo').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getSystemInfo').mockResolvedValue({
      device_id: id,
      device_name: id === 0x1230 ? 'S403' : 'S423',
      serial_number: '12345678',
    });

    const measurement = vi.spyOn(TauriSutoAPI, 'getMeasurementData').mockResolvedValue([
      { channel_id: 1, current_value: -9999, value: -9999, status: 'timeout', unit: 'm³/h', resolution: 1 },
    ]);

    render(<OnlineView deviceInfo={{ transport: 'TCP', host: '192.168.1.100', port: 502 }} />);

    await screen.findByText('Flow');
    await liveDataSource.pollOnce();

    await waitFor(() => {
      expect(screen.getByText('--.-')).toBeInTheDocument();
      expect(screen.getByText('TIMEOUT')).toBeInTheDocument();
    });

    // Connection returns -> live value and LIVE badge restored
    measurement.mockResolvedValue([
      { channel_id: 1, current_value: 25.4, value: 25.4, status: 'normal', unit: 'm³/h', resolution: 1 },
    ]);
    await liveDataSource.pollOnce();

    await waitFor(() => {
      expect(screen.getByText('25.4')).toBeInTheDocument();
      expect(screen.getByText('LIVE')).toBeInTheDocument();
    });
  });

  it.each([450, 451, 453])('shows an error without writing when S%s calibration commands fail', async model => {
    vi.spyOn(TauriSutoAPI, 'getChannels').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getLayoutInfo').mockResolvedValue([]);
    vi.spyOn(TauriSutoAPI, 'getSystemInfo').mockResolvedValue({
      device_id: model,
      serial_number: '12345678',
    });
    const load = vi.spyOn(calibration, 'loadUserCalibration').mockRejectedValue(new Error('Device rejected calibration command'));
    const write = vi.spyOn(calibration, 'writeUserCalibration');
    const enable = vi.spyOn(calibration, 'setUserCalibrationEnabled');

    render(<OnlineView deviceInfo={{ transport: 'BLE' }} isPaused />);
    fireEvent.click(await screen.findByText('12345678'), { shiftKey: true });

    expect(await screen.findByText('Device rejected calibration command')).toBeInTheDocument();
    expect(load).toHaveBeenCalledWith(expect.any(AbortSignal), false);
    expect(write).not.toHaveBeenCalled();
    expect(enable).not.toHaveBeenCalled();
  });
});
