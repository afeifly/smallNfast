import { describe, it, expect, afterEach } from 'vitest';
import { getOem, isAtlasOem, getBrandConfig, applyBrandTheme, setOemForTesting } from './brand';
import { getBuildMode, isBasicMode, setBuildModeForTesting } from './buildMode';

describe('brand OEM configuration', () => {
  afterEach(() => {
    setOemForTesting(null);
    setBuildModeForTesting(null);
    delete document.documentElement.dataset.oem;
  });

  it('defaults to SUTO S4A branding', () => {
    setOemForTesting('suto');
    const brand = getBrandConfig();
    expect(getOem()).toBe('suto');
    expect(isAtlasOem()).toBe(false);
    expect(brand.appName).toBe('S4A');
    expect(brand.vendorName).toBe('SUTO iTEC');
    expect(brand.headerBg).toBe('#ffe000');
    expect(brand.primaryColor).toBe('#00ac86');
    expect(brand.logoSrc).toBeNull();
  });

  it('returns Atlas Copco branding and styling when OEM is atlas', () => {
    setOemForTesting('atlas');
    const brand = getBrandConfig();
    expect(getOem()).toBe('atlas');
    expect(isAtlasOem()).toBe(true);
    expect(brand.appName).toBe('S4A');
    expect(brand.shortAppName).toBe('S4A');
    expect(brand.vendorName).toBe('Atlas Copco');
    expect(brand.headerBg).toBe('#ffffff');
    expect(brand.headerBorder).toBe('#e0e0e0');
    expect(brand.headerText).toBe('#191919');
    expect(brand.primaryColor).toBe('#1a7ba4');
    expect(brand.btnRadius).toBe('3.2px');
    expect(brand.downloadPrefix).toBe('atlas_basic');
    expect(brand.logoSrc).toBe('./logos/atlascopco_logo.png');

    applyBrandTheme(brand);
    expect(document.documentElement.dataset.oem).toBe('atlas');
    expect(document.documentElement.style.getPropertyValue('--brand-primary')).toBe('#1a7ba4');
    expect(document.documentElement.style.getPropertyValue('--brand-header-bg')).toBe('#ffffff');
    expect(document.documentElement.style.getPropertyValue('--brand-btn-radius')).toBe('3.2px');
    expect(document.title).toBe('S4A Data Analyzer');
  });

  it('forces basic build mode when VITE_OEM=atlas is set in env', () => {
    const prevOem = import.meta.env.VITE_OEM;
    const prevMode = import.meta.env.VITE_BUILD_MODE;
    try {
      setBuildModeForTesting(null);
      import.meta.env.VITE_OEM = 'atlas';
      import.meta.env.VITE_BUILD_MODE = 'full';
      expect(getBuildMode()).toBe('basic');
      expect(isBasicMode()).toBe(true);
    } finally {
      import.meta.env.VITE_OEM = prevOem;
      import.meta.env.VITE_BUILD_MODE = prevMode;
    }
  });
});
