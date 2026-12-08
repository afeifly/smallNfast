import { isBasicMode } from './buildMode.js';

let _testOverrideOem = null;

export function setOemForTesting(oem) {
  _testOverrideOem = oem;
}

export function getOem() {
  if (_testOverrideOem !== null) {
    return ['atlas', 'atlascopco'].includes(String(_testOverrideOem).toLowerCase()) ? 'atlas' : 'suto';
  }
  const raw = (
    (typeof import.meta !== 'undefined' && import.meta.env && (
      import.meta.env.VITE_OEM ||
      import.meta.env.OEM ||
      (import.meta.env.MODE === 'atlas' || import.meta.env.MODE === 'atlascopco' ? 'atlas' : '')
    )) ||
    (typeof __OEM__ !== 'undefined' ? __OEM__ : '') ||
    'suto'
  );
  return ['atlas', 'atlascopco'].includes(String(raw).toLowerCase()) ? 'atlas' : 'suto';
}

export function isAtlasOem() {
  return getOem() === 'atlas';
}

export function getBrandConfig() {
  if (isAtlasOem()) {
    return {
      oem: 'atlas',
      appName: 'S4A',
      shortAppName: 'S4A',
      windowTitle: 'S4A Data Analyzer',
      vendorName: 'Atlas Copco',
      shortVendor: 'Atlas',
      auditBadge: 'ATLAS COPCO COMPRESSED AIR AUDIT',
      logoSrc: './logos/atlascopco_logo.png',
      logoHeight: 28,
      faviconSrc: './logos/atlascopco_logo.png',
      headerBg: '#ffffff',
      headerBorder: '#e0e0e0',
      headerText: '#191919',
      primaryColor: '#1a7ba4',
      primaryHover: '#146284',
      btnRadius: '3.2px',
      downloadPrefix: 'atlas_basic',
    };
  }

  return {
    oem: 'suto',
    appName: 'S4A',
    shortAppName: 'S4A',
    windowTitle: 'S4A Data Analyzer',
    vendorName: 'SUTO iTEC',
    shortVendor: 'SUTO',
    auditBadge: 'S4A COMPRESSED AIR AUDIT',
    logoSrc: null,
    logoHeight: 26,
    faviconSrc: './favicon.svg',
    headerBg: '#ffe000',
    headerBorder: '#ebd000',
    headerText: '#0f172a',
    primaryColor: '#00ac86',
    primaryHover: '#007d61',
    btnRadius: '8px',
    downloadPrefix: isBasicMode() ? 's4a_basic' : 's4a',
  };
}

export function applyBrandTheme(brand = getBrandConfig()) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.oem = brand.oem;
  root.style.setProperty('--brand-primary', brand.primaryColor);
  root.style.setProperty('--brand-primary-hover', brand.primaryHover);
  root.style.setProperty('--brand-header-bg', brand.headerBg);
  root.style.setProperty('--brand-header-border', brand.headerBorder);
  root.style.setProperty('--brand-header-text', brand.headerText);
  root.style.setProperty('--brand-btn-radius', brand.btnRadius);
  document.title = brand.windowTitle;

  const iconLink = document.querySelector("link[rel~='icon']");
  if (iconLink && brand.faviconSrc) {
    iconLink.href = brand.faviconSrc;
  }
}
