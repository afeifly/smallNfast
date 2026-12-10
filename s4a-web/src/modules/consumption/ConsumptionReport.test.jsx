import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ConsumptionReport from './ConsumptionReport.jsx';
import { runReport } from './ConsumptionEngine';

vi.mock('react-intl-universal', () => ({ default: { get: () => '' } }));

vi.mock('../../api/TestAPI', () => ({
  default: {
    getLoadedFileName: () => 'cons_test.csd',
    getChannels: (cb) => cb({
      logging_chs: [
        { channel_id: 1, unit_in_ascii: 'm³', logic_channel_description: 'Line A Flow', full_channel_name: 'Line A Flow' },
        { channel_id: 2, unit_in_ascii: 'm³', logic_channel_description: 'Line B Flow', full_channel_name: 'Line B Flow' },
      ],
    }),
    getConsumptionData: () => Promise.resolve([
      { timestampMs: new Date(2026, 0, 1, 0, 0, 0).getTime(), values: { 1: 100, 2: 50 } },
      { timestampMs: new Date(2026, 0, 1, 1, 0, 0).getTime(), values: { 1: 120, 2: 65 } },
    ]),
  },
}));

describe('ConsumptionReport bar colors', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('allows changing and resetting stacked bar colors via the shared Color Picker dialog', async () => {
    const { container } = render(<ConsumptionReport />);

    const colorBtn = await screen.findByRole('button', { name: 'Color Picker: Line A Flow' });
    fireEvent.click(colorBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Color Picker' });
    fireEvent.click(within(dialog).getByRole('radio', { name: '#ea580c' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Color Picker: Line A Flow' })).toHaveAttribute('data-color', '#ea580c');
    });
    expect(container.querySelector('svg g[fill="#ea580c"]')).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('s4a_consumption_colors_cons_test.csd'))).toEqual({
      ch_1: '#ea580c',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Reset colors' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Color Picker: Line A Flow' })).not.toHaveAttribute('data-color', '#ea580c');
    });
    expect(window.localStorage.getItem('s4a_consumption_colors_cons_test.csd')).toBeNull();
  });
});

describe('ConsumptionReport channel resolutions', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('attaches resolved channel resolutions to runReport columns', () => {
    const groups = [{ id: 'g1', name: 'Test', subChannelIds: [1, 2], mainChannelId: 3, needsSum: true }];
    const channels = [
      { channel_id: 1, unit_in_ascii: 'm³', resolution: 0, logic_channel_description: 'Ch 1' },
      { channel_id: 2, unit_in_ascii: 'm³', resolution: 3, logic_channel_description: 'Ch 2' },
      { channel_id: 3, unit_in_ascii: 'kWh', resolution: 0, logic_channel_description: 'Main kWh' },
    ];
    const startMs = new Date(2026, 0, 1, 0, 0, 0).getTime();
    const endMs = new Date(2026, 0, 1, 2, 0, 0).getTime();
    const rows = [
      { timestampMs: startMs, values: { 1: 100, 2: 50, 3: 200 } },
      { timestampMs: new Date(2026, 0, 1, 1, 0, 0).getTime(), values: { 1: 120, 2: 65.123, 3: 250 } },
    ];

    const report = runReport(groups, rows, channels, startMs, endMs, 'daily', 0.1, '$');
    expect(report.columns.find(c => c.key === 'ch_1').resolution).toBe(0);
    expect(report.columns.find(c => c.key === 'ch_2').resolution).toBe(3);
    expect(report.columns.find(c => c.key === 'sum_g1').resolution).toBe(3);
    expect(report.columns.find(c => c.key === 'main_3').resolution).toBe(0);
  });

  it('keeps each channel resolution in both bar chart tooltips and table values', async () => {
    const TestAPI = (await import('../../api/TestAPI')).default;
    const origGetChannels = TestAPI.getChannels;
    const origGetData = TestAPI.getConsumptionData;

    TestAPI.getChannels = (cb) => cb({
      logging_chs: [
        { channel_id: 1, unit_in_ascii: 'm³', resolution: 0, logic_channel_description: 'Line A Flow', full_channel_name: 'Line A Flow' },
        { channel_id: 2, unit_in_ascii: 'm³', resolution: 3, logic_channel_description: 'Line B Flow', full_channel_name: 'Line B Flow' },
      ],
    });
    TestAPI.getConsumptionData = () => Promise.resolve([
      { timestampMs: new Date(2026, 0, 1, 0, 0, 0).getTime(), values: { 1: 100, 2: 50 } },
      { timestampMs: new Date(2026, 0, 1, 1, 0, 0).getTime(), values: { 1: 120, 2: 65.123 } },
    ]);

    try {
      const { container } = render(<ConsumptionReport />);
      await screen.findByRole('button', { name: 'Color Picker: Line A Flow' });

      // Table values: Ch1 (res 0 -> '20'), Ch2 (res 3 -> '15.123'), Sum (res 3 -> '35.123')
      const tables = container.querySelectorAll('table.report-table');
      expect(tables.length).toBeGreaterThan(0);
      const interactiveTable = tables[0];
      const dataCells = Array.from(interactiveTable.querySelectorAll('tbody tr:first-child td')).map(td => td.textContent.trim());
      expect(dataCells).toEqual(['2026-01-01', '20', '15.123', '35.123']);

      const totalCells = Array.from(interactiveTable.querySelectorAll('tr.footer-total-row td')).map(td => td.textContent.trim());
      expect(totalCells).toEqual(['Total Sum', '20', '15.123', '35.123']);

      // Bar chart tooltips: hover first rect (Ch 1, res 0 -> '20 m³') and second series rect (Ch 2, res 3 -> '15.123 m³')
      const interactiveChart = container.querySelector('.chart-card:not(.print-only *)');
      const rects = interactiveChart.querySelectorAll('svg.d3-chart-svg rect');
      expect(rects.length).toBe(2);

      fireEvent.mouseOver(rects[0]);
      const tooltip = interactiveChart.querySelector('.d3-tooltip');
      expect(tooltip.textContent).toContain('20 m³');

      fireEvent.mouseOver(rects[1]);
      expect(tooltip.textContent).toContain('15.123 m³');
    } finally {
      TestAPI.getChannels = origGetChannels;
      TestAPI.getConsumptionData = origGetData;
    }
  });
});
