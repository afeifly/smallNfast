import React, { createRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AnalyzeTrendChart, { exportSvgElementToCanvas } from './AnalyzeTrendChart.jsx';
import { createDefaultCompressor } from '../../analysis/CompressorEngine.js';
import TestAPI from '../../api/TestAPI';

vi.mock('react-intl-universal', () => ({ default: { get: () => '' } }));
vi.mock('../../api/TestAPI', () => ({
  default: {
    getMeasurementData: vi.fn((id, start, _stop, _points, _mode, callback) => callback([{
      channel_id: id,
      measurementData: [[100, 80]],
      realStartTime: [start],
      pointInterval: [3600000],
    }])),
  },
}));

const start = 1700000000000;
const channels = [{ channel_id: 1, unit_in_ascii: 'm³/h', full_channel_name: 'Flow' }];
const selectedFlowChannelIds = [1];

function FlowChart({ onChange }) {
  const [threshold, setThreshold] = useState(20);
  return (
    <AnalyzeTrendChart
      mode="flow"
      channels={channels}
      selectedFlowChannelIds={selectedFlowChannelIds}
      startTimeMs={start}
      stopTimeMs={start + 3600000}
      leakThreshold={threshold}
      onChangeLeakThreshold={(value) => { setThreshold(value); onChange(value); }}
    />
  );
}

describe('AnalyzeTrendChart leak handle', () => {
  beforeEach(() => {
    class PointerEvent extends MouseEvent {
      constructor(type, init = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    vi.stubGlobal('PointerEvent', PointerEvent);
    TestAPI.getMeasurementData.mockClear();
  });

  describe('AnalyzeTrendChart curve colors', () => {
    afterEach(() => {
      cleanup();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it('updates distinct channels without reloading and preserves colors across modes and reorder', async () => {
      TestAPI.getMeasurementData.mockClear();
      const duplicatedChannels = [
        { channel_id: 1, unit_in_ascii: 'm³/h', full_channel_name: 'Same' },
        { channel_id: 2, unit_in_ascii: 'm³/h', full_channel_name: 'Same' },
      ];
      const flowIds = [1, 2];
      const chartRef = createRef();
      function ColorChart({ channelList }) {
        const [colors, setColors] = useState({});
        return (
          <AnalyzeTrendChart
            ref={chartRef}
            mode="flow"
            channels={channelList}
            selectedFlowChannelIds={flowIds}
            startTimeMs={start}
            stopTimeMs={start + 3600000}
            seriesColors={colors}
            onChangeSeriesColors={setColors}
          />
        );
      }

      const { container, rerender } = render(<ColorChart channelList={duplicatedChannels} />);
      const first = await screen.findByLabelText('Curve color: Same (1)');
      const second = await screen.findByLabelText('Curve color: Same (2)');
      await waitFor(() => expect(TestAPI.getMeasurementData).toHaveBeenCalledTimes(2));
      const originalSecond = second.getAttribute('data-color');

      // Open the Excalidraw-style Color Picker dialog and pick #ef4444
      fireEvent.click(first);
      const dialog = await screen.findByRole('dialog', { name: 'Color Picker' });
      const swatch = within(dialog).getByRole('radio', { name: '#ef4444' });
      fireEvent.click(swatch);
      fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await waitFor(() => expect(first).toHaveAttribute('data-color', '#ef4444'));
      expect(second).toHaveAttribute('data-color', originalSecond);
      expect(container.querySelector('svg path[stroke="#ef4444"]')).toBeInTheDocument();
      expect(TestAPI.getMeasurementData).toHaveBeenCalledTimes(2);

      const serializer = vi.spyOn(XMLSerializer.prototype, 'serializeToString');
      vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
      vi.stubGlobal('Image', class {
        set src(_value) { this.onload(); }
      });
      const dotColors = [];
      const ctx = {
        fillRect: vi.fn(), scale: vi.fn(), drawImage: vi.fn(),
        beginPath: vi.fn(), arc: vi.fn(), fillText: vi.fn(),
        measureText: (text) => ({ width: Array.from(text).length * 7 }),
      };
      ctx.fill = vi.fn(() => dotColors.push(ctx.fillStyle));
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
      const canvas = await chartRef.current.exportToCanvas();
      expect(serializer.mock.results[0].value).toContain('stroke="#ef4444"');
      expect(canvas.height).toBeGreaterThan(420 * 2);
      expect(ctx.fillText.mock.calls.map(([text]) => text)).toEqual(['Same', 'Same']);
      expect(dotColors).toEqual(['#ef4444', originalSecond]);
      expect(ctx.fillText.mock.calls.flat()).not.toContain('Reset colors');

      rerender(<ColorChart channelList={[duplicatedChannels[1], duplicatedChannels[0]]} />);
      await waitFor(() => expect(TestAPI.getMeasurementData).toHaveBeenCalledTimes(4));
      expect(screen.getByLabelText('Curve color: Same (1)')).toHaveAttribute('data-color', '#ef4444');
      expect(screen.getByLabelText('Curve color: Same (2)')).not.toHaveAttribute('data-color', '#ef4444');

      fireEvent.click(screen.getByRole('tab', { name: 'Stack Flow' }));
      await waitFor(() => expect(container.querySelector('svg path[fill="#ef4444"]')).toBeInTheDocument());
      fireEvent.click(screen.getByRole('tab', { name: 'Sorted Flow' }));
      await waitFor(() => expect(container.querySelector('svg path[stroke="#ef4444"]')).toBeInTheDocument());
      fireEvent.click(screen.getByRole('tab', { name: 'Compare' }));
      await waitFor(() => expect(screen.queryByLabelText('Curve color: Same (1)')).not.toBeInTheDocument());
      const periodName = container.querySelector('.atc-legend-item').textContent;
      ctx.fillText.mockClear();
      dotColors.length = 0;
      await chartRef.current.exportToCanvas();
      expect(ctx.fillText.mock.calls.map(([text]) => text)).toContain(periodName);
      expect(dotColors[0]).toBe('#00ac86');
      fireEvent.click(screen.getByRole('tab', { name: 'Trend' }));
      await screen.findByLabelText('Curve color: Same (1)');
      fireEvent.click(screen.getByRole('button', { name: 'Reset colors' }));
      expect(screen.getByLabelText('Curve color: Same (1)')).not.toHaveAttribute('data-color', '#ef4444');
      expect(screen.queryByRole('button', { name: 'Reset colors' })).not.toBeInTheDocument();
    });

    it('wraps long legend names within the exported canvas', async () => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ width: 600, height: 320 });
      vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
      vi.stubGlobal('Image', class {
        set src(_value) { this.onload(); }
      });
      const ctx = {
        fillRect: vi.fn(), scale: vi.fn(), drawImage: vi.fn(),
        beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), fillText: vi.fn(),
        measureText: (text) => ({ width: Array.from(text).length * 7 }),
      };
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
      const name = 'Long channel name '.repeat(12);
      const canvas = await exportSvgElementToCanvas(svg, 2, [
        { name: 'First', color: '#abcdef' },
        { name, color: '#123456' },
        { name: 'Last', color: '#fedcba' },
      ]);
      const calls = ctx.fillText.mock.calls;
      const longNameCalls = calls.slice(1, -1);
      expect(longNameCalls.map(([line]) => line).join('')).toBe(name);
      expect(longNameCalls.length).toBeGreaterThan(1);
      expect(longNameCalls[0][2]).toBeGreaterThan(calls[0][2]);
      expect(calls.at(-1)[2]).toBeGreaterThan(longNameCalls.at(-1)[2]);
      for (const [line, x, y] of calls) {
        expect(x + ctx.measureText(line).width).toBeLessThanOrEqual(600 - 12);
        expect(y).toBeLessThan(canvas.height / 2);
      }
    });

    it('keeps a compressor color when switching to its assigned flow channel', async () => {
      const comp = createDefaultCompressor();
      comp.setInputChannel(1);
      comp.hasPowerChannel = true;
      comp.Description = 'Machine';
      comp.flowChannelId = 2;
      comp.flowChannelUnit = 'm³/h';
      const sourceChannels = [
        { channel_id: 1, unit_in_ascii: 'kW' },
        { channel_id: 2, unit_in_ascii: 'm³/h' },
      ];
      function CompressorColorChart() {
        const [colors, setColors] = useState({});
        return (
          <AnalyzeTrendChart
            mode="compressor"
            compressors={[comp]}
            channels={sourceChannels}
            startTimeMs={start}
            stopTimeMs={start + 3600000}
            seriesColors={colors}
            onChangeSeriesColors={setColors}
          />
        );
      }

      render(<CompressorColorChart />);
      const colorBtn = await screen.findByLabelText('Curve color: Machine (1)');
      fireEvent.click(colorBtn);
      const dialog = await screen.findByRole('dialog', { name: 'Color Picker' });
      const hexBox = within(dialog).getByLabelText('Hex color');
      fireEvent.change(hexBox, { target: { value: '#123abc' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByLabelText('Curve color: Machine (1)')).toHaveAttribute('data-color', '#123abc'));
      fireEvent.click(screen.getByRole('button', { name: 'A/kW → Flow' }));
      await waitFor(() => expect(screen.getByLabelText('Curve color: Machine (1)')).toHaveAttribute('data-color', '#123abc'));
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('drags the separate handle and follows the pointer outside the plot', async () => {
    const onChange = vi.fn();
    const { container } = render(<FlowChart onChange={onChange} />);
    const handle = await screen.findByRole('slider', { name: 'Leakage Baseline' });
    expect(handle).toHaveTextContent('Leak');
    expect(handle).not.toHaveTextContent('↕');
    const svg = container.querySelector('svg');
    const line = container.querySelector('.atc-leak-line');
    const handleRect = handle.querySelector('.atc-leak-handle-body');
    const hitRect = handle.querySelector('.atc-leak-handle-hit');
    expect(Number(handleRect.getAttribute('x'))).toBeGreaterThan(Number(line.getAttribute('x2')));
    expect(Number(handleRect.getAttribute('width'))).toBeLessThanOrEqual(80);
    expect(Number(handleRect.getAttribute('height'))).toBeLessThanOrEqual(30);
    expect(Number(hitRect.getAttribute('height'))).toBeGreaterThanOrEqual(44);

    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 880, height: 320 });
    svg.setPointerCapture = vi.fn();
    svg.hasPointerCapture = () => true;
    svg.releasePointerCapture = vi.fn();

    const startY = 20 + Number(line.getAttribute('y1'));
    fireEvent.pointerDown(hitRect, { pointerId: 7, button: 0, clientY: startY });
    expect(svg.setPointerCapture).toHaveBeenCalledWith(7);
    fireEvent.pointerMove(svg, { pointerId: 7, clientY: 151 });
    expect(onChange).toHaveBeenLastCalledWith(54);
    expect(Number(line.getAttribute('y1'))).toBeCloseTo(131);
    expect(handle).toHaveAttribute('aria-valuenow', '54');

    fireEvent.pointerLeave(svg, { pointerId: 7 });
    fireEvent.pointerMove(svg, { pointerId: 7, clientY: -100 });
    expect(onChange).toHaveBeenLastCalledWith(108);
    fireEvent.pointerMove(svg, { pointerId: 7, clientY: 1000 });
    expect(onChange).toHaveBeenLastCalledWith(0);
    fireEvent.pointerUp(svg, { pointerId: 7 });
    expect(svg.releasePointerCapture).toHaveBeenCalledWith(7);
    let calls = onChange.mock.calls.length;
    fireEvent.pointerMove(svg, { pointerId: 7, clientY: 151 });
    expect(onChange).toHaveBeenCalledTimes(calls);

    const grabY = 20 + Number(handleRect.getAttribute('y')) + 10;
    fireEvent.pointerDown(handleRect, { pointerId: 8, button: 0, clientY: grabY });
    fireEvent.pointerMove(svg, { pointerId: 8, clientY: grabY });
    expect(onChange).toHaveBeenLastCalledWith(0);
    fireEvent.pointerCancel(svg, { pointerId: 8 });
    calls = onChange.mock.calls.length;
    fireEvent.pointerMove(svg, { pointerId: 8, clientY: 151 });
    expect(onChange).toHaveBeenCalledTimes(calls);
  });

  it('supports keyboard changes and keeps plot drag-to-zoom working', async () => {
    const onChange = vi.fn();
    const { container } = render(<FlowChart onChange={onChange} />);
    const handle = await screen.findByRole('slider', { name: 'Leakage Baseline' });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith(21.08);

    const svg = container.querySelector('svg');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 880, height: 320 });
    fireEvent.pointerDown(svg, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { clientX: 500, clientY: 100 });
    fireEvent.pointerUp(svg);
    expect(screen.getByRole('button', { name: 'Reset Zoom' })).toBeInTheDocument();
  });

  it('does not reload compressor waveforms when live report statistics change', async () => {
    const comp = createDefaultCompressor();
    comp.setInputChannel(1);
    comp.hasPowerChannel = true;
    comp.FullLoadAirDelivery = 100;
    const electricalChannels = [{ channel_id: 1, unit_in_ascii: 'kW', full_channel_name: 'Power' }];
    function CompressorChart() {
      const [compressors, setCompressors] = useState([comp]);
      const [threshold, setThreshold] = useState(20);
      return (
        <AnalyzeTrendChart
          mode="compressor"
          compressors={compressors}
          channels={electricalChannels}
          startTimeMs={start}
          stopTimeMs={start + 3600000}
          leakThreshold={threshold}
          onChangeLeakThreshold={(value) => {
            setThreshold(value);
            setCompressors((previous) => previous.map((c) => {
              const next = c.clone();
              next.TotalCost = value;
              return next;
            }));
          }}
        />
      );
    }

    render(<CompressorChart />);
    await screen.findByRole('button', { name: 'A/kW → Flow' });
    await waitFor(() => expect(TestAPI.getMeasurementData).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'A/kW → Flow' }));
    const handle = await screen.findByRole('slider', { name: 'Leakage Baseline' });
    await waitFor(() => expect(TestAPI.getMeasurementData).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    await waitFor(() => expect(handle).toHaveAttribute('aria-valuenow', '21.08'));
    expect(TestAPI.getMeasurementData).toHaveBeenCalledTimes(2);
  });
});
