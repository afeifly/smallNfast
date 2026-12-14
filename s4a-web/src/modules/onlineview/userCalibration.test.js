import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TauriSutoAPI from '../../api/TauriSutoAPI';
import { loadUserCalibration, readCalibrationFlow, writeUserCalibration } from './userCalibration';

const encode = (...values) => {
  const buffer = new ArrayBuffer(values.length * 4);
  const view = new DataView(buffer);
  values.forEach((value, i) => view.setFloat32(i * 4, value, true));
  return Array.from(new Uint8Array(buffer));
};

describe('user calibration protocol', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(TauriSutoAPI, 'getActiveTransport').mockReturnValue('BLE');
    vi.spyOn(TauriSutoAPI, 'isConnected').mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads device settings and converts saved velocities to flow', async () => {
    const responses = [[14], encode(20), encode(1000), [1], [1], [2], encode(2), encode(20, 40), encode(16, 32)];
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand').mockImplementation(async () => responses.shift());
    const result = loadUserCalibration();
    await vi.runAllTimersAsync();
    expect(await result).toEqual({
      unitIndex: 14, unit: 'Sm³/h', bidirectional: true, enabled: true,
      points: [{ actual: 8, reference: 10 }, { actual: 16, reference: 20 }],
    });
    expect(send.mock.calls.map((call) => [call[2], call[3]])).toEqual([
      [0x09, []], [0x14, []], [0x12, []], [0x11, []], [0x90, []],
      [0x28, [4]], [0x92, [0]], [0x3e, [4, 2]], [0x2a, [4, 2]],
    ]);
  });

  it('uses the reverse measurement channel when direction is reversed', async () => {
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand').mockResolvedValueOnce([1]).mockResolvedValueOnce(encode(12.5));
    const result = readCalibrationFlow(true);
    await vi.runAllTimersAsync();
    expect(await result).toBe(12.5);
    expect(send).toHaveBeenLastCalledWith(4, 1, 1, [0x1b, 1]);
  });

  it('does not add the standard-condition prefix to vacuum-device flow units', async () => {
    const responses = [[14], encode(20), encode(1000), [0], [0], [0]];
    vi.spyOn(TauriSutoAPI, 'sendCommand').mockImplementation(async () => responses.shift());
    const result = loadUserCalibration(undefined, true);
    await vi.runAllTimersAsync();
    expect((await result).unit).toBe('m³/h');
  });

  it('writes sorted points, piecewise coefficients and selected enable state', async () => {
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand').mockResolvedValue([]);
    send.mockResolvedValueOnce(encode(2));
    const result = writeUserCalibration([{ actual: 20, reference: 25 }, { actual: 10, reference: 15 }], true);
    await vi.runAllTimersAsync();
    await result;
    expect(send.mock.calls.map((call) => [call[2], call[3]])).toEqual([
      [0x92, [0]],
      [0x29, [4, 2]],
      [0x3f, [4, 2, ...encode(30, 50)]],
      [0x2b, [4, 2, ...encode(20, 40)]],
      [0x64, [4, 1, ...encode(1, 10)]],
      [0x91, [1]],
    ]);
  });

  it('loads all fifteen saved points', async () => {
    const values = Array.from({ length: 15 }, (_, i) => i + 1);
    const responses = [[14], encode(20), encode(1000), [0], [1], [15], encode(1), encode(...values), encode(...values)];
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand').mockImplementation(async () => responses.shift());
    const result = loadUserCalibration();
    await vi.runAllTimersAsync();
    expect((await result).points).toEqual(values.map(value => ({ actual: value, reference: value })));
    expect(send).toHaveBeenCalledWith(9, 3, 0x3e, [4, 15]);
    expect(send).toHaveBeenCalledWith(9, 3, 0x2a, [4, 15]);
  });

  it('writes fifteen points with fourteen slopes and offsets', async () => {
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand').mockResolvedValue([]);
    send.mockResolvedValueOnce(encode(1));
    const points = Array.from({ length: 15 }, (_, i) => ({ actual: i + 1, reference: 2 * (i + 1) }));
    const result = writeUserCalibration(points, true);
    await vi.runAllTimersAsync();
    await result;
    expect(send).toHaveBeenCalledWith(9, 3, 0x29, [4, 15]);
    expect(send).toHaveBeenCalledWith(9, 3, 0x3f, [4, 15, ...encode(...points.map(point => point.reference))]);
    expect(send).toHaveBeenCalledWith(9, 3, 0x2b, [4, 15, ...encode(...points.map(point => point.actual))]);
    expect(send).toHaveBeenCalledWith(9, 3, 0x64, [4, 14, ...encode(...Array(14).fill(2), ...Array(14).fill(0))]);
  });

  it.each([1, 16])('rejects %i points before sending commands', async (count) => {
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand');
    const points = Array.from({ length: count }, (_, i) => ({ actual: i + 1, reference: i + 1 }));
    await expect(writeUserCalibration(points, true)).rejects.toThrow('Two to fifteen');
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects close points before writing and reports partial write failures', async () => {
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand').mockResolvedValueOnce(encode(1)).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Disconnected'));
    await expect(writeUserCalibration([{ actual: 1, reference: 1 }, { actual: 1.05, reference: 2 }], true)).rejects.toThrow('at least 0.1');
    expect(send).not.toHaveBeenCalled();
    const result = writeUserCalibration([{ actual: 1, reference: 1 }, { actual: 2, reference: 2 }], true);
    const assertion = expect(result).rejects.toThrow('partially written');
    await vi.runAllTimersAsync();
    await assertion;
    expect(send.mock.calls.map((call) => call[2])).toEqual([0x92, 0x29, 0x3f]);
  });

  it('refuses to send commands on a non-BLE connection', async () => {
    TauriSutoAPI.getActiveTransport.mockReturnValue('USB');
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand');
    await expect(loadUserCalibration()).rejects.toThrow('BLE');
    expect(send).not.toHaveBeenCalled();
  });

  it('stops issuing commands if the dialog closes during a write', async () => {
    const controller = new AbortController();
    const send = vi.spyOn(TauriSutoAPI, 'sendCommand').mockImplementation(async (_cty, _scty, act) => {
      if (act === 0x92) return encode(1);
      controller.abort();
      return [];
    });
    const result = writeUserCalibration([{ actual: 1, reference: 1 }, { actual: 2, reference: 2 }], true, controller.signal);
    const assertion = expect(result).rejects.toThrow('partially written');
    await vi.runAllTimersAsync();
    await assertion;
    expect(send.mock.calls.map((call) => call[2])).toEqual([0x92, 0x29]);
  });
});
