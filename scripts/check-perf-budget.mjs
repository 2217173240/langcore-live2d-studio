import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_PERF_BUDGET_CONFIG } from './perf-budget-config.mjs';
import { resolvePartFile, resolveRigFile } from './packPaths.mjs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IHDR_TAG = Buffer.from('IHDR', 'ascii');
const MiB = 1024 * 1024;

function formatMiB(bytes) {
  return `${(bytes / MiB).toFixed(2)} MiB`;
}

/**
 * Read PNG dimensions from the first 24 bytes (signature + IHDR chunk only).
 * Does not decode image pixel data.
 *
 * @param {string} filePath
 * @returns {{ width: number, height: number }}
 */
export function readPngIhdrDimensions(filePath) {
  const buf = Buffer.alloc(24);
  const fd = fs.openSync(filePath, 'r');
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(fd, buf, 0, 24, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (bytesRead < 24) {
    throw new Error(`Truncated PNG header (${bytesRead} bytes)`);
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }
  const ihdrLength = buf.readUInt32BE(8);
  if (ihdrLength !== 13 || !buf.subarray(12, 16).equals(IHDR_TAG)) {
    throw new Error('Missing or invalid PNG IHDR chunk');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width === 0 || height === 0) {
    throw new Error(`Invalid PNG dimensions (${width}x${height})`);
  }
  return { width, height };
}

/**
 * Compute mipmapped RGBA texture VRAM in bytes (matching `gl.generateMipmap`).
 *
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
export function computePartVramMipBytes(width, height) {
  return Math.round((width * height * 4 * 4) / 3);
}

/**
 * Evaluate pack texture dimensions, mipmapped VRAM, and baseline growth budgets.
 * Checks every bundled pack under `rootDir`, or only the package-format pack in `packDir`
 * (pack.json whose assetBase is relative to its own folder, as loaded by ?pkg= and local folders).
 *
 * @param {string} rootDir
 * @param {typeof DEFAULT_PERF_BUDGET_CONFIG} [config]
 * @param {{ packDir?: string }} [options]
 */
export function evaluatePerfBudget(rootDir, config = DEFAULT_PERF_BUDGET_CONFIG, { packDir } = {}) {
  const cfg = { ...DEFAULT_PERF_BUDGET_CONFIG, ...config };
  const baselines = cfg.PACK_BASELINES ?? {};
  const charsDir = path.join(rootDir, 'src', 'characters');
  const publicDir = path.resolve(rootDir, 'public');
  const publicCharactersDir = path.join(publicDir, 'characters');
  const singlePackMode = !packDir && !fs.existsSync(publicCharactersDir);
  const displayRoot = packDir ? path.dirname(path.resolve(packDir)) : rootDir;

  const errors = [];
  const warnings = [];
  const notes = [];
  const packs = [];
  const skippedPacks = [];

  if (!packDir && !fs.existsSync(charsDir)) {
    errors.push({
      code: 'MISSING_CHARS_DIR',
      message: 'Missing src/characters/ directory',
    });
    return {
      ok: false,
      singlePackMode,
      packCount: 0,
      skippedPacks,
      packs,
      totals: {
        totalPartCount: 0,
        totalPngBytes: 0,
        totalVramMipBytes: 0,
        top2PackIds: [],
        top2VramMipBytes: 0,
      },
      warnings,
      errors,
      notes,
    };
  }

  const entries = packDir
    ? [{ id: path.basename(path.resolve(packDir)), packJsonPath: path.resolve(packDir, 'pack.json'), baseDir: path.resolve(packDir), baseLabel: 'its package directory', defaultAssetBase: '.' }]
    : fs
        .readdirSync(charsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
        .map((id) => ({ id, packJsonPath: path.join(charsDir, id, 'pack.json'), baseDir: publicDir, baseLabel: 'public/', defaultAssetBase: `./characters/${id}`, partsPublicDir: publicDir }));

  if (entries.length === 0) {
    errors.push({
      code: 'NO_PACKS',
      message: 'No character packs found in src/characters/',
    });
  }

  for (const { id, packJsonPath, baseDir, baseLabel, defaultAssetBase, partsPublicDir } of entries) {
    if (!fs.existsSync(packJsonPath)) {
      errors.push({
        code: 'MISSING_PACK_JSON',
        packId: id,
        message: `Missing ${path.relative(displayRoot, packJsonPath)}`,
      });
      continue;
    }

    let pack;
    try {
      pack = JSON.parse(fs.readFileSync(packJsonPath, 'utf-8'));
    } catch (err) {
      errors.push({
        code: 'INVALID_PACK_JSON',
        packId: id,
        message: `Invalid JSON in ${path.relative(displayRoot, packJsonPath)}: ${err.message}`,
      });
      continue;
    }

    const assetBaseRel = String(pack.assetBase || defaultAssetBase)
      .replaceAll('\\', '/')
      .replace(/^(?:\.\/)+/, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');
    const rawRigRel = `${assetBaseRel}/${typeof pack.rig === 'string' && pack.rig.length > 0 ? pack.rig : 'rig.json'}`;
    const rigPath = resolveRigFile({ pack, baseDir, defaultAssetBase });
    const rigRelPath = rigPath ? path.relative(displayRoot, rigPath).replaceAll('\\', '/') : rawRigRel;

    if (!rigPath) {
      errors.push({
        code: 'RIG_PATH_OUTSIDE_PUBLIC',
        packId: id,
        message: `Rig path for pack "${id}" escapes ${baseLabel}: ${rigRelPath}`,
      });
      continue;
    }

    if (!fs.existsSync(rigPath)) {
      if (singlePackMode && assetBaseRel.startsWith('characters/')) {
        skippedPacks.push(id);
        notes.push(
          `Skipped pack "${id}" (${rigRelPath}): public/characters/ is absent (single-character source ZIP mode)`
        );
        continue;
      }
      errors.push({
        code: 'MISSING_RIG_JSON',
        packId: id,
        message: `Missing ${rigRelPath}`,
      });
      continue;
    }

    let rig;
    try {
      rig = JSON.parse(fs.readFileSync(rigPath, 'utf-8'));
    } catch (err) {
      errors.push({
        code: 'INVALID_RIG_JSON',
        packId: id,
        message: `Invalid JSON in ${rigRelPath}: ${err.message}`,
      });
      continue;
    }

    if (!Array.isArray(rig.parts)) {
      errors.push({
        code: 'INVALID_RIG_PARTS',
        packId: id,
        message: `${rigRelPath} is missing a parts array`,
      });
      continue;
    }

    const seenSrc = new Set();
    let maxDim = 0;
    let pngBytes = 0;
    let rawVramMipBytes = 0;
    let skippedNonPngCount = 0;

    for (const part of rig.parts) {
      const rawSrc = typeof part?.src === 'string' ? part.src : '';
      if (!rawSrc) {
        errors.push({
          code: 'MISSING_PART_SRC',
          packId: id,
          message: `${rigRelPath} has a part without a valid src`,
        });
        continue;
      }
      const resolved = resolvePartFile({ rigFile: rigPath, src: rawSrc, publicDir: partsPublicDir });
      if (resolved.kind === 'remote') continue;
      if (seenSrc.has(resolved.cleanSrc)) continue;
      seenSrc.add(resolved.cleanSrc);

      if (resolved.kind === 'unsafe') {
        errors.push({
          code: 'PART_PATH_OUTSIDE_PUBLIC',
          packId: id,
          message: `Part path in pack "${id}" escapes ${baseLabel}: ${rawSrc}`,
        });
        continue;
      }
      if (resolved.kind === 'missing') {
        errors.push({
          code: 'MISSING_PART_FILE',
          packId: id,
          message: `Missing part file referenced by ${id}: ${rawSrc}`,
        });
        continue;
      }
      const assetPath = resolved.filePath;

      const ext = path.extname(assetPath).toLowerCase();
      if (ext !== '.png') {
        // Non-PNG local textures (such as .webp) are intentionally supported by parseRig.ts.
        skippedNonPngCount += 1;
        continue;
      }

      const stat = fs.statSync(assetPath);
      pngBytes += stat.size;

      let dims;
      try {
        dims = readPngIhdrDimensions(assetPath);
      } catch (err) {
        errors.push({
          code: 'CORRUPT_PNG_IHDR',
          packId: id,
          message: `Corrupt PNG IHDR in ${id} (${rawSrc}): ${err.message}`,
        });
        continue;
      }

      const { width, height } = dims;
      const partMaxDim = Math.max(width, height);
      if (partMaxDim > maxDim) maxDim = partMaxDim;

      if (width > cfg.MAX_PART_DIM_HARD || height > cfg.MAX_PART_DIM_HARD) {
        errors.push({
          code: 'PART_DIM_EXCEEDED',
          packId: id,
          message: `Part ${rawSrc} in pack "${id}" is ${width}x${height} (hard limit: ${cfg.MAX_PART_DIM_HARD}px)`,
        });
      }

      rawVramMipBytes += (width * height * 4 * 4) / 3;
    }

    const vramMipBytes = Math.round(rawVramMipBytes);
    packs.push({
      id,
      rigPath: rigRelPath,
      partCount: rig.parts.length,
      uniquePartSrcCount: seenSrc.size,
      maxDim,
      pngBytes,
      vramMipBytes,
      skippedNonPngCount,
    });

    if (vramMipBytes > cfg.PACK_VRAM_HARD_BYTES) {
      errors.push({
        code: 'PACK_VRAM_HARD',
        packId: id,
        message: `Pack "${id}" mipmapped VRAM ${formatMiB(vramMipBytes)} exceeds hard limit ${formatMiB(cfg.PACK_VRAM_HARD_BYTES)}`,
      });
    } else if (vramMipBytes > cfg.PACK_VRAM_WARN_BYTES) {
      warnings.push({
        code: 'PACK_VRAM_WARN',
        packId: id,
        message: `Pack "${id}" mipmapped VRAM ${formatMiB(vramMipBytes)} exceeds advisory threshold ${formatMiB(cfg.PACK_VRAM_WARN_BYTES)}`,
      });
    }

    const baseline = baselines[id];
    if (baseline) {
      if (baseline.pngBytes > 0 && pngBytes > baseline.pngBytes * cfg.PACK_GROWTH_WARN_RATIO) {
        const pct = (((pngBytes - baseline.pngBytes) / baseline.pngBytes) * 100).toFixed(1);
        warnings.push({
          code: 'PACK_PNG_GROWTH_WARN',
          packId: id,
          message: `Pack "${id}" PNG bytes grew +${pct}% vs baseline (${formatMiB(baseline.pngBytes)} -> ${formatMiB(pngBytes)})`,
        });
      }
      if (baseline.vramMipBytes > 0 && vramMipBytes > baseline.vramMipBytes * cfg.PACK_GROWTH_WARN_RATIO) {
        const pct = (((vramMipBytes - baseline.vramMipBytes) / baseline.vramMipBytes) * 100).toFixed(1);
        warnings.push({
          code: 'PACK_VRAM_GROWTH_WARN',
          packId: id,
          message: `Pack "${id}" mipmapped VRAM grew +${pct}% vs baseline (${formatMiB(baseline.vramMipBytes)} -> ${formatMiB(vramMipBytes)})`,
        });
      }
    }
  }

  packs.sort((a, b) => b.vramMipBytes - a.vramMipBytes || a.id.localeCompare(b.id));

  const totalPartCount = packs.reduce((sum, p) => sum + p.partCount, 0);
  const totalPngBytes = packs.reduce((sum, p) => sum + p.pngBytes, 0);
  const totalVramMipBytes = packs.reduce((sum, p) => sum + p.vramMipBytes, 0);
  const top2 = packs.slice(0, 2);
  const top2PackIds = top2.map((p) => p.id);
  const top2VramMipBytes = top2.reduce((sum, p) => sum + p.vramMipBytes, 0);

  if (top2VramMipBytes > cfg.TOP2_VRAM_WARN_BYTES) {
    warnings.push({
      code: 'TOP2_VRAM_WARN',
      message: `Top-2 packs (${top2PackIds.join(' + ')}) mipmapped VRAM ${formatMiB(top2VramMipBytes)} exceeds advisory threshold ${formatMiB(cfg.TOP2_VRAM_WARN_BYTES)} (MAX_RIG_CACHE = 2)`,
    });
  }

  if (singlePackMode && skippedPacks.length === 0) {
    notes.push('Single-character source ZIP mode detected (public/characters/ absent)');
  }

  return {
    ok: errors.length === 0,
    singlePackMode,
    packCount: packs.length,
    skippedPacks,
    packs,
    totals: {
      totalPartCount,
      totalPngBytes,
      totalVramMipBytes,
      top2PackIds,
      top2VramMipBytes,
    },
    warnings,
    errors,
    notes,
  };
}

function runCli() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const jsonMode = process.argv.includes('--json');
  const packFlag = process.argv.indexOf('--pack');
  const packDir = packFlag >= 0 ? process.argv[packFlag + 1] : undefined;
  if (packFlag >= 0 && !packDir) {
    console.error('Usage: node scripts/check-perf-budget.mjs [--json] [--pack <package dir with pack.json>]');
    process.exit(2);
  }
  const result = evaluatePerfBudget(repoRoot, DEFAULT_PERF_BUDGET_CONFIG, { packDir });

  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  const { totals } = result;
  const top2Label = totals.top2PackIds.length > 0 ? totals.top2PackIds.join(' + ') : 'none';
  console.log(
    `Perf budget check: ${result.packCount} pack(s), ${totals.totalPartCount} parts, ` +
      `PNG ${formatMiB(totals.totalPngBytes)}, total VRAM(mip) ${formatMiB(totals.totalVramMipBytes)}, ` +
      `top-2 (${top2Label}) ${formatMiB(totals.top2VramMipBytes)}.`
  );

  for (const note of result.notes) {
    console.log(`NOTE: ${note}`);
  }
  for (const w of result.warnings) {
    console.warn(`WARN [${w.code}]: ${w.message}`);
  }
  for (const e of result.errors) {
    console.error(`FAIL [${e.code}]: ${e.message}`);
  }

  if (!result.ok) {
    console.error(`Perf budget check FAILED (${result.errors.length} hard error(s), ${result.warnings.length} warning(s)).`);
    process.exit(1);
  }

  console.log(
    `PASS: Perf budget check passed (0 hard errors, ${result.warnings.length} advisory warning(s)).`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
