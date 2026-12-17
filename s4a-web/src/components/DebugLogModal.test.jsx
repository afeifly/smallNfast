import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import intl from 'react-intl-universal';
import TauriSutoAPI from '../api/TauriSutoAPI';
import localesEn from '../locales/en-US';
import DebugLogModal from './DebugLogModal';
import { createCommandLog, formatCommandLog } from '../api/commandLog';

const entries = [
  { id: 1, timestamp: '2026-12-15 11:00:00', level: 'INFO', tag: 'APP', message: 'Oldest info' },
  { id: 2, timestamp: '2026-12-15 11:00:01', level: 'ERROR', tag: 'BLE_RX', message: 'Earlier error' },
  { id: 3, timestamp: '2026-12-15 11:00:02', level: 'ERROR', tag: 'BLE_RX', message: 'Newest error' },
];

const messages = (container) => Array.from(
  container.querySelectorAll('.log-message'),
  (element) => element.textContent
);

describe('diagnostic log ordering', () => {
  beforeEach(async () => {
    await intl.init({
      currentLocale: 'en-US',
      locales: { 'en-US': localesEn },
    });
    vi.spyOn(TauriSutoAPI, 'getLogFilePath').mockResolvedValue('');
    vi.spyOn(TauriSutoAPI, 'getLogs').mockResolvedValue(Object.freeze([...entries]));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows newest entries first, including when filtered or searched', async () => {
    const { container } = render(<DebugLogModal isOpen onClose={vi.fn()} />);
    await screen.findByText('Newest error');
    expect(messages(container)).toEqual(['Newest error', 'Earlier error', 'Oldest info']);

    fireEvent.click(screen.getByRole('button', { name: localesEn.DBG_FILTER_ERROR }));
    expect(messages(container)).toEqual(['Newest error', 'Earlier error']);

    fireEvent.change(screen.getByPlaceholderText(localesEn.DBG_SEARCH_PLACEHOLDER), {
      target: { value: 'Earlier' },
    });
    expect(messages(container)).toEqual(['Earlier error']);
  });

  it('follows new entries at the top only while auto-scroll is enabled', async () => {
    vi.useFakeTimers();
    TauriSutoAPI.getLogs
      .mockResolvedValueOnce(entries.slice(0, 1))
      .mockResolvedValueOnce(entries.slice(0, 2));
    let container;
    await act(async () => {
      ({ container } = render(<DebugLogModal isOpen onClose={vi.fn()} />));
    });
    const consoleElement = container.querySelector('.debug-log-console');
    Object.defineProperty(consoleElement, 'scrollHeight', { configurable: true, value: 1000 });
    consoleElement.scrollTop = 120;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(messages(container)).toEqual(['Earlier error', 'Oldest info']);
    expect(consoleElement.scrollTop).toBe(0);

    fireEvent.click(screen.getByRole('checkbox', { name: localesEn.DBG_AUTOSCROLL }));
    consoleElement.scrollTop = 80;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(messages(container)).toEqual(['Newest error', 'Earlier error', 'Oldest info']);
    expect(consoleElement.scrollTop).toBe(80);

    fireEvent.click(screen.getByRole('checkbox', { name: localesEn.DBG_AUTOSCROLL }));
    expect(consoleElement.scrollTop).toBe(0);
  });

  it('correlates out-of-order results, shows full failure bytes, and copies only visible commands', async () => {
    const failed = createCommandLog([1, 7, 3, 1, 2, 0xf2, 0]);
    const successful = createCommandLog([1, 7, 1, 0xff, 3, 0xf5, 0]);
    const entry = (id, command) => ({
      ...entries[0], id, tag: 'COMMAND', command, message: formatCommandLog(command),
    });
    TauriSutoAPI.getLogs.mockResolvedValue([
      ...entries,
      entry(4, failed),
      entry(5, successful),
      entry(6, { ...successful, status: 'SUCCESS', tx: [], send_state: 'SENT' }),
      entry(7, { ...failed, status: 'FAILED', send_state: 'SENT', rx: [1, 9, 0x3e], error: 'Response timeout (partial response)' }),
      entry(8, failed),
    ]);
    const writeText = vi.fn().mockResolvedValue();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { container } = render(<DebugLogModal isOpen onClose={vi.fn()} />);
    await screen.findByText('Newest error');
    fireEvent.click(screen.getByRole('button', { name: 'Commands Only' }));

    expect(messages(container)).toEqual(['GET_SERIAL_NUMBER', 'GET_LOG_RECORDED_COUNT']);
    const rows = container.querySelectorAll('.command-log-line');
    expect(rows[0]).toHaveTextContent('SUCCESS');
    expect(rows[0].querySelector('.command-failure')).toBeNull();
    expect(rows[1]).toHaveTextContent('FAILED');
    expect(rows[1]).toHaveTextContent('01 07 03 01 02 F2 00');
    expect(rows[1]).toHaveTextContent('01 09 3E');
    expect(rows[1]).toHaveTextContent('Response timeout (partial response)');
    expect(screen.queryByText('RUNNING')).toBeNull();

    fireEvent.change(screen.getByPlaceholderText(localesEn.DBG_SEARCH_PLACEHOLDER), {
      target: { value: '01 09 3E' },
    });
    expect(messages(container)).toEqual(['GET_LOG_RECORDED_COUNT']);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy All' }));
    });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(
      'GET_LOG_RECORDED_COUNT FAILED\nTX: 01 07 03 01 02 F2 00\nRX: 01 09 3E\nReason: Response timeout (partial response)'
    ));
    expect(writeText.mock.calls[0][0]).not.toContain('GET_SERIAL_NUMBER');
  });

  it.each([
    ['NOT_SENT', 'Not sent'],
    ['UNCONFIRMED', 'Transmission not confirmed'],
  ])('updates running commands and distinguishes %s from no response', async (sendState, label) => {
    vi.useFakeTimers();
    const command = createCommandLog([1, 7, 0xaa, 0xbb, 0xcc, 0, 0]);
    const initial = { ...entries[0], tag: 'COMMAND', command, message: formatCommandLog(command) };
    const finished = { ...command, status: 'FAILED', send_state: sendState, error: 'Device disconnected' };
    TauriSutoAPI.getLogs
      .mockResolvedValueOnce([initial])
      .mockResolvedValue([{ ...initial, id: 2, command: finished, message: formatCommandLog(finished) }]);
    await act(async () => {
      render(<DebugLogModal isOpen onClose={vi.fn()} />);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Commands Only' }));
    expect(screen.getByText('RUNNING')).toBeInTheDocument();
    expect(screen.getByText('UNKNOWN_COMMAND (AA BB CC)')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.queryByText('RUNNING')).toBeNull();
    expect(screen.getByText('FAILED')).toBeInTheDocument();
    expect(screen.getByText(new RegExp(label))).toBeInTheDocument();
    expect(screen.getByText('No response')).toBeInTheDocument();
  });

  it('renders structured command events from the browser log bridge with distinct entry IDs', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('__TAURI_INTERNALS__', undefined);
    vi.stubGlobal('__S4A_LAN_BRIDGE__', false);
    TauriSutoAPI.getLogs.mockRestore();
    const previousLogs = window._mockSutoLogs;
    window._mockSutoLogs = [];
    try {
      const command = createCommandLog([1, 7, 3, 1, 2, 0xf2, 0]);
      await TauriSutoAPI.logClientEvent('INFO', 'COMMAND', formatCommandLog(command), command);
      const finished = { ...command, status: 'FAILED', send_state: 'SENT', error: 'Response timeout' };
      await TauriSutoAPI.logClientEvent('ERROR', 'COMMAND', formatCommandLog(finished), finished);
      const logged = await TauriSutoAPI.getLogs();
      expect(new Set(logged.map(entry => entry.id)).size).toBe(2);
      await act(async () => {
        render(<DebugLogModal isOpen onClose={vi.fn()} />);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Commands Only' }));
      expect(screen.getAllByText('GET_LOG_RECORDED_COUNT')).toHaveLength(1);
      expect(screen.getByText('FAILED')).toBeInTheDocument();
      expect(screen.getByText('01 07 03 01 02 F2 00')).toBeInTheDocument();
      expect(screen.getByText('No response')).toBeInTheDocument();
    } finally {
      window._mockSutoLogs = previousLogs;
    }
  });

  it.each([
    ['2026-12-17T02:39:04.392Z', -480, '2026-12-17 10:39:04.392 +08:00'],
    ['2026-12-31T20:39:04.392Z', -480, '2027-01-01 04:39:04.392 +08:00'],
    ['2026-12-17T02:39:04.392Z', 210, '2026-12-16 23:09:04.392 -03:30'],
    ['2026-12-17T02:39:04.392Z', 0, '2026-12-17 02:39:04.392 +00:00'],
  ])('shows and copies browser log timestamps in local time for %s with offset %i', async (instant, offset, expected) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(offset);
    vi.stubGlobal('__TAURI_INTERNALS__', undefined);
    vi.stubGlobal('__S4A_LAN_BRIDGE__', false);
    TauriSutoAPI.getLogs.mockRestore();
    const writeText = vi.fn().mockResolvedValue();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const previousLogs = window._mockSutoLogs;
    window._mockSutoLogs = [];
    try {
      await TauriSutoAPI.logClientEvent('INFO', 'TEST', 'Local timestamp');
      expect((await TauriSutoAPI.getLogs())[0].timestamp).toBe(expected);
      await act(async () => {
        render(<DebugLogModal isOpen onClose={vi.fn()} />);
      });
      expect(screen.getByText(expected)).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy All' }));
      });
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining(`[${expected}]`));
    } finally {
      window._mockSutoLogs = previousLogs;
    }
  });
});
