'use strict';

const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen, session, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
  PET_ASPECT_RATIO,
  getDefaultBounds,
  fitPetBounds,
  scaleBoundsFromCenter,
  computeCornerResizeBounds,
  validateBoundsOnDisplays,
} = require('./petBounds.cjs');
const {
  createPlatformInput,
  resolveLockedPassthroughState,
  shouldForwardLockedMouseEvents,
} = require('./petInput.cjs');
const { applyPetBackgroundThrottling } = require('./petThrottling.cjs');
const { isAllowedLocalOrigin: checkAllowedLocalOrigin } = require('./petOrigin.cjs');

let platformInput = null;
let win32Api = null;
let lockedForwardFallback = false;

function getNativeHwnd(targetWin) {
  if (!targetWin || targetWin.isDestroyed() || typeof targetWin.getNativeWindowHandle !== 'function') {
    return null;
  }
  try {
    const hwndBuf = targetWin.getNativeWindowHandle();
    if (!hwndBuf || !hwndBuf.length) return null;
    return hwndBuf.length === 8 ? hwndBuf.readBigUInt64LE(0) : BigInt(hwndBuf.readUInt32LE(0));
  } catch {
    return null;
  }
}

/**
 * Strip Windows 11 DWM non-client caption bar / border / rounded-corner artifacts
 * on transparent frameless Electron windows (forces WS_POPUP + DWMNCRP_DISABLED).
 */
function applyWin32FramelessFix(targetWin, forceDwm = false) {
  if (!win32Api || !targetWin || targetWin.isDestroyed()) return;
  try {
    const hwnd = getNativeHwnd(targetWin);
    if (hwnd === null) return;

    const GWL_STYLE = -16;
    const GWL_EXSTYLE = -20;
    const WS_POPUP = 0x80000000;
    const REMOVE_STYLE = 0x00cf0000; // WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
    const WS_EX_TOOLWINDOW = 0x00000080;
    const WS_EX_APPWINDOW = 0x00040000;
    const WS_EX_NOACTIVATE = 0x08000000;

    const curStyle = win32Api.GetWindowLongW(hwnd, GWL_STYLE) >>> 0;
    const desiredStyle = ((curStyle & ~REMOVE_STYLE) | WS_POPUP) >>> 0;
    let styleChanged = false;
    if (curStyle !== desiredStyle) {
      win32Api.SetWindowLongW(hwnd, GWL_STYLE, desiredStyle | 0);
      styleChanged = true;
    }

    const curEx = win32Api.GetWindowLongW(hwnd, GWL_EXSTYLE) >>> 0;
    const desiredEx = ((curEx & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) >>> 0;
    if (curEx !== desiredEx) {
      win32Api.SetWindowLongW(hwnd, GWL_EXSTYLE, desiredEx | 0);
      styleChanged = true;
    }

    if (forceDwm || styleChanged) {
      win32Api.DwmSetWindowAttribute(hwnd, 2, [1], 4); // DWMWA_NCRENDERING_POLICY = DWMNCRP_DISABLED
      win32Api.DwmSetWindowAttribute(hwnd, 33, [1], 4); // DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND
      win32Api.DwmSetWindowAttribute(hwnd, 34, [0xfffffffe], 4); // DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE
      win32Api.SetWindowPos(
        hwnd,
        0n,
        0,
        0,
        0,
        0,
        0x0020 | 0x0002 | 0x0001 | 0x0004 | 0x0010 // SWP_FRAMECHANGED | NOMOVE | NOSIZE | NOZORDER | NOACTIVATE
      );
    }
  } catch {
    // Ignore Win32 interop failures on unsupported platforms
  }
}

function getArgValue(prefix, fallback = '') {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

const TARGET_URL = getArgValue('--url=', 'http://127.0.0.1:5179/?mode=pet');
const ALLOWED_ORIGIN = getArgValue('--origin=', 'http://127.0.0.1:5179');
const INITIAL_CHARACTER = getArgValue('--character=', 'langcore');
const CAPTURE_PROTECTION_SUPPORTED =
  process.platform === 'win32' || process.platform === 'darwin';
const MAX_RENDERER_RELOADS = 4;
const RELOAD_BACKOFF_BASE_MS = 1000;
const RELOAD_BACKOFF_MAX_MS = 15000;
const loggedWarnings = new Set();
let captureProtectionDisabled = false;

function warnLog(message) {
  if (typeof process !== 'undefined' && process.stderr && typeof process.stderr.write === 'function') {
    process.stderr.write(message);
  }
}

function warnOnce(key, message) {
  if (loggedWarnings.has(key)) return;
  loggedWarnings.add(key);
  warnLog(message);
}

function isCaptureProtectionAvailable() {
  return CAPTURE_PROTECTION_SUPPORTED && !captureProtectionDisabled;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

// Keep the non-focusable transparent pet renderer at foreground scheduling priority while visible.
// Timers stay out of this list: a process-wide 'disable-background-timer-throttling' would also cover
// the hidden pet, while petThrottling.cjs already lifts the throttle for the visible window only.
if (app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
}

// Cross-platform optional FFI via koffi (Win32 user32/dwmapi, macOS CoreGraphics, Linux X11)
platformInput = createPlatformInput();
win32Api = platformInput.win32Api;
lockedForwardFallback = shouldForwardLockedMouseEvents({
  platform: process.platform,
  hasNativeControlPolling: platformInput.hasControlPolling,
});

let win = null;
let viewRevision = 0;
const QUIET_PERIOD_MS = 400;
let lastPhysicalInputAt = 0;
let lastCursorScreen = null;
let userBusy = false;
let contactHeld = false;
let activeDisplayId = null;
let windowVisible = false;
let tray = null;
let cursorTimer = null;
let playbackTimer = null;
let gestureTimer = null;
let wheelZoomTimer = null;
let pendingWheelFactor = 1;
let saveBoundsTimer = null;
// A display fallback is temporary. Keep the saved preference until the window actually changes.
let unchangedBounds = null;
let reloadTimer = null;
let reloadAttempts = 0;
let mainFrameLoadFailed = false;
let isQuitting = false;
let currentPassthrough = true;
let currentForward = true;
let lastCtrlUnlockArmed = false;
let lastCursorTickState = null;
let idleCursorTicks = 0;
const CURSOR_POLL_MS = 33;
// While the cursor rests on the pet, re-send a tick every 8 polls (~264 ms) so the renderer
// re-tests the pixel under it: the model keeps animating even when the mouse does not move.
const CURSOR_IDLE_RECHECK_TICKS = 8;

let dragState = null;
let resizeState = null;
let wheelZoomState = null;

const trayState = {
  visible: true,
  clickThroughLocked: false,
  captureProtected: false,
  characterId: INITIAL_CHARACTER,
  characters: [],
  webcamActive: false,
  audioActive: false,
};

const MAX_MENU_LABEL_LENGTH = 100;
// Shown until the pet page sends labels in the current language
const menuLabels = {
  show: 'Show Pet',
  hide: 'Hide Pet',
  webcam: 'Webcam Face Tracking',
  calibrate: 'Calibrate Forward Gaze',
  microphone: 'Microphone Lip-Sync',
  switchCharacter: 'Switch Character',
  clickThrough: 'Click-Through (Ctrl + Click)',
  captureProtection: 'Hide Pet in Recordings & Screen Share',
  resetBounds: 'Reset Position & Size',
  reload: 'Reload Pet',
  close: 'Recall & Close Pet',
};

function updateMenuLabels(labels) {
  if (!labels || typeof labels !== 'object') return;
  for (const key of Object.keys(menuLabels)) {
    const label = labels[key];
    if (typeof label === 'string' && label.trim() && label.length <= MAX_MENU_LABEL_LENGTH) {
      menuLabels[key] = label;
    }
  }
}

function getBoundsFilePath() {
  return path.join(app.getPath('userData'), 'pet-bounds.json');
}

function getAllWorkAreas() {
  return screen.getAllDisplays().map((d) => d.workArea);
}

function loadValidatedBounds() {
  const primaryArea = screen.getPrimaryDisplay().workArea;
  try {
    const raw = fs.readFileSync(getBoundsFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    const initial = validateBoundsOnDisplays(parsed, getAllWorkAreas(), primaryArea);
    if (parsed?.width > 0 && parsed?.height > 0 && Object.keys(initial).every(key => Number.isFinite(parsed[key]))) {
      unchangedBounds = initial;
    }
    return initial;
  } catch {
    return getDefaultBounds(primaryArea);
  }
}

function clearSaveBoundsTimer() {
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
}

function flushSaveBoundsNow() {
  clearSaveBoundsTimer();
  if (!win || win.isDestroyed()) return;
  try {
    const bounds = win.getBounds();
    if (boundsEqual(bounds, unchangedBounds)) return;
    fs.writeFileSync(getBoundsFilePath(), JSON.stringify(bounds, null, 2), 'utf8');
    unchangedBounds = bounds;
  } catch {
    // Ignore disk write failures on restricted paths
  }
}

function scheduleSaveBounds() {
  if (isQuitting || !win || win.isDestroyed()) return;
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    saveBoundsTimer = null;
    flushSaveBoundsNow();
  }, 300);
}

function applyWindowShape(targetWin, boundsOverride) {
  if (!targetWin || targetWin.isDestroyed()) return;
  try {
    const b = boundsOverride || targetWin.getBounds();
    // Setting an explicit rectangular SetWindowRgn disables Win11 DWM inactive caption bar artifacts
    targetWin.setShape([{ x: 0, y: 0, width: b.width, height: b.height }]);
  } catch {
    // Ignore on platforms where setShape is unavailable
  }
}

function enforceFramelessChrome(targetWin, boundsOverride) {
  if (!targetWin || targetWin.isDestroyed()) return;
  applyWin32FramelessFix(targetWin, true);
  applyWindowShape(targetWin, boundsOverride);
}

function sendMainAction(action) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send('pet:main-action', action);
}

function clearWheelZoomTimer() {
  if (wheelZoomTimer) {
    clearTimeout(wheelZoomTimer);
    wheelZoomTimer = null;
  }
  pendingWheelFactor = 1;
}

function flushWheelZoomNow() {
  const factor = pendingWheelFactor;
  wheelZoomTimer = null;
  pendingWheelFactor = 1;
  if (isQuitting || !win || win.isDestroyed() || trayState.clickThroughLocked || factor === 1) return;
  const current = win.getBounds();
  const workArea = getDisplayWorkAreaForBounds(current);
  // Window bounds are whole pixels. Scale from where the zoom began and keep the exact width, so
  // small steps neither get lost to rounding nor shift the center.
  if (!wheelZoomState || !boundsEqual(current, wheelZoomState.lastBounds)) {
    wheelZoomState = { startBounds: current, width: current.width, lastBounds: current };
  }
  const { startBounds } = wheelZoomState;
  const width = wheelZoomState.width * factor;
  const next = scaleBoundsFromCenter(startBounds, width / startBounds.width, workArea);
  // More than rounding apart means a size limit was hit: drop the excess.
  wheelZoomState.width = Math.abs(next.width - width) > 0.5 ? next.width : width;
  if (applyBoundsIfChanged(win, current, next, true)) {
    wheelZoomState.lastBounds = win.getBounds();
    scheduleSaveBounds();
  }
}

function stopGestureLoop(shouldSave = false) {
  contactHeld = false;
  if (gestureTimer) {
    clearInterval(gestureTimer);
    gestureTimer = null;
  }
  clearWheelZoomTimer();
  const hadGesture = Boolean(dragState || resizeState);
  if (hadGesture && !isQuitting && win && !win.isDestroyed()) updatePhysicalInput(true);
  const finishedWin32Drag = Boolean(
    shouldSave &&
      dragState &&
      dragState.useWin32Physical &&
      (dragState.lastWinX !== dragState.startWinX || dragState.lastWinY !== dragState.startWinY)
  );
  dragState = null;
  resizeState = null;
  if (finishedWin32Drag && win && !win.isDestroyed()) {
    // Refresh SetWindowRgn once on drop in case the window crossed into a different-DPI monitor.
    applyWindowShape(win);
  }
  if (shouldSave && hadGesture) {
    scheduleSaveBounds();
  }
}

const GESTURE_TICK_MS = 16;
const WIN32_DRAG_TICK_MS = 4;
const physCursorScratch = [0, 0];

function getDisplayWorkAreaForBounds(bounds) {
  try {
    if (bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
      const matched = screen.getDisplayMatching(bounds);
      if (matched && matched.workArea) return matched.workArea;
    }
  } catch {
    // Fall back to primary display workArea
  }
  return screen.getPrimaryDisplay().workArea;
}

function boundsEqual(a, b) {
  return Boolean(
    a &&
      b &&
      a.x === b.x &&
      a.y === b.y &&
      a.width === b.width &&
      a.height === b.height
  );
}

function applyBoundsIfChanged(targetWin, current, next, updateShapeOnResize = true) {
  if (!targetWin || targetWin.isDestroyed() || boundsEqual(current, next)) {
    return false;
  }
  const sizeChanged = !current || current.width !== next.width || current.height !== next.height;
  // Use Electron's DIP-aware setBounds so coordinates match screen.getDisplayMatching/getBounds
  // across 125%/150%/mixed-DPI Windows displays.
  targetWin.setBounds(next, false);
  if (updateShapeOnResize && sizeChanged) {
    applyWindowShape(targetWin, next);
  }
  return true;
}

function stepDragNow() {
  if (isQuitting || !win || win.isDestroyed() || !dragState) return;
  if (platformInput.hasLeftMousePolling && !platformInput.isLeftMousePressed()) {
    stopGestureLoop(true);
    return;
  }

  if (dragState.useWin32Physical && win32Api) {
    if (!win32Api.readPhysicalCursor(physCursorScratch)) return;
    const cx = physCursorScratch[0];
    const cy = physCursorScratch[1];
    if (cx === dragState.lastCursorX && cy === dragState.lastCursorY) return;
    dragState.lastCursorX = cx;
    dragState.lastCursorY = cy;
    const nextX = dragState.startWinX + (cx - dragState.startCursorX);
    const nextY = dragState.startWinY + (cy - dragState.startCursorY);
    if (nextX === dragState.lastWinX && nextY === dragState.lastWinY) return;
    dragState.lastWinX = nextX;
    dragState.lastWinY = nextY;
    // Pure Win32 SWP_NOSIZE translation in physical pixels: zero DPI rounding staircase,
    // zero WM_SIZE / DWM surface reallocation, and up to 250Hz VSync-smooth tracking.
    win32Api.moveWindowPhysical(dragState.hwnd, nextX, nextY);
    return;
  }

  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === dragState.lastCursorX && cursor.y === dragState.lastCursorY) return;
  dragState.lastCursorX = cursor.x;
  dragState.lastCursorY = cursor.y;
  const dx = cursor.x - dragState.startCursorX;
  const dy = cursor.y - dragState.startCursorY;
  const nextX = Math.round(dragState.startWinX + dx);
  const nextY = Math.round(dragState.startWinY + dy);
  if (nextX === dragState.lastWinX && nextY === dragState.lastWinY) return;
  dragState.lastWinX = nextX;
  dragState.lastWinY = nextY;
  // Fallback (non-Win32): always use setBounds with explicit startWidth/startHeight.
  win.setBounds(
    {
      x: nextX,
      y: nextY,
      width: dragState.startWidth,
      height: dragState.startHeight,
    },
    false
  );
}

function stepResizeNow() {
  if (isQuitting || !win || win.isDestroyed() || !resizeState) return;
  if (platformInput.hasLeftMousePolling && !platformInput.isLeftMousePressed()) {
    stopGestureLoop(true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === resizeState.lastCursorX && cursor.y === resizeState.lastCursorY) return;
  resizeState.lastCursorX = cursor.x;
  resizeState.lastCursorY = cursor.y;
  const dx = cursor.x - resizeState.startCursorX;
  const dy = cursor.y - resizeState.startCursorY;
  const next = computeCornerResizeBounds(
    resizeState.startBounds, dx, dy, resizeState.workArea, PET_ASPECT_RATIO
  );
  if (applyBoundsIfChanged(win, resizeState.lastBounds, next, true)) {
    resizeState.lastBounds = next;
  }
}

function clearReloadTimer() {
  if (reloadTimer) {
    clearTimeout(reloadTimer);
    reloadTimer = null;
  }
}

function reloadPetWindow(manual = false) {
  if (isQuitting || !win || win.isDestroyed()) return;
  clearReloadTimer();
  mainFrameLoadFailed = false;
  if (manual) {
    reloadAttempts = 0;
  }
  try {
    const res = win.loadURL(TARGET_URL);
    if (res && typeof res.catch === 'function') {
      res.catch((err) => {
        warnLog(`[pet-main] loadURL failed: ${err && err.message ? err.message : String(err)}\n`);
      });
    }
  } catch (err) {
    warnLog(`[pet-main] loadURL failed: ${err && err.message ? err.message : String(err)}\n`);
  }
}

function scheduleRendererRecovery(reason) {
  if (isQuitting || !win || win.isDestroyed() || reloadTimer) return;
  if (reloadAttempts >= MAX_RENDERER_RELOADS) {
    warnOnce(
      'reload-exhausted',
      `[pet-main] renderer recovery halted after ${MAX_RENDERER_RELOADS} attempts (${reason})\n`
    );
    return;
  }
  const delay = Math.min(RELOAD_BACKOFF_BASE_MS * (2 ** reloadAttempts), RELOAD_BACKOFF_MAX_MS);
  reloadAttempts += 1;
  warnLog(
    `[pet-main] scheduling renderer reload ${reloadAttempts}/${MAX_RENDERER_RELOADS} in ${delay}ms (${reason})\n`
  );
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    reloadPetWindow(false);
  }, delay);
}

function safeSetIgnoreMouseEvents(targetWin, passthrough, forward) {
  if (!targetWin || targetWin.isDestroyed()) return false;
  try {
    if (passthrough) {
      if (forward) {
        targetWin.setIgnoreMouseEvents(true, { forward: true });
      } else {
        targetWin.setIgnoreMouseEvents(true);
      }
    } else {
      targetWin.setIgnoreMouseEvents(false);
    }
    return true;
  } catch (err) {
    warnOnce(
      'ignore-mouse-events',
      `[pet-main] setIgnoreMouseEvents unavailable: ${err && err.message ? err.message : String(err)}\n`
    );
    return false;
  }
}

function safeSetAlwaysOnTop(targetWin, flag, level) {
  if (!targetWin || targetWin.isDestroyed()) return false;
  try {
    targetWin.setAlwaysOnTop(flag, level);
    return true;
  } catch (err) {
    warnOnce(
      'always-on-top',
      `[pet-main] setAlwaysOnTop unavailable: ${err && err.message ? err.message : String(err)}\n`
    );
    return false;
  }
}

function setWindowIgnoreMouseEvents(passthrough, forward) {
  if (isQuitting || !win || win.isDestroyed()) return;
  if (passthrough === currentPassthrough && forward === currentForward) return;
  currentPassthrough = passthrough;
  currentForward = forward;
  safeSetIgnoreMouseEvents(win, passthrough, forward);
}

function applyPassthrough(passthrough, rendererCtrlArmed = false) {
  if (isQuitting || !win || win.isDestroyed()) return;
  const next = resolveLockedPassthroughState({
    clickThroughLocked: trayState.clickThroughLocked,
    hasNativeControlPolling: platformInput.hasControlPolling,
    nativeCtrlArmed: lastCtrlUnlockArmed,
    rendererCtrlArmed,
    allowForwardFallback: lockedForwardFallback,
    requestedPassthrough: passthrough,
  });
  setWindowIgnoreMouseEvents(next.passthrough, next.forward);
}

/**
 * A new page starts out assuming the window is click-through and only reports changes. Match that when
 * the old page goes away, or a window that was solid at that moment keeps blocking clicks on its
 * transparent area until the cursor crosses the character again.
 */
function resetPageInputAndPlayback() {
  stopGestureLoop(true);
  wheelZoomState = null;
  clearTimeout(playbackTimer);
  playbackTimer = null;
  lastCtrlUnlockArmed = false;
  setWindowIgnoreMouseEvents(true, trayState.clickThroughLocked ? lockedForwardFallback : true);
}

function setClickThroughLocked(locked) {
  if (isQuitting) return;
  const next = Boolean(locked);
  trayState.clickThroughLocked = next;
  if (next) {
    stopGestureLoop(false);
    lastCtrlUnlockArmed = false;
  }
  if (win && !win.isDestroyed()) {
    const forward = next ? lockedForwardFallback : true;
    currentPassthrough = true;
    currentForward = forward;
    safeSetIgnoreMouseEvents(win, true, forward);
  }
  rebuildTrayMenu();
  resetCursorTickCache();
  sendMainAction({ type: 'lock-changed', locked: next });
}

function publishCaptureProtection() {
  rebuildTrayMenu();
  sendMainAction({
    type: 'capture-protection-changed',
    captureProtected: trayState.captureProtected,
    captureProtectionSupported: isCaptureProtectionAvailable(),
  });
}

function applyContentProtection(targetWin, enabled) {
  if (!isCaptureProtectionAvailable() || !targetWin || targetWin.isDestroyed()) return false;
  try {
    targetWin.setContentProtection(Boolean(enabled));
    return true;
  } catch (err) {
    captureProtectionDisabled = true;
    trayState.captureProtected = false;
    publishCaptureProtection();
    warnOnce(
      'content-protection',
      `[pet-main] setContentProtection unavailable: ${err && err.message ? err.message : String(err)}\n`
    );
    return false;
  }
}

function setCaptureProtected(protectedState) {
  if (isQuitting) return;
  const next = Boolean(protectedState);
  if (!applyContentProtection(win, next)) return;
  trayState.captureProtected = next;
  publishCaptureProtection();
}

function resetLockedInputOnHide() {
  stopGestureLoop(false);
  lastCtrlUnlockArmed = false;
  if (trayState.clickThroughLocked) {
    setWindowIgnoreMouseEvents(true, lockedForwardFallback);
  }
}

function showPetWindow() {
  recoverWindowBounds();
  applyPetBackgroundThrottling(win, true);
  enforceFramelessChrome(win);
  applyContentProtection(win, trayState.captureProtected);
  win.showInactive();
  safeSetAlwaysOnTop(win, true, 'screen-saver');
  enforceFramelessChrome(win);
  safeSetIgnoreMouseEvents(win, currentPassthrough, currentForward);
  if (trayState.captureProtected) applyContentProtection(win, true);
  startCursorPolling();
}

function setWindowVisible(visible) {
  if (isQuitting || !win || win.isDestroyed()) return;
  const next = Boolean(visible);
  trayState.visible = next;
  if (next) {
    showPetWindow();
  } else {
    resetLockedInputOnHide();
    // Chromium ignores the widget's hide transition while throttling is disabled.
    applyPetBackgroundThrottling(win, false);
    win.hide();
    stopCursorPolling();
  }
  rebuildTrayMenu();
  sendMainAction({ type: 'visibility-changed', visible: next });
}

function resetWindowBounds() {
  if (isQuitting || !win || win.isDestroyed()) return;
  placeWindow(getDefaultBounds(screen.getPrimaryDisplay().workArea), false);
}

function placeWindow(bounds, temporary) {
  stopGestureLoop(false);
  wheelZoomState = null;
  win.setBounds(bounds, false);
  applyWindowShape(win);
  unchangedBounds = temporary ? win.getBounds() : null;
  if (!temporary) scheduleSaveBounds();
}

function recoverWindowBounds() {
  if (isQuitting || !win || win.isDestroyed()) return;
  const areas = getAllWorkAreas();
  if (!areas.length) return;
  const current = win.getBounds();
  const next = fitPetBounds(current, areas, screen.getPrimaryDisplay().workArea);
  if (boundsEqual(current, next)) return;
  const temporary = !dragState && !resizeState;
  if (temporary && saveBoundsTimer) flushSaveBoundsNow();
  placeWindow(next, temporary);
}

function resetCursorTickCache() {
  lastCursorTickState = null;
  idleCursorTicks = 0;
}

function samplePhysicalInput(now, lastInputAt, previous, cursor, interacting) {
  const moved = previous && cursor && Math.hypot(cursor.x - previous.x, cursor.y - previous.y) >= 4;
  const timestamp = moved || interacting ? now : lastInputAt;
  return { timestamp, busy: timestamp !== 0 && now - timestamp < QUIET_PERIOD_MS };
}

function updatePhysicalInput(interacting, cursor = lastCursorScreen, bounds = win.getBounds()) {
  const sample = samplePhysicalInput(Date.now(), lastPhysicalInputAt, lastCursorScreen, cursor, interacting);
  lastCursorScreen = cursor;
  lastPhysicalInputAt = sample.timestamp;
  const changed = sample.busy !== userBusy;
  userBusy = sample.busy;
  const display = screen.getDisplayMatching(bounds);
  if (changed || (display?.id ?? null) !== activeDisplayId) publishWindowGeometry();
}

function startCursorPolling() {
  if (isQuitting || cursorTimer) return;
  resetCursorTickCache();
  cursorTimer = setInterval(() => {
    if (isQuitting || !win || win.isDestroyed() || !win.isVisible() || win.webContents.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    const controlDown = platformInput.hasControlPolling && platformInput.isControlPressed();
    updatePhysicalInput(Boolean(contactHeld || dragState || resizeState || controlDown), cursor, bounds);
    if (dragState || resizeState) {
      resetCursorTickCache();
      return;
    }

    const localX = cursor.x - bounds.x;
    const localY = cursor.y - bounds.y;
    const insideBounds =
      localX >= 0 && localY >= 0 && localX < bounds.width && localY < bounds.height;

    // Ctrl yields gaze globally, but can unlock clicks only over the Pet.
    let ctrlPressed = false;
    if (platformInput.hasControlPolling) {
      ctrlPressed = insideBounds && controlDown;
      const ctrlUnlockArmed = trayState.clickThroughLocked && ctrlPressed;
      if (lastCtrlUnlockArmed && !ctrlUnlockArmed && trayState.clickThroughLocked) {
        // Ctrl released or cursor left while locked -> immediately restore pure click-through
        setWindowIgnoreMouseEvents(true, lockedForwardFallback);
      }
      lastCtrlUnlockArmed = ctrlUnlockArmed;
    } else if (!insideBounds && trayState.clickThroughLocked) {
      setWindowIgnoreMouseEvents(true, lockedForwardFallback);
    }

    if (
      lastCursorTickState &&
      lastCursorTickState.cursorX === cursor.x &&
      lastCursorTickState.cursorY === cursor.y &&
      lastCursorTickState.boundsX === bounds.x &&
      lastCursorTickState.boundsY === bounds.y &&
      lastCursorTickState.boundsW === bounds.width &&
      lastCursorTickState.boundsH === bounds.height &&
      lastCursorTickState.ctrlPressed === ctrlPressed &&
      lastCursorTickState.insideBounds === insideBounds
    ) {
      // Outside the window, or locked without Ctrl, the hit test result cannot change anything.
      const needsHitTest = insideBounds && (!trayState.clickThroughLocked || ctrlPressed);
      idleCursorTicks += 1;
      if (!needsHitTest || idleCursorTicks < CURSOR_IDLE_RECHECK_TICKS) return;
    }
    idleCursorTicks = 0;
    lastCursorTickState = {
      cursorX: cursor.x,
      cursorY: cursor.y,
      boundsX: bounds.x,
      boundsY: bounds.y,
      boundsW: bounds.width,
      boundsH: bounds.height,
      ctrlPressed,
      insideBounds,
    };

    const display = screen.getDisplayNearestPoint(cursor);
    const radius = Math.max(display.bounds.width * 0.42, 480);

    const centerX = bounds.x + bounds.width * 0.5;
    const centerY = bounds.y + bounds.height * 0.42;
    const nx = Math.max(-1, Math.min(1, (cursor.x - centerX) / radius));
    const ny = Math.max(-1, Math.min(1, -(cursor.y - centerY) / (radius * 0.78)));

    win.webContents.send('pet:cursor-tick', {
      normalized: { x: nx, y: ny },
      local: { x: localX, y: localY, insideBounds },
      ctrlPressed,
      ctrlPollingAvailable: platformInput.hasControlPolling,
    });
  }, CURSOR_POLL_MS);
}

function stopCursorPolling() {
  lastCursorScreen = null;
  resetCursorTickCache();
  if (!cursorTimer) return;
  clearInterval(cursorTimer);
  cursorTimer = null;
}

function gracefulQuit() {
  if (isQuitting) return;
  isQuitting = true;
  try {
    process.send?.({ type: 'quitting' });
  } catch {
    // Ignore disconnected parent IPC channel
  }
  stopGestureLoop(false);
  stopCursorPolling();
  clearReloadTimer();
  flushSaveBoundsNow();
  sendMainAction({ type: 'before-quit' });
  setTimeout(() => {
    if (tray) {
      try {
        tray.destroy();
      } catch {
        // ignore tray cleanup failures
      }
      tray = null;
    }
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
    app.quit();
  }, 80);
}

function buildPetContextMenu() {
  const hasMultipleCharacters =
    Array.isArray(trayState.characters) && trayState.characters.length > 1;
  const characterItems = hasMultipleCharacters
    ? trayState.characters.map((ch) => ({
        label: ch.name || ch.id,
        type: 'radio',
        checked: ch.id === trayState.characterId,
        click: () => {
          trayState.characterId = ch.id;
          rebuildTrayMenu();
          sendMainAction({ type: 'select-character', characterId: ch.id });
        },
      }))
    : [];

  return Menu.buildFromTemplate([
    {
      label: trayState.visible ? menuLabels.hide : menuLabels.show,
      click: () => setWindowVisible(!trayState.visible),
    },
    { type: 'separator' },
    {
      label: menuLabels.webcam,
      type: 'checkbox',
      checked: Boolean(trayState.webcamActive),
      click: () => sendMainAction({ type: 'toggle-webcam' }),
    },
    {
      label: menuLabels.calibrate,
      enabled: Boolean(trayState.webcamActive),
      click: () => sendMainAction({ type: 'calibrate' }),
    },
    {
      label: menuLabels.microphone,
      type: 'checkbox',
      checked: Boolean(trayState.audioActive),
      click: () => sendMainAction({ type: 'toggle-audio' }),
    },
    { type: 'separator' },
    ...(hasMultipleCharacters
      ? [
          {
            label: menuLabels.switchCharacter,
            submenu: characterItems,
          },
        ]
      : []),
    {
      label: menuLabels.clickThrough,
      type: 'checkbox',
      checked: Boolean(trayState.clickThroughLocked),
      click: () => setClickThroughLocked(!trayState.clickThroughLocked),
    },
    ...(isCaptureProtectionAvailable()
      ? [
          {
            label: menuLabels.captureProtection,
            type: 'checkbox',
            checked: Boolean(trayState.captureProtected),
            click: () => setCaptureProtected(!trayState.captureProtected),
          },
        ]
      : []),
    {
      label: menuLabels.resetBounds,
      click: () => resetWindowBounds(),
    },
    {
      label: menuLabels.reload,
      click: () => reloadPetWindow(true),
    },
    { type: 'separator' },
    {
      label: menuLabels.close,
      click: () => gracefulQuit(),
    },
  ]);
}

function rebuildTrayMenu() {
  if (!tray) return;
  try {
    tray.setContextMenu(buildPetContextMenu());
  } catch (err) {
    warnOnce(
      'tray-menu',
      `[pet-main] tray context menu update failed: ${err && err.message ? err.message : String(err)}\n`
    );
  }
}

function setupTray() {
  const iconPath = path.join(__dirname, 'tray-icon.png');
  try {
    let icon = nativeImage.createFromPath(
      fs.existsSync(iconPath) ? iconPath : path.join(__dirname, '../public/model/avatar.png')
    );
    if (icon.isEmpty()) {
      icon = nativeImage.createEmpty();
    }
    tray = new Tray(icon);
    tray.setToolTip('Live2D Desktop Pet');
    // On macOS the same click already opens the context menu, which has its own show/hide item.
    if (process.platform !== 'darwin') {
      tray.on('click', () => {
        setWindowVisible(!trayState.visible);
      });
    }
    tray.on('right-click', () => {
      if (win && !win.isDestroyed() && trayState.visible) {
        enforceFramelessChrome(win);
      }
    });
    rebuildTrayMenu();
  } catch (err) {
    if (tray) {
      try {
        tray.destroy();
      } catch {
        // ignore tray cleanup failures
      }
      tray = null;
    }
    warnOnce(
      'tray-init',
      `[pet-main] tray unavailable, continuing without tray icon: ${err && err.message ? err.message : String(err)}\n`
    );
  }
}

function isAllowedLocalOrigin(urlString) {
  return checkAllowedLocalOrigin(urlString, ALLOWED_ORIGIN);
}

async function microphoneGranted(preferences) {
  if (!preferences?.getMediaAccessStatus) return true;
  const status = preferences.getMediaAccessStatus('microphone');
  if (status !== 'not-determined') return status === 'granted';
  if (!preferences.askForMediaAccess) return true;
  return Boolean(await preferences.askForMediaAccess('microphone'));
}

function setupMediaPermissions() {
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (
      (permission === 'media' || permission === 'audioCapture' || permission === 'mediaKeySystem') &&
      isAllowedLocalOrigin(requestingOrigin)
    ) {
      return true;
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    let granted = false;
    try {
      const allowed = ['media', 'audioCapture', 'videoCapture'].includes(permission) &&
        wc && !wc.isDestroyed() && isAllowedLocalOrigin(wc.getURL());
      const needsMic = permission === 'audioCapture' ||
        (permission === 'media' && (!details?.mediaTypes?.length || details.mediaTypes.includes('audio')));
      if (allowed && process.platform === 'darwin' && needsMic) {
        granted = await microphoneGranted(systemPreferences) && !wc.isDestroyed() && isAllowedLocalOrigin(wc.getURL());
      } else {
        granted = allowed;
      }
    } catch (error) {
      warnOnce('media-permission', `[pet-main] Media permission failed: ${String(error)}\n`);
    } finally {
      callback(Boolean(granted));
    }
  });
}

function isPetSender(event) {
  return Boolean(win && !win.isDestroyed() && event && event.sender === win.webContents);
}

function readWindowGeometry(viewChanged = false) {
  if (isQuitting || !win || win.isDestroyed() || win.webContents.isDestroyed() ||
      !isAllowedLocalOrigin(win.webContents.getURL())) return null;
  const boundsDip = win.getBounds();
  const display = screen.getDisplayMatching(boundsDip);
  if (!display) return null;
  if (viewChanged || (display.id ?? null) !== activeDisplayId) viewRevision++;
  activeDisplayId = display.id ?? null;
  return {
    boundsDip, displayBoundsDip: display.bounds, scaleFactor: display.scaleFactor, viewRevision,
    activeWindowId: activeDisplayId === null ? null : String(activeDisplayId),
    userBusy, lastPhysicalInputAt,
  };
}

function onWindowGeometryChanged() {
  publishWindowGeometry(true);
}

function publishWindowGeometry(viewChanged = false) {
  const geometry = readWindowGeometry(viewChanged);
  if (geometry) win.webContents.send('pet:window-geometry-changed', geometry);
}

function setupIpc() {
  ipcMain.handle('pet:get-window-geometry', (event) => {
    if (!isPetSender(event) || event.senderFrame !== win.webContents.mainFrame) return null;
    return readWindowGeometry();
  });

  // Chromium coalesces hidden page timers to seconds. Only wake the renderer
  // when its current clip is due, never run a background animation clock.
  ipcMain.on('pet:playback-deadline', (event, id, delay) => {
    if (isQuitting || !isPetSender(event)) return;
    clearTimeout(playbackTimer);
    playbackTimer = null;
    if (delay === null || !Number.isFinite(delay) || !Number.isSafeInteger(id)) return;
    playbackTimer = setTimeout(() => {
      playbackTimer = null;
      if (!isQuitting && !event.sender.isDestroyed()) event.sender.send('pet:playback-due', id);
    }, Math.max(1, Math.min(delay, 2_147_483_647)));
  });

  ipcMain.on('pet:set-passthrough', (event, passthrough, ctrlUnlockArmed) => {
    if (isQuitting || !isPetSender(event)) return;
    if (!platformInput.hasControlPolling && ctrlUnlockArmed) updatePhysicalInput(true);
    applyPassthrough(passthrough, Boolean(ctrlUnlockArmed));
  });

  ipcMain.on('pet:drag-start', (event) => {
    if (isQuitting || !isPetSender(event) || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    updatePhysicalInput(true);
    const hwnd = win32Api ? getNativeHwnd(win) : null;
    const canUseWin32Drag =
      hwnd !== null &&
      typeof win32Api?.readPhysicalCursor === 'function' &&
      typeof win32Api?.getPhysicalWindowOrigin === 'function' &&
      typeof win32Api?.moveWindowPhysical === 'function' &&
      win32Api.readPhysicalCursor(physCursorScratch);
    const physOrigin = canUseWin32Drag ? win32Api.getPhysicalWindowOrigin(hwnd) : null;

    if (canUseWin32Drag && physOrigin) {
      dragState = {
        useWin32Physical: true,
        hwnd,
        startCursorX: physCursorScratch[0],
        startCursorY: physCursorScratch[1],
        lastCursorX: physCursorScratch[0],
        lastCursorY: physCursorScratch[1],
        startWinX: physOrigin.x,
        startWinY: physOrigin.y,
        lastWinX: physOrigin.x,
        lastWinY: physOrigin.y,
        startWidth: 0,
        startHeight: 0,
      };
      gestureTimer = setInterval(stepDragNow, WIN32_DRAG_TICK_MS);
      return;
    }

    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    dragState = {
      useWin32Physical: false,
      hwnd: null,
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      lastCursorX: cursor.x,
      lastCursorY: cursor.y,
      startWinX: bounds.x,
      startWinY: bounds.y,
      lastWinX: bounds.x,
      lastWinY: bounds.y,
      startWidth: bounds.width,
      startHeight: bounds.height,
    };
    gestureTimer = setInterval(stepDragNow, GESTURE_TICK_MS);
  });

  ipcMain.on('pet:drag-move', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    if (platformInput.hasLeftMousePolling) return;
    stepDragNow();
  });

  ipcMain.on('pet:drag-end', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stopGestureLoop(true);
  });

  ipcMain.on('pet:wheel-zoom', (event, deltaY) => {
    if (isQuitting || !isPetSender(event) || trayState.clickThroughLocked) return;
    if (!Number.isFinite(deltaY) || deltaY === 0) return;
    updatePhysicalInput(true);
    // 8 % per 100 px (one mouse wheel notch), and at most one notch per event.
    const notches = Math.max(-1, Math.min(1, deltaY / 100));
    pendingWheelFactor *= 1.08 ** -notches;
    if (!wheelZoomTimer) {
      wheelZoomTimer = setTimeout(flushWheelZoomNow, GESTURE_TICK_MS);
    }
  });

  ipcMain.on('pet:resize-start', (event) => {
    if (isQuitting || !isPetSender(event) || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    updatePhysicalInput(true);
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    resizeState = {
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      lastCursorX: cursor.x,
      lastCursorY: cursor.y,
      startBounds: bounds,
      lastBounds: bounds,
      workArea: getDisplayWorkAreaForBounds(bounds),
    };
    gestureTimer = setInterval(stepResizeNow, GESTURE_TICK_MS);
  });

  ipcMain.on('pet:resize-move', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    if (platformInput.hasLeftMousePolling) return;
    stepResizeNow();
  });

  ipcMain.on('pet:resize-end', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stopGestureLoop(true);
  });

  ipcMain.handle('pet:get-main-state', (event) => {
    if (!isPetSender(event)) return null;
    return {
      visible: trayState.visible,
      clickThroughLocked: trayState.clickThroughLocked,
      captureProtected: trayState.captureProtected,
      captureProtectionSupported: isCaptureProtectionAvailable(),
    };
  });

  ipcMain.on('pet:set-locked', (event, locked) => {
    if (isQuitting || !isPetSender(event)) return;
    setClickThroughLocked(locked);
  });

  ipcMain.on('pet:show-context-menu', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stopGestureLoop(false);
    enforceFramelessChrome(win);
    const menu = buildPetContextMenu();
    if (typeof menu.once === 'function') {
      menu.once('menu-will-close', () => {
        setTimeout(() => {
          if (!isQuitting) enforceFramelessChrome(win);
        }, 0);
      });
    }
    menu.popup({ window: win });
  });

  ipcMain.on('pet:sync-tray', (event, payload) => {
    if (isQuitting || !isPetSender(event)) return;
    if (!payload || typeof payload !== 'object') return;
    // visible, clickThroughLocked, and captureProtected are owned strictly by main process
    if (typeof payload.characterId === 'string') trayState.characterId = payload.characterId;
    if (Array.isArray(payload.characters)) trayState.characters = payload.characters;
    if (typeof payload.webcamActive === 'boolean') trayState.webcamActive = payload.webcamActive;
    if (typeof payload.audioActive === 'boolean') trayState.audioActive = payload.audioActive;
    updateMenuLabels(payload.menuLabels);
    rebuildTrayMenu();
  });
}

function setupParentIpcBridge() {
  process.on('message', (msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'quit' || (msg.type === 'command' && msg.action === 'quit')) {
      gracefulQuit();
      return;
    }
    if (isQuitting) return;
    if (msg.type === 'show') {
      setWindowVisible(true);
    } else if (msg.type === 'command') {
      if (msg.action === 'toggle-visible') {
        setWindowVisible(!trayState.visible);
      } else if (msg.action === 'toggle-lock') {
        setClickThroughLocked(!trayState.clickThroughLocked);
      } else if (msg.action === 'toggle-capture-protection') {
        setCaptureProtected(!trayState.captureProtected);
      } else if (msg.action === 'reset-bounds') {
        resetWindowBounds();
      } else if (msg.action === 'show') {
        setWindowVisible(true);
      }
    }
  });

  // Fires only when parent Vite dev server exits/disconnects (safe on Windows GUI Electron)
  process.on('disconnect', () => {
    gracefulQuit();
  });
}

function createPetWindow() {
  const initialBounds = loadValidatedBounds();
  Menu.setApplicationMenu(null);

  win = new BrowserWindow({
    show: false,
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    title: '',
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    autoHideMenuBar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'pet-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  applyWin32FramelessFix(win, true);
  applyWindowShape(win, initialBounds);
  safeSetAlwaysOnTop(win, true, 'screen-saver');
  safeSetIgnoreMouseEvents(win, true, true);
  currentPassthrough = true;
  currentForward = true;

  win.once('ready-to-show', () => {
    if (isQuitting || !win || win.isDestroyed()) return;
    if (!trayState.visible) {
      applyPetBackgroundThrottling(win, false);
      return;
    }
    showPetWindow();
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Yield immediately during a press, including the time before drag-start IPC.
  win.webContents.on('input-event', (_event, input) => {
    const pressed = input.type === 'mouseDown' || input.type === 'touchStart';
    if (!pressed && input.type !== 'mouseUp' && input.type !== 'touchEnd' && input.type !== 'touchCancel') return;
    if (isQuitting || !win || win.isDestroyed() || !win.isVisible() || trayState.clickThroughLocked) return;
    contactHeld = pressed;
    updatePhysicalInput(true);
  });
  win.on('blur', () => { contactHeld = false; });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedLocalOrigin(url)) {
      event.preventDefault();
    }
  });
  win.webContents.on('did-start-loading', () => {
    mainFrameLoadFailed = false;
  });
  win.webContents.on('did-navigate', resetPageInputAndPlayback);
  win.webContents.on('did-finish-load', () => {
    const currentUrl =
      typeof win?.webContents?.getURL === 'function' ? String(win.webContents.getURL() || '') : '';
    if (mainFrameLoadFailed || currentUrl.startsWith('chrome-error:')) {
      return;
    }
    reloadAttempts = 0;
    clearReloadTimer();
    resetCursorTickCache();
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    warnLog(`[pet-main] did-fail-load ${errorCode} ${errorDescription} (${validatedURL})\n`);
    if (isMainFrame !== false && errorCode !== -3) {
      mainFrameLoadFailed = true;
      scheduleRendererRecovery(`did-fail-load ${errorCode}`);
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    resetPageInputAndPlayback();
    const reason = details && details.reason ? details.reason : 'unknown';
    warnLog(`[pet-main] render-process-gone: ${reason}\n`);
    if (reason !== 'clean-exit') {
      scheduleRendererRecovery(`render-process-gone: ${reason}`);
    }
  });

  // A native app hide can leave document.hidden false on macOS. Keep the
  // renderer and cursor polling in sync even when the tray wasn't involved.
  const onVisibility = (visible) => {
    applyPetBackgroundThrottling(win, visible);
    if (isQuitting) return;
    if (windowVisible !== visible) {
      windowVisible = visible;
      onWindowGeometryChanged();
    }
    if (!visible) {
      resetLockedInputOnHide();
      stopCursorPolling();
    }
    if (trayState.visible === visible) return;
    trayState.visible = visible;
    if (visible) {
      recoverWindowBounds();
      startCursorPolling();
    }
    rebuildTrayMenu();
    sendMainAction({ type: 'visibility-changed', visible });
  };
  win.on('show', () => onVisibility(true));
  win.on('hide', () => onVisibility(false));
  win.on('move', onWindowGeometryChanged);
  win.on('resize', onWindowGeometryChanged);
  // While hidden, keep the user's position in case the monitor returns before the next show.
  const onDisplayChange = (_event, _display, changedMetrics) => {
    if (trayState.visible) recoverWindowBounds();
    if (changedMetrics?.includes('scaleFactor')) applyWindowShape(win);
    onWindowGeometryChanged();
  };
  screen.on('display-added', onDisplayChange);
  screen.on('display-removed', onDisplayChange);
  screen.on('display-metrics-changed', onDisplayChange);
  win.on('focus', () => enforceFramelessChrome(win));
  win.on('moved', () => {
    if (!dragState && !resizeState) scheduleSaveBounds();
  });
  win.on('resized', () => {
    if (!dragState && !resizeState) scheduleSaveBounds();
  });
  win.on('close', () => flushSaveBoundsNow());
  win.on('closed', () => {
    screen.off('display-added', onDisplayChange);
    screen.off('display-removed', onDisplayChange);
    screen.off('display-metrics-changed', onDisplayChange);
    clearSaveBoundsTimer();
    clearReloadTimer();
    mainFrameLoadFailed = false;
    clearTimeout(playbackTimer);
    playbackTimer = null;
    stopGestureLoop(false);
    stopCursorPolling();
    win = null;
  });

  reloadPetWindow(true);
}

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) {
    setWindowVisible(true);
  }
});

const readyChain = app.whenReady().then(() => {
  setupMediaPermissions();
  setupIpc();
  setupTray();
  createPetWindow();
  setupParentIpcBridge();
});
if (readyChain && typeof readyChain.catch === 'function') {
  readyChain.catch((err) => {
    warnLog(`[pet-main] startup failed: ${err && err.message ? err.message : String(err)}\n`);
    app.quit();
  });
}

app.on('before-quit', () => {
  clearReloadTimer();
  stopGestureLoop(false);
  stopCursorPolling();
  flushSaveBoundsNow();
  platformInput?.dispose();
  if (tray) {
    try {
      tray.destroy();
    } catch {
      // ignore tray cleanup failures
    }
    tray = null;
  }
});

app.on('window-all-closed', () => {
  if (tray) {
    try {
      tray.destroy();
    } catch {
      // ignore tray cleanup failures
    }
    tray = null;
  }
  app.quit();
});
