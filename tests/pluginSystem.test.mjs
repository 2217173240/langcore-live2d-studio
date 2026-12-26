import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeclarativePluginManifest } from '../src/plugins/declarativePlugins.ts';
import {
  PLUGIN_RPC_PROTOCOL,
  SANDBOX_NAVIGATED_EVENT,
  SANDBOX_PLUGIN_CSP,
  buildSandboxedPluginSrcdoc,
  clearRepoPluginStorage,
  createPluginRpcDispatcher,
  createSandboxNavigationGuard,
  resolveEffectivePluginUiMode,
} from '../src/plugins/pluginSandboxBridge.ts';
import { parseGitHubRepoSpec } from '../src/accessories/githubAccessoryRepo.ts';

test('parseDeclarativePluginManifest clamps params, filters unsafe themes, and parses motions', () => {
  const repo = parseGitHubRepoSpec('Misakago/pkg-demo');
  assert.ok(repo);

  const loaded = parseDeclarativePluginManifest(
    {
      schema: 1,
      name: { en: 'Cyber Vibes', 'zh-CN': '赛博氛围' },
      expressions: [
        {
          id: 'super-smile',
          label: { en: 'Super Smile' },
          params: {
            ParamAngleX: 999, // clamped to 30
            ParamMouthForm: 1,
            ParamHairFront: 1, // read-only physics -> stripped
            UnknownParam: 5, // unknown -> stripped
          },
        },
      ],
      motions: [
        {
          id: 'sway',
          label: 'Sway',
          loop: true,
          keyframes: [
            { t: 0, params: { ParamAngleZ: -10 } },
            { t: 1.5, params: { ParamAngleZ: 10 } },
          ],
        },
      ],
      themes: [
        {
          id: 'safe-night',
          label: 'Night',
          backgroundCss: 'radial-gradient(circle at 50% 40%, #1e3a8a 0%, #020617 100%)',
        },
        {
          id: 'evil-css',
          label: 'Evil',
          backgroundCss: 'url(https://evil.com/tracker.png)',
        },
      ],
    },
    {
      repo,
      pluginId: 'cyber-vibes',
      pluginDir: 'plugins/cyber-vibes',
      entryPath: 'plugins/cyber-vibes/plugin.json',
      assetBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/pkg-demo@main',
    }
  );

  assert.equal(loaded.expressions.length, 1);
  assert.deepEqual(loaded.expressions[0].params, { ParamAngleX: 30, ParamMouthForm: 1 });
  assert.equal(loaded.motions.length, 1);
  assert.equal(loaded.motions[0].loop, true);
  assert.equal(loaded.motions[0].durationSec, 1.5);
  assert.deepEqual(loaded.motions[0].keyframes.map(({ t, params }) => [t, params]), [
    [0, { ParamAngleZ: -10 }], [1.5, { ParamAngleZ: 10 }],
  ]);
  assert.equal(loaded.themes.length, 1);
  assert.equal(loaded.themes[0].id, 'safe-night');
});

test('parseDeclarativePluginManifest keeps emoji intact in icons, labels, and names at the length limit', () => {
  const repo = parseGitHubRepoSpec('Misakago/pkg-demo');
  assert.ok(repo);
  const label = `${'a'.repeat(23)}😀`;
  const name = `${'n'.repeat(39)}😀`;

  for (const icon of ['👩‍💻', '❤️‍🔥', '🤷‍♀️']) {
    const loaded = parseDeclarativePluginManifest(
      {
        schema: 1,
        name: `${name}overflow`,
        expressions: [{ id: 'a', label: `${label}overflow`, icon, params: { ParamAngleX: 10 } }],
        motions: [
          {
            id: 'm',
            label: `${label}overflow`,
            icon,
            keyframes: [
              { t: 0, params: { ParamAngleX: 0 } },
              { t: 1, params: { ParamAngleX: 10 } },
            ],
          },
        ],
      },
      {
        repo,
        pluginId: 'emoji',
        pluginDir: '',
        entryPath: 'emoji.json',
        assetBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/pkg-demo@main',
      }
    );
    assert.equal(loaded.expressions[0].icon, icon);
    assert.equal(loaded.motions[0].icon, icon);
    assert.equal(loaded.expressions[0].label, label);
    assert.equal(loaded.motions[0].label, label);
    assert.equal(loaded.name, name);
  }
});

test('buildSandboxedPluginSrcdoc injects strict CSP and strips competing CSP/base/refresh tags', () => {
  const html = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><meta http-equiv="refresh" content="0;url=https://evil.com"><base href="https://evil.com/"><meta name="viewport" content="width=device-width"><title>P</title></head><body>Hi</body></html>`;
  const srcdoc = buildSandboxedPluginSrcdoc(html, 'plugins/pomo/index.html', 'dark');

  assert.ok(
    srcdoc.startsWith(
      `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_PLUGIN_CSP}">`
    )
  );
  assert.ok(!srcdoc.includes('default-src *'));
  assert.ok(!srcdoc.includes('https://evil.com'));
  assert.ok(!/http-equiv\s*=\s*["']?refresh/i.test(srcdoc));
  assert.ok(srcdoc.includes('<meta name="viewport" content="width=device-width">'));
});

test('buildSandboxedPluginSrcdoc blocks HTML <head> regex bypasses and nested tag mutations', () => {
  const expectedPrefix = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_PLUGIN_CSP}">`;
  const payloads = [
    '<!-- <head> --><script>fetch("https://evil.example")</script>',
    '<!doctype html><script>fetch("https://evil.example")</script><head></head>',
    '<title><head></title><script>fetch("https://evil.example")</script>',
    '<body><script>fetch("https://evil.example")</script></body><head></head>',
    '<div title="<head>"></div><script>fetch("https://evil.example")</script>',
    '\uFEFF<!-- <head> --><script>1</script>',
  ];

  for (const payload of payloads) {
    const srcdoc = buildSandboxedPluginSrcdoc(payload, 'plugins/evil/index.html', 'light');
    assert.ok(
      srcdoc.startsWith(expectedPrefix),
      `CSP preamble must always be prepended before untrusted HTML for: ${payload}`
    );
    const cspIdx = srcdoc.indexOf(SANDBOX_PLUGIN_CSP);
    const payloadScriptIdx = srcdoc.indexOf('evil.example');
    if (payloadScriptIdx !== -1) {
      assert.ok(cspIdx > 0 && cspIdx < payloadScriptIdx);
    }
  }

  // Nested/mutated <base>, unbalanced unquoted quotes, leading '=' attr names (HTML5 §13.2.5.32),
  // and quoted '>' in <meta http-equiv=refresh>
  const mutated =
    '<bas<base>e href="https://evil.example/">' +
    '<meta data-x=">" http-equiv="&#x72;efresh" content="0;url=https://evil.example/">' +
    '<meta a=b" http-equiv=refresh content=0;url=https://evil.example/>' +
    '<meta a=b" data-x=">" http-equiv=refresh content=0;url=https://evil.example/>' +
    '<meta =" http-equiv=refresh content="0;url=https://evil.example/" a="">' +
    '<meta ==">" http-equiv=refresh content="0;url=https://evil.example/">' +
    '<me<meta http-equiv=refresh>ta http-equiv="refresh" content="0;url=https://evil.example/">';
  const cleaned = buildSandboxedPluginSrcdoc(mutated, 'plugins/mut/index.html', 'light');
  assert.ok(!/<base\b/i.test(cleaned));
  assert.ok(!cleaned.includes('https://evil.example/'));

  // Deep nesting (40 layers) is stripped to fixpoint while keeping benign surrounding HTML
  const deep40 =
    '<div id="ok">hi</div>' +
    '<me'.repeat(40) +
    '<meta http-equiv=refresh>' +
    'ta http-equiv=refresh content="0;url=https://evil.example/">'.repeat(40);
  const cleaned40 = buildSandboxedPluginSrcdoc(deep40, 'plugins/deep40/index.html', 'light');
  assert.ok(cleaned40.includes('<div id="ok">hi</div>'));
  assert.ok(!cleaned40.includes('https://evil.example/'));

  // Extreme nesting (>64 layers) fails closed in O(N) without allowing any <meta>/<base> through
  const deep80 =
    '<ba'.repeat(80) + '<base>' + 'se href="https://evil.example/">'.repeat(80);
  const cleaned80 = buildSandboxedPluginSrcdoc(deep80, 'plugins/deep80/index.html', 'light');
  const untrustedPart80 = cleaned80.slice(cleaned80.indexOf('</script>') + '</script>'.length);
  assert.ok(!/<base\b/i.test(untrustedPart80));
  assert.ok(!untrustedPart80.includes('<'));
});

test('createSandboxNavigationGuard and dispatcher.revoke block both parse-time and post-load navigation escape', () => {
  const guard = createSandboxNavigationGuard('doc-light', 'sb_1');
  assert.equal(guard.recordLoad(), 'initial');
  assert.equal(guard.isRevoked(), false);

  // Legitimate theme switch changes srcdoc + sessionId; pagehide from superseded sb_1 is ignored
  guard.resetForSrcdoc('doc-dark', 'sb_2');
  assert.equal(
    guard.handleLifecycleMessage({
      protocol: PLUGIN_RPC_PROTOCOL,
      event: SANDBOX_NAVIGATED_EVENT,
      sessionId: 'sb_1',
    }),
    'ignored'
  );
  assert.equal(guard.isRevoked(), false);
  assert.equal(guard.recordLoad(), 'initial');
  assert.equal(guard.isRevoked(), false);

  // Second load for the same srcdoc means post-load navigation -> permanently revoked
  assert.equal(guard.recordLoad(), 'navigated');
  assert.equal(guard.isRevoked(), true);

  // Subsequent srcdoc reset cannot un-revoke a compromised session
  guard.resetForSrcdoc('doc-light-2', 'sb_3');
  assert.equal(guard.isRevoked(), true);
  assert.equal(guard.recordLoad(), 'navigated');

  // Synchronous parse-time navigation fires pagehide for active session BEFORE any load completes
  const earlyNavGuard = createSandboxNavigationGuard('doc-early', 'sb_early');
  assert.equal(
    earlyNavGuard.handleLifecycleMessage({
      protocol: PLUGIN_RPC_PROTOCOL,
      event: SANDBOX_NAVIGATED_EVENT,
      sessionId: 'sb_early',
    }),
    'navigated'
  );
  assert.equal(earlyNavGuard.isRevoked(), true);
  // First load (now belonging to the navigated external page) is rejected too
  assert.equal(earlyNavGuard.recordLoad(), 'navigated');

  // Session IDs remain data inside the generated script.
  const srcdocWithSession = buildSandboxedPluginSrcdoc(
    '<div>hi</div>',
    'p.html',
    'light',
    'sb_</script><script>alert(1)</script>'
  );
  assert.ok(srcdocWithSession.includes('\\u003c/script\\u003e'));
  assert.equal(srcdocWithSession.split('</script>').length, 2);

  // Revoking the dispatcher rejects all further RPC calls without invoking handlers
  let invoked = false;
  const dispatcher = createPluginRpcDispatcher(
    {
      key: 'Misakago/demo:plugin:nav',
      repoSpec: 'Misakago/demo',
      id: 'nav',
      permissions: ['params:read'],
    },
    {
      getParams: () => {
        invoked = true;
        return { ParamAngleX: 10 };
      },
      setParams: () => {},
      clearParams: () => {},
      triggerExpression: () => true,
      playTimeline: () => {},
    }
  );
  // Lifecycle event messages (e.g. superseded pagehide on theme switch) are ignored by RPC dispatcher
  assert.equal(
    dispatcher.handleMessage(
      { protocol: PLUGIN_RPC_PROTOCOL, event: SANDBOX_NAVIGATED_EVENT, sessionId: 'sb_old' },
      1000
    ),
    null
  );
  dispatcher.revoke('Plugin navigated outside sandbox');
  assert.equal(dispatcher.isRevoked(), true);
  assert.equal(
    dispatcher.handleMessage(
      { protocol: PLUGIN_RPC_PROTOCOL, event: SANDBOX_NAVIGATED_EVENT, sessionId: 'sb_old' },
      1000
    ),
    null
  );
  const res = dispatcher.handleMessage(
    { protocol: PLUGIN_RPC_PROTOCOL, id: 'after-nav', method: 'params.get' },
    1000
  );
  assert.equal(res?.ok, false);
  assert.match(res?.error ?? '', /navigated outside sandbox/i);
  assert.equal(invoked, false);
});

test('resolveEffectivePluginUiMode enforces ui:widget permission', () => {
  assert.equal(
    resolveEffectivePluginUiMode({ uiMode: 'widget', permissions: [] }),
    'headless'
  );
  assert.equal(
    resolveEffectivePluginUiMode({ uiMode: 'widget', permissions: ['params:read'] }),
    'headless'
  );
  assert.equal(
    resolveEffectivePluginUiMode({ uiMode: 'widget', permissions: ['ui:widget'] }),
    'widget'
  );
  assert.equal(
    resolveEffectivePluginUiMode({ uiMode: 'headless', permissions: ['ui:widget'] }),
    'headless'
  );
});

test('scoped writes report missing storage and do not pretend to persist settings', () => {
  const dispatcher = createPluginRpcDispatcher(
    { key: 'owner/demo:plugin:clock', repoSpec: 'owner/demo', id: 'clock', permissions: ['storage:scoped'] },
    { storage: null }
  );
  const write = dispatcher.handleMessage({
    protocol: PLUGIN_RPC_PROTOCOL, id: 'write', method: 'storage.set', payload: { key: 'theme', value: 'light' },
  });
  assert.equal(write.ok, false);
  assert.match(write.error, /unavailable/i);
  assert.equal(clearRepoPluginStorage(null, 'owner/demo'), 0);
});

test('createPluginRpcDispatcher enforces permissions, clamps params, and rate limits calls', () => {
  let lastPatch = null;
  let triggered = null;

  const dispatcher = createPluginRpcDispatcher(
    {
      key: 'Misakago/demo:plugin:pomo',
      repoSpec: 'Misakago/demo',
      id: 'pomo',
      permissions: ['params:write', 'expressions:trigger'],
    },
    {
      getParams: () => ({ ParamAngleX: 5 }),
      setParams: (_k, patch) => {
        lastPatch = patch;
      },
      clearParams: () => {
        lastPatch = null;
      },
      triggerExpression: (id) => {
        triggered = id;
        return true;
      },
      playTimeline: () => {},
    }
  );

  // Denied because params:read was not granted
  const denied = dispatcher.handleMessage(
    { protocol: PLUGIN_RPC_PROTOCOL, id: '1', method: 'params.get' },
    1000
  );
  assert.equal(denied?.ok, false);
  assert.match(denied?.error ?? '', /Permission denied/);

  // Allowed params.set clamps out-of-range values
  const setRes = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: '2',
      method: 'params.set',
      payload: { patch: { ParamAngleX: 999, ParamMouthForm: -5, ParamEyeLOpen: 5, ParamEyeROpen: -2 } },
    },
    1000
  );
  assert.equal(setRes?.ok, true);
  assert.deepEqual(lastPatch, { ParamAngleX: 30, ParamMouthForm: -1, ParamEyeLOpen: 1.25, ParamEyeROpen: 0 });

  // Allowed expression.trigger
  const exprRes = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: '3',
      method: 'expression.trigger',
      payload: { expressionId: 'focused' },
    },
    1000
  );
  assert.equal(exprRes?.ok, true);
  assert.equal(triggered, 'focused');

  const trigger = (time, id) => dispatcher.handleMessage(
    { protocol: PLUGIN_RPC_PROTOCOL, id, method: 'expression.trigger', payload: { expressionId: id } },
    time
  );
  for (let i = 0; i < 60; i++) assert.equal(trigger(2000, 'happy').ok, true);
  const blocked = trigger(2999, 'too-soon');
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Rate limit/i);
  assert.equal(triggered, 'happy');
  assert.equal(trigger(3000, 'focused').ok, true);
  assert.equal(triggered, 'focused');
});

test('createPluginRpcDispatcher rejects Object.prototype property names and non-string array-coerced methods', () => {
  let getParamsCalls = 0;
  const dispatcher = createPluginRpcDispatcher(
    {
      key: 'Misakago/demo:plugin:proto-check',
      repoSpec: 'Misakago/demo',
      id: 'proto-check',
      permissions: ['params:read'],
    },
    {
      getParams: () => {
        getParamsCalls += 1;
        return { ParamAngleX: 5 };
      },
      setParams: () => {},
      clearParams: () => {},
      triggerExpression: () => true,
      playTimeline: () => {},
    }
  );

  for (const protoMethod of ['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty']) {
    const res = dispatcher.handleMessage(
      { protocol: PLUGIN_RPC_PROTOCOL, id: `proto-${protoMethod}`, method: protoMethod },
      1000
    );
    assert.deepEqual(res, {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: `proto-${protoMethod}`,
      ok: false,
      error: 'Unknown RPC method',
    });
  }

  // Non-string array-coerced method must be rejected synchronously instead of returning undefined
  const arrayRes = dispatcher.handleMessage(
    { protocol: PLUGIN_RPC_PROTOCOL, id: 'arr-1', method: ['params.get'] },
    1000
  );
  assert.deepEqual(arrayRes, {
    protocol: PLUGIN_RPC_PROTOCOL,
    id: 'arr-1',
    ok: false,
    error: 'Unknown RPC method',
  });
  assert.equal(getParamsCalls, 0);

  // Valid own RPC method still works normally and rate-limit quota was not consumed by invalid names
  const validRes = dispatcher.handleMessage(
    { protocol: PLUGIN_RPC_PROTOCOL, id: 'ok-1', method: 'params.get' },
    1000
  );
  assert.equal(validRes?.ok, true);
  assert.deepEqual(validRes?.result, { ParamAngleX: 5 });
  assert.equal(getParamsCalls, 1);
});
