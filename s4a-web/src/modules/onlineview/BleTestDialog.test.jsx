import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BleTestDialog from './BleTestDialog';
import TauriSutoAPI from '../../api/TauriSutoAPI';

vi.mock('../../api/TauriSutoAPI', () => ({
  default: {
    sendCommand: vi.fn(),
    getBleRssi: vi.fn(),
    disconnect: vi.fn(),
    resumeBleConnection: vi.fn(),
    logClientEvent: vi.fn(),
    getActiveTransport: vi.fn(() => 'BLE'),
  },
}));

describe('BleTestDialog (Desktop BLE Stress & Signal Test)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TauriSutoAPI.getBleRssi.mockResolvedValue(-62);
    TauriSutoAPI.disconnect.mockResolvedValue();
    TauriSutoAPI.resumeBleConnection.mockResolvedValue({ reconnected: true, transport: 'BLE' });
  });

  it('runs selected commands sequentially, records RSSI and RX, and stops cleanly', async () => {
    TauriSutoAPI.sendCommand.mockResolvedValue([0x04, 0x01, 0x00]);

    render(<BleTestDialog deviceInfo={{ deviceId: 'ble-1', name: 'S403' }} onClose={vi.fn()} />);

    const gapInput = screen.getByLabelText('Command Gap ms');
    fireEvent.change(gapInput, { target: { value: '100' } });

    fireEvent.click(screen.getByRole('button', { name: 'Start Test' }));

    await waitFor(() => {
      expect(TauriSutoAPI.sendCommand).toHaveBeenCalledTimes(4);
    }, { timeout: 3000 });

    fireEvent.click(screen.getByRole('button', { name: 'Stop Test' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start Test' })).toBeInTheDocument();
    });

    const logBox = screen.getByTestId('ble-test-log-box');
    expect(logBox.textContent).toContain('GET_DEVICE_ID PASS');
    expect(logBox.textContent).toContain('RSSI: -62 dBm');
    expect(logBox.textContent).toContain('RX: 04 01 00');
  });

  it('retries failed command up to 5 times and triggers BLE reconnect on 5 consecutive failures', async () => {
    // Keep only 1 command enabled for fast deterministic test
    render(<BleTestDialog deviceInfo={{ deviceId: 'ble-1', name: 'S403' }} onClose={vi.fn()} />);

    const checkboxes = screen.getAllByRole('checkbox');
    // Uncheck commands 2..4 so only GET_DEVICE_ID is enabled
    fireEvent.click(checkboxes[1]);
    fireEvent.click(checkboxes[2]);
    fireEvent.click(checkboxes[3]);

    const gapInput = screen.getByLabelText('Command Gap ms');
    fireEvent.change(gapInput, { target: { value: '100' } });

    let callCount = 0;
    TauriSutoAPI.sendCommand.mockImplementation(async () => {
      callCount += 1;
      if (callCount <= 5) {
        throw new Error('GATT timeout');
      }
      return [0x93, 0x10];
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start Test' }));
    });

    await waitFor(() => {
      expect(TauriSutoAPI.disconnect).toHaveBeenCalledTimes(1);
      expect(TauriSutoAPI.resumeBleConnection).toHaveBeenCalledWith({
        deviceId: 'ble-1',
        name: 'S403',
      });
    }, { timeout: 5000 });

    await waitFor(() => {
      expect(callCount).toBeGreaterThanOrEqual(6);
    }, { timeout: 3000 });

    fireEvent.click(screen.getByRole('button', { name: 'Stop Test' }));

    const logBox = screen.getByTestId('ble-test-log-box');
    expect(logBox.textContent).toContain('RETRY (1/5');
    expect(logBox.textContent).toContain('FAILED (5/5');
    expect(logBox.textContent).toContain('BLE reconnect succeeded');
  });
});
