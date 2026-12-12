import { SAR_CARD_COPY } from '../sarCard/sarCardI18n';
import { MD3_BACKDROPS, md3BackdropLabel } from '../stage/md3Backdrops';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { COMMAND_TABS, findCommands, nextCommandTab, type CommandTab, type SearchableCommand } from './commandMenu';
import { QQLogoIcon } from './BrandLinkWithGuide';
import {
  Camera,
  WandSparkles,
  Upload,
  Link2,
  Compass,
  Copy,
  CornerDownLeft,
  Download,
  Gem,
  Grid3X3,
  EyeOff,
  HelpCircle,
  ImagePlus,
  Music2,
  Layers,
  Maximize2,
  Mic,
  MessagesSquare,
  Moon,
  MousePointer2,
  Palette,
  PanelRight,
  Redo2,
  RotateCcw,
  Search,
  Shield,
  Shirt,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Sun,
  Undo2,
  SquareDashedMousePointer,
  Users,
  Video,
  Wind,
  X,
  Ribbon,
} from 'lucide-react';
import {
  EXPRESSION_PRESETS,
  type RigCapabilities,
  type ParamDefinition,
  type RenderOptions,
  type TrackingMode,
} from '../types/live2d';
import { useModalDialog } from '../hooks/useModalDialog';
import { filterParamDefinitionsForCapabilities } from './studioPanelModel';
import type { InspectorTab } from './InspectorPanel';
import { resolvePropLabel } from '../characters/registry';
import type { CharacterPropSpec } from '../characters/types';
import { countWornOutfitAccessories } from '../characters/outfitAccessories';
import { useI18n } from '../i18n/translations';
import { expressionsFor, expressionLabel } from '../characters/expressions';
import { GESTURES } from '../characters/gestures';
import { CUBISM_EXPORT_COPY } from '../export/cubismPrompt';
import { useStudioExtras } from './studioI18nExtras';
import type { MusicChoice } from './OptionMenu';
import { STAGE_COPY } from '../stage/stageI18n';
import { ACCESSORY_COPY } from '../accessories/accessoryI18n';

export interface CommandItem extends SearchableCommand {
  id: string;
  shortcut?: string;
  active?: boolean;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  onClose: () => void;
  capabilities: RigCapabilities;
  onOpenEditor: (tab: InspectorTab, parameter?: ParamDefinition) => void;
  onOpenGroup: () => void;
  onOpenWeChat: () => void;
  feedbackLabel: string;
  onFeedback?: () => void;
  activeExpressionId: string;
  onSelectExpression: (id: string) => void;
  onPlayGesture?: (id: string) => void;
  onFrameGestures: () => void;
  characterProps: readonly CharacterPropSpec[];
  partStates: Record<string, { visible: boolean; opacity: number }>;
  onToggleProp: (propId: string) => void;
  onToggleAllProps: (visible: boolean) => void;
  outfitAccessoryIds: readonly string[];
  onToggleOutfitAccessories: () => void;
  trackingMode: TrackingMode;
  onChangeMode: (mode: TrackingMode) => void;
  onStartPrivacyTracking: () => void;
  onToggleAudioLipSync: () => void;
  audioActive: boolean;
  showMeshWireframe: boolean;
  backgroundStyle: RenderOptions['backgroundStyle'];
  onChangeRenderOptions: (patch: Partial<RenderOptions>) => void;
  onUploadBackground: () => void;
  md3BackgroundId?: string;
  onSelectMd3Background?: (id: string) => void;
  onRestoreBackground?: () => void;
  onToggleCast?: () => void;
  onToggleAccessories?: () => void;
  musicChoice: MusicChoice;
  hasCustomMusic?: boolean;
  onChangeMusic: (choice: MusicChoice) => void;
  onUploadMusic: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSnapshot: () => void;
  onExportLook: () => void;
  onImportLook: () => void;
  onCopyShareUrl: () => void;
  onToggleSarCard: () => void;
  sarCardOpen: boolean;
  onCopyObsUrl?: () => void;
  obsSyncCount?: number;
  holoCardOpen?: boolean;
  onToggleHoloCard?: () => void;
  onResetParams: () => void;
  onResetView: () => void;
  onResetParts: () => void;
  onResetPhysics: () => void;
  onToggleInspector: () => void;
  inspectorOpen: boolean;
  onExportRigJson: () => void;
  onExportCubism: () => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onOpenShortcuts: () => void;
  onReplayTour?: () => void;
  onToggleChrome?: () => void;
}

const EXPR_INTENT_KEYWORDS: Record<string, string> = {
  default: 'neutral default 默认 中性 归位 normal',
  happy: 'happy smile 开心 微笑 笑元气 joy',
  focused: 'focused serious 专注 冷静 思考 focus',
  amused: 'amused wink 眨眼 俏皮 坏笑 play',
  sleepy: 'sleepy tired 困倦 睡觉 闭眼 sleep',
  shy: 'shy pout blush 害羞 鼓腮 脸红 嘟嘴',
  surprised: 'surprised starry wow 惊喜 惊讶 星星眼 星芒',
  smug: 'smug grin 得意 坏笑 自信',
};

const CommandOption = React.memo(function CommandOption({ item, idx, selected, setSelectedIndex, executeItem }: {
  item: CommandItem;
  idx: number;
  selected: boolean;
  setSelectedIndex: (index: number) => void;
  executeItem: (item: CommandItem) => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-cmd-idx={idx}
      data-command={item.id}
      id={`studio-command-${idx}`}
      role="option"
      tabIndex={-1}
      aria-selected={selected}
      onMouseMove={selected ? undefined : () => setSelectedIndex(idx)}
      onClick={() => executeItem(item)}
      className="w-full px-3 py-2 rounded-[12px] flex items-center justify-between gap-2.5 text-left cursor-pointer transition-colors"
      style={{
        background: selected
          ? 'var(--md-sys-color-primary-container)'
          : 'transparent',
        color: selected
          ? 'var(--md-sys-color-on-primary-container)'
          : 'var(--md-sys-color-on-surface)',
      }}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-6 h-6 flex items-center justify-center shrink-0 opacity-85">
          {item.icon}
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-medium flex items-center gap-1.5">
            <span className="break-words">{item.title}</span>
            {item.active && (
              <span
                className="text-[10px] shrink-0 px-1.5 py-0.2 rounded-full font-semibold"
                style={{
                  background: 'var(--md-sys-color-secondary-container)',
                  color: 'var(--md-sys-color-on-secondary-container)',
                }}
              >
                {t.characterActive}
              </span>
            )}
          </div>
          {item.subtitle && (
            <div className="text-[11px] truncate opacity-75">{item.subtitle}</div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {item.shortcut && <kbd className="studio-kbd">{item.shortcut}</kbd>}
        {selected && <CornerDownLeft className="w-3.5 h-3.5 opacity-75" />}
      </div>
    </button>
  );
});

const BACKGROUNDS = {
  transparent: 'transparent alpha hide background 隐藏背景 透明 背景 去背景 棋盘格',
  studio: 'studio grid background 网格 背景 默认背景',
  dark: 'dark background 暗夜 背景 深蓝',
  chroma: 'chroma green screen background 绿幕 抠像 obs',
} as const;

const MODES: readonly [TrackingMode, typeof Video, string][] = [
  ['cursor', MousePointer2, 'cursor follow 光标 跟随 鼠标 视线'],
  ['gyro', Compass, 'gyro gyroscope gravity tilt motion 陀螺仪 重力 感应 倾斜 摇晃'],
  ['demo', Sparkles, 'demo showcase 演示 自动 播放'],
  ['webcam', Video, 'webcam camera track face 面捕 摄像头 追踪'],
  ['manual', SlidersHorizontal, 'manual sliders 手动 滑块 调参'],
];

export const CommandPalette: React.FC<CommandPaletteProps> = React.memo(
  (p) => {
    const { onClose, onOpenEditor, capabilities } = p;
    const { locale, t, getBgLabel, getModeLabel } = useI18n();
    const extras = useStudioExtras(locale);
    const dialog = useModalDialog(true);
    const [tab, setTab] = useState<CommandTab>('all');
    const [query, setQuery] = useState('');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const listRef = useRef<HTMLDivElement | null>(null);

    useLayoutEffect(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, []);

    const commands = useMemo(() => {
      const items: CommandItem[] = [];
      const action = (
        group: CommandItem['group'], id: string, title: string, Icon: React.ComponentType<{ className?: string }>,
        run: CommandItem['run'] | undefined, keywords: string,
        options?: Pick<CommandItem, 'subtitle' | 'active' | 'shortcut'>,
      ) => {
        if (run) items.push({ group, id: 'action-' + id, title, icon: <Icon className="w-4 h-4" />, run, keywords, ...options });
      };

      const editors: [InspectorTab, string, string, typeof Mic][] = [
        ['params', t.tabParams, 'parameters 调参 参数', SlidersHorizontal],
        ['parts', t.tabParts, 'layers parts 图层 部件', Layers],
        ['physics', t.tabPhysics, 'physics 物理', Wind],
        ['speech', t.speechTab, 'speech TTS 说话 朗读 云端 API', Mic],
      ];
      for (const [tab, title, keywords, Icon] of editors) {
        items.push({ id: 'editor-' + tab, group: 'edit', title, keywords,
          icon: <Icon size={16} />, run: () => p.onOpenEditor(tab) });
      }

      for (const [mode, Icon, words] of MODES) {
        const title = getModeLabel(mode);
        items.push({
          id: 'mode-' + mode, group: 'modes', title, keywords: title + ' ' + words,
          active: p.trackingMode === mode, icon: <Icon className="w-4 h-4" />, run: () => p.onChangeMode(mode),
        });
      }
      action('modes', 'privacy-tracking', t.privacy + ' · ' + t.privacyLandmarksOnly, Shield,
        p.onStartPrivacyTracking, 'privacy landmarks 开隐私面捕 隐私 面捕 点云 仅捕捉点 anonymous', { subtitle: t.liveTracking });
      action('modes', 'audio-lipsync', t.audioLipSync + (p.audioActive ? ' (ON)' : ''), Mic,
        p.onToggleAudioLipSync, 'audio mic lipsync 音捕 麦克风 嘴型 语音', { active: p.audioActive });

      if (p.onPlayGesture) {
        const play = p.onPlayGesture;
        for (const g of GESTURES) {
          action('expressions', 'gesture-' + g.id, g.labels[locale], Sparkles, () => play(g.id),
            ['gesture motion 动作 動作 モーション 동작', g.name, g.nameZh].join(' '), { subtitle: g.duration + ' s' });
        }
        const title = { 'zh-CN': '预留动作空间', 'zh-TW': '預留動作空間', en: 'Frame full gestures',
          ja: '動作に合わせて全身表示', ko: '동작에 맞게 전신 보기' }[locale];
        action('stage', 'frame-gestures', title, Maximize2, p.onFrameGestures, '动作 安全取景 全身 fit gesture framing OBS');
      }

      expressionsFor(capabilities.articulation).forEach((expr, idx) => {
        const label = expressionLabel(expr, locale, t.exprNames);
        items.push({
          id: 'expr-' + expr.id, group: 'expressions', title: t.expressions + ': ' + label, subtitle: expr.name,
          keywords: `${label} ${expr.name} ${expr.nameZh} ${EXPR_INTENT_KEYWORDS[expr.id] ?? ''}`,
          shortcut: idx < EXPRESSION_PRESETS.length ? String(idx + 1) : undefined, active: p.activeExpressionId === expr.id,
          icon: <Smile className="w-4 h-4" style={{ color: expr.accent }} />, run: () => p.onSelectExpression(expr.id),
        });
      });

      if (p.characterProps.length) {
        const allOn = p.characterProps.every(prop => p.partStates[prop.id]?.visible);
        items.push({
          id: 'prop-all-toggle', group: 'expressions',
          title: extras.propsTitle + ': ' + (allOn ? extras.propsAllOff : extras.propsAllOn),
          keywords: 'props memes 道具 梗件 全开 全关 铁盆 白米饭 ' + extras.propsAllOn,
          icon: <Sparkles className="w-4 h-4" />, run: () => p.onToggleAllProps(!allOn),
        });
        for (const prop of p.characterProps) {
          const label = resolvePropLabel(prop, locale);
          items.push({
            id: 'prop-' + prop.id, group: 'expressions', title: extras.propsTitle + ': ' + label,
            keywords: `${label} ${prop.keywords} prop 道具 梗`, active: !!p.partStates[prop.id]?.visible,
            icon: <span className="text-[14px] leading-none">{prop.icon}</span>, run: () => p.onToggleProp(prop.id),
          });
        }
      }
      if (p.outfitAccessoryIds.length) {
        const anyWorn = countWornOutfitAccessories(p.outfitAccessoryIds, p.partStates) > 0;
        action('expressions', 'outfit-accessories',
          extras.outfitAccessoriesTitle + ': ' + (anyWorn ? extras.outfitAccessoriesOff : extras.outfitAccessoriesOn),
          Shirt, p.onToggleOutfitAccessories,
          'outfit accessories take off remove detach strap ribbon pouch 配饰 饰品 拆下 拆掉 脱下 摘掉 戴回 飘带 腰包 衣服',
          { shortcut: 'A', active: !anyWorn });
      }

      // Search ties are ordered by insertion. Keep this order independent of the grouped, empty query.
      action('share', 'holo-card', t.holoCardMode + (p.holoCardOpen ? ' (ON)' : ''), Gem, p.onToggleHoloCard,
        'holo card 2.5d 3d lenticular foil card 全息卡 立体卡 光栅卡 闪卡 破框 镭射',
        { subtitle: t.holoCardModeTooltip, active: p.holoCardOpen });
      const sar = SAR_CARD_COPY[locale];
      action('share', 'sar-card', sar.button, WandSparkles, p.onToggleSarCard,
        'sar card 3d mp4 闪卡 卡牌 导出 镭射', { subtitle: sar.hint, active: p.sarCardOpen });
      action('share', 'share', t.shareLink, Link2, p.onCopyShareUrl, 'share link url 分享 链接');
      action('share', 'export-look', t.exportLook, Download, p.onExportLook, 'export look json 保存 造型');
      action('share', 'import-look', t.importLook, Upload, p.onImportLook, 'import look json 恢复 造型');
      action('share', 'snapshot', t.snapshot, Camera, p.onSnapshot, 'snapshot photo picture capture 拍照 快照 截图 保存 图片 png');
      const watching = (p.obsSyncCount ?? 0) > 0;
      action('share', 'copy-obs-url', t.copyObsUrl, Copy, p.onCopyObsUrl,
        'obs stream transparent alpha browser source mirror 透明源 直播 镜像 复制链接',
        { active: watching, subtitle: watching ? `${t.obsSyncing} (${p.obsSyncCount})` : t.obsMirrorLabel });
      action('edit', 'wireframe', t.wireframe + (p.showMeshWireframe ? ' (ON)' : ''), Grid3X3,
        () => p.onChangeRenderOptions({ showMeshWireframe: !p.showMeshWireframe }),
        'wireframe mesh grid 线框 网格 透视 多边形', { shortcut: 'W', active: p.showMeshWireframe });
      const dark = p.theme === 'dark';
      action('stage', 'theme', t.toggleTheme, dark ? Sun : Moon, p.onToggleTheme,
        'theme dark light night 暗黑 深色 夜间 浅色 明亮 主题 切换',
        { shortcut: 'D', subtitle: dark ? 'Dark → Light' : 'Light → Dark' });

      for (const backgroundStyle of Object.keys(BACKGROUNDS) as Array<keyof typeof BACKGROUNDS>) {
        action('stage', 'bg-' + backgroundStyle, t.switchBg + ': ' + getBgLabel(backgroundStyle),
          Layers, () => p.onChangeRenderOptions({ backgroundStyle }), BACKGROUNDS[backgroundStyle],
          { active: p.backgroundStyle === backgroundStyle });
      }
      const selectColor = p.onSelectMd3Background;
      if (selectColor) {
        for (const item of MD3_BACKDROPS) {
          items.push({
            id: 'action-bg-md3-' + item.id, group: 'stage', title: t.bgMd3Select + ' · ' + t.bgColors[item.id],
            keywords: `md3 material design background ${md3BackdropLabel(item)} ${item.color}`,
            active: p.md3BackgroundId === item.id, icon: <Palette className="w-4 h-4" style={{ fill: item.color }} />,
            run: () => selectColor(item.id),
          });
        }
      }
      if (p.md3BackgroundId) action('stage', 'bg-restore', t.bgRestore, RotateCcw, p.onRestoreBackground,
        'restore reset previous original background 恢复 还原 原本 原来 背景');
      action('stage', 'stage-cast', STAGE_COPY[locale].castTitle, Users, p.onToggleCast,
        'cast multi character stage together duo 同台 多人 多角色 双人 合演 舞台 一起');
      action('expressions', 'accessory-library', ACCESSORY_COPY[locale].title, Ribbon,
        p.onToggleAccessories, ACCESSORY_COPY[locale].paletteKeywords);
      action('stage', 'bg-upload', t.uploadBg, ImagePlus, p.onUploadBackground,
        'upload custom background image 上传 背景 图片 自定义 photo', { active: p.backgroundStyle === 'image' });
      const music = (choice: MusicChoice, title: string, keywords: string) =>
        action('stage', 'music-' + choice, title, Music2, () => p.onChangeMusic(choice), keywords,
          { active: p.musicChoice === choice });
      music('default', t.musicDefault, 'music bgm audio default 音乐 背景音乐 默认');
      if (p.hasCustomMusic) music('custom', t.musicCustom, 'music custom 自定义 音乐');
      action('stage', 'music-upload', t.musicUpload, Music2, p.onUploadMusic, 'upload music audio mp3 上传 音乐 音频');
      music('off', t.music + ': ' + t.musicOff, 'mute music off 关闭 静音 音乐');
      action('edit', 'reset-params', `${t.reset} (${t.tabParams})`, RotateCcw, p.onResetParams,
        'reset pose params 归位 重置 姿态 参数 恢复默认', { shortcut: 'R' });
      action('stage', 'reset-view', t.recenter, Maximize2, p.onResetView,
        'recenter fit view zoom pan 居中 视角 缩放 复位', { shortcut: '0' });
      action('edit', 'reset-layers', extras.resetLayers, Layers, p.onResetParts,
        'reset layers parts 恢复默认图层 重置图层 显示全部');
      action('edit', 'reset-physics', extras.resetPhysics, Wind, p.onResetPhysics,
        'reset physics 重置物理 物理 默认');
      action('edit', 'toggle-inspector', p.inspectorOpen ? extras.collapseInspector : extras.expandInspector,
        PanelRight, p.onToggleInspector, 'inspector panel toggle 开关检查器 收起 展开 右侧面板', { shortcut: 'I' });
      if (p.canUndo) action('edit', 'undo', t.undo, Undo2, p.onUndo, 'undo revert 撤销 回退', { shortcut: '⌘Z' });
      if (p.canRedo) action('edit', 'redo', t.redo, Redo2, p.onRedo, 'redo 重做 恢复', { shortcut: '⌘⇧Z' });
      action('share', 'export', t.exportRigJson, Download, p.onExportRigJson, 'export rig json 导出 配置 下载');
      const cubism = CUBISM_EXPORT_COPY[locale];
      action('share', 'export-cubism', cubism.buttonTitle, Layers, p.onExportCubism, cubism.paletteKeywords);
      action('help', 'shortcuts', extras.shortcutsTitle, HelpCircle, p.onOpenShortcuts,
        'shortcuts keyboard help 快捷键 帮助 键位', { shortcut: '?' });
      action('help', 'qq', t.qqSupportTitle, QQLogoIcon, p.onOpenGroup,
        'QQ 群 交流群 加群 社区 帮助 支持 chat community help support', { subtitle: t.qqTooltip });
      action('help', 'wechat', t.weChatTitle, MessagesSquare, p.onOpenWeChat,
        'wechat weixin contact commissions paid custom Live2D SAR 闪卡 微信 好友码 二维码 付费 有偿 定制');
      action('help', 'feedback', p.feedbackLabel, SquareDashedMousePointer, p.onFeedback,
        'feedback annotate region AI 建议 意见 反馈 圈选 标注 问题');
      action('help', 'tour', t.tourReplay, HelpCircle, p.onReplayTour, 'tour onboarding tutorial 导览 教程 新手');
      action('stage', 'chrome', t.hideChrome, EyeOff, p.onToggleChrome,
        'hide chrome ui controls 隐藏 控件 关闭界面 全屏', { shortcut: 'H' });
      return items;
    }, [p, t, locale, extras, getBgLabel, getModeLabel]);

    const parameterCommands = useMemo(() => filterParamDefinitionsForCapabilities(null, capabilities)
      .map((def): CommandItem => ({
        id: `param-${def.id}`,
        group: 'edit',
        title: t.paramLabels[def.id] ?? def.label,
        subtitle: `${t.paramGroups[def.group]} · ${def.id}`,
        keywords: `${def.labelZh} ${def.label} ${t.tabParams}`,
        icon: <SlidersHorizontal size={16} />,
        run: () => onOpenEditor('params', def),
      })), [capabilities, onOpenEditor, t]);

    const filtered = useMemo(
      () => findCommands(commands, parameterCommands, tab, query),
      [commands, parameterCommands, tab, query],
    );

    const changeTab = (next: CommandTab) => {
      setTab(next);
      setSelectedIndex(0);
    };
    const changeQuery = (value: string) => {
      setQuery(value);
      setSelectedIndex(0);
    };

    useLayoutEffect(() => {
      const list = listRef.current;
      if (list) list.scrollTop = 0;
      dialog.current?.querySelector('[role="tab"][aria-selected="true"]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [tab, query, dialog]);

    useLayoutEffect(() => {
      listRef.current?.querySelector(`[data-cmd-idx="${selectedIndex}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }, [selectedIndex]);

    const executeItem = React.useCallback((item: CommandItem | undefined) => {
      if (!item) return;
      onClose();
      item.run();
    }, [onClose]);

    const handleKeyDown = (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229 || e.target !== inputRef.current) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((i) =>
          filtered.length ? (i - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === 'Enter') {
        e.preventDefault();
        executeItem(filtered[selectedIndex]);
      }
    };

    return (
      <dialog
        ref={dialog}
        aria-label={t.commandPalette}
        onCancel={onClose}
        className="studio-keyboard-dialog items-start pt-[min(10dvh,96px)] px-3"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className="w-full max-w-[540px] rounded-[22px] hig-material-elevated overflow-hidden flex flex-col palette-enter"
          style={{ maxHeight: 'min(78dvh, 740px)' }}
          onKeyDown={handleKeyDown}
        >
          {/* Search Header */}
          <div
            className="pl-4 pr-1.5 sm:pr-3 h-13 border-b flex items-center gap-1.5 sm:gap-2.5 shrink-0"
            style={{ borderColor: 'var(--hig-separator)' }}
          >
            <Search className="w-4 h-4 text-[var(--md-sys-color-primary)] shrink-0" />
            <input
              ref={inputRef}
              role="combobox"
              aria-controls="studio-command-results"
              aria-autocomplete="list"
              aria-expanded
              aria-activedescendant={filtered[selectedIndex] ? `studio-command-${selectedIndex}` : undefined}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              type="text"
              value={query}
              onChange={(e) => changeQuery(e.target.value)}
              placeholder={t.commandSearchPlaceholder}
              aria-label={t.commandSearchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-base sm:text-[13.5px] font-medium outline-none placeholder:text-[var(--md-sys-color-on-surface-variant)]"
              style={{ color: 'var(--md-sys-color-on-surface)' }}
            />
            {query && (
              <button
                type="button"
                onClick={() => { changeQuery(''); inputRef.current?.focus(); }}
                aria-label={extras.clearSearch}
                className="size-11 shrink-0 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              >
                <X className="w-3.5 h-3.5 text-[var(--md-sys-color-on-surface-variant)]" />
              </button>
            )}
            <button type="button" aria-label={t.closePanel} onClick={onClose}
              className="grid size-11 shrink-0 place-items-center rounded-full cursor-pointer">
              <span className="hidden lg:block"><kbd className="studio-kbd">ESC</kbd></span>
              <X size={18} className="lg:hidden" />
            </button>
          </div>

          <div role="tablist" aria-label={t.commandPalette} className="command-tabs">
            {COMMAND_TABS.map((id) => (
              <button
                key={id}
                type="button"
                id={`command-tab-${id}`}
                role="tab"
                aria-selected={id === tab}
                aria-controls="command-panel"
                tabIndex={id === tab ? 0 : -1}
                onClick={() => changeTab(id)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    inputRef.current?.focus();
                    return;
                  }
                  const next = nextCommandTab(id, event.key);
                  if (!next) return;
                  event.preventDefault();
                  changeTab(next);
                  dialog.current?.querySelector<HTMLButtonElement>(`#command-tab-${next}`)?.focus();
                }}
              >
                {t.commandGroup[id]}
              </button>
            ))}
          </div>

          <div ref={listRef} role="tabpanel" id="command-panel" aria-labelledby={`command-tab-${tab}`}
            className="min-h-0 overflow-y-auto overscroll-contain studio-scroll p-2">
            {filtered.length === 0 && (
              <div role="status" className="py-4 text-center text-[13px] text-[var(--md-sys-color-on-surface-variant)]">
                {t.commandEmpty}
                {tab !== 'all' && (
                  <button type="button" className="mx-auto mt-2 block h-11 rounded-full px-4 text-[var(--md-sys-color-primary)] cursor-pointer"
                    onClick={() => { changeTab('all'); inputRef.current?.focus(); }}>
                    {t.commandAllResults}
                  </button>
                )}
              </div>
            )}
            <div id="studio-command-results" role="listbox" aria-label={t.commandPalette} className="flex flex-col gap-0.5">
              {filtered.map((item, idx) => (
                <React.Fragment key={item.id}>
                  {tab === 'all' && !query.trim() && item.group !== filtered[idx - 1]?.group && (
                    <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                      {t.commandGroup[item.group]}
                    </div>
                  )}
                  <CommandOption item={item} idx={idx} selected={idx === selectedIndex}
                    setSelectedIndex={setSelectedIndex} executeItem={executeItem} />
                </React.Fragment>
              ))}
            </div>
          </div>

          {/* Footer hint */}
          <div
            className="shrink-0 px-4 py-2 border-t hidden lg:flex items-center justify-between text-[11px] text-[var(--md-sys-color-on-surface-variant)]"
            style={{ borderColor: 'var(--hig-separator)' }}
          >
            <span>↑ ↓ &nbsp; Enter</span>
            <span>{t.commandNavigation}</span>
          </div>
        </div>
      </dialog>
    );
  }
);
