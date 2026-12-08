import React, { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ChannelSetting from './ChannelSetting.jsx';

vi.mock('react-intl-universal', () => ({ default: { get: () => '' } }));

describe('ChannelSetting', () => {
  afterEach(() => {
    cleanup();
  });

  it('reuses ExcalidrawColorDialog with Visible switch and applies color + visibility', async () => {
    const ref = createRef();
    render(<ChannelSetting ref={ref} />);

    const channel = { id: 7, name: 'Main Pressure', color: '#00ac86', visible: true };
    ref.current.handleClickOpen(channel);

    const dialog = await screen.findByRole('dialog', { name: 'Color Picker' });
    expect(within(dialog).getByText('Main Pressure')).toBeInTheDocument();

    const visibleSwitch = within(dialog).getByRole('checkbox', { name: 'Visible' });
    expect(visibleSwitch).toBeChecked();

    fireEvent.click(within(dialog).getByRole('radio', { name: '#2563eb' }));
    fireEvent.click(visibleSwitch);
    expect(visibleSwitch).not.toBeChecked();

    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(channel.color).toBe('#2563eb');
    expect(channel.visible).toBe(false);
  });
});
