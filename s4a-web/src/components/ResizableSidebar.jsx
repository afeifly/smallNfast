/**
 * ResizableSidebar.jsx
 *
 * Shared resizable & collapsible left sidebar wrapper for desktop report views
 * (Compressor Analyzer and Consumption Report).
 *  - Drag the right divider edge to adjust width (clamped to [minWidth, maxWidth])
 *  - Double-click the divider to reset to defaultWidth
 *  - Click the chevron tab to collapse/expand the sidebar for full-width charts
 *  - Persists width & collapsed state in localStorage per storageKey
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import intl from 'react-intl-universal';
import './ResizableSidebar.css';

function readStoredNumber(key, fallback, min, max) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw == null) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  } catch {
    return fallback;
  }
}

function readStoredBool(key, fallback = false) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw == null) return fallback;
    return raw === 'true';
  } catch {
    return fallback;
  }
}

export default function ResizableSidebar({
  className = '',
  storageKey = 'default',
  defaultWidth = 300,
  minWidth = 220,
  maxWidth = 540,
  children,
}) {
  const widthKey = `s4a_sidebar_width_${storageKey}`;
  const collapsedKey = `s4a_sidebar_collapsed_${storageKey}`;

  const [width, setWidth] = useState(() => readStoredNumber(widthKey, defaultWidth, minWidth, maxWidth));
  const [collapsed, setCollapsed] = useState(() => readStoredBool(collapsedKey, false));
  const [isResizing, setIsResizing] = useState(false);

  const dragRef = useRef({ active: false, startX: 0, startW: width });

  const notifyLayoutResize = useCallback(() => {
    if (typeof window !== 'undefined') {
      requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(widthKey, String(width));
    } catch {
      // ignore storage quota errors
    }
  }, [widthKey, width]);

  useEffect(() => {
    try {
      window.localStorage.setItem(collapsedKey, String(collapsed));
    } catch {
      // ignore storage quota errors
    }
    notifyLayoutResize();
  }, [collapsedKey, collapsed, notifyLayoutResize]);

  useEffect(() => {
    const onMouseMove = (e) => {
      if (!dragRef.current.active) return;
      const delta = e.clientX - dragRef.current.startX;
      const next = Math.max(minWidth, Math.min(maxWidth, Math.round(dragRef.current.startW + delta)));
      setWidth(next);
    };

    const onMouseUp = () => {
      if (!dragRef.current.active) return;
      dragRef.current.active = false;
      setIsResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      notifyLayoutResize();
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      if (dragRef.current.active) {
        dragRef.current.active = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };
  }, [minWidth, maxWidth, notifyLayoutResize]);

  const handleRailMouseDown = (e) => {
    if (collapsed) return;
    if (e.target.closest('.resizable-sidebar-toggle')) return;
    e.preventDefault();
    dragRef.current = { active: true, startX: e.clientX, startW: width };
    setIsResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const handleRailDoubleClick = (e) => {
    if (collapsed) return;
    if (e.target.closest('.resizable-sidebar-toggle')) return;
    setWidth(defaultWidth);
    notifyLayoutResize();
  };

  const toggleTitle = collapsed
    ? (intl.get('SIDEBAR_EXPAND') || 'Expand Sidebar')
    : (intl.get('SIDEBAR_COLLAPSE') || 'Collapse Sidebar');

  return (
    <>
      <div
        className={`${className} resizable-sidebar-pane ${collapsed ? 'is-collapsed' : ''} ${isResizing ? 'is-resizing' : ''}`.trim()}
        style={collapsed ? undefined : { width: `${width}px`, minWidth: `${width}px` }}
      >
        {children}
      </div>

      <div
        className={`resizable-sidebar-rail ${collapsed ? 'is-collapsed' : ''} ${isResizing ? 'is-resizing' : ''}`}
        onMouseDown={handleRailMouseDown}
        onDoubleClick={handleRailDoubleClick}
        title={collapsed ? undefined : (intl.get('SIDEBAR_RESIZE_HINT') || 'Drag to resize (double-click to reset)')}
      >
        <button
          type="button"
          className="resizable-sidebar-toggle"
          onClick={() => setCollapsed((prev) => !prev)}
          title={toggleTitle}
          aria-label={toggleTitle}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {collapsed ? (
              <polyline points="9 18 15 12 9 6" />
            ) : (
              <polyline points="15 18 9 12 15 6" />
            )}
          </svg>
        </button>
      </div>
    </>
  );
}
