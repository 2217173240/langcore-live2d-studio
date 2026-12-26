import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isAllowedLocalOrigin } = require('../electron/petOrigin.cjs');

const DEFAULT_ORIGIN = 'http://127.0.0.1:5179';

test('isAllowedLocalOrigin allows http/https loopback hosts including IPv6 [::1]', () => {
  assert.equal(isAllowedLocalOrigin('http://127.0.0.1:5179/?mode=pet', DEFAULT_ORIGIN), true);
  assert.equal(isAllowedLocalOrigin('http://localhost:5179/?mode=pet', DEFAULT_ORIGIN), true);
  assert.equal(isAllowedLocalOrigin('https://localhost:8443/', DEFAULT_ORIGIN), true);
  assert.equal(isAllowedLocalOrigin('http://[::1]:5179/?mode=pet', DEFAULT_ORIGIN), true);
  assert.equal(isAllowedLocalOrigin('https://[::1]:5179/', DEFAULT_ORIGIN), true);
  assert.equal(isAllowedLocalOrigin('http://[0:0:0:0:0:0:0:1]:5179/', DEFAULT_ORIGIN), true);
});

test('isAllowedLocalOrigin honors matching http/https allowedOrigin and rejects other remote hosts', () => {
  assert.equal(
    isAllowedLocalOrigin('http://192.168.1.42:5179/?mode=pet', 'http://192.168.1.42:5179'),
    true
  );
  assert.equal(isAllowedLocalOrigin('http://192.168.1.42:5179/?mode=pet', DEFAULT_ORIGIN), false);
  assert.equal(isAllowedLocalOrigin('https://example.com/', DEFAULT_ORIGIN), false);
  assert.equal(isAllowedLocalOrigin('http://localhost.evil.com/', DEFAULT_ORIGIN), false);
});

test('isAllowedLocalOrigin rejects non-HTTP(S) schemes even on loopback hostnames', () => {
  assert.equal(isAllowedLocalOrigin('file://localhost/etc/passwd', DEFAULT_ORIGIN), false);
  assert.equal(isAllowedLocalOrigin('file://127.0.0.1/share/a.html', DEFAULT_ORIGIN), false);
  assert.equal(isAllowedLocalOrigin('ftp://localhost:21/file', DEFAULT_ORIGIN), false);
  assert.equal(isAllowedLocalOrigin('ws://127.0.0.1:5179/', DEFAULT_ORIGIN), false);
  assert.equal(isAllowedLocalOrigin('javascript://localhost/%0aalert(1)', DEFAULT_ORIGIN), false);
  assert.equal(isAllowedLocalOrigin('data:text/html,<p>x</p>', 'data:text/html,<p>y</p>'), false);
  assert.equal(isAllowedLocalOrigin('', DEFAULT_ORIGIN), false);
  assert.equal(isAllowedLocalOrigin('not a url', DEFAULT_ORIGIN), false);
});
