/**
 * ReportCoverPage.jsx
 *
 * Printable Audit Cover Page (Page 1 of exported PDF), modeled on CAA's CoverPageForm.
 * Rendered off-screen for Tauri PDF capture and visible in browser `@media print`.
 */

import React from 'react';
import intl from 'react-intl-universal';
import { getBrandConfig } from '../../util/brand';

export default function ReportCoverPage({
  coverRef,
  reportTitle,
  reportSubtitle,
  fileName,
  startTimeStr,
  stopTimeStr,
  generatedAtStr,
  serviceCompany = {},
  customerCompany = {},
  commentTitle = '',
  commentBody = '',
}) {
  const hasServiceInfo = Boolean(
    serviceCompany.name || serviceCompany.address || serviceCompany.contact ||
    serviceCompany.phone || serviceCompany.email || serviceCompany.website
  );
  const hasCustomerInfo = Boolean(
    customerCompany.name || customerCompany.address || customerCompany.contact ||
    customerCompany.phone || customerCompany.email
  );
  const hasComment = Boolean((commentTitle && commentTitle.trim()) || (commentBody && commentBody.trim()));

  return (
    <div ref={coverRef} className="report-cover-page">
      {/* Top Brand Header */}
      <div className="cover-header-band">
        <div className="cover-title-block">
          <div className="cover-badge">{getBrandConfig().auditBadge}</div>
          <h1 className="cover-main-title">{reportTitle}</h1>
          <p className="cover-subtitle">{reportSubtitle}</p>
        </div>
        {serviceCompany.logoDataUrl && (
          <div className="cover-logo-box">
            <img src={serviceCompany.logoDataUrl} alt="Logo" className="cover-logo-img" />
          </div>
        )}
      </div>

      {/* Measurement Metadata Strip (2 rows x 2 columns) */}
      <div className="cover-meta-grid">
        <div className="cover-meta-item">
          <span className="cover-meta-label">{intl.get('COMP_COVER_SOURCE_FILE') || 'Recording File'}</span>
          <span className="cover-meta-value mono-num">{fileName || '—'}</span>
        </div>
        <div className="cover-meta-item">
          <span className="cover-meta-label">{intl.get('COMP_GENERATED_ON') || 'Generated on'}</span>
          <span className="cover-meta-value mono-num">{generatedAtStr}</span>
        </div>
        <div className="cover-meta-item">
          <span className="cover-meta-label">{intl.get('COMP_COVER_PERIOD_FROM') || 'Measurement From'}</span>
          <span className="cover-meta-value mono-num">{startTimeStr || '—'}</span>
        </div>
        <div className="cover-meta-item">
          <span className="cover-meta-label">{intl.get('COMP_COVER_PERIOD_TO') || 'Measurement To'}</span>
          <span className="cover-meta-value mono-num">{stopTimeStr || '—'}</span>
        </div>
      </div>

      {/* Executive Summary / Auditor Comments (Upper-middle area) */}
      {hasComment && (
        <div className="cover-comment-box">
          <div className="cover-comment-title">
            {commentTitle?.trim() || (intl.get('COMP_AUDITOR_COMMENTS') || 'Audit Summary & Comments')}
          </div>
          <div className="cover-comment-body">{commentBody}</div>
        </div>
      )}

      {/* Service Company & Customer Cards anchored at the bottom */}
      <div className="cover-parties-grid">
        <div className="cover-party-card">
          <div className="cover-party-title">
            {intl.get('COMP_SERVICE_COMPANY_LABEL') || 'Service / Audit Company'}
          </div>
          {hasServiceInfo ? (
            <div className="cover-party-rows">
              {serviceCompany.name && <div className="cover-party-name">{serviceCompany.name}</div>}
              {serviceCompany.address && <div>{serviceCompany.address}</div>}
              {serviceCompany.contact && <div><strong>{intl.get('COMP_RESPONSIBLE_PERSON') || 'Auditor'}:</strong> {serviceCompany.contact}</div>}
              {serviceCompany.phone && <div><strong>{intl.get('COMP_PHONE') || 'Phone'}:</strong> {serviceCompany.phone}</div>}
              {serviceCompany.email && <div><strong>{intl.get('COMP_EMAIL') || 'Email'}:</strong> {serviceCompany.email}</div>}
              {serviceCompany.website && <div><strong>{intl.get('COMP_WEBSITE') || 'Website'}:</strong> {serviceCompany.website}</div>}
            </div>
          ) : (
            <div className="cover-party-empty">—</div>
          )}
        </div>

        <div className="cover-party-card">
          <div className="cover-party-title">
            {intl.get('COMP_CUSTOMER_COMPANY_LABEL') || 'Customer'}
          </div>
          {hasCustomerInfo ? (
            <div className="cover-party-rows">
              {customerCompany.name && <div className="cover-party-name">{customerCompany.name}</div>}
              {customerCompany.address && <div>{customerCompany.address}</div>}
              {customerCompany.contact && <div><strong>{intl.get('COMP_CONTACT_PERSON') || 'Contact'}:</strong> {customerCompany.contact}</div>}
              {customerCompany.phone && <div><strong>{intl.get('COMP_PHONE') || 'Phone'}:</strong> {customerCompany.phone}</div>}
              {customerCompany.email && <div><strong>{intl.get('COMP_EMAIL') || 'Email'}:</strong> {customerCompany.email}</div>}
            </div>
          ) : (
            <div className="cover-party-empty">—</div>
          )}
        </div>
      </div>
    </div>
  );
}
