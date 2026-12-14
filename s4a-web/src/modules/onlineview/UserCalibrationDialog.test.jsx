import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import UserCalibrationDialog from './UserCalibrationDialog';
import * as calibration from './userCalibration';

vi.mock('./userCalibration', () => ({
  loadUserCalibration: vi.fn(),
  readCalibrationFlow: vi.fn(),
  setUserCalibrationEnabled: vi.fn(),
  writeUserCalibration: vi.fn(),
}));

afterEach(() => vi.resetAllMocks());

describe('user calibration dialog', () => {
  it('only closes with the Close button, not Escape or the backdrop', async () => {
    calibration.loadUserCalibration.mockResolvedValue({
      unitIndex: 14, unit: 'Sm³/h', bidirectional: false, enabled: false, points: [],
    });
    calibration.readCalibrationFlow.mockResolvedValue(30);
    const close = vi.fn();
    render(<UserCalibrationDialog onClose={close} />);
    await screen.findByText('30.0');
    const dialog = screen.getByRole('dialog', { name: 'User Calibration' });
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape', keyCode: 27 });
    const backdrop = dialog.closest('.MuiDialog-root').querySelector('.MuiBackdrop-root');
    fireEvent.click(backdrop);
    expect(close).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('allows adding the fifteenth point and prevents adding more', async () => {
    calibration.loadUserCalibration.mockResolvedValue({
      unitIndex: 14, unit: 'Sm³/h', bidirectional: false, enabled: false,
      points: Array.from({ length: 14 }, (_, i) => ({ actual: i + 1, reference: i + 1 })),
    });
    calibration.readCalibrationFlow.mockResolvedValue(30);
    render(<UserCalibrationDialog onClose={vi.fn()} />);
    await screen.findByText('30.0');
    const add = screen.getByRole('button', { name: 'Add point' });
    expect(add).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Reference flow (Sm³/h)'), { target: { value: '36' } });
    fireEvent.click(add);
    expect(screen.getAllByRole('row')).toHaveLength(16);
    expect(add).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save to device' })).toBeEnabled();
  });

  it('stages edited points and the switch, then writes only after confirmation', async () => {
    calibration.loadUserCalibration.mockResolvedValue({
      unitIndex: 14, unit: 'Sm³/h', bidirectional: false, enabled: false,
      points: [{ actual: 10, reference: 12 }, { actual: 20, reference: 24 }],
    });
    calibration.readCalibrationFlow.mockResolvedValue(30);
    calibration.writeUserCalibration.mockResolvedValue();
    const close = vi.fn();
    render(<UserCalibrationDialog onClose={close} />);
    await screen.findByText('30.0');
    fireEvent.change(screen.getByLabelText('Reference flow (Sm³/h)'), { target: { value: '36' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add point' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Apply user calibration' }));
    expect(calibration.setUserCalibrationEnabled).not.toHaveBeenCalled();
    expect(screen.getByText('This selection will be applied when the points are saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save to device' }));
    const confirm = screen.getByRole('dialog', { name: 'Confirm' });
    expect(calibration.writeUserCalibration).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(calibration.writeUserCalibration).toHaveBeenCalledWith([
      { actual: 10, reference: 12 }, { actual: 20, reference: 24 }, { actual: 30, reference: 36 },
    ], true, expect.any(AbortSignal)));
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
    expect(calibration.setUserCalibrationEnabled).not.toHaveBeenCalled();
  });

  it('requires a reload after an uncertain write failure', async () => {
    calibration.loadUserCalibration.mockResolvedValue({
      unitIndex: 14, unit: 'Sm³/h', bidirectional: false, enabled: false,
      points: [{ actual: 10, reference: 12 }, { actual: 20, reference: 24 }],
    });
    calibration.readCalibrationFlow.mockResolvedValue(30);
    calibration.writeUserCalibration.mockRejectedValue(new Error('Calibration may have been partially written.'));
    render(<UserCalibrationDialog onClose={vi.fn()} />);
    await screen.findByText('30.0');
    fireEvent.click(screen.getByRole('button', { name: 'Save to device' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirm' })).getByRole('button', { name: 'OK' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('partially written');
    expect(screen.getByRole('button', { name: 'Save to device' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reload device data' })).toBeInTheDocument();
  });
});
