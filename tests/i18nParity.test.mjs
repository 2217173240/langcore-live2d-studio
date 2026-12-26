import assert from 'node:assert/strict';
import test from 'node:test';
import { EXTENSION_HUB_COPY } from '../src/packages/packageI18n.ts';
import { ALL_PLUGIN_PERMISSIONS } from '../src/packages/packageProtocol.ts';
import { assertTranslations, locales } from './helpers/dictionary.mjs';

test('Extension Hub translates every permission and includes the reported file, ID and limits', () => {
  assertTranslations(EXTENSION_HUB_COPY);
  for (const locale of locales) {
    const copy = EXTENSION_HUB_COPY[locale];
    assert.deepEqual(Object.keys(copy.permissions).sort(), [...ALL_PLUGIN_PERMISSIONS].sort(), locale);
    assert.ok(copy.shareHint('owner/repo').includes('?pkg=owner/repo'), locale);
    const { assembler } = copy;
    const { errors, warnings } = assembler;
    for (const [format, ...args] of [
      [copy.localPackArchiveTooLarge, 32], [copy.localPackFileTooLarge, 'face.png', 8],
      [copy.localPackTotalTooLarge, 64], [copy.localPackTooManyFiles, 300],
      [assembler.packIdPreview, 'avatar'], [assembler.layerCount, 2, 3], [assembler.downloadedToast, 'avatar.zip'],
      [errors.TOO_MANY_PARTS, 129, 128], [errors.CANVAS_TOO_LARGE, 'face.png', 5000, 3000, 4096],
      [errors.CANVAS_MISMATCH, '640×480'], [errors.EMPTY_LAYER, 'face.png'], [errors.INVALID_RGBA, 'face.png'],
      [errors.UNSUPPORTED_FILE, 'face.txt'], [errors.DECODE_FAILED, 'face.png'],
      [warnings.DUPLICATE_ROLE, 'face.png', 'face_2'], [warnings.MULTIPLE_FACE_BASE, 'face.png', 'face_3'],
    ]) {
      const message = format(...args);
      for (const arg of args) assert.ok(message.includes(String(arg)), locale + ' ' + message);
    }
  }
});
