import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CompressorAnalyze from './CompressorAnalyze.jsx';
import { _resetStoreForTests, getAnalysisState } from '../../analysis/AnalysisStore.js';
import TauriSutoAPI from '../../api/TauriSutoAPI.js';

vi.mock('react-intl-universal', () => ({ default: { get: () => '' } }));
vi.mock('./AnalyzeTrendChart.jsx', () => ({
  default: ({ seriesColors, onChangeSeriesColors }) => (
    <div>
      <span>Trend chart</span>
      <span data-testid="saved-curve-color">{seriesColors['channel:1'] || 'default'}</span>
      <button onClick={() => onChangeSeriesColors({ 'channel:1': '#123456' })}>Set test color</button>
      <button onClick={() => onChangeSeriesColors({})}>Reset test colors</button>
    </div>
  ),
}));
vi.mock('../../api/TestAPI', () => ({
  default: {
    isFileLoaded: () => true,
    getLoadedFileName: () => 'test.csd',
    getFileTimeRange: () => ({ start: 1700000000000, stop: 1700000060000 }),
    getChannels: (callback) => callback({
      logging_chs: [
        { channel_id: 1, unit_in_ascii: 'kW', full_channel_name: 'Compressor A', min: 0, max: 20 },
        { channel_id: 2, unit_in_ascii: 'm³/h', full_channel_name: 'Flow', min: 0, max: 100 },
        { channel_id: 3, unit_in_ascii: 'kW', full_channel_name: 'Shared', min: 0, max: 20 },
        { channel_id: 4, unit_in_ascii: 'kW', full_channel_name: 'Shared', min: 0, max: 20 },
      ],
    }),
    getSampleRate: () => 1,
    getNumOfSamples: () => 2,
    getTablePage: (_page, _size, _ids, callback) => callback({
      rows: [
        { timestampMs: 1700000000000, values: { 1: 20, 2: 100, 3: 10, 4: 5 } },
        { timestampMs: 1700000001000, values: { 1: 20, 2: 100, 3: 10, 4: 5 } },
      ],
    }),
  },
}));

describe('CompressorAnalyze', () => {
  beforeEach(() => {
    localStorage.clear();
    _resetStoreForTests();
  });

  afterEach(() => {
    cleanup();
    _resetStoreForTests();
  });

  it('renders the missing FAD notice and opens compressor settings from it', async () => {
    render(<CompressorAnalyze />);

    const notice = await screen.findByText(/fixed-speed compressor\(s\) have Air Delivery/);
    expect(screen.queryByRole('button', { name: 'Export JSON' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import JSON' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeInTheDocument();
    fireEvent.click(within(notice.parentElement).getByRole('button', { name: 'Configure Compressors' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Compressor A')).toBeInTheDocument();
  });

  it('switches analysis modes without using the removed preview state', async () => {
    const { container } = render(<CompressorAnalyze />);
    await screen.findByText(/fixed-speed compressor\(s\) have Air Delivery/);

    fireEvent.change(container.querySelector('select.sidebar-input'), { target: { value: 'flow' } });

    expect(screen.queryByText(/fixed-speed compressor\(s\) have Air Delivery/)).not.toBeInTheDocument();
    expect(container.querySelector('select.sidebar-input')).toHaveValue('flow');
  });

  it('persists and restores curve colors for the current file, including reset', async () => {
    const { unmount } = render(<CompressorAnalyze />);
    await screen.findByText(/fixed-speed compressor\(s\) have Air Delivery/);
    fireEvent.click(screen.getByRole('button', { name: 'Set test color' }));
    expect(screen.getByTestId('saved-curve-color')).toHaveTextContent('#123456');
    expect(getAnalysisState('test.csd').curveColors).toEqual({ 'channel:1': '#123456' });
    expect(getAnalysisState('another.csd')).toBeNull();

    unmount();
    render(<CompressorAnalyze />);
    await screen.findByText(/fixed-speed compressor\(s\) have Air Delivery/);
    expect(screen.getByTestId('saved-curve-color')).toHaveTextContent('#123456');
    fireEvent.click(screen.getByRole('button', { name: 'Reset test colors' }));
    expect(screen.getByTestId('saved-curve-color')).toHaveTextContent('default');
    expect(getAnalysisState('test.csd').curveColors).toEqual({});
  });

  it('keeps independently renamed compressors and unselected configurations after recomputation', async () => {
    const { unmount } = render(<CompressorAnalyze />);
    const notice = await screen.findByText(/fixed-speed compressor\(s\) have Air Delivery/);
    fireEvent.click(within(notice.parentElement).getByRole('button', { name: 'Configure Compressors' }));

    let dialog = await screen.findByRole('dialog');
    let entries = dialog.querySelectorAll('.comp-list-btn');
    expect(entries).toHaveLength(3);
    fireEvent.click(entries[0]);
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'First machine' } });
    fireEvent.click(entries[1]);
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'Second machine' } });
    fireEvent.click(entries[2]);
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'Excluded machine' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Include in analysis' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Configurations' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await screen.findAllByText('First machine');
    const energyLabel = screen.getByText(/^Energy Cost/);
    fireEvent.change(energyLabel.closest('.sidebar-input-group').querySelector('input[type="number"]'), {
      target: { value: '0.25' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Configure Compressors' })[0]);
    dialog = await screen.findByRole('dialog');
    entries = dialog.querySelectorAll('.comp-list-btn');
    expect(Array.from(entries, (entry) => entry.textContent)).toEqual([
      expect.stringContaining('First machine'),
      expect.stringContaining('Second machine'),
      expect.stringContaining('Excluded machine'),
    ]);
    fireEvent.click(entries[2]);
    expect(within(dialog).getByRole('checkbox', { name: 'Include in analysis' })).not.toBeChecked();
    expect(getAnalysisState('test.csd').compressors.map((c) => [c.getInputChannelId(), c.Description, c.Selected])).toEqual([
      [1, 'First machine', true],
      [3, 'Second machine', true],
      [4, 'Excluded machine', false],
    ]);

    unmount();
    render(<CompressorAnalyze />);
    await screen.findAllByText('First machine');
    fireEvent.click(screen.getAllByRole('button', { name: 'Configure Compressors' })[0]);
    dialog = await screen.findByRole('dialog');
    expect(Array.from(dialog.querySelectorAll('.comp-list-btn'), (entry) => entry.textContent)).toEqual([
      expect.stringContaining('First machine'),
      expect.stringContaining('Second machine'),
      expect.stringContaining('Excluded machine'),
    ]);
  });

  it('normalizes multi-compressor donut percentages to 100% and exports CSV with descriptions + Total row', async () => {
    const saveSpy = vi.spyOn(TauriSutoAPI, 'saveBinaryFile').mockResolvedValue('/tmp/compressor-analysis.csv');

    try {
      const { container } = render(<CompressorAnalyze />);
      await screen.findByText(/fixed-speed compressor\(s\) have Air Delivery/);

      // Donut chart percentages across 3 compressors must sum to 100.0% (not 300.0%)
      await waitFor(() => {
        const pctMatches = Array.from(container.querySelectorAll('svg text'))
          .map((el) => el.textContent || '')
          .map((txt) => txt.match(/\(([0-9.]+)%\)/))
          .filter(Boolean)
          .map((m) => parseFloat(m[1]));
        expect(pctMatches.length).toBeGreaterThan(0);
        const pctSum = pctMatches.reduce((a, b) => a + b, 0);
        expect(pctSum).toBeCloseTo(100, 0);
      });

      // Export CSV must include compressor descriptions and Total row
      fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
      await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
      const [filename, bytes] = saveSpy.mock.calls[0];
      expect(filename).toBe('compressor-analysis.csv');
      const csvText = new TextDecoder().decode(bytes);
      expect(csvText).toContain('"Compressor A"');
      expect(csvText).toContain('"Total"');
    } finally {
      saveSpy.mockRestore();
    }
  });

  it('renders VFD 4-point SVG curve preview with single-unit flow labels', async () => {
    render(<CompressorAnalyze />);
    const notice = await screen.findByText(/fixed-speed compressor\(s\) have Air Delivery/);
    fireEvent.click(within(notice.parentElement).getByRole('button', { name: 'Configure Compressors' }));

    const dialog = await screen.findByRole('dialog');
    // Switch first compressor to Variable Frequency
    const typeSelect = within(dialog).getByText('Load / Unload');
    fireEvent.mouseDown(typeSelect);
    fireEvent.click(await screen.findByRole('option', { name: 'Variable Frequency' }));

    const previewSvg = dialog.querySelector('.vf-curve-preview-svg');
    expect(previewSvg).not.toBeNull();
    expect(previewSvg.querySelectorAll('circle')).toHaveLength(4);
    expect(within(dialog).getByLabelText('Min Flow (m³/h)')).toBeInTheDocument();
  });
});
