import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Info,
  Layers,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type { Live2DPartMeta, PhysicsConfig, RigCapabilities, RigManifest } from '../types/live2d';
import { StudioSlider } from './StudioSlider';
import { useI18n } from '../i18n/translations';
import { CUBISM_EXPORT_COPY } from '../export/cubismPrompt';
import { PartPreviewModal } from './PartPreviewModal';
import { useStudioExtras } from './studioI18nExtras';
import {
  buildPhysicsToggleItems, filterAndGroupParts, filterLayerView, INITIAL_LAYER_VIEW,
  PART_GROUP_ORDER, toggleLayerGroup,
} from './studioPanelModel';

const FILTERS = [
  ['all', 'filterAll'], ['face', 'filterFace'], ['hair', 'filterHair'],
  ['body', 'filterBody'], ['accessory', 'filterAccessory'],
] as const;

type RowActions = Pick<LayerEditorProps, 'onChangePartState'> & { onPreview: (id: string) => void };

const PartLayerRow = React.memo(function PartLayerRow({ part, state, onPreview, onChangePartState }: RowActions & {
  part: Live2DPartMeta;
  state?: LayerEditorProps['partStates'][string];
}) {
  const { t, getPartLabel } = useI18n();
  const label = getPartLabel(part);
  const { visible = true, opacity = 1 } = state ?? {};
  const preview = () => onPreview(part.id);
  return (
    <div
      className="part-row-optimized px-2.5 py-2 flex flex-col gap-1 transition-opacity"
      style={{
        borderColor: 'var(--hig-separator)',
        opacity: visible ? 1 : 0.48,
      }}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={preview}
          aria-label={`${t.previewLayer} · ${label}`}
          data-tooltip={t.previewLayer}
          className="group relative w-8 h-8 rounded-[7px] checker-backdrop overflow-hidden flex items-center justify-center shrink-0 cursor-pointer"
        >
          <img
            src={part.src}
            alt={label}
            loading="lazy"
            decoding="async"
            className="max-w-full max-h-full object-contain transition-transform group-hover:scale-110"
          />
        </button>

        <div
          onClick={preview}
          className="flex-1 min-w-0 cursor-pointer"
          data-tooltip={t.previewLayer}
        >
          <div className="flex items-center gap-1.5">
            <span className="text-[11.5px] font-medium truncate">{label}</span>
            <span className="font-mono-num text-[10px] text-[var(--md-sys-color-on-surface-variant)] shrink-0">
              Z{part.zIndex}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
            <span className="font-mono-num">
              {part.meshCols}×{part.meshRows}
            </span>
            {part.clipBy && <span>· {t.maskBadge}</span>}
          </div>
        </div>

        <button
          type="button"
          aria-label={`${t.layerVisible} · ${label}`}
          aria-pressed={visible}
          onClick={() => onChangePartState(part.id, { visible: !visible })}
          className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer shrink-0 hover:bg-black/5 dark:hover:bg-white/10"
          style={{
            color: visible ? 'var(--md-sys-color-on-surface)' : 'var(--md-sys-color-outline)',
          }}
        >
          {visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
        </button>
      </div>

      {visible && (
        <div className="flex items-center gap-2 pl-0.5">
          <input
            type="range"
            aria-label={`${t.layerOpacity} · ${label}`}
            aria-valuetext={`${Math.round(opacity * 100)}%`}
            className="studio-slider"
            min={0}
            max={1}
            step={0.02}
            value={opacity}
            onChange={(e) => onChangePartState(part.id, { opacity: parseFloat(e.target.value) })}
          />
          <span className="font-mono-num text-[10px] w-8 text-right text-[var(--md-sys-color-on-surface-variant)]">
            {Math.round(opacity * 100)}%
          </span>
        </div>
      )}
    </div>
  );
});

// A drag replaces one entry. Keep reconciliation bounded even for very large groups.
type RowSet = RowActions & Pick<LayerEditorProps, 'partStates'> & { items: Live2DPartMeta[] };
const PartRows = React.memo(function PartRows({ items, partStates, onPreview, onChangePartState }: RowSet) {
  return items.map(part => (
    <PartLayerRow key={part.id} part={part} state={partStates[part.id]}
      onPreview={onPreview} onChangePartState={onChangePartState} />
  ));
}, (a, b) => a.items === b.items && a.onPreview === b.onPreview && a.onChangePartState === b.onChangePartState &&
  (a.partStates === b.partStates || a.items.every(p => a.partStates[p.id] === b.partStates[p.id])));

function LayerList({ items, ...props }: RowSet) {
  const batches = useMemo(() => {
    const rows = [];
    for (let i = 0; i < items.length; i += 32) rows.push(items.slice(i, i + 32));
    return rows;
  }, [items]);
  return (
    <div className="divide-y" style={{ borderColor: 'var(--hig-separator)' }}>
      {batches.map(batch => <PartRows key={batch[0].id} items={batch} {...props} />)}
    </div>
  );
}

interface LayerEditorProps {
  manifest: RigManifest | null;
  partStates: Record<string, { visible: boolean; opacity: number }>;
  onChangePartState: (id: string, patch: { visible?: boolean; opacity?: number }) => void;
  onTogglePartGroup: (groupLabel: string, partIds: string[], visible: boolean) => void;
  onResetParts: () => void;
  onExportRigJson: () => void;
  onExportCubism: () => void;
  cubismExportBusy: boolean;
}

export const LayerEditor: React.FC<LayerEditorProps> = React.memo(
  ({
    manifest,
    partStates,
    onChangePartState,
    onTogglePartGroup,
    onResetParts,
    onExportRigJson,
    onExportCubism,
    cubismExportBusy,
  }) => {
    const { locale, t, getPartLabel } = useI18n();
    const extras = useStudioExtras(locale);
    const searchInput = useRef<HTMLInputElement>(null);
    const [layerView, setLayerView] = useState(INITIAL_LAYER_VIEW);
    const { filter: partFilter, query: partQuery, expanded } = layerView;
    const [previewPartId, setPreviewPartId] = useState<string | null>(null);

    const handleClosePreview = useCallback(() => setPreviewPartId(null), []);

    const { filteredParts, groupedParts } = useMemo(
      () => filterAndGroupParts(manifest?.parts, partFilter, partQuery, getPartLabel),
      [manifest?.parts, partFilter, partQuery, getPartLabel]
    );

    const anyOpen = groupedParts.some(({ group }) => expanded.includes(group));

    return (
      <>
        <div className="studio-layer-editor flex flex-col gap-2">
          {/* Search box */}
          <div
            className="h-8.5 px-2.5 rounded-full flex items-center gap-1.5"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <Search className="w-3.5 h-3.5 text-[var(--md-sys-color-on-surface-variant)] shrink-0" />
            <input
              ref={searchInput}
              type="search"
              aria-label={extras.searchLayersPlaceholder}
              value={partQuery}
              onChange={(e) => setLayerView(filterLayerView(layerView, partFilter, e.target.value))}
              placeholder={extras.searchLayersPlaceholder}
              className="flex-1 bg-transparent text-[11.5px] outline-none min-w-0 placeholder:text-[var(--md-sys-color-on-surface-variant)]"
              style={{ color: 'var(--md-sys-color-on-surface)' }}
            />
            {partQuery && (
              <button
                type="button"
                onClick={() => {
                  setLayerView(filterLayerView(layerView, partFilter, ''));
                  searchInput.current?.focus({ preventScroll: true });
                }}
                aria-label={extras.clearSearch}
                className="w-5 h-5 rounded-full flex items-center justify-center cursor-pointer"
              >
                <X className="w-3 h-3 text-[var(--md-sys-color-on-surface-variant)]" />
              </button>
            )}
          </div>

          {/* Count + Reset + Export */}
          <div className="flex flex-wrap items-center justify-between gap-1 px-0.5">
            <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
              {t.layersCount} ({filteredParts.length})
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={onResetParts}
                className="md3-interactive flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-surface-container-high)',
                  color: 'var(--md-sys-color-on-surface)',
                }}
              >
                <RotateCcw className="w-3 h-3" />
                <span>{t.reset}</span>
              </button>
              <button
                type="button"
                onClick={onExportRigJson}
                className="md3-interactive flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-primary-container)',
                  color: 'var(--md-sys-color-on-primary-container)',
                }}
              >
                <Download className="w-3 h-3" />
                <span>{t.exportJson}</span>
              </button>
              <button
                type="button"
                onClick={onExportCubism}
                disabled={cubismExportBusy}
                data-tooltip={CUBISM_EXPORT_COPY[locale].buttonTitle}
                aria-label={CUBISM_EXPORT_COPY[locale].buttonTitle}
                className="md3-interactive flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-wait"
                style={{
                  background: 'var(--md-sys-color-primary-container)',
                  color: 'var(--md-sys-color-on-primary-container)',
                }}
              >
                <Layers className="w-3 h-3" />
                <span>{CUBISM_EXPORT_COPY[locale].button}</span>
              </button>
            </div>
          </div>

          {/* Filter pills + Expand/Collapse All */}
          <div className="flex items-center justify-between gap-1 flex-wrap pb-0.5">
            <div className="flex items-center gap-1 flex-wrap">
              {FILTERS.map(([fid, label]) => {
                const active = partFilter === fid;
                return (
                  <button
                    key={fid}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setLayerView(filterLayerView(layerView, fid, partQuery))}
                    className="md3-interactive px-2 py-0.5 rounded-full text-[11px] font-medium cursor-pointer"
                    style={{
                      background: active
                        ? 'var(--md-sys-color-secondary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: active
                        ? 'var(--md-sys-color-on-secondary-container)'
                        : 'var(--md-sys-color-on-surface-variant)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    {t[label]}
                  </button>
                );
              })}
            </div>

            {groupedParts.length > 1 && (
              <button
                type="button"
                onClick={() => setLayerView({ ...layerView, expanded: anyOpen ? [] : PART_GROUP_ORDER })}
                className="text-[10.5px] font-medium px-1.5 py-0.5 rounded cursor-pointer hover:underline"
                style={{ color: 'var(--md-sys-color-primary)' }}
              >
                {anyOpen ? extras.collapseAll : extras.expandAll}
              </button>
            )}
          </div>

          {groupedParts.length === 0 ? (
            <div className="py-8 text-center text-[12px] text-[var(--md-sys-color-on-surface-variant)]">
              {extras.noMatchingLayers}
            </div>
          ) : (
            groupedParts.map(({ group, items }) => {
              const isCollapsed = !expanded.includes(group);
              const visibleCount = items.reduce(
                (acc, p) => acc + ((partStates[p.id]?.visible ?? true) ? 1 : 0),
                0
              );
              const allVisible = visibleCount === items.length;
              const groupLabel = extras.partGroupLabels[group];

              return (
                <div
                  key={group}
                  className="rounded-[14px] overflow-hidden"
                  style={{
                    background: 'var(--md-sys-color-surface-container-low)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  <div
                    className="px-2.5 py-1.5 flex items-center justify-between gap-1"
                    style={{ background: 'var(--md-sys-color-surface-container)' }}
                  >
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() => setLayerView(toggleLayerGroup(layerView, group))}
                      className="flex-1 min-w-0 py-0.5 flex items-center gap-1.5 text-left cursor-pointer hover:opacity-90"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--md-sys-color-on-surface-variant)] shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-[var(--md-sys-color-on-surface-variant)] shrink-0" />
                      )}
                      <span className="text-[12px] font-semibold truncate">{groupLabel}</span>
                      <span className="font-mono-num text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                        {allVisible ? items.length : `${visibleCount}/${items.length}`}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onTogglePartGroup(
                          groupLabel,
                          items.map((p) => p.id),
                          visibleCount === 0
                        )
                      }
                      aria-pressed={allVisible ? true : visibleCount > 0 ? 'mixed' : false}
                      data-tooltip={extras.toggleGroupVisibility}
                      aria-label={`${extras.toggleGroupVisibility}: ${groupLabel}`}
                      className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer shrink-0 hover:bg-black/5 dark:hover:bg-white/10"
                      style={{
                        color:
                          visibleCount > 0 ? 'var(--md-sys-color-on-surface)' : 'var(--md-sys-color-outline)',
                      }}
                    >
                      {visibleCount > 0 ? (
                        <Eye className="w-3.5 h-3.5" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  {!isCollapsed && (
                    <LayerList items={items} partStates={partStates}
                      onPreview={setPreviewPartId} onChangePartState={onChangePartState} />
                  )}
                </div>
              );
            })
          )}
        </div>
        <PartPreviewModal
          parts={filteredParts}
          activePartId={previewPartId}
          onSelectPart={setPreviewPartId}
          onClose={handleClosePreview}
        />
      </>
    );
  }
);

const PHYSICS_SLIDERS = [
  { key: 'eyeJellyIntensity', min: 0, max: 2, step: 0.05, defaultValue: 1.15 },
  { key: 'clothIntensity', min: 0, max: 2, step: 0.05, defaultValue: 1.15 },
  { key: 'hairStiffness', min: 0.2, max: 2, step: 0.05, defaultValue: 1 },
  { key: 'hairDamping', min: 0.2, max: 1.5, step: 0.01, defaultValue: 0.72 },
  { key: 'earBounce', min: 0, max: 2, step: 0.05, defaultValue: 1.1 },
  { key: 'bustIntensity', min: 0, max: 2, step: 0.05, defaultValue: 1 },
  { key: 'bustSoftness', min: 0.5, max: 1.8, step: 0.05, defaultValue: 1 },
  { key: 'breathSpeed', min: 0.4, max: 2, step: 0.05, defaultValue: 1 },
  { key: 'blinkInterval', min: 1.5, max: 7, step: 0.1, defaultValue: 3.4, unit: 's' },
] as const;

interface PhysicsEditorProps {
  capabilities: RigCapabilities;
  physicsConfig: PhysicsConfig;
  onChangePhysics: (patch: Partial<PhysicsConfig>) => void;
  onResetPhysics: () => void;
}

export const PhysicsEditor: React.FC<PhysicsEditorProps> = React.memo(
  ({ capabilities, physicsConfig, onChangePhysics, onResetPhysics }) => {
    const { locale, t } = useI18n();
    const extras = useStudioExtras(locale);
    const physicsToggles = buildPhysicsToggleItems(capabilities, t);

    return (
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {t.physicsEngine}
          </span>
          <button
            type="button"
            onClick={onResetPhysics}
            className="md3-interactive flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container-high)',
              color: 'var(--md-sys-color-on-surface)',
            }}
          >
            <RotateCcw className="w-3 h-3" />
            <span>{extras.resetPhysics}</span>
          </button>
        </div>

        {!capabilities.ledGlow && (
          <div
            className="px-3 py-2 rounded-[12px] flex items-center gap-2 text-[11px]"
            style={{
              background: 'var(--md-sys-color-secondary-container)',
              color: 'var(--md-sys-color-on-secondary-container)',
            }}
          >
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>{t.characterNoLedHint}</span>
          </div>
        )}

        <div
          className="rounded-[14px] overflow-hidden divide-y"
          style={{
            background: 'var(--md-sys-color-surface-container-low)',
            border: '1px solid var(--md-sys-color-outline-variant)',
            borderColor: 'var(--md-sys-color-outline-variant)',
          }}
        >
          {physicsToggles.map((item) => {
            const on = item.key === 'expressive' ? physicsConfig.expressive !== false : physicsConfig[item.key];
            return (
              <button
                key={item.key}
                type="button"
                role="switch"
                aria-checked={on}
                onClick={() => onChangePhysics({ [item.key]: !on })}
                className="w-full min-h-11 px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer"
                style={{ borderColor: 'var(--hig-separator)' }}
              >
                <span className="text-[12px] font-medium">{item.title}</span>
                <span
                  className="relative w-10 h-5.5 rounded-full transition-colors shrink-0"
                  style={{
                    background: on
                      ? 'var(--md-sys-color-primary)'
                      : 'var(--md-sys-color-surface-container-highest)',
                  }}
                >
                  <span
                    className="absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform"
                    style={{
                      transform: on ? 'translateX(18px)' : 'translateX(0)',
                    }}
                  />
                </span>
              </button>
            );
          })}
        </div>

        <div
          className="rounded-[14px] p-3 flex flex-col gap-0.5"
          style={{
            background: 'var(--md-sys-color-surface-container-low)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          {PHYSICS_SLIDERS.map(({ key, ...settings }) => {
            if ((key === 'bustIntensity' || key === 'bustSoftness') && !capabilities.bust) return null;
            const label = key === 'eyeJellyIntensity' ? t.eyeJelly : t[key];
            return (
              <StudioSlider key={key} {...settings} label={label} value={physicsConfig[key]}
                onChange={value => onChangePhysics({ [key]: value })} />
            );
          })}
        </div>
      </div>
    );
  }
);
