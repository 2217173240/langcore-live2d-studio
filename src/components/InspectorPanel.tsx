import React, { useLayoutEffect, useCallback, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Layers,
  RotateCcw,
  Sliders,
  Volume2,
  Wind,
} from 'lucide-react';
import type { ParamGroupId, ParamId } from '../types/live2d';
import { PanelEditor, PARAM_GROUPS, type EditorProps } from './StudioControls';
import { ParamSliderRow } from './StudioSlider';
import { useI18n } from '../i18n/translations';
import { useStudioExtras } from './studioI18nExtras';
import { filterParamDefinitionsForCapabilities, type ParamDisplay } from './studioPanelModel';

export type InspectorTab = 'params' | 'parts' | 'physics' | 'speech';
interface InspectorPanelProps extends EditorProps {
  open: boolean;
  onToggleOpen: () => void;
  tab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  revealGroup?: ParamGroupId;
  params: ParamDisplay;
  onChangeParam: (id: ParamId, value: number) => void;
  onResetParamGroup: (groupId: ParamGroupId) => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = React.memo(
  (props) => {
    const { open, onToggleOpen, tab, onChangeTab, capabilities, revealGroup,
      params, onChangeParam, onResetParamGroup } = props;
    const { locale, t } = useI18n();
    const extras = useStudioExtras(locale);
    const [collapsedParamGroups, setCollapsedParamGroups] = useState<Record<string, boolean>>({
      brows: true,
      physics: true,
    });
    useLayoutEffect(() => {
      if (revealGroup) setCollapsedParamGroups((prev) => ({ ...prev, [revealGroup]: false }));
    }, [revealGroup]);
    const toggleParamGroup = useCallback(
      (id: string) => setCollapsedParamGroups((prev) => ({ ...prev, [id]: !prev[id] })),
      []
    );

    const inspectorTabs = useMemo(
      () =>
        [
          { id: 'params' as const, label: t.tabParams, icon: <Sliders className="w-3 h-3" /> },
          { id: 'parts' as const, label: t.tabParts, icon: <Layers className="w-3 h-3" /> },
          { id: 'physics' as const, label: t.tabPhysics, icon: <Wind className="w-3 h-3" /> },
          { id: 'speech' as const, label: t.speechTab, icon: <Volume2 className="w-3 h-3" /> },
        ],
      [t]
    );
    const activeTab = inspectorTabs.find((item) => item.id === tab) ?? inspectorTabs[0];

    if (!open) {
      return (
        <aside
          data-tour="inspector"
          className="fixed top-[76px] right-3 z-20 w-[312px] max-w-[calc(100vw-1.5rem)] rounded-[16px] hig-material overflow-hidden"
        >
          <button
            type="button"
            onClick={onToggleOpen}
            data-tooltip={extras.expandInspector}
            aria-label={extras.expandInspector}
            className="w-full h-11 px-3 flex items-center gap-2 cursor-pointer text-left"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            <span className="shrink-0 text-[var(--md-sys-color-primary)]">{activeTab.icon}</span>
            <span className="text-[12px] font-semibold shrink-0">{extras.inspectorTitle}</span>
            <span className="text-[11px] truncate" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
              {activeTab.label}
            </span>
            <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
          </button>
        </aside>
      );
    }

    return (
      <>
        <aside
          data-tour="inspector"
          className="fixed top-[76px] bottom-3 right-3 z-20 w-[312px] max-w-[calc(100vw-1.5rem)] rounded-[20px] hig-material flex flex-col overflow-hidden"
        >
          {/* Segmented Inspector Tabs + Collapse Button */}
          <div
            className="p-2 border-b flex items-center gap-1"
            style={{ borderColor: 'var(--hig-separator)' }}
          >
            {inspectorTabs.map((tItem) => {
              const active = tab === tItem.id;
              return (
                <button
                  key={tItem.id}
                  type="button"
                  onClick={() => onChangeTab(tItem.id)}
                  aria-pressed={active}
                  aria-label={tItem.label}
                  className="md3-interactive flex-1 min-w-0 h-9 px-0.5 rounded-full text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                  style={{
                    background: active ? 'var(--md-sys-color-primary-container)' : 'transparent',
                    color: active
                      ? 'var(--md-sys-color-on-primary-container)'
                      : 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  {locale.startsWith('zh') && <span className="shrink-0">{tItem.icon}</span>}
                  <span className="truncate">{tItem.label}</span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={onToggleOpen}
              data-tooltip={extras.collapseInspector}
              aria-label={extras.collapseInspector}
              className="md3-interactive w-8 h-8 rounded-full flex items-center justify-center cursor-pointer shrink-0"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Tab Body */}
          <div className="flex-1 overflow-y-auto studio-scroll p-3">
            {tab === 'params' && (
              <div className="flex flex-col gap-2">
                {PARAM_GROUPS.map((groupId) => {
                  const isCollapsed = !!collapsedParamGroups[groupId];
                  return (
                    <div
                      key={groupId}
                      className="rounded-[14px] overflow-hidden"
                      style={{
                        background: 'var(--md-sys-color-surface-container-low)',
                        border: '1px solid var(--md-sys-color-outline-variant)',
                      }}
                    >
                      <div
                        className="w-full px-2.5 py-1.5 flex items-center gap-1.5"
                        style={{ background: 'var(--md-sys-color-surface-container)' }}
                      >
                        <button
                          type="button"
                          onClick={() => toggleParamGroup(groupId)}
                          className="flex-1 min-w-0 py-0.5 text-left cursor-pointer"
                        >
                          <span className="text-[12px] font-semibold">{t.paramGroups[groupId]}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onResetParamGroup(groupId)}
                          data-tooltip={t.reset}
                          aria-label={`${t.reset} ${t.paramGroups[groupId]}`}
                          className="md3-interactive flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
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
                          onClick={() => toggleParamGroup(groupId)}
                          aria-label={t.paramGroups[groupId]}
                          className="w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="w-3.5 h-3.5 text-[var(--md-sys-color-on-surface-variant)]" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-[var(--md-sys-color-on-surface-variant)]" />
                          )}
                        </button>
                      </div>

                      {!isCollapsed && (
                        <div className="px-3 py-1.5 flex flex-col gap-0.5">
                          {filterParamDefinitionsForCapabilities(groupId, capabilities).map((def) => (
                            <ParamSliderRow key={def.id} def={def} params={params} onChangeParam={onChangeParam} />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <PanelEditor tab={tab} controls={props} />
          </div>
        </aside>

      </>
    );
  }
);
