import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { createServer } from 'vite';
import { createDefaultParams } from '../src/types/live2d.ts';
import { createLiveParamStore } from '../src/engine/liveParamStore.ts';
import {
  computeSliderFillBounds,
  computeSliderKeyboardStep,
  createSliderRafCoalescer,
  formatSliderValue,
  isSliderKeyboardKey,
} from '../src/components/sliderCoalescer.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

const readRepoFile = (relPath) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');

function createMinimalDomEnvironment() {
  class MiniEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.composed = Boolean(init.composed);
      this.defaultPrevented = false;
      this.propagationStopped = false;
      this.target = null;
      this.currentTarget = null;
      this.eventPhase = 0;
      this.timeStamp = Date.now();
      for (const [k, v] of Object.entries(init)) {
        if (!(k in this)) this[k] = v;
      }
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {
      this.propagationStopped = true;
    }
    stopImmediatePropagation() {
      this.propagationStopped = true;
    }
  }

  class MiniNode {
    constructor(nodeType, nodeName, ownerDocument) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.childNodes = [];
      this._listeners = new Map();
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child, before) {
      if (!before) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(before);
      child.parentNode = this;
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    addEventListener(type, listener, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      const list = this._listeners.get(type);
      if (!list.some((item) => item.listener === listener && item.capture === capture)) {
        list.push({ listener, capture });
      }
    }
    removeEventListener(type, listener, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.findIndex((item) => item.listener === listener && item.capture === capture);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(event) {
      const path = [];
      let cur = this;
      while (cur) {
        path.push(cur);
        cur = cur.parentNode;
      }
      if (this.ownerDocument?.defaultView && path[path.length - 1] === this.ownerDocument) {
        path.push(this.ownerDocument.defaultView);
      }
      event.target = this;
      const invoke = (node, capture) => {
        const list = node._listeners?.get(event.type);
        if (!list) return;
        event.currentTarget = node;
        for (const entry of list.slice()) {
          if (entry.capture !== capture) continue;
          if (typeof entry.listener === 'function') entry.listener.call(node, event);
          else if (typeof entry.listener?.handleEvent === 'function') entry.listener.handleEvent(event);
        }
      };
      // Capture phase
      event.eventPhase = 1;
      for (let i = path.length - 1; i >= 1 && !event.propagationStopped; i--) {
        invoke(path[i], true);
      }
      // Target phase
      if (!event.propagationStopped) {
        event.eventPhase = 2;
        invoke(this, true);
        if (!event.propagationStopped) invoke(this, false);
      }
      // Bubble phase
      if (event.bubbles && !event.propagationStopped) {
        event.eventPhase = 3;
        for (let i = 1; i < path.length && !event.propagationStopped; i++) {
          invoke(path[i], false);
        }
      }
      event.currentTarget = null;
      return !event.defaultPrevented;
    }
  }

  class MiniText extends MiniNode {
    constructor(data, ownerDocument) {
      super(3, '#text', ownerDocument);
      this._data = String(data);
    }
    get nodeValue() {
      return this._data;
    }
    set nodeValue(val) {
      this._data = String(val);
    }
    get data() {
      return this._data;
    }
    set data(val) {
      this._data = String(val);
    }
    get textContent() {
      return this._data;
    }
    set textContent(val) {
      this._data = String(val);
    }
  }

  class MiniComment extends MiniNode {
    constructor(data, ownerDocument) {
      super(8, '#comment', ownerDocument);
      this.data = String(data);
    }
  }

  class MiniElement extends MiniNode {
    constructor(tagName, ownerDocument, namespaceURI = 'http://www.w3.org/1999/xhtml') {
      super(1, tagName.toUpperCase(), ownerDocument);
      this.tagName = tagName.toUpperCase();
      this.localName = tagName.toLowerCase();
      this.namespaceURI = namespaceURI;
      this.attributes = new Map();
      this._styleProps = new Map();
      this.style = new Proxy(
        {
          setProperty: (k, v) => this._styleProps.set(k, String(v)),
          removeProperty: (k) => this._styleProps.delete(k),
          getPropertyValue: (k) => this._styleProps.get(k) ?? '',
        },
        {
          get: (target, prop) => {
            if (prop in target) return target[prop];
            return this._styleProps.get(String(prop)) ?? '';
          },
          set: (_target, prop, value) => {
            if (value === null || value === undefined || value === '') {
              this._styleProps.delete(String(prop));
            } else {
              this._styleProps.set(String(prop), String(value));
            }
            return true;
          },
        }
      );
      this._value = '';
      this._defaultValue = '';
      this._dirtyValue = false;
      this._checked = false;
      this.disabled = false;
      this.hidden = false;
      this.oninput = null;
      this.onchange = null;
    }
    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    }
    get className() {
      return this.attributes.get('class') ?? '';
    }
    set className(val) {
      this.attributes.set('class', String(val));
    }
    get id() {
      return this.attributes.get('id') ?? '';
    }
    set id(val) {
      this.attributes.set('id', String(val));
    }
    get type() {
      return this.attributes.get('type') ?? '';
    }
    set type(val) {
      this.attributes.set('type', String(val));
    }
    get value() {
      return this._value;
    }
    set value(val) {
      this._value = String(val);
      this._dirtyValue = true;
    }
    get defaultValue() {
      return this._defaultValue;
    }
    set defaultValue(val) {
      this._defaultValue = String(val);
      if (!this._dirtyValue) this._value = String(val);
    }
    get checked() {
      return this._checked;
    }
    set checked(val) {
      this._checked = Boolean(val);
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent ?? '').join('');
    }
    set textContent(val) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      const text = String(val ?? '');
      if (text.length > 0) {
        this.appendChild(new MiniText(text, this.ownerDocument));
      }
    }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'value') {
        this._defaultValue = str;
        if (!this._dirtyValue) this._value = str;
      } else if (name === 'disabled') {
        this.disabled = true;
      }
    }
    setAttributeNS(_ns, name, value) {
      this.setAttribute(name, value);
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'disabled') this.disabled = false;
    }
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    blur() {
      if (this.ownerDocument?.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
      }
    }
    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (matchesSimpleSelector(child, selector)) results.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return results;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  function matchesSimpleSelector(el, selector) {
    if (selector === 'input[type="range"]') {
      return el.tagName === 'INPUT' && el.getAttribute('type') === 'range';
    }
    if (selector.startsWith('[') && selector.endsWith(']')) {
      const inner = selector.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq < 0) return el.hasAttribute(inner);
      const key = inner.slice(0, eq);
      const val = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
      return el.getAttribute(key) === val;
    }
    if (selector.startsWith('.')) {
      return el.className.split(/\s+/).includes(selector.slice(1));
    }
    return el.tagName === selector.toUpperCase();
  }

  class MiniDocument extends MiniNode {
    constructor() {
      super(9, '#document', null);
      this.ownerDocument = this;
      this.nodeType = 9;
      this.documentElement = new MiniElement('html', this);
      this.head = new MiniElement('head', this);
      this.body = new MiniElement('body', this);
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
      this.activeElement = this.body;
      this.defaultView = null;
      this.oninput = null;
      this.onchange = null;
    }
    createElement(tag) {
      return new MiniElement(tag, this);
    }
    createElementNS(ns, tag) {
      return new MiniElement(tag, this, ns);
    }
    createTextNode(text) {
      return new MiniText(text, this);
    }
    createComment(text) {
      return new MiniComment(text, this);
    }
    createEvent() {
      return new MiniEvent('');
    }
  }

  class MiniIFrameElement extends MiniElement {}
  class MiniShadowRoot extends MiniNode {}

  const doc = new MiniDocument();
  const win = {
    document: doc,
    Event: MiniEvent,
    KeyboardEvent: MiniEvent,
    PointerEvent: MiniEvent,
    MouseEvent: MiniEvent,
    FocusEvent: MiniEvent,
    HTMLElement: MiniElement,
    HTMLInputElement: MiniElement,
    HTMLIFrameElement: MiniIFrameElement,
    SVGElement: MiniElement,
    ShadowRoot: MiniShadowRoot,
    Node: MiniNode,
    Element: MiniElement,
    navigator: { language: 'en-US', userAgent: 'node-test' },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    _listeners: new Map(),
    addEventListener(type, listener, options) {
      MiniNode.prototype.addEventListener.call(this, type, listener, options);
    },
    removeEventListener(type, listener, options) {
      MiniNode.prototype.removeEventListener.call(this, type, listener, options);
    },
    dispatchEvent(event) {
      return MiniNode.prototype.dispatchEvent.call(this, event);
    },
  };
  doc.defaultView = win;

  const prevGlobals = new Map();
  const installGlobal = (key, value) => {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  };

  installGlobal('window', win);
  installGlobal('document', doc);
  installGlobal('HTMLElement', MiniElement);
  installGlobal('HTMLInputElement', MiniElement);
  installGlobal('HTMLIFrameElement', MiniIFrameElement);
  installGlobal('SVGElement', MiniElement);
  installGlobal('ShadowRoot', MiniShadowRoot);
  installGlobal('Element', MiniElement);
  installGlobal('Node', MiniNode);
  installGlobal('Event', MiniEvent);
  installGlobal('KeyboardEvent', MiniEvent);
  installGlobal('PointerEvent', MiniEvent);
  installGlobal('MouseEvent', MiniEvent);
  installGlobal('FocusEvent', MiniEvent);
  installGlobal('IS_REACT_ACT_ENVIRONMENT', true);

  return {
    window: win,
    document: doc,
    MiniEvent,
    cleanup() {
      for (const [key, desc] of prevGlobals.entries()) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
    },
  };
}

function createManualRafHarness() {
  let nextId = 1;
  const pending = new Map();
  let canceledCount = 0;
  return {
    schedule(cb) {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancel(id) {
      if (pending.delete(id)) canceledCount++;
    },
    get queuedCount() {
      return pending.size;
    },
    get canceledCount() {
      return canceledCount;
    },
    stepFrame() {
      const entries = Array.from(pending.entries());
      pending.clear();
      for (const [, cb] of entries) {
        cb();
      }
    },
  };
}

test('createSliderRafCoalescer emits leading edge immediately and coalesces intra-frame drag bursts to one per rAF', () => {
  const raf = createManualRafHarness();
  const emitted = [];
  const coalescer = createSliderRafCoalescer(
    (v) => emitted.push(v),
    raf.schedule,
    raf.cancel
  );

  // Leading edge fires synchronously with 0ms latency
  coalescer.push(1);
  assert.deepEqual(emitted, [1]);
  assert.equal(raf.queuedCount, 1);

  // Burst of rapid pointer/touch move events within the same frame keeps only the latest value
  coalescer.push(2);
  coalescer.push(3);
  coalescer.push(4);
  assert.deepEqual(emitted, [1]);
  assert.equal(raf.queuedCount, 1);

  // Next display frame delivers only the latest coalesced value and arms the next cooldown frame
  raf.stepFrame();
  assert.deepEqual(emitted, [1, 4]);
  assert.equal(raf.queuedCount, 1);

  // Quiet frame with no new input returns to idle without re-emitting
  raf.stepFrame();
  assert.deepEqual(emitted, [1, 4]);
  assert.equal(raf.queuedCount, 0);

  // Next interaction after idle emits synchronously on leading edge again
  coalescer.push(10);
  assert.deepEqual(emitted, [1, 4, 10]);
  assert.equal(raf.queuedCount, 1);
});

test('drag, touch, and keyboard release flush delivers final value synchronously without double-emitting', () => {
  const raf = createManualRafHarness();
  const emitted = [];
  const coalescer = createSliderRafCoalescer(
    (v) => emitted.push(v),
    raf.schedule,
    raf.cancel
  );

  // Simulate pointer/touch drag ending mid-frame
  coalescer.push(0.2);
  coalescer.push(0.5);
  coalescer.push(0.85);
  assert.deepEqual(emitted, [0.2]);

  // pointerup / touchend / blur flush emits final value synchronously and cancels queued rAF
  coalescer.flush();
  assert.deepEqual(emitted, [0.2, 0.85]);
  assert.equal(raf.queuedCount, 0);
  assert.equal(raf.canceledCount, 1);

  // Duplicate release events (e.g. touchend followed by blur) and stale frame ticks are no-ops
  coalescer.flush();
  raf.stepFrame();
  assert.deepEqual(emitted, [0.2, 0.85]);

  // Simulate held keyboard arrow repeats followed by keyup flush
  coalescer.push(1.0);
  coalescer.push(1.5);
  coalescer.push(2.0);
  assert.deepEqual(emitted, [0.2, 0.85, 1.0]);
  coalescer.flush();
  assert.deepEqual(emitted, [0.2, 0.85, 1.0, 2.0]);
  assert.equal(raf.queuedCount, 0);
});

test('unmount cancel drops pending coalesced values and cancels scheduled rAF without emitting', () => {
  const raf = createManualRafHarness();
  const emitted = [];
  const coalescer = createSliderRafCoalescer(
    (v) => emitted.push(v),
    raf.schedule,
    raf.cancel
  );

  coalescer.push(5);
  coalescer.push(9);
  coalescer.push(12);
  assert.equal(raf.queuedCount, 1);

  // Unmount cancels queued rAF and clears pending state
  coalescer.cancel();
  assert.equal(raf.queuedCount, 0);
  assert.equal(raf.canceledCount, 1);

  // Neither a subsequent rAF tick nor a stray flush after unmount emits the dropped value
  raf.stepFrame();
  coalescer.flush();
  assert.deepEqual(emitted, [5]);

  // Calling cancel twice is safely idempotent
  coalescer.cancel();
  assert.equal(raf.canceledCount, 1);
});

test('computeSliderFillBounds maps monotonic and zero-centered ranges accurately', () => {
  assert.deepEqual(computeSliderFillBounds(40, false, 0), { leftPct: 0, widthPct: 40 });
  assert.deepEqual(computeSliderFillBounds(75, true, 50), { leftPct: 50, widthPct: 25 });
  assert.deepEqual(computeSliderFillBounds(20, true, 50), { leftPct: 20, widthPct: 30 });
  assert.deepEqual(computeSliderFillBounds(50, true, 50), { leftPct: 50, widthPct: 0 });
  assert.deepEqual(computeSliderFillBounds(140, false, 0), { leftPct: 0, widthPct: 100 });
  assert.deepEqual(computeSliderFillBounds(-10, false, 0), { leftPct: 0, widthPct: 0 });
});

test('formatSliderValue and computeSliderKeyboardStep preserve precision and discrete keyboard stepping', () => {
  assert.equal(formatSliderValue(12.34, 0.5, true, '°'), '+12.3°');
  assert.equal(formatSliderValue(-4.2, 0.5, true, '°'), '-4.2°');
  assert.equal(formatSliderValue(0.75, 0.01, false, ''), '0.75');

  assert.equal(computeSliderKeyboardStep('ArrowRight', 0, -30, 30, 0.5), 0.5);
  assert.equal(computeSliderKeyboardStep('ArrowUp', 0, -30, 30, 0.5), 0.5);
  assert.equal(computeSliderKeyboardStep('ArrowLeft', 0, -30, 30, 0.5), -0.5);
  assert.equal(computeSliderKeyboardStep('ArrowDown', 0, -30, 30, 0.5), -0.5);
  assert.equal(computeSliderKeyboardStep('PageUp', 28, -30, 30, 0.5), 30);
  assert.equal(computeSliderKeyboardStep('PageDown', -28, -30, 30, 0.5), -30);
  assert.equal(computeSliderKeyboardStep('Home', 12, -30, 30, 0.5), -30);
  assert.equal(computeSliderKeyboardStep('End', -12, -30, 30, 0.5), 30);
  assert.equal(computeSliderKeyboardStep('ArrowRight', 0.123, 0, 1, 0.01), 0.13);
  assert.equal(computeSliderKeyboardStep('ArrowRight', 0.5, 0, 1, 0.02), 0.52);
  assert.equal(computeSliderKeyboardStep('ArrowLeft', 0.5, 0, 1, 0.02), 0.48);
  assert.equal(computeSliderKeyboardStep('Tab', 0, -30, 30, 0.5), null);
  assert.equal(isSliderKeyboardKey('ArrowRight'), true);
  assert.equal(isSliderKeyboardKey('Home'), true);
  assert.equal(isSliderKeyboardKey('Shift'), false);
  assert.equal(isSliderKeyboardKey('Tab'), false);
});

test('createSliderRafCoalescer tracks hasPending accurately across push, frame tick, flush, and cancel', () => {
  const raf = createManualRafHarness();
  const emitted = [];
  const coalescer = createSliderRafCoalescer(
    (v) => emitted.push(v),
    raf.schedule,
    raf.cancel
  );

  assert.equal(coalescer.hasPending(), false);
  coalescer.push(1);
  assert.equal(coalescer.hasPending(), false);
  coalescer.push(2);
  assert.equal(coalescer.hasPending(), true);
  raf.stepFrame();
  assert.equal(coalescer.hasPending(), false);
  assert.deepEqual(emitted, [1, 2]);

  coalescer.push(3);
  assert.equal(coalescer.hasPending(), true);
  coalescer.flush();
  assert.equal(coalescer.hasPending(), false);
  assert.deepEqual(emitted, [1, 2, 3]);

  coalescer.push(4);
  coalescer.push(5);
  assert.equal(coalescer.hasPending(), true);
  coalescer.cancel();
  assert.equal(coalescer.hasPending(), false);
  raf.stepFrame();
  assert.deepEqual(emitted, [1, 2, 3, 4]);
});

test('LiveParamStore syncFrame delivers per-frame direct-DOM updates independently of 15Hz syncLive and cleans up on unsubscribe', () => {
  const initial = createDefaultParams();
  const store = createLiveParamStore(initial);
  const frameValues = [];
  let reactNotifies = 0;

  const unsubReact = store.subscribe('ParamAngleX', () => {
    reactNotifies++;
  });
  const unsubFrame = store.subscribeFrame('ParamAngleX', (val) => {
    frameValues.push(val);
  });

  assert.equal(store.hasFrameSubscribers(), true);

  const frame = { ...initial, ParamAngleX: 5.125 };
  store.syncFrame(frame);
  assert.deepEqual(frameValues, [5.125]);
  assert.equal(store.getFrame('ParamAngleX'), 5.125);
  // React 15Hz channel is unaffected by syncFrame and still notifies when syncLive runs.
  assert.equal(reactNotifies, 0);
  store.syncLive(frame);
  assert.equal(reactNotifies, 1);

  // patch and replace update both channels immediately
  store.patch({ ParamAngleX: -8.5 });
  assert.deepEqual(frameValues, [5.125, -8.5]);
  assert.equal(reactNotifies, 2);

  store.replace({ ...initial, ParamAngleX: 0 });
  assert.deepEqual(frameValues, [5.125, -8.5, 0]);
  assert.equal(reactNotifies, 3);

  // Unsubscribe stops future frame notifications
  unsubFrame();
  assert.equal(store.hasFrameSubscribers(), false);
  store.syncFrame({ ...initial, ParamAngleX: 15 });
  assert.deepEqual(frameValues, [5.125, -8.5, 0]);

  unsubReact();
});

test('StudioSlider, StudioEditors, and render loop wire touch/pointer/keyboard/unmount lifecycle and keep GPU track transforms out of scope', () => {
  const sliderSrc = readRepoFile('src/components/StudioSlider.tsx');
  const editorsSrc = readRepoFile('src/components/StudioEditors.tsx');
  const loopSrc = readRepoFile('src/hooks/useMainStageRenderLoop.ts');

  assert.match(sliderSrc, /createSliderRafCoalescer/);
  assert.match(sliderSrc, /subscribeFrame/);
  assert.match(sliderSrc, /step="any"/);
  assert.match(sliderSrc, /onTouchStart=\{handleDragStart\}/);
  assert.match(sliderSrc, /onTouchEnd=\{handleRelease\}/);
  assert.match(sliderSrc, /onTouchCancel=\{handleRelease\}/);
  assert.match(sliderSrc, /onPointerUp=\{handleRelease\}/);
  assert.match(sliderSrc, /onPointerCancel=\{handleRelease\}/);
  assert.match(sliderSrc, /onKeyDown=\{handleKeyDown\}/);
  assert.match(sliderSrc, /onKeyUp=\{handleKeyUp\}/);
  assert.match(sliderSrc, /onBlur=\{handleRelease\}/);
  assert.match(sliderSrc, /coalescer\?\.cancel\(\)/);
  assert.doesNotMatch(sliderSrc, /scaleX/);

  assert.match(editorsSrc, /createSliderRafCoalescer/);
  assert.match(editorsSrc, /onTouchStart=\{handleOpacityDragStart\}/);
  assert.match(editorsSrc, /onTouchEnd=\{handleOpacityRelease\}/);
  assert.match(editorsSrc, /onTouchCancel=\{handleOpacityRelease\}/);
  assert.match(editorsSrc, /onKeyDown=\{handleOpacityKeyDown\}/);
  assert.match(editorsSrc, /onKeyUp=\{handleOpacityKeyUp\}/);
  assert.match(editorsSrc, /computeSliderKeyboardStep\(e\.key,\s*cur,\s*0,\s*1,\s*0\.02\)/);
  assert.match(editorsSrc, /const PhysicsSliderRow:/);
  assert.match(editorsSrc, /liveSource=\{liveSource\}/);
  assert.doesNotMatch(editorsSrc, /onChange=\{\(v\) => onChangePhysics\(/);

  assert.match(loopSrc, /syncFrame\(/);
});

async function withSliderDomHarness(run) {
  const dom = createMinimalDomEnvironment();
  const raf = createManualRafHarness();
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = raf.schedule;
  globalThis.cancelAnimationFrame = raf.cancel;
  dom.window.requestAnimationFrame = raf.schedule;
  dom.window.cancelAnimationFrame = raf.cancel;

  const vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const [{ createRoot }, { I18nProvider }, { StudioSlider }, { LayerEditor }] = await Promise.all([
      import('react-dom/client'),
      vite.ssrLoadModule('/src/i18n/translations.tsx'),
      vite.ssrLoadModule('/src/components/StudioSlider.tsx'),
      vite.ssrLoadModule('/src/components/StudioEditors.tsx'),
    ]);

    const container = dom.document.createElement('div');
    dom.document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await run({
        dom,
        raf,
        container,
        root,
        I18nProvider,
        StudioSlider,
        LayerEditor,
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  } finally {
    await vite.close();
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
    dom.cleanup();
  }
}

test('DOM integration: StudioSlider preserves held Arrow repeats and queued coalescer values during per-frame live tracking', async () => {
  await withSliderDomHarness(async ({ dom, raf, container, root, I18nProvider, StudioSlider }) => {
    const initial = createDefaultParams();
    const store = createLiveParamStore(initial);
    const emitted = [];
    const liveSource = { store, id: 'ParamAngleX', active: true };

    await act(async () => {
      root.render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(StudioSlider, {
            label: 'Head X',
            parameterId: 'ParamAngleX',
            value: 0,
            min: -30,
            max: 30,
            step: 0.5,
            unit: '°',
            liveSource,
            onChange: (v) => emitted.push(v),
          })
        )
      );
    });

    const input = container.querySelector('input[type="range"]');
    const badge = container.querySelector('.font-mono-num');
    const fill = container.querySelector('.rounded-full.bottom-0') ??
      container.querySelectorAll('div').find((d) => d.style.width !== '');
    assert.ok(input, 'expected rendered range input');
    assert.ok(badge, 'expected rendered value badge');
    assert.ok(fill, 'expected rendered active fill bar');

    // 1. Live tracking drives DOM directly every frame when idle
    store.syncFrame({ ...initial, ParamAngleX: 4.2 });
    assert.equal(input.value, '4.2');
    assert.equal(badge.textContent, '+4.2°');
    assert.equal(input.getAttribute('aria-valuetext'), '+4.2°');
    assert.equal(fill.style.left, '50%');

    // 2. Held ArrowRight repeats while live tracking emits conflicting frames every tick
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    });
    assert.equal(input.value, '4.5');
    assert.deepEqual(emitted, [4.5]);

    // Conflicting live frame right after leading keydown must NOT overwrite held keyboard state
    store.syncFrame({ ...initial, ParamAngleX: -12.5 });
    assert.equal(input.value, '4.5');
    assert.equal(badge.textContent, '+4.5°');

    // Second ArrowRight repeat within the same rAF frame queues pending value (5.0)
    await act(async () => {
      input.dispatchEvent(
        new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight', repeat: true })
      );
    });
    assert.equal(input.value, '5');
    assert.deepEqual(emitted, [4.5]); // coalesced within frame

    // Conflicting live frame before queued coalescer emits must NOT overwrite range value
    store.syncFrame({ ...initial, ParamAngleX: -15.0 });
    assert.equal(input.value, '5');
    assert.equal(badge.textContent, '+5.0°');

    // Third ArrowRight repeat in the same frame advances cleanly from 5 -> 5.5
    await act(async () => {
      input.dispatchEvent(
        new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight', repeat: true })
      );
    });
    assert.equal(input.value, '5.5');
    assert.deepEqual(emitted, [4.5]);

    // Next rAF delivers coalesced 5.5; live tracking still cannot stomp while key stays held
    raf.stepFrame();
    assert.deepEqual(emitted, [4.5, 5.5]);
    store.syncFrame({ ...initial, ParamAngleX: -18.5 });
    assert.equal(input.value, '5.5');

    // Releasing an unrelated modifier key must NOT drop the ArrowRight hold guard
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keyup', { bubbles: true, cancelable: true, key: 'Shift' }));
    });
    store.syncFrame({ ...initial, ParamAngleX: -20.0 });
    assert.equal(input.value, '5.5');

    // Fourth repeat queues 6.0, then keyup synchronously flushes 6.0 and lifts the guard
    await act(async () => {
      input.dispatchEvent(
        new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight', repeat: true })
      );
    });
    assert.equal(input.value, '6');
    assert.deepEqual(emitted, [4.5, 5.5]);

    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keyup', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    });
    assert.deepEqual(emitted, [4.5, 5.5, 6]);

    // Once released, subsequent live tracking frames resume driving the DOM
    store.syncFrame({ ...initial, ParamAngleX: -3.5 });
    assert.equal(input.value, '-3.5');
    assert.equal(badge.textContent, '-3.5°');

    // 3. Standalone input coalescing (without pointerdown) also blocks syncFrame until emitted
    await act(async () => {
      input.value = '10';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
      input.value = '12.5';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
    });
    assert.deepEqual(emitted, [4.5, 5.5, 6, 10]);
    store.syncFrame({ ...initial, ParamAngleX: -25 });
    assert.equal(input.value, '12.5');
    raf.stepFrame();
    assert.deepEqual(emitted, [4.5, 5.5, 6, 10, 12.5]);

    // 4. Blur during a held key flushes pending value and releases the guard
    raf.stepFrame(); // settle cooldown from step 3 back to idle
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
      input.dispatchEvent(
        new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight', repeat: true })
      );
    });
    assert.deepEqual(emitted, [4.5, 5.5, 6, 10, 12.5, 13]);
    store.syncFrame({ ...initial, ParamAngleX: -22.0 });
    assert.equal(input.value, '13.5');
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('focusout', { bubbles: true }));
    });
    assert.deepEqual(emitted, [4.5, 5.5, 6, 10, 12.5, 13, 13.5]);
    store.syncFrame({ ...initial, ParamAngleX: 2.0 });
    assert.equal(input.value, '2');

    // 5. Pointer drag coalesces intra-frame burst, resists syncFrame, flushes on pointerup, and cancels on unmount
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('pointerdown', { bubbles: true }));
      input.value = '14';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
      input.value = '16.5';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
      input.value = '19';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
    });
    assert.deepEqual(emitted, [4.5, 5.5, 6, 10, 12.5, 13, 13.5, 14]);
    store.syncFrame({ ...initial, ParamAngleX: -10 });
    assert.equal(input.value, '19');

    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('pointerup', { bubbles: true }));
    });
    assert.deepEqual(emitted, [4.5, 5.5, 6, 10, 12.5, 13, 13.5, 14, 19]);

    // Queue a pending drag value and unmount before next rAF — must not emit post-unmount
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('pointerdown', { bubbles: true }));
      input.value = '20';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
      input.value = '24';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
    });
    assert.deepEqual(emitted, [4.5, 5.5, 6, 10, 12.5, 13, 13.5, 14, 19, 20]);

    await act(async () => {
      root.unmount();
    });
    raf.stepFrame();
    assert.deepEqual(emitted, [4.5, 5.5, 6, 10, 12.5, 13, 13.5, 14, 19, 20]);
  });
});

test('DOM integration: LayerEditor opacity range keeps 0.02 keyboard step parity and resists stale prop overwrite while held', async () => {
  await withSliderDomHarness(async ({ dom, raf, container, root, I18nProvider, LayerEditor }) => {
    const manifest = {
      id: 'test-rig',
      name: 'Test Rig',
      canvasWidth: 512,
      canvasHeight: 512,
      parts: [
        {
          id: 'hair_front',
          name: 'Front Hair',
          nameZh: '前发',
          src: 'parts/hair_front.png',
          zIndex: 10,
          group: 'hair',
          meshCols: 8,
          meshRows: 8,
        },
      ],
    };
    const patches = [];
    const renderEditor = (opacity) =>
      React.createElement(
        I18nProvider,
        null,
        React.createElement(LayerEditor, {
          manifest,
          partStates: { hair_front: { visible: true, opacity } },
          onChangePartState: (id, patch) => patches.push({ id, ...patch }),
          onTogglePartGroup: () => {},
          onPreviewPart: () => {},
        })
      );

    await act(async () => {
      root.render(renderEditor(0.5));
    });

    const expandButton = container.querySelector('[aria-expanded="false"]');
    assert.ok(expandButton, 'expected collapsed layer group toggle button');
    await act(async () => {
      expandButton.dispatchEvent(new dom.MiniEvent('click', { bubbles: true, cancelable: true }));
    });

    const input = container.querySelector('input[type="range"]');
    assert.ok(input, 'expected layer opacity range input');
    assert.equal(input.value, '0.5');
    assert.equal(input.getAttribute('aria-valuetext'), '50%');

    // First ArrowRight steps by exact 0.02 parity (0.5 -> 0.52)
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    });
    assert.equal(input.value, '0.52');
    assert.equal(input.getAttribute('aria-valuetext'), '52%');
    assert.deepEqual(patches, [{ id: 'hair_front', opacity: 0.52 }]);

    // Held repeat within the same frame queues 0.54; stale parent prop re-render must NOT overwrite it
    await act(async () => {
      input.dispatchEvent(
        new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight', repeat: true })
      );
    });
    assert.equal(input.value, '0.54');
    assert.equal(input.getAttribute('aria-valuetext'), '54%');
    assert.deepEqual(patches, [{ id: 'hair_front', opacity: 0.52 }]);

    await act(async () => {
      root.render(renderEditor(0.5));
    });
    assert.equal(input.value, '0.54');

    // keyup flushes 0.54 synchronously
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keyup', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    });
    assert.deepEqual(patches, [
      { id: 'hair_front', opacity: 0.52 },
      { id: 'hair_front', opacity: 0.54 },
    ]);

    // ArrowLeft steps back down by 0.02 (0.54 -> 0.52)
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
      input.dispatchEvent(new dom.MiniEvent('keyup', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
    });
    assert.equal(input.value, '0.52');
    assert.equal(input.getAttribute('aria-valuetext'), '52%');
    assert.deepEqual(patches, [
      { id: 'hair_front', opacity: 0.52 },
      { id: 'hair_front', opacity: 0.54 },
      { id: 'hair_front', opacity: 0.52 },
    ]);
    assert.equal(raf.queuedCount, 0);
  });
});

test('DOM integration: Undo/Redo/Reset (replace & external patch) during active touch/pointer/keyboard drag cancels queued value and snaps DOM', async () => {
  await withSliderDomHarness(async ({ dom, raf, container, root, I18nProvider, StudioSlider, LayerEditor }) => {
    const initial = createDefaultParams();
    const store = createLiveParamStore(initial);
    const emitted = [];
    const liveSource = { store, id: 'ParamAngleX', active: true };

    // Wire onChange to store.patch just like App.tsx does
    await act(async () => {
      root.render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(StudioSlider, {
            label: 'Head X',
            parameterId: 'ParamAngleX',
            value: 0,
            min: -30,
            max: 30,
            step: 0.5,
            unit: '°',
            liveSource,
            onChange: (v) => {
              emitted.push(v);
              store.patch({ ParamAngleX: v });
            },
          })
        )
      );
    });

    const input = container.querySelector('input[type="range"]');
    const badge = container.querySelector('.font-mono-num');
    assert.ok(input && badge);

    // 1. Active touch drag with queued coalesced value interrupted by Undo/Reset (store.replace)
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('touchstart', { bubbles: true }));
      input.value = '12';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
      input.value = '18.5'; // queued in coalescer, NOT emitted yet
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
    });
    assert.deepEqual(emitted, [12]);
    assert.equal(input.value, '18.5');
    assert.equal(badge.textContent, '+18.5°');

    // Undo / Reset All arrives while touch finger is still down and 18.5 is queued
    store.replace({ ...initial, ParamAngleX: -5 });
    assert.equal(input.value, '-5');
    assert.equal(badge.textContent, '-5.0°');
    assert.equal(input.getAttribute('aria-valuetext'), '-5.0°');

    // Releasing touch & ticking rAF must NOT emit the stale pre-undo 18.5
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('touchend', { bubbles: true }));
    });
    raf.stepFrame();
    assert.deepEqual(emitted, [12]);
    assert.equal(store.getFrame('ParamAngleX'), -5);
    assert.equal(input.value, '-5');

    // 2. Redo arrives during an active held ArrowRight repeat (external store.replace)
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
      input.dispatchEvent(
        new dom.MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight', repeat: true })
      );
    });
    assert.deepEqual(emitted, [12, -4.5]);
    assert.equal(input.value, '-4');

    store.replace({ ...initial, ParamAngleX: 12 });
    assert.equal(input.value, '12');
    assert.equal(badge.textContent, '+12.0°');

    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('keyup', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    });
    raf.stepFrame();
    assert.deepEqual(emitted, [12, -4.5]);
    assert.equal(input.value, '12');

    // 3. External Group Reset (store.patch while emittingSelfRef is false) during active pointer drag
    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('pointerdown', { bubbles: true }));
      input.value = '15';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
      input.value = '22';
      input.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
    });
    assert.deepEqual(emitted, [12, -4.5, 15]);
    assert.equal(input.value, '22');

    store.patch({ ParamAngleX: 0 });
    assert.equal(input.value, '0');
    assert.equal(badge.textContent, '+0.0°');

    await act(async () => {
      input.dispatchEvent(new dom.MiniEvent('pointerup', { bubbles: true }));
    });
    raf.stepFrame();
    assert.deepEqual(emitted, [12, -4.5, 15]);
    assert.equal(store.getFrame('ParamAngleX'), 0);

    // 4. Controlled StudioSlider (PhysicsSliderRow) & LayerEditor opacity Undo/Reset during active drag
    const ctrlEmitted = [];
    const renderControlled = (val) =>
      React.createElement(
        I18nProvider,
        null,
        React.createElement(StudioSlider, {
          key: 'controlled-physics',
          label: 'Eye Jelly',
          value: val,
          min: 0,
          max: 2,
          step: 0.05,
          onChange: (v) => ctrlEmitted.push(v),
        })
      );

    await act(async () => {
      root.render(renderControlled(1.15));
    });
    const ctrlInput = container.querySelector('input[type="range"]');
    await act(async () => {
      ctrlInput.dispatchEvent(new dom.MiniEvent('pointerdown', { bubbles: true }));
      ctrlInput.value = '1.4';
      ctrlInput.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
      ctrlInput.value = '1.75'; // queued
      ctrlInput.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
    });
    assert.deepEqual(ctrlEmitted, [1.4]);
    assert.equal(ctrlInput.value, '1.75');

    // Echoing our own emitted 1.4 must NOT snap back in-flight 1.75
    await act(async () => {
      root.render(renderControlled(1.4));
    });
    assert.equal(ctrlInput.value, '1.75');

    // Authoritative external Undo/Reset back to 1.15 MUST cancel queued 1.75 and snap DOM
    await act(async () => {
      root.render(renderControlled(1.15));
    });
    assert.equal(ctrlInput.value, '1.15');
    await act(async () => {
      ctrlInput.dispatchEvent(new dom.MiniEvent('pointerup', { bubbles: true }));
    });
    raf.stepFrame();
    assert.deepEqual(ctrlEmitted, [1.4]);

    // LayerEditor opacity: Undo/Reset during active drag cancels queued opacity and snaps DOM
    const layerPatches = [];
    const manifest = {
      id: 'test-rig',
      name: 'Test Rig',
      canvasWidth: 512,
      canvasHeight: 512,
      parts: [
        {
          id: 'hair_front',
          name: 'Front Hair',
          nameZh: '前发',
          src: 'parts/hair_front.png',
          zIndex: 10,
          group: 'hair',
          meshCols: 8,
          meshRows: 8,
        },
      ],
    };
    const renderLayer = (opacity) =>
      React.createElement(
        I18nProvider,
        null,
        React.createElement(LayerEditor, {
          manifest,
          partStates: { hair_front: { visible: true, opacity } },
          onChangePartState: (id, patch) => layerPatches.push({ id, ...patch }),
          onTogglePartGroup: () => {},
          onPreviewPart: () => {},
        })
      );

    await act(async () => {
      root.render(renderLayer(0.8));
    });
    const expandBtn = container.querySelector('[aria-expanded="false"]');
    await act(async () => {
      expandBtn.dispatchEvent(new dom.MiniEvent('click', { bubbles: true, cancelable: true }));
    });
    const opInput = container.querySelector('input[type="range"]');
    await act(async () => {
      opInput.dispatchEvent(new dom.MiniEvent('touchstart', { bubbles: true }));
      opInput.value = '0.6';
      opInput.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
      opInput.value = '0.3'; // queued
      opInput.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
    });
    assert.deepEqual(layerPatches, [{ id: 'hair_front', opacity: 0.6 }]);
    assert.equal(opInput.value, '0.3');

    // Echoing our emitted 0.6 keeps in-flight 0.3
    await act(async () => {
      root.render(renderLayer(0.6));
    });
    assert.equal(opInput.value, '0.3');

    // External Reset Layers back to 1.0 cancels queued 0.3 and snaps DOM
    await act(async () => {
      root.render(renderLayer(1));
    });
    assert.equal(opInput.value, '1');
    assert.equal(opInput.getAttribute('aria-valuetext'), '100%');
    await act(async () => {
      opInput.dispatchEvent(new dom.MiniEvent('touchend', { bubbles: true }));
    });
    raf.stepFrame();
    assert.deepEqual(layerPatches, [{ id: 'hair_front', opacity: 0.6 }]);
  });
});
