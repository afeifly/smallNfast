import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ConsumptionReport from './ConsumptionReport.jsx';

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
