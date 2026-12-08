import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import DataAnalysis from './DataAnalysis';

let mockIsOemAC = false;

vi.mock('../context/LanguageContext', () => ({
  useLanguage: () => ({
    t: (key) => key,
    language: 'en'
  })
}));

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({
    isOemAC: mockIsOemAC,
    isOriginal: !mockIsOemAC
  })
}));

describe('DataAnalysis S4A-Web link', () => {
  it('links to https://s4a.suto-portal.com by default when isOemAC is false', () => {
    mockIsOemAC = false;
    render(<DataAnalysis />);
    const link = screen.getByRole('link', { name: 'Visit S4A-Web' });
    expect(link.getAttribute('href')).toBe('https://s4a.suto-portal.com');
  });

  it('links to https://s4a.atlascopco.com when isOemAC is true', () => {
    mockIsOemAC = true;
    render(<DataAnalysis />);
    const link = screen.getByRole('link', { name: 'Visit S4A-Web' });
    expect(link.getAttribute('href')).toBe('https://s4a.atlascopco.com');
  });
});
