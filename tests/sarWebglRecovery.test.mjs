import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

test('SAR reloads honor cancellation, surface active failures and defer uploads during export', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { createSarContextRecovery } = await vite.ssrLoadModule('/src/sarCard/sarRenderer.ts');
  const errors = [];
  let busy = true;
  let redraws = 0;
  const recovery = createSarContextRecovery({
    isBusy: () => busy,
    redraw: () => redraws++,
    onError: error => errors.push(error),
  });
  const reload = () => {
    const task = Promise.withResolvers();
    recovery.handleActorRestored(signal => {
      task.signal = signal;
      return task.promise;
    });
    return task;
  };

  const older = reload();
  const current = reload();
  assert.ok(older.signal.aborted && !current.signal.aborted);
  older.resolve();
  await older.promise;
  assert.equal(recovery.shouldUploadChar(false), false);

  current.resolve();
  await current.promise;
  assert.equal(redraws, 0);
  assert.equal(recovery.shouldUploadChar(false), true);
  recovery.markCharUploaded();
  assert.equal(recovery.shouldUploadChar(false), false);
  assert.equal(recovery.shouldUploadChar(true), true);

  busy = false;
  const ready = reload();
  ready.resolve();
  await ready.promise;
  assert.equal(redraws, 1);

  const failed = reload();
  const cause = new Error('Unavailable rig');
  failed.reject(cause);
  await assert.rejects(failed.promise);
  assert.deepEqual(errors, [cause]);
  const pending = reload();
  recovery.dispose();
  assert.equal(pending.signal.aborted, true);
  pending.reject(new Error('Late failure'));
  await assert.rejects(pending.promise);
  assert.deepEqual(errors, [cause]);
  assert.equal(redraws, 1);
  assert.equal(recovery.shouldUploadChar(false), false);
});
