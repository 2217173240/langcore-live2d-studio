import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import { browserTest } from '../helpers/browser.mjs';
import { localCharacter } from '../helpers/localCharacter.mjs';
import { LOCAL_PACK_LIMITS } from '../../src/packages/localZipEntries.ts';
import pack from '../../src/characters/langcore/pack.json' with { type: 'json' };

for (const restricted of [false, true]) {
  browserTest(`ZIP import checks files and limits with workers ${restricted ? 'blocked' : 'enabled'}`, async (_, { origin, page }) => {
    await page.goto(origin + '/__blank');
    if (restricted) await page.evaluate(() => {
      const policy = document.createElement('meta');
      policy.httpEquiv = 'Content-Security-Policy';
      policy.content = "worker-src 'none'";
      document.head.append(policy);
    });
    const workers = [];
    page.on('worker', worker => workers.push(worker.url()));
    const load = entries => page.evaluate(async encoded => {
      const { loadLocalCharacterZip } = await import('/src/packages/localCharacterPack.ts');
      const { LocalPackLimitError } = await import('/src/packages/localZipEntries.ts');
      const file = new File([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], 'character.zip');
      let loaded;
      try {
        [loaded] = await loadLocalCharacterZip(file);
      } catch (error) {
        if (!(error instanceof LocalPackLimitError)) throw error;
        return { kind: error.kind, limit: error.limit };
      }
      const image = new Image();
      image.src = loaded.localSource.assetUrls.values().next().value;
      await image.decode();
      loaded.localSource.revoke();
      const released = await fetch(image.src).then(() => false, () => true);
      return { id: loaded.id, released };
    }, Buffer.from(zipSync(entries, { level: 0 })).toString('base64'));
    assert.deepEqual(await load(localCharacter()), { id: pack.id, released: true });
    const broken = localCharacter();
    delete broken['rig.json'];
    await assert.rejects(load(broken), /no matching rig/i);
    const files = Array.from({ length: LOCAL_PACK_LIMITS.entries + 1 }, (_, i) => [`${i}.txt`, new Uint8Array()]);
    assert.deepEqual(await load(Object.fromEntries(files)), { kind: 'entries', limit: LOCAL_PACK_LIMITS.entries });
    assert.equal(workers.length > 0, !restricted);
  });
}
