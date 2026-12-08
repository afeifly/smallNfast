import React, { useEffect, useState } from 'react';
import intl from 'react-intl-universal';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import Switch from '@mui/material/Switch';
import './ExcalidrawColorDialog.css';

export const CURATED_PALETTE_COLORS = [
  '#1e293b', '#00ac86', '#2563eb', '#0891b2', '#65a30d',
  '#f59e0b', '#ea580c', '#ef4444', '#ec4899', '#8b5cf6',
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Compact Excalidraw-style color picker dialog with curated quick swatches
 * and a custom hex / native color-input row. Reusable across trend curves,
 * bar charts, and other visualizations.
 */
export default function ExcalidrawColorDialog({
  open = false,
  color = '#00ac86',
  label = '',
  title = '',
  showVisible = false,
  visible = true,
  onClose,
  onApply,
}) {
  const [draftColor, setDraftColor] = useState('#00ac86');
  const [hexInput, setHexInput] = useState('#00ac86');
  const [draftVisible, setDraftVisible] = useState(true);

  useEffect(() => {
    if (!open) return;
    const init = HEX_COLOR_RE.test(color || '') ? color.toLowerCase() : '#00ac86';
    setDraftColor(init);
    setHexInput(init);
    setDraftVisible(visible !== false);
  }, [open, color, visible]);

  const dialogTitle = title || intl.get('COLOR_PICKER') || 'Color Picker';
  const customLabel = intl.get('PS_VIEW_COLOR_CUSTOM') || 'Custom';

  return (
    <Dialog
      maxWidth="xs"
      open={Boolean(open)}
      onClose={onClose}
      PaperProps={{ style: { borderRadius: '12px', minWidth: '264px' } }}
    >
      <DialogTitle className="dialog-title" style={{ fontSize: '15px', paddingBottom: '8px' }}>
        {dialogTitle}
      </DialogTitle>
      <DialogContent style={{ paddingTop: '6px', paddingBottom: '10px' }}>
        {label && (
          <div className="excalidraw-color-series">
            {label}
          </div>
        )}

        <div className="excalidraw-swatch-grid" role="radiogroup" aria-label={dialogTitle}>
          {CURATED_PALETTE_COLORS.map((swatch) => {
            const isSelected = draftColor.toLowerCase() === swatch.toLowerCase();
            return (
              <button
                key={swatch}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-label={swatch}
                data-color={swatch}
                className={`excalidraw-swatch-btn ${isSelected ? 'selected' : ''}`}
                style={{ backgroundColor: swatch }}
                onClick={() => {
                  setDraftColor(swatch);
                  setHexInput(swatch);
                }}
              />
            );
          })}
        </div>

        <div className="excalidraw-color-divider" />

        <div className="excalidraw-custom-row">
          <span className="excalidraw-custom-label">{customLabel}</span>
          <label className="excalidraw-custom-swatch-wrap" title={customLabel}>
            <span className="excalidraw-custom-swatch-preview" style={{ backgroundColor: draftColor }} />
            <input
              type="color"
              aria-label={customLabel}
              value={HEX_COLOR_RE.test(draftColor) ? draftColor : '#00ac86'}
              onChange={(e) => {
                const next = e.target.value.toLowerCase();
                setDraftColor(next);
                setHexInput(next);
              }}
            />
          </label>
          <input
            type="text"
            className="excalidraw-hex-input"
            aria-label="Hex color"
            maxLength={7}
            value={hexInput}
            onChange={(e) => {
              let raw = e.target.value.trim();
              if (raw && !raw.startsWith('#')) raw = `#${raw}`;
              setHexInput(raw);
              if (HEX_COLOR_RE.test(raw)) {
                setDraftColor(raw.toLowerCase());
              }
            }}
          />
        </div>

        {showVisible && (
          <>
            <div className="excalidraw-color-divider" />
            <div className="excalidraw-custom-row">
              <span className="excalidraw-custom-label">
                {intl.get('VISIBLE') || 'Visible'}
              </span>
              <Switch
                color="primary"
                size="small"
                checked={draftVisible}
                inputProps={{ 'aria-label': intl.get('VISIBLE') || 'Visible' }}
                onChange={(e) => setDraftVisible(e.target.checked)}
              />
            </div>
          </>
        )}
      </DialogContent>
      <DialogActions className="dialog-footer" style={{ paddingTop: '6px' }}>
        <Button onClick={onClose}>
          {intl.get('CANCEL') || 'Cancel'}
        </Button>
        <Button
          color="primary"
          variant="contained"
          disabled={!HEX_COLOR_RE.test(draftColor)}
          onClick={() => {
            if (HEX_COLOR_RE.test(draftColor) && onApply) {
              onApply(draftColor.toLowerCase(), draftVisible);
            }
            if (onClose) onClose();
          }}
        >
          {intl.get('OK') || 'OK'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
