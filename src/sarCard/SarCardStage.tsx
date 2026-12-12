// SAR 3D card: holo-card-3d's single-card renderer driven by the live LangCore Live2D head, or by card art,
// effects and whole cards from the card library (SarLibraryPanel: built-in, saved in this browser, or followed
// GitHub repos). Opened from the top toolbar. Owns its own Live2D renderer, so the main stage is untouched.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CardGuide } from '../components/CardGuide';
import { createPortal } from 'react-dom';
import { Library, Maximize2, Minimize2, Pause, Play, RotateCcw, Save, Video, X } from 'lucide-react';
import { Live2DWebGLRenderer } from '../engine/webglRenderer';
import { loadRigManifest } from '../characters/loadRigManifest';
import { DEFAULT_CHARACTER_ID, findCharacterPack } from '../characters/registry';
import { useI18n } from '../i18n/translations';
import { useModalDialog } from '../hooks/useModalDialog';
import { createSarRenderer, type SarPalette, type SarRenderer } from './sarRenderer';
import { createSarLayers, type SarLayers } from './sarLayers';
import { SAR_CARD_COPY } from './sarCardI18n';
import { SAR_WORKSHOP_COPY } from './sarWorkshopI18n';
import {
  BUILTIN_EFFECTS,
  COLOR_KEYS,
  DEFAULT_FACE,
  DEFAULT_SETTINGS,
  FILE_SUFFIX,
  LIMITS,
  hexToVec,
  newId,
  type SarEffect,
  type SarFace,
  type SarFit,
  type SarItem,
  type SarSettings,
} from './sarPresets';
import { deleteItem, downloadItem, imageFileToDataUrl, importFiles, listItems, onItemsChange, saveItem } from './sarWorkshopStore';
import { SarLibraryPanel, type InUseSlot, type LibraryRepo, type LibraryTab } from './SarLibraryPanel';
import { MAX_REPOS, fetchRepoCards, loadFavorites, loadRepos, normalizeRepo, saveFavorites, saveRepos } from './sarLibraryStore';
import {
  applySarLostPointerCapture,
  applySarPointerCancel,
  applySarPointerDown,
  applySarPointerLeave,
  applySarPointerMove,
  applySarPointerUp,
  createSarPointerState,
  resetSarPointerState,
  resolveSarKeyAction,
  runSarVideoExport,
  shouldApplyInitialSarItem,
} from './sarCardInteraction';
import './sarCard.css';

const { sin, cos, PI, min, max, hypot } = Math;
const T = PI * 2;
const ASSET_BASE = `${import.meta.env.BASE_URL}sar-card/`;

const GAINS = ['holo', 'glass', 'sand', 'depth'] as const;
type GainKey = typeof GAINS[number];
type Cfg = SarSettings & Pick<SarEffect, GainKey>;
const DEFAULTS: Cfg = { ...DEFAULT_SETTINGS, holo: 100, glass: 100, sand: 100, depth: 100 };
const FIT_LABELS = { scale: 'size', x: 'offX', y: 'offY' } as const;
type SliderKey = GainKey | 'angle' | 'motion' | 'speed' | keyof SarFit;
const SLIDERS: Record<SliderKey, [number, number, number, string]> = {
  holo: [0, 200, 5, '%'],
  glass: [0, 200, 5, '%'],
  sand: [0, 200, 5, '%'],
  depth: [0, 200, 5, '%'],
  angle: [0, 30, 1, '°'],
  motion: [0, 100, 1, '%'],
  speed: [50, 200, 25, '×'],
  scale: [0.3, 2, 0.01, '%'],
  x: [-500, 500, 2, ''],
  y: [-700, 500, 2, ''],
};
const fill = (v: number, lo: number, hi: number) => ({ '--fill': `${((v - lo) / (hi - lo)) * 100}%` }) as React.CSSProperties;
const seconds = (speed: number) => Math.round(12000 / speed) / 30;
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** What is on the card. id: 'builtin:N' / 'default' / a workshop item id / 'draft' while an editor is open. */
type Selection<T> = { id: string; data: T };
type Panel =
  | { kind: 'face'; prev: Selection<SarFace>; editId?: string; name: string }
  | { kind: 'effect'; prev: Selection<SarEffect>; prevCfg: Cfg; editId?: string; name: string }
  | { kind: 'save'; name: string; author: string };

type Pose = Record<'yaw' | 'pitch' | 'pull' | 'px' | 'py' | 'scale', number>;
const REST: Pose = { yaw: 0, pitch: 0, pull: 0, px: 0, py: 0, scale: 1 };
const TILT: Pose = { ...REST, yaw: 17, pitch: -9 };
const SPRINGS: readonly [keyof Pose, number, number][] = [
  ['yaw', 195, 17], ['pitch', 195, 17], ['pull', 225, 16],
  ['px', 225, 16], ['py', 225, 16], ['scale', 210, 18],
];

function loadImage(src: string) {
  const img = new Image();
  // Published pictures come from GitHub CDNs (CORS *); without this the canvas would be tainted.
  img.crossOrigin = 'anonymous';
  img.src = src;
  return img.decode().then(() => img);
}

function paletteOf(e: SarEffect): SarPalette {
  const c = e.colors;
  return {
    edgeBase: hexToVec(c.edgeBase),
    edgeSpec: hexToVec(c.edgeSpec),
    metalTint: hexToVec(c.metalTint),
    aura: hexToVec(c.aura),
    sand1: hexToVec(c.sand1),
    sand2: hexToVec(c.sand2),
    part1: hexToVec(c.part1),
    part2: hexToVec(c.part2),
    sequins: [hexToVec(c.sequins[0]), hexToVec(c.sequins[1]), hexToVec(c.sequins[2]), hexToVec(c.sequins[3])],
  };
}

const idle = (n: number, angle: number): Pose => ({ ...REST, yaw: angle * 0.96 * sin(T * n), pitch: -angle * 0.54 * cos(T * n) });

// Reaching arm of the live 语核酱: [swing about the shoulder in radians, reach toward the viewer as a scale].
function armPose(n: number, st: Pose, motion: number): [number, number] {
  const t = T * n, a = motion / 80;
  return [
    a * (0.072 * sin(t + 0.6) + 0.018 * sin(2 * t + 1.9)) + 0.05 * st.pull - 0.0012 * st.pitch,
    a * (0.032 * sin(t - 0.5) + 0.008 * sin(2 * t + 1.1)) + 0.05 * st.pull,
  ];
}

export interface SarCardStageProps {
  onClose: () => void;
  /** Library item (card, face or effect) to put on the card once it has loaded. */
  openItemId?: string;
  /** Read-only items from packages loaded with ?pkg= (langcore.json `sarCards`). */
  remoteItems?: readonly SarItem[];
}

const EMPTY_LIBRARY: readonly SarItem[] = [];
// Only small, public built-in swatches survive closing the stage. User artwork stays per session.
let builtinCovers: { key: string; effects: string[]; face: string } | undefined;

export function SarCardStage({ onClose, openItemId, remoteItems = EMPTY_LIBRARY }: SarCardStageProps) {
  const { locale } = useI18n();
  const dialog = useModalDialog(true);
  useEffect(() => dialog.current?.focus({ preventScroll: true }), [dialog]);
  const copy = SAR_CARD_COPY[locale];
  const ws = SAR_WORKSHOP_COPY[locale];
  const [cfg, setCfg] = useState<Cfg>(DEFAULTS);
  const [effect, setEffect] = useState<Selection<SarEffect>>({ id: 'builtin:0', data: BUILTIN_EFFECTS[0] });
  const [face, setFace] = useState<Selection<SarFace>>({ id: 'default', data: DEFAULT_FACE });
  const [panel, setPanel] = useState<Panel | null>(null);
  const [storedItems, setItems] = useState<SarItem[]>();
  const items = storedItems ?? EMPTY_LIBRARY;
  const [playing, setPlaying] = useState(() => !reduceMotion());
  const [clean, setClean] = useState(false);
  const [ready, setReady] = useState(false);
  const [contextVersion, setContextVersion] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const exportController = useRef<AbortController | null>(null);
  const exportButton = useRef<HTMLButtonElement>(null);
  const exportProgress = useRef<HTMLSpanElement>(null);
  const restoreExportFocus = useRef(false);
  // at: where the message shows (the library for card actions, the controls for video export).
  const [msg, setMsg] = useState<{ text: string; ok?: boolean; at?: 'lib' } | null>(null);
  const [libOpen, setLibOpen] = useState(() => !matchMedia('(max-width: 1023px)').matches);
  // Bring the result of a save or import into view even if another category was selected.
  const [recentIds, setRecentIds] = useState<readonly string[]>([]);
  const [saving, setSaving] = useState(false);
  const [readingArt, setReadingArt] = useState(false);
  const artVersion = useRef(0);
  const [libTab, setLibTab] = useState<LibraryTab>('library');
  const [favorites, setFavorites] = useState<Set<string>>(loadFavorites);
  const [repoSpecs, setRepoSpecs] = useState<string[]>(loadRepos);
  const [repoCards, setRepoCards] = useState<Record<string, { status: LibraryRepo['status']; items: SarItem[] }>>({});
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [video, setVideo] = useState<{ url: string; name: string; ext: string } | null>(null);
  const [thumbs, setThumbs] = useState(builtinCovers);
  const [format, setFormat] = useState('MP4 · 1000×1400 · 30 FPS');

  // Both canvases are created per load: a WebGL context that was released cannot be taken again on the same element.
  const scene = useRef<{
    canvas: HTMLCanvasElement;
    sar: SarRenderer;
    layers: SarLayers;
    coverKey: string;
    requestDraw: () => void;
  } | null>(null);
  const holderRef = useRef<HTMLDivElement>(null);
  const scrubRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const selected = useMemo(() => ({ data: effect.data, palette: paletteOf(effect.data) }), [effect.data]);
  const controls = useRef({ cfg, selected, playing });
  controls.current = { cfg, selected, playing };
  const uRef = useRef(0.046);
  // Reduced motion opens on the settled pose instead of rendering an entrance while paused.
  const spring = useRef(playing ? { ...REST } : idle(uRef.current, cfg.angle));
  const velocity = useRef({ ...REST, scale: 0 });
  const requestDraw = useCallback(() => scene.current?.requestDraw(), []);
  const goal = useRef<Pose>({ ...REST });
  const pointer = useRef(createSarPointerState());
  const mountedRef = useRef(true);
  const videoUrlRef = useRef<string | null>(null);
  // A closed preview releases its URL. Only the current deterministic loop can be reopened.
  const take = useRef<{ clip?: { blob: Blob; ext: string; dpr: number } }>({});
  const exporting = () => !!(exportController.current || videoUrlRef.current);
  const appliedOpenItemIdRef = useRef<string | null>(null);
  const attemptedLocalIdRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    const onBlur = () => {
      resetSarPointerState(pointer.current);
      requestDraw();
    };
    window.addEventListener('blur', onBlur);
    return () => {
      mountedRef.current = false;
      exportController.current?.abort();
      window.removeEventListener('blur', onBlur);
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    };
  }, []);

  useEffect(() => {
    if (busy !== null || video !== null) {
      resetSarPointerState(pointer.current);
      restoreExportFocus.current = true;
    } else if (restoreExportFocus.current) {
      // The export trigger is re-mounted after cancellation, failure or preview dismissal.
      restoreExportFocus.current = false;
      const trigger = exportButton.current;
      (trigger?.getClientRects().length && !trigger.disabled ? trigger : dialog.current)?.focus({ preventScroll: true });
    }
  }, [busy, video]);

  const frame = useCallback((n: number, st: Pose, wink: number, c = controls.current.cfg, eff = controls.current.selected) => {
    if (!scene.current) return;
    const { sar, layers } = scene.current;
    const art = layers.paintChar(n, max(-1, min(1, st.yaw / 30)), max(-1, min(1, -st.pitch / 22)), wink, c.motion);
    const e = eff.data;
    if (art.fresh) {
      sar.upload('u_mid', art.char);
      sar.upload('u_map', art.map);
    }
    sar.draw({
      arm: layers.isStatic ? [0, 0] : armPose(n, st, c.motion),
      time: T * n,
      yaw: st.yaw,
      pitch: st.pitch,
      pull: st.pull,
      pullX: st.px,
      pullY: st.py,
      scale: st.scale,
      pattern: e.pattern,
      material: e.material,
      lighting: e.lighting,
      motif: e.motif,
      palette: eff.palette,
      bgMode: c.back,
      holo: c.holo / 100,
      glass: c.glass / 100,
      sand: c.sand / 100,
      glint: c.sand / 100,
      depth: c.depth / 100,
      face: layers.faceBox(),
    });
  }, []);

  const cover = useCallback((kind: 'face' | 'effect', preset?: SarEffect) => {
    const card = kind === 'face';
    const target = document.createElement('canvas');
    target.width = card ? 240 : 160;
    target.height = card ? 336 : 160;
    const ctx = target.getContext('2d');
    if (!ctx || !scene.current) return '';
    // Swatches use a fixed tilt. Restoring the preview must also work on a paused card.
    frame(0.13, card ? REST : TILT, 0, preset ? DEFAULTS : controls.current.cfg,
      preset ? { data: preset, palette: paletteOf(preset) } : controls.current.selected);
    if (card) ctx.drawImage(scene.current.canvas, 150, 210, 700, 980, 0, 0, target.width, target.height);
    else ctx.drawImage(scene.current.canvas, 190, 440, 170, 170, 0, 0, target.width, target.height);
    requestDraw();
    return target.toDataURL('image/webp', 0.86);
  }, [frame, requestDraw]);

  const syncTime = useCallback(() => {
    const secs = seconds(controls.current.cfg.speed), u = uRef.current;
    const time = `${(secs * u).toFixed(1)} / ${secs.toFixed(1)} s`;
    if (timeRef.current && timeRef.current.textContent !== time) timeRef.current.textContent = time;
    if (scrubRef.current) {
      scrubRef.current.value = String(Math.round(u * 1000));
      scrubRef.current.style.setProperty('--fill', `${u * 100}%`);
    }
  }, []);

  // Load the rig, build the layers, then run the loop.
  useEffect(() => {
    let disposed = false, raf = 0, renderer: Live2DWebGLRenderer | null = null;
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 1400;
    const actor = document.createElement('canvas');
    actor.className = 'sar-actor';
    actor.setAttribute('aria-hidden', 'true');
    holderRef.current?.appendChild(canvas);
    document.body.appendChild(actor);
    // A lost WebGL context invalidates both the character layers and card textures.
    const restart = () => {
      exportController.current?.abort();
      setReady(false);
      setContextVersion(v => v + 1);
    };
    canvas.addEventListener('webglcontextlost', restart, { once: true });
    actor.addEventListener('webglcontextlost', restart, { once: true });
    (async () => {
      const pack = findCharacterPack(DEFAULT_CHARACTER_ID);
      if (!pack) throw new Error('Default character pack missing');
      const pending = loadRigManifest(pack).then(async ({ manifest }) => {
        if (disposed) return;
        renderer = new Live2DWebGLRenderer(actor);
        await renderer.loadRig(manifest, pack.render);
        return { renderer, manifest };
      });
      const [model, city, body] = await Promise.all([
        pending,
        loadImage(ASSET_BASE + 'city.png'),
        loadImage(ASSET_BASE + 'pose.png'),
      ]);
      if (disposed || !model) return;
      const layers = createSarLayers({ ...model, actor, city, body });
      const base = paletteOf(BUILTIN_EFFECTS[0]);
      const sar = createSarRenderer(canvas, {
        cardWidth: 0.66,
        aspect: layers.aspect,
        charRect: layers.charRect,
        glints: layers.glints,
        motif: 1,
        lighting: 3,
        ...base,
        studio: [0.05, 0.08, 0.17],
        astro: [0.5, 0.34],
      });
      sar.upload('u_bg', layers.bg);
      sar.upload('u_fg', layers.fg);
      sar.upload('u_spec', layers.spec);
      let last: number;
      const schedule = () => {
        if (!raf && !disposed && !exporting()) raf = requestAnimationFrame(run);
      };
      const run = (now: number) => {
        raf = 0;
        const dt = min(0.038, max(0.004, (now - last) / 1000));
        last = now;
        if (disposed || exporting()) return;
        const { cfg: c, playing } = controls.current;
        const s = spring.current, v = velocity.current, p = pointer.current;
        let animate = playing;
        if (playing) uRef.current = (uRef.current + dt / seconds(c.speed)) % 1;
        const g = p.hovering || p.dragging ? goal.current : idle(uRef.current, c.angle);
        for (const [axis, stiffness, damping] of SPRINGS) {
          v[axis] += ((g[axis] - s[axis]) * stiffness - v[axis] * damping) * dt;
          s[axis] += v[axis] * dt;
          if (Math.abs(g[axis] - s[axis]) < 1e-6 && Math.abs(v[axis]) < 1e-5) {
            s[axis] = g[axis];
            v[axis] = 0;
          } else animate = true;
        }
        const wink = max(0, 1 - Math.abs(now / 1000 - p.pressed - 0.19) * 4);
        frame(uRef.current, s, wink);
        if (playing) syncTime();
        if (animate || wink > 0) schedule();
      };
      const coverKey = model.manifest.contentHash + '/' + window.devicePixelRatio;
      scene.current = { canvas, sar, layers, coverKey, requestDraw: schedule };
      frame(uRef.current, spring.current, 0);
      last = performance.now();
      setReady(true);
      schedule();
    })().catch((e: unknown) => {
      console.error(e);
      if (!disposed) setMsg({ text: copy.initFailed(e instanceof Error ? e.message : String(e)) });
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener('webglcontextlost', restart);
      actor.removeEventListener('webglcontextlost', restart);
      scene.current?.sar.dispose();
      scene.current = null;
      renderer?.dispose();
      canvas.remove();
      actor.remove();
    };
    // copy only feeds the error text; the card must not reload on a language switch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, syncTime, contextVersion]);

  // A closed mobile library needs no swatches. For deep links, capture them before applying custom art.
  useEffect(() => {
    if (!ready || (!libOpen && !openItemId) || !scene.current || exporting()) return;
    const key = scene.current.coverKey;
    if (builtinCovers?.key !== key) {
      const effects = BUILTIN_EFFECTS.map(e => cover('effect', e));
      builtinCovers = { key, effects, face: cover('face', BUILTIN_EFFECTS[0]) };
    }
    setThumbs(builtinCovers);
  }, [ready, libOpen, openItemId, cover, busy, video]);

  // Face art: rebuild frame / background / character when the pictures or plate text change.
  const fd = face.data;
  const faceFitRef = useRef(fd.fit);
  faceFitRef.current = fd.fit;
  const images = useRef(new Map<string, HTMLImageElement>());
  useEffect(() => {
    if (!ready) return;
    let stale = false;
    const load = (u?: string) => u ? images.current.get(u) ?? loadImage(u) : null;
    Promise.all([load(fd.background), load(fd.frame), load(fd.character)])
      .then(([background, frameImg, character]) => {
        if (stale || !scene.current) return;
        const { layers, sar } = scene.current;
        images.current.clear();
        for (const img of [background, frameImg, character]) if (img) images.current.set(img.src, img);
        take.current = {};
        const update = layers.setFace({ title: fd.title, rarity: fd.rarity, background, frame: frameImg, character, fit: faceFitRef.current });
        if (update.bg) sar.upload('u_bg', layers.bg);
        if (update.frame) {
          sar.upload('u_fg', layers.fg);
          sar.upload('u_spec', layers.spec);
        }
        requestDraw();
      })
      .catch((e: unknown) => {
        if (stale) return;
        console.error(e);
        setMsg({ text: ws.imageFailed('PNG / JPEG / WebP'), at: 'lib' });
      });
    return () => {
      stale = true;
    };
    // fit has its own cheap path below; ws only feeds the error text
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, fd.background, fd.frame, fd.character, fd.title, fd.rarity]);
  useEffect(() => {
    scene.current?.layers.setFit(fd.fit);
    requestDraw();
  }, [fd.fit, playing, cfg, effect.data, busy, video, requestDraw]);
  // Replace the slot so a late encoder cannot publish its result for a newer edit.
  useEffect(() => { take.current = {}; }, [cfg, fd, selected, contextVersion]);

  // The user's workshop library.
  useEffect(() => {
    let live = true;
    const refresh = () =>
      listItems()
        .then((all) => live && setItems(all))
        .catch(() => live && setMsg({ text: ws.storageFailed, at: 'lib' }));
    refresh();
    const off = onItemsChange(refresh);
    return () => {
      live = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyItem = useCallback((it: SarItem) => {
    if (openItemId) appliedOpenItemIdRef.current = openItemId;
    const tag = it.kind === 'card' ? `card:${it.id}` : it.id;
    if (it.face) setFace({ id: tag, data: it.face });
    if (it.effect) {
      const e = it.effect;
      setEffect({ id: tag, data: e });
      setCfg((c) => ({ ...c, holo: e.holo, glass: e.glass, sand: e.sand, depth: e.depth }));
    }
    if (it.settings) setCfg((c) => ({ ...c, ...it.settings }));
  }, [openItemId]);

  useEffect(() => {
    if (!shouldApplyInitialSarItem({ ready, openItemId, appliedItemId: appliedOpenItemIdRef.current })) return;
    const targetId = openItemId!;
    const remote = remoteItems.find(item => item.id === targetId);
    if (remote) return applyItem(remote);
    if (!storedItems || attemptedLocalIdRef.current === targetId) return;
    attemptedLocalIdRef.current = targetId;
    const local = storedItems.find(item => item.id === targetId);
    if (local) applyItem(local);
  }, [ready, openItemId, applyItem, remoteItems, storedItems]);

  useEffect(() => syncTime(), [cfg.speed, syncTime]);

  // ---------- card library: followed GitHub repos and favourites ----------

  // Only replace an in-flight request for the same repo. Adding a second repo must not
  // leave the first one permanently stuck in "Syncing".
  const repoRequests = useRef(new Map<string, AbortController>());
  const syncRepos = useCallback((specs: readonly string[]) => {
    if (!specs.length) return;
    setSyncedAt(null);
    setRepoCards((prev) => {
      const next = { ...prev };
      for (const spec of specs) next[spec] = { status: 'loading', items: prev[spec]?.items ?? [] };
      return next;
    });
    for (const spec of specs) {
      repoRequests.current.get(spec)?.abort();
      const ctl = new AbortController();
      repoRequests.current.set(spec, ctl);
      void fetchRepoCards(spec, ctl.signal).then(
        (result) => {
          if (ctl.signal.aborted) return;
          setRepoCards((prev) => ({ ...prev, [spec]: { status: 'ready', items: result.items } }));
          setSyncedAt(Date.now());
        },
        () => {
          if (ctl.signal.aborted) return;
          setRepoCards((prev) => ({ ...prev, [spec]: { status: 'error', items: prev[spec]?.items ?? [] } }));
        }
      ).finally(() => {
        if (!ctl.signal.aborted) repoRequests.current.delete(spec);
      });
    }
  }, []);
  useEffect(() => {
    const pending = repoRequests.current;
    syncRepos(loadRepos());
    return () => {
      for (const ctl of pending.values()) ctl.abort();
      pending.clear();
    };
  }, [syncRepos]);

  const addRepo = (input: string): string | null => {
    const spec = normalizeRepo(input);
    if (!spec) return ws.repoInvalid;
    if (!repoSpecs.includes(spec)) {
      if (repoSpecs.length >= MAX_REPOS) return ws.repoLimit(MAX_REPOS);
      const next = [...repoSpecs, spec];
      setRepoSpecs(next);
      saveRepos(next);
    }
    syncRepos([spec]);
    return null;
  };
  const removeRepo = (spec: string) => {
    repoRequests.current.get(spec)?.abort();
    repoRequests.current.delete(spec);
    const next = repoSpecs.filter((r) => r !== spec);
    setRepoSpecs(next);
    saveRepos(next);
    setRepoCards(({ [spec]: _gone, ...rest }) => rest);
  };
  const toggleFavorite = (id: string, removing = false) =>
    setFavorites((prev) => {
      if (removing && !prev.has(id)) return prev;
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      saveFavorites(next);
      return next;
    });
  const dismissVideo = useCallback(() => {
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    videoUrlRef.current = null;
    setVideo(null);
  }, []);

  const cancelPanel = useCallback(() => {
    ++artVersion.current;
    setReadingArt(false);
    setMsg(null);
    if (panel?.kind === 'face') setFace(panel.prev);
    if (panel?.kind === 'effect') {
      setEffect(panel.prev);
      setCfg(panel.prevCfg);
    }
    setPanel(null);
  }, [panel]);

  // Escape: close the topmost thing first; ignore IME composition and block leaks while busy.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = resolveSarKeyAction({
        key: e.key,
        code: e.code,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        repeat: e.repeat,
        hasModifier: e.altKey || e.ctrlKey || e.metaKey,
        hasNestedDialog: Boolean(dialog.current?.querySelector('dialog[open]')),
        busy: saving || exportController.current !== null || busy !== null,
        hasVideo: video !== null,
        hasPanel: panel !== null,
        hasNarrowLibrary: libOpen && matchMedia('(max-width: 1023px)').matches,
        isClean: clean,
        isStageKeyTarget: e.target === dialog.current || e.target === document.body,
      });
      if (action === 'ignore') return;
      e.preventDefault();
      e.stopPropagation();
      if (action === 'block' && e.key === 'Escape' && !e.repeat) exportController.current?.abort();
      else if (action === 'close-video') dismissVideo();
      else if (action === 'exit-clean') setClean(false);
      else if (action === 'cancel-panel') cancelPanel();
      else if (action === 'close-library') setLibOpen(false);
      else if (action === 'close-stage') onClose();
      else if (action === 'toggle-play') setPlaying((v) => !v);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, saving, clean, video, panel, cancelPanel, onClose, libOpen, dismissVideo]);

  const point = (e: React.PointerEvent) => {
    requestDraw();
    const q = e.currentTarget.getBoundingClientRect();
    const nx = max(-1, min(1, ((e.clientX - q.left) * 2) / q.width - 1));
    const ny = max(-1, min(1, ((e.clientY - q.top) * 2) / q.height - 1));
    const k = max(cfg.angle, 6) / 14, g = goal.current;
    const dragging = pointer.current.dragging, radius = hypot(nx, ny);
    g.yaw = nx * 30 * k;
    g.pitch = -ny * 22 * k;
    g.pull = dragging ? min(1.18, 0.9 + radius * 0.26) : 0.24 * radius;
    g.px = nx * (dragging ? 0.068 : 0.022);
    g.py = ny * (dragging ? 0.052 : 0.016);
    g.scale = dragging ? 1.045 : 1.015;
  };
  const p = pointer.current;
  const releaseCapture = (el: HTMLElement, pointerId: number) => {
    try {
      if (el.hasPointerCapture?.(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      /* capture already released */
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!exporting() && applySarPointerMove(p, e.pointerId, e.pointerType)) point(e);
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (exporting()) return;
    if (!applySarPointerDown(p, e.pointerId, e.clientX, e.clientY, performance.now(), e.pointerType, e.button)) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer event without active pointer */
    }
    point(e);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const res = applySarPointerUp(p, e.pointerId, e.pointerType, e.clientX, e.clientY, performance.now());
    if (!res.handled) return;
    releaseCapture(e.currentTarget, e.pointerId);
    if (res.isTap) {
      velocity.current.pull += 7.5;
      velocity.current.scale += 0.42;
    }
    if (e.pointerType !== 'touch') point(e);
    else requestDraw();
  };
  const onPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!applySarPointerCancel(p, e.pointerId)) return;
    releaseCapture(e.currentTarget, e.pointerId);
    requestDraw();
  };
  const onLostPointerCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (applySarLostPointerCapture(p, e.pointerId)) requestDraw();
  };
  const onPointerLeave = () => {
    applySarPointerLeave(p);
    requestDraw();
  };

  const exportVideo = async () => {
    if (exporting() || !scene.current) return;
    const { canvas } = scene.current;
    resetSarPointerState(pointer.current);
    setMsg(null);
    const slot = take.current, dpr = window.devicePixelRatio;
    const showPreview = (url: string, ext: string) => {
      videoUrlRef.current = url;
      setVideo({ url, ext, name: `${fd.title || 'LangCore'}-SAR.${ext}` });
    };
    if (slot.clip?.dpr === dpr) return showPreview(URL.createObjectURL(slot.clip.blob), slot.clip.ext);
    const controller = new AbortController();
    exportController.current = controller;
    const c = cfg;
    const isAborted = () => controller.signal.aborted || canvas !== scene.current?.canvas || slot !== take.current;
    const dims = { width: 1000, height: 1400, bitrate: 10_000_000 };

    await runSarVideoExport({
      isAborted,
      labels: copy,
      startSession: async () => {
        const mb = await import('./videoEncoder');
        if (isAborted()) return null;
        const supports = (codec: 'avc' | 'vp9') => mb.canEncodeVideo(codec, dims).catch(() => false);
        if (!('VideoEncoder' in window)) throw new Error(copy.noEncoder);
        const codec = await supports('avc') ? 'avc' : 'vp9';
        if (codec === 'vp9' && !(await supports(codec))) throw new Error(copy.noEncoder);
        if (isAborted()) return null;
        const ext = codec === 'avc' ? 'mp4' : 'webm';
        setFormat(`${ext.toUpperCase()} · 1000×1400 · 30 FPS`);
        const output = new mb.Output({
          target: new mb.BufferTarget(),
          format: codec === 'avc' ? new mb.Mp4OutputFormat({ fastStart: 'in-memory' }) : new mb.WebMOutputFormat(),
        });
        const src = new mb.CanvasSource(canvas, { codec, bitrate: dims.bitrate });
        output.addVideoTrack(src, { frameRate: 30 });
        try {
          await output.start();
        } catch (err) {
          await output.cancel().catch(() => {});
          throw err;
        }
        return {
          ext,
          frameCount: Math.round(12000 / c.speed),
          addFrame: (i: number) => src.add(i / 30, 1 / 30),
          finalize: async () => {
            await output.finalize();
            return (output.target as InstanceType<typeof mb.BufferTarget>).buffer;
          },
          cancel: () => output.cancel(),
        };
      },
      renderFrame: (n) => frame(n, idle(n, c.angle), 0, c, selected),
      createObjectUrl: (buffer, ext) => {
        const blob = new Blob([buffer], { type: `video/${ext}` });
        if (blob.size <= 12 * 1024 * 1024) slot.clip = { blob, ext, dpr };
        return URL.createObjectURL(blob);
      },
      onBusy: label => {
        // Re-render the controls on start and stop, not for every progress update.
        if (exportProgress.current) exportProgress.current.textContent = label;
        else setBusy(label);
      },
      onComplete: showPreview,
      onError: (e) => {
        console.error(e);
        setMsg({ text: copy.failed(e instanceof Error ? e.message : String(e)) });
      },
      onFinally: () => {
        exportController.current = null;
        if (mountedRef.current) setBusy(null);
      },
    });
  };

  // ---------- workshop actions ----------

  const effectNow = (): SarEffect => ({ ...effect.data, holo: cfg.holo, glass: cfg.glass, sand: cfg.sand, depth: cfg.depth });
  const cardItem = (name: string, author: string): SarItem => ({
    id: newId(),
    kind: 'card',
    name: name.trim() || ws.newCard,
    author: author.trim() || undefined,
    createdAt: Date.now(),
    cover: cover('face'),
    face: face.data,
    effect: effectNow(),
    settings: { back: cfg.back, angle: cfg.angle, motion: cfg.motion, speed: cfg.speed },
  });
  const savePanel = async () => {
    if (!panel || saving || readingArt) return;
    setSaving(true);
    try {
      let item: SarItem;
      if (panel.kind === 'save') {
        item = cardItem(panel.name, panel.author);
      } else {
        const old = items.find(i => i.id === panel.editId);
        const { kind } = panel;
        item = {
          id: old?.id ?? newId(),
          kind,
          name: panel.name.trim() || (kind === 'face' ? ws.newFace : ws.newEffect),
          createdAt: old?.createdAt ?? Date.now(),
          cover: cover(kind),
          ...(kind === 'face' ? { face: face.data } : { effect: effectNow() }),
        };
      }
      try {
        await saveItem(item);
      } catch {
        setMsg({ text: ws.storageFailed, at: 'lib' });
        return;
      }
      applyItem(item);
      setRecentIds([item.id]);
      setMsg({ text: ws.saved(item.name), ok: true, at: 'lib' });
      setPanel(null);
      setLibTab('library');
    } finally {
      setSaving(false);
    }
  };

  const openEditor = (kind: 'face' | 'effect', mode: 'new' | 'edit' | 'copy') => {
    const current = kind === 'face' ? face : effect;
    const own = mode === 'edit' ? items.find(i => i.id === current.id && i.kind === kind) : undefined;
    const editId = own?.id;
    setMsg(null);
    setLibOpen(true);
    if (kind === 'face') {
      setPanel({ kind, prev: face, editId, name: own?.name ?? ws.newFace });
      setFace({ id: 'draft', data: mode === 'new' ? { ...DEFAULT_FACE, title: '', rarity: 'SR' } : face.data });
    } else {
      setPanel({ kind, prev: effect, prevCfg: cfg, editId, name: own?.name ?? ws.newEffect });
      setEffect({ id: 'draft', data: effect.data });
    }
  };
  const editFace = (patch: Partial<SarFace>) => setFace((f) => ({ id: f.id, data: { ...f.data, ...patch } }));
  const editEffect = (patch: Partial<SarEffect>) => setEffect((e) => ({ id: e.id, data: { ...e.data, ...patch } }));

  const pickImage = async (slot: 'background' | 'frame' | 'character', file: File | undefined) => {
    if (!file) return;
    const version = ++artVersion.current;
    setReadingArt(true);
    setMsg(null);
    try {
      const size = slot === 'character' ? [1600, 2000] : slot === 'frame' ? [1236, 1761] : [1200, 1700];
      const url = await imageFileToDataUrl(file, size[0], size[1]);
      if (version !== artVersion.current) return;
      editFace(slot === 'character' ? { character: url, fit: { scale: 1, x: 0, y: 0 } } : { [slot]: url });
    } catch {
      if (version === artVersion.current) setMsg({ text: ws.imageFailed('PNG / JPEG / WebP'), at: 'lib' });
    } finally {
      if (version === artVersion.current) setReadingArt(false);
    }
  };

  const onImport = async (files: FileList | null) => {
    if (!files?.length) return;
    const res = await importFiles(Array.from(files));
    const lines = res.failed.map((f) => ws.importFailed(f.file, f.reason === 'big' ? ws.tooBig : f.reason === 'newer' ? ws.newer : f.reason === 'storage' ? ws.storageFailed : ws.badFile));
    if (res.items.length) lines.unshift(ws.imported(res.items.length));
    setMsg({ text: lines.join('\n'), ok: res.failed.length === 0, at: 'lib' });
    if (res.items.length) {
      setRecentIds(res.items.map((item) => item.id));
      setLibTab('library');
      if (res.items.length === 1) applyItem(res.items[0]);
    }
  };

  const set = (patch: Partial<Cfg>) => setCfg((v) => ({ ...v, ...patch }));
  const secs = seconds(cfg.speed);
  const disabled = busy !== null || !ready || saving || readingArt;

  const builtins = useMemo<SarItem[]>(
    () => [
      { id: 'default', kind: 'face', name: ws.defaultFace, createdAt: 0, cover: thumbs?.face, face: DEFAULT_FACE },
      ...BUILTIN_EFFECTS.map((e, i): SarItem => ({ id: `builtin:${i}`, kind: 'effect', name: copy.crafts[i], createdAt: 0, cover: thumbs?.effects[i], effect: e })),
    ],
    [thumbs, ws.defaultFace, copy.crafts]
  );
  // Effects shared without a cover get one rendered here, once per item.
  const [genCovers, setGenCovers] = useState<Record<string, string>>({});
  const withCovers = useCallback(
    (list: readonly SarItem[]) => list.map((it) => (it.cover || !genCovers[it.id] ? it : { ...it, cover: genCovers[it.id] })),
    [genCovers]
  );
  const rawRemote = useMemo(() => [...repoSpecs.flatMap((spec) => repoCards[spec]?.items ?? []), ...remoteItems], [repoSpecs, repoCards, remoteItems]);
  useEffect(() => {
    if (!libOpen || !ready || busy || video) return;
    const missing = [...items, ...rawRemote].filter((it) => it.kind === 'effect' && it.effect && !it.cover && !genCovers[it.id]);
    if (!missing.length) return;
    const made: Record<string, string> = {};
    for (const it of missing) if (it.effect) made[it.id] = cover('effect', it.effect);
    setGenCovers((prev) => ({ ...prev, ...made }));
  }, [libOpen, ready, busy, video, items, rawRemote, genCovers, cover]);
  const libraryRemote = useMemo(() => withCovers(rawRemote), [withCovers, rawRemote]);
  const libraryMine = useMemo(() => withCovers(items), [withCovers, items]);
  const libraryRepos: LibraryRepo[] = repoSpecs.map((spec) => ({ spec, status: repoCards[spec]?.status ?? 'loading', count: repoCards[spec]?.items.length ?? 0 }));
  const lookup = (id: string) => builtins.find((i) => i.id === id) ?? libraryMine.find((i) => i.id === id) ?? libraryRemote.find((i) => i.id === id);
  const inUse = (id: string, kind: 'face' | 'effect'): InUseSlot => {
    if (id === 'draft') return { name: panel && panel.kind !== 'save' ? panel.name : '…', source: 'mine', own: true };
    const it = lookup(id.startsWith('card:') ? id.slice(5) : id);
    if (!it) return { name: ws.unsaved, source: 'mine', own: false };
    const source = it.source ? 'repo' : builtins.includes(it) ? 'builtin' : 'mine';
    return { name: it.name, cover: it.cover, source, repo: it.source?.repoSpec, own: source === 'mine' && it.kind === kind };
  };
  const removeItem = (it: SarItem) => {
    deleteItem(it.id)
      .then(() => {
        // Keep the current preview available for re-saving, without a dangling reference.
        const detached = (id: string) => id === it.id || id === `card:${it.id}`;
        setFace((value) => detached(value.id) ? { ...value, id: 'unsaved' } : value);
        setEffect((value) => detached(value.id) ? { ...value, id: 'unsaved' } : value);
        toggleFavorite(it.id, true);
        setMsg({ text: ws.deleted, ok: true, at: 'lib' });
      })
      .catch(() => setMsg({ text: ws.storageFailed, at: 'lib' }));
  };

  const slider = (key: SliderKey) => {
    const [lo, hi, step, unit] = SLIDERS[key];
    const fit = key === 'x' || key === 'y' || key === 'scale';
    const label = fit ? ws[FIT_LABELS[key]] : copy.sliders[key];
    const value = fit ? fd.fit[key] : cfg[key];
    const shown = key === 'speed' ? (value / 100).toFixed(2) : fit ? Math.round(value * (key === 'scale' ? 100 : 1)) : value;
    const change = (next: number) => fit ? editFace({ fit: { ...fd.fit, [key]: next } }) : set({ [key]: next });
    return (
      <label key={key}>
        <span className="sar-row">{label}<output>{shown}{unit}</output></span>
        <input
          type="range" min={lo} max={hi} step={step} value={value}
          style={fill(value, lo, hi)} aria-label={label}
          onDoubleClick={fit ? undefined : () => change(DEFAULTS[key])}
          disabled={!fit && disabled}
          onChange={e => change(+e.target.value)}
        />
      </label>
    );
  };
  const imageSlot = (slot: 'background' | 'frame' | 'character', label: string, hint: string) => {
    const url = fd[slot];
    return (
      <div className="sar-slot" key={slot}>
        <i style={url ? { backgroundImage: `url("${url}")` } : undefined} />
        <div>
          <div className="sar-row">
            <strong>{label}</strong>
            <span className="sar-row" style={{ gap: 6 }}>
              <label className="sar-mini">
                {ws.choose}
                <input type="file" aria-label={`${ws.choose} · ${label}`} disabled={readingArt} accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { void pickImage(slot, e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              {url && (
                <button type="button" className="sar-mini" disabled={readingArt} aria-label={`${ws.remove} · ${label}`} onClick={() => editFace({ [slot]: undefined })}>
                  {ws.remove}
                </button>
              )}
            </span>
          </div>
          <p>{hint}</p>
        </div>
      </div>
    );
  };
  const segmented = (labels: readonly string[], value: number, onPick: (i: number) => void, label: string) => (
    <div className="sar-backs" role="group" aria-label={label} style={{ gridTemplateColumns: `repeat(${labels.length}, minmax(0, 1fr))` }}>
      {labels.map((name, i) => (
        <button key={name} type="button" aria-pressed={value === i} onClick={() => onPick(i)} disabled={disabled}>
          {name}
        </button>
      ))}
    </div>
  );

  const textField = (label: string, value: string, change: (text: string) => void, maxLength = LIMITS.name) => (
    <label>
      {label}
      <input type="text" maxLength={maxLength} value={value} onChange={e => change(e.target.value)} />
    </label>
  );
  const status = msg && <p className={`sar-msg${msg.ok ? ' sar-ok' : ''}`} role="status">{msg.text}</p>;
  const editorPanel = panel && (
    <>
      <div className="sar-row">
        <h2>{panel.kind === 'face' ? ws.faces : panel.kind === 'effect' ? ws.effects : ws.saveCard}</h2>
        <button type="button" disabled={saving} onClick={cancelPanel} className="sar-reset">
          <X />
          {ws.cancel}
        </button>
      </div>
      <section className="sar-form">
        {textField(ws.name, panel.name, name => setPanel({ ...panel, name }))}
        {panel.kind === 'save' && textField(ws.author, panel.author, author => setPanel({ ...panel, author }))}
      </section>
      {panel.kind === 'face' && (
        <>
          <section className="sar-form sar-two">
            {textField(ws.titleText, fd.title, title => editFace({ title }), LIMITS.title)}
            {textField(ws.rarity, fd.rarity, rarity => editFace({ rarity }), LIMITS.rarity)}
          </section>
          <section className="sar-slots">
            {imageSlot('background', ws.background, ws.bgHint)}
            {imageSlot('frame', ws.frame, ws.frameHint)}
            {imageSlot('character', ws.character, ws.charHint)}
          </section>
          {fd.character && (
            <section className="sar-sliders">
              {(['scale', 'x', 'y'] as const).map(slider)}
            </section>
          )}
        </>
      )}
      {panel.kind === 'effect' && (
        <>
          <section className="sar-form sar-two">
            {(['pattern', 'material'] as const).map(key => (
              <label key={key}>
                {ws[key]}
                <select value={effect.data[key]} onChange={e => editEffect({ [key]: +e.target.value })}>
                  {ws[`${key}s`].map((name, i) => <option key={name} value={i}>{name}</option>)}
                </select>
              </label>
            ))}
          </section>
          <section className="sar-form">
            <span>{ws.lighting}</span>
            {segmented(ws.lightings, effect.data.lighting, (i) => editEffect({ lighting: i }), ws.lighting)}
            <span>{ws.motif}</span>
            {segmented(['1', '2', '3', '4'], effect.data.motif, (i) => editEffect({ motif: i }), ws.motif)}
          </section>
          <section>
            <h3>{ws.colors}</h3>
            <div className="sar-colors">
              {COLOR_KEYS.map((k) => (
                <label key={k}>
                  <input type="color" value={effect.data.colors[k]} onChange={(e) => editEffect({ colors: { ...effect.data.colors, [k]: e.target.value } })} />
                  {ws.colorNames[k]}
                </label>
              ))}
            </div>
          </section>
          <section className="sar-sliders">{GAINS.map(slider)}</section>
        </>
      )}
      <div className="sar-foot">
        <button type="button" className="sar-primary" onClick={() => void savePanel()} disabled={disabled}>
          <Save />
          {saving || readingArt ? copy.loading : ws.save}
        </button>
        {msg?.at === 'lib' && status}
      </div>
    </>
  );

  // Portal to <body>: the studio's floating panels live in their own stacking contexts.
  return createPortal(
    <dialog ref={dialog} onCancel={e => { if (e.target === e.currentTarget) e.preventDefault(); }} onKeyDown={e => e.stopPropagation()} className={`sar-root${clean ? ' sar-clean' : ''}`} role="dialog" aria-modal="true" aria-label={copy.title} tabIndex={-1}>
      <header className="sar-head sar-row" inert={!!video}>
        <h1>{copy.title}</h1>
        <div className="sar-row" style={{ gap: 10 }}>
          <CardGuide sar />
          <button type="button" className="sar-chip" disabled={busy !== null || saving} aria-pressed={libOpen && !clean} onClick={() => {
            if (clean) { setClean(false); setLibOpen(true); }
            else if (libOpen && panel) cancelPanel();
            else setLibOpen(!libOpen);
          }} aria-label={ws.library}>
            <Library />
            <span className="sar-label">{ws.library}</span>
          </button>
          <button type="button" className="sar-chip" disabled={busy !== null} aria-pressed={clean} onClick={() => setClean((v) => !v)} aria-label={clean ? copy.unsolo : copy.solo}>
            {clean ? <Minimize2 /> : <Maximize2 />}
            <span className="sar-label">{clean ? copy.unsolo : copy.solo}</span>
          </button>
          <button type="button" className="sar-chip" onClick={onClose} disabled={busy !== null} aria-label={copy.close}>
            <X />
            <span className="sar-label">{copy.close}</span>
          </button>
        </div>
      </header>
      <main className={`sar-main${libOpen ? ' sar-has-lib' : ''}`} inert={!!video}>
        {libOpen && (
          <SarLibraryPanel
            tab={libTab}
            onTab={(t) => {
              setLibTab(t);
              setMsg(null);
            }}
            onClose={() => {
              if (saving) return;
              cancelPanel();
              setLibOpen(false);
            }}
            disabled={disabled}
            builtins={builtins}
            mine={libraryMine}
            recentIds={recentIds}
            remote={libraryRemote}
            activeFace={face.id}
            activeEffect={effect.id}
            favorites={favorites}
            onToggleFavorite={toggleFavorite}
            onApply={(it) => {
              setMsg(null);
              applyItem(it);
            }}
            onDelete={removeItem}
            repos={libraryRepos}
            onAddRepo={addRepo}
            onRemoveRepo={removeRepo}
            onSync={() => syncRepos(repoSpecs)}
            syncedAt={syncedAt}
            face={inUse(face.id, 'face')}
            effect={inUse(effect.id, 'effect')}
            onEdit={openEditor}
            onSaveCard={() => {
              setMsg(null);
              setPanel({ kind: 'save', name: fd.title || ws.newCard, author: '' });
            }}
            onExportCurrent={() => {
              const current = face.id === effect.id && face.id.startsWith('card:') ? lookup(face.id.slice(5)) : undefined;
              downloadItem(cardItem(current?.name || fd.title || ws.newCard, current?.author ?? ''));
            }}
            onImport={() => importRef.current?.click()}
            editor={editorPanel}
            message={!panel && msg?.at === 'lib' && status}
          />
        )}
        <input ref={importRef} type="file" accept={`${FILE_SUFFIX},application/json,.json`} multiple hidden onChange={(e) => { void onImport(e.target.files); e.target.value = ''; }} />
        <section className="sar-stage" data-back={cfg.back}>
          <div className="sar-space">
            <div
              ref={holderRef}
              className="sar-canvas"
              role="img"
              aria-label={copy.canvasLabel}
              onPointerMove={onPointerMove}
              onPointerDown={onPointerDown}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerCancel}
              onLostPointerCapture={onLostPointerCapture}
              onPointerLeave={onPointerLeave}
            />
            {!ready && !msg && <p className="sar-loading">{copy.loading}…</p>}
          </div>
          <p className="sar-hint">{copy.hint}</p>
          <div className="sar-bar">
            <button type="button" className="sar-play" onClick={() => setPlaying((v) => !v)} aria-label={playing ? copy.pause : copy.play} disabled={disabled}>
              {playing ? <Pause /> : <Play />}
            </button>
            <input
              ref={scrubRef}
              type="range"
              min={0}
              max={1000}
              aria-label={copy.progress}
              disabled={disabled}
              onChange={(e) => {
                uRef.current = +e.target.value / 1000;
                setPlaying(false);
                if (reduceMotion() && !p.hovering && !p.dragging) {
                  spring.current = idle(uRef.current, cfg.angle);
                  velocity.current = { ...REST, scale: 0 };
                }
                syncTime();
                requestDraw();
              }}
            />
            <span ref={timeRef} className="sar-time" />
          </div>
        </section>
        <aside className="sar-aside">
          <div className="sar-row">
            <h2>{copy.controls}</h2>
            <button
              type="button"
              onClick={() => {
                setCfg(DEFAULTS);
                setEffect({ id: 'builtin:0', data: BUILTIN_EFFECTS[0] });
              }}
              disabled={disabled || panel !== null}
              className="sar-reset"
            >
              <RotateCcw />
              {copy.reset}
            </button>
          </div>
          <section className="sar-row">
            <h3 style={{ margin: 0 }}>{copy.backdrop}</h3>
            {segmented(copy.backdrops, cfg.back, back => set({ back }), copy.backdrop)}
          </section>
          <section className="sar-sliders">{([...GAINS, 'angle', 'motion', 'speed'] as const).map(slider)}</section>
          <div className="sar-foot">
            <div className="sar-spec sar-row">
              <span>{format}</span>
              <span>{copy.loop(secs.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''))}</span>
            </div>
            {busy ? (
              <div className="sar-row sar-progress">
                <span ref={exportProgress} role="status">{busy}</span>
                <button autoFocus type="button" className="sar-chip" onClick={() => exportController.current?.abort()}>
                  <X />{ws.cancel}
                </button>
              </div>
            ) : (
              <button ref={exportButton} type="button" className="sar-primary" onClick={() => void exportVideo()} disabled={disabled}>
                <Video />
                {ready ? copy.exportVideo : copy.loading}
              </button>
            )}
            {(msg?.at !== 'lib' || !libOpen) && status}
          </div>
        </aside>
      </main>
      {video && (
        <div className="sar-modal" onClick={(e) => e.target === e.currentTarget && dismissVideo()}>
          <div role="dialog" aria-modal="true" aria-label={copy.preview}>
            <div className="sar-row">
              <h2>{copy.preview}</h2>
            <button autoFocus type="button" onClick={dismissVideo} aria-label={copy.close}>
                <X />
              </button>
            </div>
            <video src={video.url} controls muted loop playsInline autoPlay />
            <a className="sar-primary" href={video.url} download={video.name}>
              {copy.download(video.ext.toUpperCase())}
            </a>
          </div>
        </div>
      )}
    </dialog>,
    document.body
  );
}

export default SarCardStage;
