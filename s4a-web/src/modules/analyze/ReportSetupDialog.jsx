/**
 * ReportSetupDialog.jsx
 *
 * Modal dialog for configuring PDF Audit Report options:
 *  - Global Service / Audit Company info & Logo (persisted across all CSD files)
 *  - Per-file Customer Company info & Auditor Comments
 *  - Toggles for Cover Page and Main Trend Graph Page
 */

import React, { useState, useRef } from 'react';
import intl from 'react-intl-universal';

import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Switch from '@mui/material/Switch';
import FormControlLabel from '@mui/material/FormControlLabel';

const EMPTY_COMPANY = { name: '', address: '', contact: '', phone: '', email: '', website: '', logoDataUrl: '' };
const EMPTY_CUSTOMER = { name: '', address: '', contact: '', phone: '', email: '' };

/**
 * Downscale an uploaded logo image to max 320x120 PNG dataURL so localStorage stays compact.
 */
function resizeLogoFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format.'));
      img.onload = () => {
        const maxW = 320;
        const maxH = 120;
        const scale = Math.min(1, maxW / img.width, maxH / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/png'));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export default function ReportSetupDialog({
  open,
  onClose,
  onSave,
  onExport,
  pdfOrientation = 'landscape',
  includeCoverPage = true,
  includeTrendGraph = true,
  serviceCompany = EMPTY_COMPANY,
  customerCompany = EMPTY_CUSTOMER,
  commentTitle = '',
  commentBody = '',
}) {
  const [orientation, setOrientation] = useState(pdfOrientation || 'landscape');
  const [coverEnabled, setCoverEnabled] = useState(Boolean(includeCoverPage));
  const [trendEnabled, setTrendEnabled] = useState(Boolean(includeTrendGraph));
  const [svc, setSvc] = useState({ ...EMPTY_COMPANY, ...(serviceCompany || {}) });
  const [cust, setCust] = useState({ ...EMPTY_CUSTOMER, ...(customerCompany || {}) });
  const [cTitle, setCTitle] = useState(commentTitle || '');
  const [cBody, setCBody] = useState(commentBody || '');
  const logoInputRef = useRef(null);

  const handleLogoSelected = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await resizeLogoFile(file);
      setSvc((prev) => ({ ...prev, logoDataUrl: dataUrl }));
    } catch (err) {
      if (window.showAppNotification) {
        window.showAppNotification(
          intl.get('COMP_REPORT_LOGO_UPLOAD') || 'Upload Logo',
          err?.message || String(err),
          'error'
        );
      }
    } finally {
      e.target.value = '';
    }
  };

  const buildPayload = () => ({
    pdfOrientation: orientation,
    includeCoverPage: coverEnabled,
    includeTrendGraph: trendEnabled,
    serviceCompany: svc,
    customerCompany: cust,
    commentTitle: cTitle,
    commentBody: cBody,
  });

  const handleConfirmExport = () => {
    const payload = buildPayload();
    if (onSave) onSave(payload);
    if (onClose) onClose();
    if (onExport) onExport(payload);
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle style={{ fontWeight: 800, color: '#0f172a' }}>
        {intl.get('COMP_REPORT_SETUP_TITLE') || 'PDF Report Setup (Cover & Trend Graph)'}
      </DialogTitle>
      <DialogContent dividers>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* PDF Layout & Page Inclusion Options */}
          <div style={{ display: 'flex', gap: '18px', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', padding: '12px 14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
            <div style={{ display: 'flex', gap: '18px', flexWrap: 'wrap', alignItems: 'center' }}>
              <FormControlLabel
                control={<Switch checked={coverEnabled} onChange={(e) => setCoverEnabled(e.target.checked)} color="primary" />}
                label={<span style={{ fontWeight: 700, fontSize: '13px', color: '#0f172a' }}>{intl.get('COMP_INCLUDE_COVER_PAGE') || 'Include Cover Page (Page 1)'}</span>}
              />
              <FormControlLabel
                control={<Switch checked={trendEnabled} onChange={(e) => setTrendEnabled(e.target.checked)} color="primary" />}
                label={<span style={{ fontWeight: 700, fontSize: '13px', color: '#0f172a' }}>{intl.get('COMP_INCLUDE_TREND_GRAPH') || 'Include Main Trend Graph Page (Page 2)'}</span>}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <select
                className="sidebar-input"
                value={orientation}
                onChange={(e) => setOrientation(e.target.value)}
                aria-label="PDF Orientation"
                style={{ width: 'auto', padding: '6px 10px', fontSize: '12px', fontWeight: 700, height: '34px', background: '#ffffff' }}
              >
                <option value="landscape">{intl.get('COMP_PDF_LANDSCAPE') || 'A4 Landscape (H)'}</option>
                <option value="portrait">{intl.get('COMP_PDF_PORTRAIT') || 'A4 Portrait (V)'}</option>
              </select>
            </div>
          </div>

          {/* Service / Audit Company (Global across all files) */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
              <span style={{ fontWeight: 800, fontSize: '12px', color: '#00ac86', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {intl.get('COMP_SERVICE_COMPANY_GLOBAL') || 'Service / Audit Company (Global)'}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  style={{ display: 'none' }}
                  onChange={handleLogoSelected}
                />
                {svc.logoDataUrl && (
                  <img
                    src={svc.logoDataUrl}
                    alt="Company Logo"
                    style={{ height: '28px', maxWidth: '100px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '2px', background: '#fff' }}
                  />
                )}
                <Button
                  size="small"
                  variant="outlined"
                  onClick={() => logoInputRef.current && logoInputRef.current.click()}
                  style={{ textTransform: 'none', fontSize: '11px', fontWeight: 700, borderColor: '#00ac86', color: '#00ac86' }}
                >
                  {intl.get('COMP_REPORT_LOGO_UPLOAD') || 'Upload Logo'}
                </Button>
                {svc.logoDataUrl && (
                  <Button
                    size="small"
                    onClick={() => setSvc((prev) => ({ ...prev, logoDataUrl: '' }))}
                    style={{ textTransform: 'none', fontSize: '11px', color: '#64748b' }}
                  >
                    {intl.get('COMP_REPORT_LOGO_CLEAR') || 'Remove'}
                  </Button>
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <TextField
                label={intl.get('COMP_COMPANY_NAME') || 'Company Name'}
                size="small"
                fullWidth
                value={svc.name}
                onChange={(e) => setSvc((prev) => ({ ...prev, name: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_RESPONSIBLE_PERSON') || 'Responsible / Auditor'}
                size="small"
                fullWidth
                value={svc.contact}
                onChange={(e) => setSvc((prev) => ({ ...prev, contact: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_ADDRESS') || 'Address'}
                size="small"
                fullWidth
                value={svc.address}
                onChange={(e) => setSvc((prev) => ({ ...prev, address: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_PHONE') || 'Phone'}
                size="small"
                fullWidth
                value={svc.phone}
                onChange={(e) => setSvc((prev) => ({ ...prev, phone: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_EMAIL') || 'Email'}
                size="small"
                fullWidth
                value={svc.email}
                onChange={(e) => setSvc((prev) => ({ ...prev, email: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_WEBSITE') || 'Website'}
                size="small"
                fullWidth
                value={svc.website}
                onChange={(e) => setSvc((prev) => ({ ...prev, website: e.target.value }))}
              />
            </div>
          </div>

          {/* Customer Company (Per-file) */}
          <div>
            <div style={{ fontWeight: 800, fontSize: '12px', color: '#334155', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '10px', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
              {intl.get('COMP_CUSTOMER_COMPANY') || 'Customer Information (This File)'}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <TextField
                label={intl.get('COMP_COMPANY_NAME') || 'Company Name'}
                size="small"
                fullWidth
                value={cust.name}
                onChange={(e) => setCust((prev) => ({ ...prev, name: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_CONTACT_PERSON') || 'Contact Person'}
                size="small"
                fullWidth
                value={cust.contact}
                onChange={(e) => setCust((prev) => ({ ...prev, contact: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_ADDRESS') || 'Address'}
                size="small"
                fullWidth
                value={cust.address}
                onChange={(e) => setCust((prev) => ({ ...prev, address: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_PHONE') || 'Phone'}
                size="small"
                fullWidth
                value={cust.phone}
                onChange={(e) => setCust((prev) => ({ ...prev, phone: e.target.value }))}
              />
              <TextField
                label={intl.get('COMP_EMAIL') || 'Email'}
                size="small"
                fullWidth
                value={cust.email}
                onChange={(e) => setCust((prev) => ({ ...prev, email: e.target.value }))}
              />
            </div>
          </div>

          {/* Auditor Comments / Summary */}
          <div>
            <div style={{ fontWeight: 800, fontSize: '12px', color: '#334155', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '10px', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
              {intl.get('COMP_AUDITOR_COMMENTS') || 'Audit Summary & Comments'}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <TextField
                label={intl.get('COMP_COMMENT_TITLE') || 'Summary Title'}
                size="small"
                fullWidth
                value={cTitle}
                onChange={(e) => setCTitle(e.target.value)}
                placeholder={intl.get('COMP_COMMENT_TITLE_PLACEHOLDER') || 'e.g. Executive Summary & Energy Saving Findings'}
              />
              <TextField
                label={intl.get('COMP_COMMENT_BODY') || 'Comments / Recommendations'}
                size="small"
                fullWidth
                multiline
                minRows={3}
                value={cBody}
                onChange={(e) => setCBody(e.target.value)}
                placeholder={intl.get('COMP_COMMENT_BODY_PLACEHOLDER') || 'Enter key findings, leakage observations, and optimization recommendations...'}
              />
            </div>
          </div>
        </div>
      </DialogContent>

      <DialogActions style={{ padding: '14px 20px' }}>
        <Button onClick={onClose}>{intl.get('CANCEL') || 'Cancel'}</Button>
        <Button
          variant="contained"
          color="primary"
          onClick={handleConfirmExport}
          style={{ fontWeight: 700, borderRadius: 'var(--brand-btn-radius, 6px)', background: 'var(--brand-primary, #00ac86)' }}
        >
          {intl.get('COMP_EXPORT_PDF') || 'Export PDF'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
