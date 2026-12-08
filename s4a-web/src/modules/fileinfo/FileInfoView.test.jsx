import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FileInfoDetails } from './FileInfoView.jsx';

vi.mock('react-intl-universal', () => ({ default: { get: () => '' } }));

describe('FileInfoDetails Data Studio shortcut', () => {
  afterEach(() => {
    cleanup();
  });

  const sampleInfo = {
    name: 'Demo.csd',
    start: 1700000000000,
    stop: 1700003600000,
    isCsv: false,
    isStdb: false,
    channels: [],
  };

  it('opens Data Studio only when Shift+Clicking the File Name', () => {
    const onOpenDataStudio = vi.fn();
    render(<FileInfoDetails fileInfo={sampleInfo} onOpenDataStudio={onOpenDataStudio} />);

    const fileNameEl = screen.getByText('Demo.csd');

    // Normal click must NOT open Data Studio
    fireEvent.click(fileNameEl, { shiftKey: false });
    expect(onOpenDataStudio).not.toHaveBeenCalled();

    // Shift + Click opens Data Studio
    fireEvent.click(fileNameEl, { shiftKey: true });
    expect(onOpenDataStudio).toHaveBeenCalledTimes(1);
  });

  it('does not open Data Studio on Shift+Click for STDB files', () => {
    const onOpenDataStudio = vi.fn();
    render(<FileInfoDetails fileInfo={{ ...sampleInfo, isStdb: true }} onOpenDataStudio={onOpenDataStudio} />);

    fireEvent.click(screen.getByText('Demo.csd'), { shiftKey: true });
    expect(onOpenDataStudio).not.toHaveBeenCalled();
  });
});
