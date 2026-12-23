import React, { useState, useEffect, useMemo } from 'react';
import intl from 'react-intl-universal';
import './VirtualChannelModal.css';
import {
  VIRTUAL_CHANNEL_MODES,
  VIRTUAL_CHANNEL_PRESETS,
  COMPARE_OPERATIONS,
  validateFormula,
} from './engine/virtualChannelEngine';

const RESOLUTION_OPTIONS = [
  { value: 0, key: 'PS_VIRTUAL_CH_RES_0', fallback: '1 (0 decimals)' },
  { value: 1, key: 'PS_VIRTUAL_CH_RES_1', fallback: '0.1 (1 decimal)' },
  { value: 2, key: 'PS_VIRTUAL_CH_RES_2', fallback: '0.01 (2 decimals)' },
  { value: 3, key: 'PS_VIRTUAL_CH_RES_3', fallback: '0.001 (3 decimals)' },
  { value: 4, key: 'PS_VIRTUAL_CH_RES_4', fallback: '0.0001 (4 decimals)' },
];

export default function VirtualChannelModal({
  isOpen,
  onClose,
  devices = [],
  locations = [],
  onSave,
  onDelete,
}) {
  // All existing virtual channels across all Locations / Measurement Points
  const existingVirtuals = useMemo(() => {
    const list = [];
    (locations || []).forEach((loc) => {
      (loc.measurementPoints || []).forEach((mp) => {
        (mp.channels || []).forEach((ch) => {
          if (ch && ch.isVirtual) {
            list.push({
              locId: loc.id,
              locName: loc.name || 'Location',
              mpId: mp.id,
              mpName: mp.name || 'Measurement Point',
              channel: ch,
            });
          }
        });
      });
    });
    return list;
  }, [locations]);

  // Flatten all available Measurement Points across Locations
  const mpTargets = useMemo(() => {
    const list = [];
    (locations || []).forEach((loc) => {
      (loc.measurementPoints || []).forEach((mp) => {
        list.push({
          key: `${loc.id}::${mp.id}`,
          locId: loc.id,
          locName: loc.name || 'Location',
          mpId: mp.id,
          mpName: mp.name || 'Measurement Point',
        });
      });
    });
    return list;
  }, [locations]);

  const [selectedVirtualId, setSelectedVirtualId] = useState(null); // null => Create New mode

  // Flatten all physical channels (from devices) and virtual channels (from locations)
  // excluding the channel currently being edited, plus sensor/MP grouped view
  const { allReferenceChannels, groupedReferenceChannels } = useMemo(() => {
    const list = [];
    const groupsMap = new Map();
    const seen = new Set();
    const editingId = selectedVirtualId ? String(selectedVirtualId) : null;

    const addItem = (item) => {
      if (editingId && item.id === editingId) return;
      if (seen.has(item.id)) return;
      seen.add(item.id);
      list.push(item);
      if (!groupsMap.has(item.groupKey)) {
        groupsMap.set(item.groupKey, {
          groupKey: item.groupKey,
          groupName: item.groupName,
          channels: [],
        });
      }
      groupsMap.get(item.groupKey).channels.push(item);
    };

    (devices || []).forEach((dev) => {
      (dev.sensors || []).forEach((sens) => {
        (sens.channels || []).forEach((ch) => {
          addItem({
            id: String(ch.id),
            name: ch.name,
            unit: ch.unit || '',
            resolution: ch.resolution ?? 2,
            sensorName: sens.name,
            groupKey: `dev_${dev.id}_sens_${sens.id}`,
            groupName: `${dev.name} — ${sens.name}`,
            isVirtual: Boolean(ch.isVirtual),
          });
        });
      });
    });

    (locations || []).forEach((loc) => {
      (loc.measurementPoints || []).forEach((mp) => {
        (mp.channels || []).forEach((ch) => {
          if (!ch.isVirtual) return;
          addItem({
            id: String(ch.id),
            name: ch.displayName || ch.name,
            unit: ch.unit || '',
            resolution: ch.resolution ?? 2,
            sensorName: mp.name,
            groupKey: `loc_${loc.id}_mp_${mp.id}`,
            groupName: `${loc.name} — ${mp.name}`,
            isVirtual: true,
          });
        });
      });
    });

    return {
      allReferenceChannels: list,
      groupedReferenceChannels: Array.from(groupsMap.values()),
    };
  }, [devices, locations, selectedVirtualId]);

  const [targetMpKey, setTargetMpKey] = useState('');
  const [presetId, setPresetId] = useState('custom_formula');
  const [mode, setMode] = useState(VIRTUAL_CHANNEL_MODES.FORMULA);
  const [name, setName] = useState('Virtual Channel');
  const [unit, setUnit] = useState('');
  const [resolution, setResolution] = useState(2);

  // Formula mode state
  const [formula, setFormula] = useState('');

  // Totalizer mode state
  const [sourceChannelId, setSourceChannelId] = useState('');
  const [timeBaseSec, setTimeBaseSec] = useState(3600);
  const [initialValue, setInitialValue] = useState(0);

  // Compare mode state
  const [channelAId, setChannelAId] = useState('');
  const [channelBId, setChannelBId] = useState('');
  const [compareOp, setCompareOp] = useState('diff');
  const [inlineInput, setInlineInput] = useState('');
  const inlineInputRef = React.useRef(null);

  const loadCreateDefaults = () => {
    const firstRef = allReferenceChannels[0];
    setSelectedVirtualId(null);
    setTargetMpKey(mpTargets[0]?.key || '');
    setPresetId('custom_formula');
    setMode(VIRTUAL_CHANNEL_MODES.FORMULA);
    setName('Virtual Channel');
    setUnit(firstRef?.unit || '');
    setResolution(firstRef?.resolution ?? 2);
    setFormula('');
    setInlineInput('');
    setSourceChannelId(firstRef?.id || '');
    setTimeBaseSec(3600);
    setInitialValue(0);
    setChannelAId(firstRef?.id || '');
    setChannelBId(allReferenceChannels[1]?.id || firstRef?.id || '');
    setCompareOp('diff');
  };

  const loadEntryIntoEditor = (entry) => {
    const ch = entry.channel;
    const cfg = ch.virtualConfig || {};
    setSelectedVirtualId(String(ch.id));
    setTargetMpKey(`${entry.locId}::${entry.mpId}`);
    setPresetId(cfg.presetId || 'custom_formula');
    setMode(cfg.mode || VIRTUAL_CHANNEL_MODES.FORMULA);
    setName(ch.displayName || ch.name || 'Virtual Channel');
    setUnit(ch.unit || '');
    setResolution(ch.resolution ?? 2);
    setFormula(cfg.formula || '');
    setInlineInput('');
    setSourceChannelId(cfg.sourceChannelId ? String(cfg.sourceChannelId) : (allReferenceChannels[0]?.id || ''));
    setTimeBaseSec(cfg.timeBaseSec ?? 3600);
    setInitialValue(cfg.initialValue ?? 0);
    setChannelAId(cfg.channelAId ? String(cfg.channelAId) : (allReferenceChannels[0]?.id || ''));
    setChannelBId(cfg.channelBId ? String(cfg.channelBId) : (allReferenceChannels[1]?.id || allReferenceChannels[0]?.id || ''));
    setCompareOp(cfg.compareOp || 'diff');
  };

  // Initialize when opened
  useEffect(() => {
    if (!isOpen) return;
    if (existingVirtuals.length > 0) {
      loadEntryIntoEditor(existingVirtuals[0]);
    } else {
      loadCreateDefaults();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const selectedTarget = useMemo(
    () => mpTargets.find((t) => t.key === targetMpKey) || mpTargets[0] || null,
    [mpTargets, targetMpKey]
  );

  const handlePresetChange = (nextPresetId) => {
    setPresetId(nextPresetId);
    setInlineInput('');
    const preset = VIRTUAL_CHANNEL_PRESETS.find((p) => p.id === nextPresetId);
    if (!preset) return;

    setMode(preset.mode);
    setName(preset.defaultName);
    const firstRef = allReferenceChannels[0];
    setUnit(preset.defaultUnit || firstRef?.unit || '');
    setResolution(preset.defaultResolution ?? firstRef?.resolution ?? 2);

    if (preset.mode === VIRTUAL_CHANNEL_MODES.COMPARE) {
      setCompareOp(preset.compareOp || 'diff');
      if (preset.matchHints) {
        const first = allReferenceChannels.find((c) => c.name.toLowerCase().includes(preset.matchHints[0]));
        if (first) setChannelAId(first.id);
        const second = allReferenceChannels.find(
          (c) => c.name.toLowerCase().includes(preset.matchHints[1]) && c.id !== first?.id
        );
        if (second) setChannelBId(second.id);
      }
    } else if (preset.mode === VIRTUAL_CHANNEL_MODES.TOTALIZER) {
      setTimeBaseSec(preset.timeBaseSec || 3600);
      if (preset.matchHints) {
        const hit = allReferenceChannels.find((c) =>
          preset.matchHints.some((h) => c.name.toLowerCase().includes(h))
        );
        if (hit) setSourceChannelId(hit.id);
      }
    } else if (preset.mode === VIRTUAL_CHANNEL_MODES.FORMULA && typeof preset.templateFormula === 'function') {
      const refs = (preset.matchHints || [])
        .map((hint) => allReferenceChannels.find((c) => c.name.toLowerCase().includes(hint)))
        .filter(Boolean)
        .map((c) => `{${c.id}}`);
      setFormula(preset.templateFormula(refs));
    }
  };

  const fullFormula = useMemo(() => {
    if (!inlineInput.trim()) return formula;
    return formula ? `${formula} ${inlineInput.trim()}` : inlineInput.trim();
  }, [formula, inlineInput]);

  const formulaSegments = useMemo(() => {
    if (mode !== VIRTUAL_CHANNEL_MODES.FORMULA) return [];
    const segs = [];
    const re = /\{([^}]+)\}/g;
    let lastIdx = 0;
    let m;
    while ((m = re.exec(formula)) !== null) {
      if (m.index > lastIdx) {
        const txt = formula.slice(lastIdx, m.index).trim();
        if (txt) segs.push({ type: 'text', value: txt, start: lastIdx, end: m.index });
      }
      const refId = m[1].trim();
      const ch = allReferenceChannels.find((c) => c.id === refId);
      segs.push({
        type: 'ref',
        id: refId,
        name: ch ? ch.name : refId,
        groupName: ch ? ch.groupName : '',
        unit: ch ? ch.unit : '',
        start: m.index,
        end: m.index + m[0].length,
      });
      lastIdx = m.index + m[0].length;
    }
    if (lastIdx < formula.length) {
      const tail = formula.slice(lastIdx).trim();
      if (tail) segs.push({ type: 'text', value: tail, start: lastIdx, end: formula.length });
    }
    return segs;
  }, [mode, formula, allReferenceChannels]);

  const formulaValidation = useMemo(() => {
    if (mode !== VIRTUAL_CHANNEL_MODES.FORMULA) return { valid: true, dependencies: [] };
    return validateFormula(fullFormula);
  }, [mode, fullFormula]);

  const canSave = useMemo(() => {
    if (!selectedTarget || !name.trim()) return false;
    if (mode === VIRTUAL_CHANNEL_MODES.FORMULA) return formulaValidation.valid;
    if (mode === VIRTUAL_CHANNEL_MODES.TOTALIZER) return Boolean(sourceChannelId);
    if (mode === VIRTUAL_CHANNEL_MODES.COMPARE) return Boolean(channelAId && channelBId);
    return false;
  }, [selectedTarget, name, mode, formulaValidation.valid, sourceChannelId, channelAId, channelBId]);

  if (!isOpen) return null;

  const insertToken = (token, refChannel = null) => {
    setFormula(() => {
      const base = fullFormula.trim();
      return base ? `${base} ${token}` : token;
    });
    setInlineInput('');
    if (refChannel && !unit.trim() && refChannel.unit) {
      setUnit(refChannel.unit);
      setResolution(refChannel.resolution ?? 2);
    }
    inlineInputRef.current?.focus();
  };

  const removeFormulaSegment = (seg) => {
    const before = formula.slice(0, seg.start).trimEnd();
    const after = formula.slice(seg.end).trimStart();
    const next = before && after ? `${before} ${after}` : (before || after);
    setFormula(next);
  };

  const handleInlineKeyDown = (e) => {
    if (e.key === 'Backspace' && !inlineInput && formulaSegments.length > 0) {
      e.preventDefault();
      removeFormulaSegment(formulaSegments[formulaSegments.length - 1]);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!canSave || !selectedTarget) return;

    const committedFormula = fullFormula.trim();
    const virtualConfig = {
      presetId,
      mode,
      ...(mode === VIRTUAL_CHANNEL_MODES.FORMULA ? { formula: committedFormula } : {}),
      ...(mode === VIRTUAL_CHANNEL_MODES.TOTALIZER
        ? {
            sourceChannelId,
            timeBaseSec: Number(timeBaseSec) || 3600,
            initialValue: Number(initialValue) || 0,
          }
        : {}),
      ...(mode === VIRTUAL_CHANNEL_MODES.COMPARE
        ? {
            channelAId,
            channelBId,
            compareOp,
          }
        : {}),
    };

    const wasEditing = Boolean(selectedVirtualId);
    const savedId = onSave({
      targetLocId: selectedTarget.locId,
      targetMpId: selectedTarget.mpId,
      editingChannelId: selectedVirtualId,
      name: name.trim(),
      unit: unit.trim(),
      resolution: Number(resolution),
      virtualConfig,
    });
    if (wasEditing) {
      onClose?.();
    } else if (savedId) {
      setSelectedVirtualId(String(savedId));
    }
  };

  const handleDeleteEntry = (e, entry) => {
    e.stopPropagation();
    if (!onDelete) return;
    const deleted = onDelete(entry.locId, entry.mpId, entry.channel);
    if (deleted !== false && String(entry.channel.id) === String(selectedVirtualId)) {
      loadCreateDefaults();
    }
  };

  const currentPreset = VIRTUAL_CHANNEL_PRESETS.find((p) => p.id === presetId);

  return (
    <div className="ps-vc-backdrop" onClick={onClose}>
      <div className="ps-vc-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="ps-vc-header">
          <div className="ps-vc-title-wrap">
            <span className="ps-vc-badge">V</span>
            <h3 className="ps-vc-title">
              {intl.get('PS_VIRTUAL_CH_MGR_TITLE') || 'Virtual Channels Manager'}
            </h3>
          </div>
          <button type="button" className="ps-vc-close-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>

        <div className="ps-vc-manager-layout">
          {/* Left Sidebar: All Existing Virtual Channels */}
          <div className="ps-vc-sidebar">
            <div className="ps-vc-sidebar-header">
              <span className="ps-vc-sidebar-title">
                {intl.get('PS_VIRTUAL_CH_LIST_HEADER', { count: existingVirtuals.length }) || `All Virtual (${existingVirtuals.length})`}
              </span>
              <button
                type="button"
                className="ps-vc-new-btn"
                onClick={loadCreateDefaults}
              >
                {intl.get('PS_VIRTUAL_CH_NEW_BTN') || '+ New'}
              </button>
            </div>
            <div className="ps-vc-list">
              {existingVirtuals.length === 0 ? (
                <div className="ps-vc-list-empty">
                  {intl.get('PS_VIRTUAL_CH_LIST_EMPTY') || 'No virtual channels yet. Configure one on the right and click Create.'}
                </div>
              ) : (
                existingVirtuals.map((entry) => {
                  const isSelected = String(entry.channel.id) === String(selectedVirtualId);
                  return (
                    <div
                      key={entry.channel.id}
                      className={`ps-vc-list-item ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => loadEntryIntoEditor(entry)}
                    >
                      <div className="ps-vc-list-item-info">
                        <div className="ps-vc-list-item-name">
                          <span>{entry.channel.displayName || entry.channel.name}</span>
                          {entry.channel.unit && (
                            <span style={{ fontSize: 10.5, color: '#00ac86' }}>({entry.channel.unit})</span>
                          )}
                        </div>
                        <div className="ps-vc-list-item-meta">
                          {entry.locName} / {entry.mpName}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="ps-vc-list-del-btn"
                        onClick={(e) => handleDeleteEntry(e, entry)}
                        title={intl.get('DELETE') || 'Delete'}
                      >
                        ✕
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Panel: Create / Edit Form */}
          <form className="ps-vc-editor-form" onSubmit={handleSubmit}>
            <div className="ps-vc-body">
              <div className="ps-vc-row">
                <div className="ps-vc-field">
                  <label className="ps-vc-label">
                    {intl.get('PS_VIRTUAL_CH_TARGET_MP') || 'Target Measurement Point'}
                  </label>
                  <select
                    className="ps-vc-select"
                    value={selectedTarget?.key || ''}
                    onChange={(e) => setTargetMpKey(e.target.value)}
                    disabled={Boolean(selectedVirtualId)}
                  >
                    {mpTargets.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.locName} — {t.mpName}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="ps-vc-field">
                  <label className="ps-vc-label">
                    {intl.get('PS_VIRTUAL_CH_CALC_TYPE') || 'Calculation Type / Preset'}
                  </label>
                  <select
                    className="ps-vc-select"
                    value={presetId}
                    onChange={(e) => handlePresetChange(e.target.value)}
                  >
                    {VIRTUAL_CHANNEL_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {intl.get(`PS_VIRTUAL_PRESET_${p.id}_NAME`) || p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {currentPreset?.description && (
                <div className="ps-vc-preset-desc">
                  {intl.get(`PS_VIRTUAL_PRESET_${currentPreset.id}_DESC`) || currentPreset.description}
                </div>
              )}

              <div className="ps-vc-row-3">
                <div className="ps-vc-field">
                  <label className="ps-vc-label">
                    {intl.get('PS_VIRTUAL_CH_NAME_LABEL') || 'Channel Name'}
                  </label>
                  <input
                    type="text"
                    className="ps-vc-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={intl.get('PS_VIRTUAL_CH_NAME_PLACEHOLDER') || 'e.g. Differential Pressure'}
                    required
                  />
                </div>
                <div className="ps-vc-field">
                  <label className="ps-vc-label">
                    {intl.get('PS_VIRTUAL_CH_UNIT_LABEL') || 'Unit'}
                  </label>
                  <input
                    type="text"
                    className="ps-vc-input"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    placeholder={intl.get('PS_VIRTUAL_CH_UNIT_PLACEHOLDER') || 'e.g. bar, kW, m³'}
                  />
                </div>
                <div className="ps-vc-field">
                  <label className="ps-vc-label">
                    {intl.get('PS_VIRTUAL_CH_RESOLUTION_LABEL') || 'Resolution'}
                  </label>
                  <select
                    className="ps-vc-select"
                    value={resolution}
                    onChange={(e) => setResolution(Number(e.target.value))}
                  >
                    {RESOLUTION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {intl.get(opt.key) || opt.fallback}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {mode === VIRTUAL_CHANNEL_MODES.FORMULA && (
                <>
                  <div className="ps-vc-chips-box">
                    <label className="ps-vc-label">
                      {intl.get('PS_VIRTUAL_CH_INSERT_LABEL') || 'Click channel to insert into formula (grouped by sensor):'}
                    </label>
                    <div className="ps-vc-sensor-groups">
                      {groupedReferenceChannels.length === 0 ? (
                        <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
                          {intl.get('PS_VIRTUAL_CH_NO_PHYS_CHS') || 'No physical channels available yet. Connect a device first.'}
                        </span>
                      ) : (
                        groupedReferenceChannels.map((grp) => (
                          <div key={grp.groupKey} className="ps-vc-sensor-group">
                            <div className="ps-vc-sensor-group-title">
                              <span>🏷️</span>
                              <span>{grp.groupName}</span>
                            </div>
                            <div className="ps-vc-sensor-group-chips">
                              {grp.channels.map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  className="ps-vc-chip"
                                  onClick={() => insertToken(`{${c.id}}`, c)}
                                  title={`${c.groupName} / ${c.name} (${c.unit})`}
                                >
                                  <span>{c.name}</span>
                                  {c.unit && <span style={{ opacity: 0.65 }}>({c.unit})</span>}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="ps-vc-op-bar">
                    {['+', '-', '*', '/', '(', ')'].map((op) => (
                      <button
                        key={op}
                        type="button"
                        className="ps-vc-op-btn"
                        onClick={() => insertToken(op)}
                      >
                        {op}
                      </button>
                    ))}
                    {fullFormula.trim() && (
                      <button
                        type="button"
                        className="ps-vc-op-btn"
                        style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 600 }}
                        onClick={() => {
                          setFormula('');
                          setInlineInput('');
                        }}
                      >
                        {intl.get('PS_VIRTUAL_CH_CLEAR_BTN') || 'Clear'}
                      </button>
                    )}
                  </div>

                  <div className="ps-vc-field">
                    <label className="ps-vc-label">
                      {intl.get('PS_VIRTUAL_CH_FORMULA_LABEL') || 'Formula Expression'}
                    </label>
                    <div
                      className="ps-vc-rich-editor"
                      onClick={() => inlineInputRef.current?.focus()}
                    >
                      {formulaSegments.map((seg, idx) =>
                        seg.type === 'ref' ? (
                          <span
                            key={`${seg.id}_${idx}`}
                            className="ps-vc-rich-pill"
                            title={
                              seg.groupName
                                ? `${seg.groupName} · ${seg.name}${seg.unit ? ` (${seg.unit})` : ''}`
                                : seg.name
                            }
                          >
                            <span>{seg.name}</span>
                            {seg.unit && <span style={{ opacity: 0.7 }}>({seg.unit})</span>}
                            <button
                              type="button"
                              className="ps-vc-rich-pill-remove"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeFormulaSegment(seg);
                              }}
                              title={intl.get('DELETE') || 'Remove'}
                            >
                              ✕
                            </button>
                          </span>
                        ) : (
                          <span key={`txt_${idx}`} className="ps-vc-rich-text-seg">
                            {seg.value}
                          </span>
                        )
                      )}
                      <input
                        ref={inlineInputRef}
                        type="text"
                        className="ps-vc-rich-inline-input"
                        value={inlineInput}
                        onChange={(e) => setInlineInput(e.target.value)}
                        onKeyDown={handleInlineKeyDown}
                        placeholder={
                          formulaSegments.length === 0
                            ? (intl.get('PS_VIRTUAL_CH_FORMULA_EMPTY_PH') || 'Click channels above or type + - * / numbers...')
                            : (intl.get('PS_VIRTUAL_CH_FORMULA_TAIL_PH') || 'type + - * / 0-9...')
                        }
                      />
                    </div>
                  </div>

                  {!formulaValidation.valid && fullFormula.trim() !== '' && (
                    <div className="ps-vc-preview is-error">
                      {(intl.get('PS_VIRTUAL_CH_ERROR_PREFIX') || 'Error:')} {formulaValidation.error}
                    </div>
                  )}
                </>
              )}

              {mode === VIRTUAL_CHANNEL_MODES.TOTALIZER && (
                <div className="ps-vc-row-3">
                  <div className="ps-vc-field">
                    <label className="ps-vc-label">
                      {intl.get('PS_VIRTUAL_CH_SOURCE_RATE') || 'Source Rate Channel'}
                    </label>
                    <select
                      className="ps-vc-select"
                      value={sourceChannelId}
                      onChange={(e) => setSourceChannelId(e.target.value)}
                    >
                      {allReferenceChannels.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.groupName} / {c.name} ({c.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="ps-vc-field">
                    <label className="ps-vc-label">
                      {intl.get('PS_VIRTUAL_CH_TIME_BASE') || 'Time Base'}
                    </label>
                    <select
                      className="ps-vc-select"
                      value={timeBaseSec}
                      onChange={(e) => setTimeBaseSec(Number(e.target.value))}
                    >
                      <option value={3600}>{intl.get('PS_VIRTUAL_CH_TB_HOUR') || 'Per Hour (/ 3600s, e.g. m³/h → m³)'}</option>
                      <option value={60}>{intl.get('PS_VIRTUAL_CH_TB_MIN') || 'Per Minute (/ 60s, e.g. L/min → L)'}</option>
                      <option value={1}>{intl.get('PS_VIRTUAL_CH_TB_SEC') || 'Per Second (/ 1s)'}</option>
                    </select>
                  </div>
                  <div className="ps-vc-field">
                    <label className="ps-vc-label">
                      {intl.get('PS_VIRTUAL_CH_INITIAL_OFFSET') || 'Initial Offset'}
                    </label>
                    <input
                      type="number"
                      step="any"
                      className="ps-vc-input"
                      value={initialValue}
                      onChange={(e) => setInitialValue(e.target.value)}
                    />
                  </div>
                </div>
              )}

              {mode === VIRTUAL_CHANNEL_MODES.COMPARE && (
                <div className="ps-vc-row-3">
                  <div className="ps-vc-field">
                    <label className="ps-vc-label">
                      {intl.get('PS_VIRTUAL_CH_CHANNEL_A') || 'Channel A'}
                    </label>
                    <select
                      className="ps-vc-select"
                      value={channelAId}
                      onChange={(e) => setChannelAId(e.target.value)}
                    >
                      {allReferenceChannels.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.groupName} — {c.name} ({c.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="ps-vc-field">
                    <label className="ps-vc-label">
                      {intl.get('PS_VIRTUAL_CH_OPERATION') || 'Operation'}
                    </label>
                    <select
                      className="ps-vc-select"
                      value={compareOp}
                      onChange={(e) => setCompareOp(e.target.value)}
                    >
                      {COMPARE_OPERATIONS.map((op) => (
                        <option key={op.id} value={op.id}>
                          {intl.get(`PS_VIRTUAL_CMP_${op.id}`) || op.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="ps-vc-field">
                    <label className="ps-vc-label">
                      {intl.get('PS_VIRTUAL_CH_CHANNEL_B') || 'Channel B'}
                    </label>
                    <select
                      className="ps-vc-select"
                      value={channelBId}
                      onChange={(e) => setChannelBId(e.target.value)}
                    >
                      {allReferenceChannels.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.groupName} — {c.name} ({c.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
              {!unit.trim() && (
                <div className="ps-vc-warning">
                  {intl.get('PS_VIRTUAL_CH_UNIT_WARNING') ||
                    'Note: Unit is currently empty (e.g. bar, kW, m³). You can still create/save without a unit.'}
                </div>
              )}
            </div>

            <div className="ps-vc-footer">
              <button type="button" className="ps-sm-btn ps-sm-footer-cancel-btn" onClick={onClose}>
                {intl.get('CLOSE') || 'Close'}
              </button>
              <button type="submit" className="ps-sm-btn primary" disabled={!canSave}>
                {selectedVirtualId
                  ? (intl.get('PS_VIRTUAL_CH_SAVE_CHANGES_BTN') || 'Save Changes')
                  : (intl.get('PS_VIRTUAL_CH_CREATE_SUBMIT_BTN') || '+ Create Virtual Channel')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
