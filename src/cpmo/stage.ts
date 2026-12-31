// SPDX-License-Identifier: AGPL-3.0-only
// Opt-in local adapter for CPM-o Desktop's PetStageContract. The host owns
// audio, session state, wake, dragging, role selection and the canvas lifetime.
import { CuteRigPlayer, createDefaultParams, type ParamValues } from 'banana-live2d-player';
import { listExpressionPresets, resolveExpressionPreset } from '../characters/expressions.ts';
import { composePartStates, initializeRigParts, resolveEffectivePartVisibility } from '../characters/partVisibility.ts';
import { parseStudioRig } from '../characters/studioRig.ts';
import type { CharacterPack } from '../characters/types.ts';
import { AgentDriverEngine, installationAppearance, type AgentFocusPoint } from '../engine/agentDriver.ts';
import { AgentHostAdapter } from '../engine/agentHostAdapter.ts';
import { normalizeCursorTarget } from '../engine/cursorGaze.ts';
import { HostRenderFrame, stepAgentDriverInto, stepCursorGazeInto, stepExpressionTarget } from '../hooks/renderLoopCore.ts';
import type { AgentSemanticState } from '../types/agentDriver.ts';
import type { Observation, ObservationData } from '../types/duplexPrimitives.ts';
import { createMask, trackContacts } from './stageInput.ts';

type Status = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'tool' | 'error';
export interface BodySnapshot {
  active: boolean;
  muted: boolean;
  playing: boolean;
  running: number;
  pendingPermission?: boolean;
  activity?: 'progress' | 'tool_call' | 'tool_result' | 'control';
  result?: 'done' | 'failed' | 'cancelled';
  interrupt?: boolean;
}

export function semanticHint(body: BodySnapshot, status: Status): AgentSemanticState {
  if (body.active && body.playing && !body.interrupt) return 'speaking';
  if (status === 'error') return 'error';
  if (body.pendingPermission) return 'listening';
  if (body.running > 0 || (body.active && status === 'tool')) return 'working';
  if (!body.active) return 'idle';
  if (status === 'thinking') return 'thinking';
  return body.muted ? 'idle' : 'listening';
}

type Role = { id: string; baseUrl: string; custom?: { model: string } };
type Pack = Pick<CharacterPack, 'id' | 'assetBase' | 'render' | 'expressions'> &
  Partial<Pick<CharacterPack, 'props'>> & { schema: number; rig: string };

export function textureUrl(base: URL, assetBase: string, src: string): string {
  if (!/^\.\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(assetBase) || !src.startsWith(assetBase + '/')) {
    throw Error('Unexpected role asset root');
  }
  const file = src.slice(assetBase.length + 1);
  if (!/^parts\/[a-z0-9_-]+\.(png|webp)$/i.test(file)) throw Error('Unexpected role texture');
  return new URL(file, base).href;
}

async function loadRoleData(role: Role, signal: AbortSignal) {
  if (!/^[a-z0-9_-]+$/i.test(role.id) || role.baseUrl !== '/pet/role-packages/' + role.id ||
      role.custom?.model !== 'rig.json') throw Error('Invalid local role');
  const base = new URL(role.baseUrl + '/', location.origin);
  async function json(name: string) {
    const response = await fetch(new URL(name, base), { signal, mode: 'same-origin', redirect: 'error' });
    if (!response.ok) throw Error('Missing role file ' + name);
    return response.json();
  }
  const [pack, raw]: [Pack, unknown] = await Promise.all([json('pack.json'), json('rig.json')]);
  if (pack.schema !== 1 || pack.id !== role.id || pack.rig !== role.custom.model) throw Error('Mismatched role pack');
  const manifest = parseStudioRig(raw, pack);
  const parts = manifest.parts.map(part => ({ ...part, src: textureUrl(base, pack.assetBase, part.src) }));
  return { pack, rig: { ...manifest, parts } };
}

function unit(value: number) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

// Keep role switches (including remounts) on disjoint view revisions.
let lastRevision = 0;
function nextRevision() { return lastRevision = Math.max(lastRevision + 1, Date.now()); }

export function createStage(host: { getPlaybackLevel(): number }, bridge: { driverUrl: string; beforeFrame?(playing: boolean): void; dispose(): void }) {
  const lifetime = new AbortController();
  const mask = createMask();
  const frame = new HostRenderFrame();
  const working = createDefaultParams();
  const eye = { x: 0, y: 0 }, head = { x: 0, y: 0 };
  const cursor = { cursorTarget: { x: 0, y: 0 }, pointerClient: null, eyeAnchor: null, eyesOnly: false };
  let canvas: HTMLCanvasElement;
  let player: CuteRigPlayer;
  let loading: AbortController | undefined;
  let contacts: ReturnType<typeof trackContacts> | undefined;
  let driver: AgentDriverEngine | undefined;
  let pack: Pack | undefined;
  let manual = createDefaultParams(), target: Partial<ParamValues> = {};
  let width = 0, height = 0, viewRev = nextRevision(), environmentAt = -Infinity;
  let raf = 0, last = 0, sampled = -Infinity, frames = 0;
  let status: Status = 'idle';
  let body: BodySnapshot = { active: false, muted: false, playing: false, running: 0 };
  let reduced = false, strength = 0.7, mic = 0, mouth = 0, tap = 0, resultUntil = 0;
  let yieldingUntil = 0, gazeAt = 0, gazeSent = -Infinity, focused = false;

  function send(data: ObservationData, ttlMs: number, atMs = Date.now()) {
    driver?.sendObservation({
      id: crypto.randomUUID(), source: data.kind === 'contact' ? 'pet-contact' : 'pet',
      silent: true, viewRev, atMs, ttlMs, data,
    });
  }
  function environment() {
    environmentAt = performance.now();
    send({ kind: 'fact', key: 'environment', value: { width, height, visible: !document.hidden, reduced } }, 5000);
  }
  function invalidate() {
    viewRev = nextRevision();
    environmentAt = -Infinity;
    frame.invalidateView();
    focused = false;
    gazeAt = 0;
  }
  function physicalInput() {
    if (!frame.isYieldingToUser()) {
      invalidate();
      environment();
    }
    frame.setPhysicalInputYield(true);
    yieldingUntil = performance.now() + 450;
  }
  function focus(point: AgentFocusPoint | null) {
    if (!driver || lifetime.signal.aborted) return false;
    if (performance.now() >= yieldingUntil && !contacts?.held()) frame.setPhysicalInputYield(false);
    if (point !== null && (document.hidden || frame.isYieldingToUser() || point.viewRevision !== viewRev ||
        point.space !== 'client-css' || !(point.ttlMs > 0 && point.ttlMs <= 5000) ||
        !Number.isFinite(point.x) || !Number.isFinite(point.y))) return false;
    frame.setFocusPoint(point && { ...point, viewRevision: frame.getViewRevision() });
    return true;
  }
  function install(data: Awaited<ReturnType<typeof loadRoleData>>) {
    const { pack: current, rig } = data;
    driver?.dispose();
    driver = undefined;
    pack = current;
    manual = createDefaultParams();
    target = {};
    contacts?.clear();
    mask.clear();
    sampled = -Infinity;
    frames = tap = mouth = last = 0;
    frame.resetCharacter();
    frame.setPhysicalInputYield(false);
    eye.x = eye.y = head.x = head.y = yieldingUntil = 0;
    invalidate();
    const rigRevision = viewRev;
    const parts = initializeRigParts(rig.parts);
    let visible = parts.initialDefaults;
    const adapter = new AgentHostAdapter({
      requestCharacter: () => {}, // Only the installed pack is exposed.
      readCanvas: () => null,
      canExposeCharacter: id => id === current.id,
      readCapabilities: () => ({
        role: 'pet', characterId: current.id, availableCharacters: [current.id], canRecord: false,
        expressions: listExpressionPresets(current).map(p => p.id),
        props: (current.props ?? []).map(p => ({
          id: p.id, label: p.label.en, labelZh: p.label['zh-CN'], visible: !!visible[p.id],
        })),
      }),
      onAppearanceChanged: appearance => {
        const { expression = 'default', props = {} } = installationAppearance(appearance);
        const preset = resolveExpressionPreset(expression, current);
        if (!preset) return;
        frame.manualEdit();
        target = preset.params;
        visible = resolveEffectivePartVisibility({
          rigDefaults: parts.initialDefaults, baseVisibility: {}, props: current.props,
          expressionVisibility: preset.partVisibility, exprPartOverrides: props,
        });
        player.renderer.updatePartState(composePartStates(parts.initialParts, visible));
        adapter.notifyCapabilitiesChanged();
      },
      onCapabilitiesChanged: () => driver?.notifyCapabilitiesChanged(),
    });
    adapter.prepareCharacter(current.id);
    adapter.markInstalled(adapter.rigRevision);
    driver = new AgentDriverEngine({
      role: 'pet', bodyOnly: true, getCanvas: () => null,
      getCapabilities: () => ({ ...adapter.getCapabilities(), rigRevision }),
      readPose: frame.readPose, onAgentFocus: focus,
      prepareCharacter: (id, signal) => (!id || id === current.id) && adapter.prepareCharacter(current.id, signal),
      releaseClip: signal => adapter.releaseClip(signal),
      onExpression: adapter.onExpression, onProps: adapter.onProps,
      onConnected: environment,
      onDisconnected: () => {
        invalidate();
        driver?.interrupt('all', true);
        adapter.markUnavailable(adapter.rigRevision);
        adapter.prepareCharacter(current.id);
        adapter.markInstalled(adapter.rigRevision);
      },
    });
    driver.setFrameLoopSuspended(document.hidden);
    driver.connect(bridge.driverUrl);
  }

  function tick(now: number) {
    if (lifetime.signal.aborted) return;
    raf = requestAnimationFrame(tick);
    if (!driver || !pack) return;
    const dt = last ? Math.min(0.06, Math.max(0, (now - last) / 1000)) : 1/60;
    last = now;
    if (now - environmentAt >= 4000) environment();
    if (gazeAt && now - gazeSent >= 250) {
      if (Date.now() - gazeAt < 2500) send({ kind: 'fact', key: 'gaze', value: cursor.cursorTarget }, 2500, gazeAt);
      gazeAt = 0;
      gazeSent = now;
    }
    if (now >= yieldingUntil && !contacts?.held()) frame.setPhysicalInputYield(false);
    if (body.active) bridge.beforeFrame?.(body.playing);
    const hint = semanticHint(body, status);
    driver.setLiveSemanticHint(hint);
    stepExpressionTarget(manual, target, dt);
    frame.begin(working, manual, now, dt, listExpressionPresets(pack), !reduced, body.active || driver.isActive());
    focused = frame.resolveFocus(now, { x: width * 0.5, y: height * 0.3 }, width, height);

    // The same clock and meter used by the active pet. The remote speech layer
    // wins mouth arbitration, including a zero during silence or after a cut.
    const rms = body.active && body.playing && !body.interrupt ? unit(host.getPlaybackLevel()) : 0;
    mouth = rms > 0 ? mouth + (unit(rms * 1.7) - mouth) * (1 - Math.exp(-24 * dt)) : 0;
    const wall = Date.now();
    if (body.active || body.interrupt) frame.petFrame(working, {
      source: 'speech', mouthOnly: true, ts: wall,
      params: { ParamMouthOpenY: mouth, ParamMouthForm: manual.ParamMouthForm, ParamMouthFunnel: mouth * .25 },
    }, wall);
    const manualEyes = stepAgentDriverInto(working, driver, dt, frame);
    if (!focused && (frame.isYieldingToUser() || cursor.cursorTarget.x || cursor.cursorTarget.y || Math.abs(head.x) + Math.abs(head.y) > .001)) {
      stepCursorGazeInto(working, cursor, eye, head, dt);
    }

    // Low-amplitude non-verbal cues can overlap an ongoing gesture and voice.
    tap = Math.max(0, tap - dt);
    const pulse = Math.sin(Math.PI * tap / .55);
    const amount = reduced ? 0 : strength;
    const ack = body.result && resultUntil > now ? Math.sin(Math.PI * (resultUntil - now) / 700) : 0;
    working.ParamAngleY += (hint === 'listening' && !body.muted ? -mic * 3 : 0) + ack * (body.result === 'done' ? 4 : -3);
    working.ParamAngleZ += pulse * 6;
    working.ParamBodyAngleZ += pulse * 3;
    if (body.pendingPermission) working.ParamBrowLY += .18;
    else if (body.activity === 'control' || body.activity === 'tool_result') working.ParamBrowRY += .12;
    else if (body.activity === 'tool_call') working.ParamAngleY -= 2;
    for (const key of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX',
      'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamArmL', 'ParamArmR'] as const) working[key] *= amount;
    player.setPhysicsConfig({ autoBlink: !manualEyes });
    player.setExternalForce(pulse > 0 && amount ? { gravityX: 0, gravityY: 0, impulseX: pulse * amount * .35, impulseY: 0 } : null);
    player.setParams(working);
    player.step(dt, now / 1000);
    frames++;
    if (now - sampled >= 100) {
      mask.measure(canvas, width, height);
      sampled = now;
    }
  }
  function resize(w: number, h: number) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    if (w === width && h === height) return;
    width = w;
    height = h;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    mask.clear();
    sampled = -Infinity;
    contacts?.clear();
    invalidate();
    environment();
  }
  return {
    init(c: HTMLCanvasElement, w: number, h: number) {
      canvas = c;
      player = new CuteRigPlayer(canvas, {
        autoPlay: false, cursorFollow: false, view: { zoom: 1.06, panY: -.04 },
        renderOptions: { head9AxisEnabled: true, backgroundStyle: 'transparent' },
      });
      resize(w, h);
      contacts = trackContacts(canvas, mask, physicalInput, lifetime.signal);
      document.addEventListener('visibilitychange', () => {
        contacts?.clear();
        invalidate();
        driver?.setFrameLoopSuspended(document.hidden);
        environment();
      }, { signal: lifetime.signal });
      raf = requestAnimationFrame(tick);
    },
    resize, focus,
    async loadRole(role: Role) {
      if (lifetime.signal.aborted) return;
      loading?.abort();
      const { signal } = loading = new AbortController();
      try {
        const data = await loadRoleData(role, signal);
        if (signal.aborted) return;
        await player.loadManifest(data.rig, data.pack.render, signal);
        if (!signal.aborted && player.getManifest() === data.rig) install(data);
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    },
    update(next: BodySnapshot) {
      if (next.result && next.result !== body.result) resultUntil = performance.now() + 700;
      body = next;
      if (!next.playing || next.interrupt) mouth = 0;
      if (next.interrupt) {
        driver?.interrupt('speech');
        send({ kind: 'fact', key: 'feedback', value: 'yield' }, 1500);
      }
    },
    sendObservation(obs: Observation) { driver?.sendObservation(obs); },
    setStatus(value: Status) { status = value; },
    setMicLevel(value: number) { mic = unit(value); },
    setAnimationStrength(value: number) { strength = unit(value); },
    setReduceMotion(on: boolean) {
      if (on === reduced) return;
      reduced = on;
      player.setPhysicsConfig({ enabled: !on, breathEnabled: !on, ledPulse: !on });
      environment();
    },
    setLookAt(x: number, y: number) {
      const next = normalizeCursorTarget(x, -y);
      if (next.x === cursor.cursorTarget.x && next.y === cursor.cursorTarget.y) return;
      physicalInput();
      cursor.cursorTarget = next;
      gazeAt = Date.now();
    },
    clearLookAt() { cursor.cursorTarget = { x: 0, y: 0 }; gazeAt = 0; },
    playTap() {
      tap = .55;
      const contact = contacts?.consume();
      if (contact) {
        send(contact, 4000);
        send({ kind: 'fact', key: 'feedback', value: 'tap' }, 1500);
      }
    },
    modelBounds: mask.bounds, hitRect: mask.bounds, maskExtent: mask.maskExtent,
    hitTest: mask.hitTest, drawMaskDebug: mask.drawMaskDebug,
    inspect() {
      const params = player?.getParams();
      return {
        status, mouth, eyeX: params?.ParamEyeBallX, eyeY: params?.ParamEyeBallY, tap,
        params, extent: mask.bounds(), body, ready: !!mask.bounds(), role: pack?.id,
        frames, reduced, focused, viewRev, yielding: frame.isYieldingToUser(),
        driver: driver?.getPlaybackTelemetry(),
      };
    },
    destroy() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      loading?.abort();
      cancelAnimationFrame(raf);
      driver?.dispose();
      driver = undefined;
      player?.destroy();
      mask.clear();
      bridge.dispose();
    },
  };
}
