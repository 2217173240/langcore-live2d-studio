import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import { rejectOversizedBody } from '../rejectOversizedBody.mjs';
import {
  MAX_PNG_BYTES,
  MAX_TEXTURE_DIM,
  VIEWER_SCOPES,
  filterPartsByScope,
  hasPngSignature,
  planPartsDraw,
  texturePath,
} from './model.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const DEFAULT_CHARS_SRC_DIR = path.join(REPO_ROOT, 'src', 'characters');
const HTML_PATH = path.join(__dirname, 'index.html');
const MODEL_PATH = path.join(__dirname, 'model.mjs');
const DEFAULT_PORT = Number(process.env.TEXTURE_VIEWER_PORT || 5174);
const DEFAULT_STUDIO_URL = (process.env.STUDIO_URL || 'http://localhost:5179').replace(/\/+$/, '');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/**
 * Resolves symlinks for an existing path, or walks up to the nearest existing ancestor when
 * the target has not been created yet (e.g. backup directories). Returns null for dangling
 * symlinks or unresolvable filesystem errors so callers fail closed.
 */
function resolveRealPath(targetPath) {
  const resolved = path.resolve(targetPath);
  let current = resolved;
  const suffix = [];
  while (true) {
    try {
      const real = fs.realpathSync(current);
      return suffix.length ? path.join(real, ...suffix.reverse()) : real;
    } catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
        return null;
      }
      try {
        if (fs.lstatSync(current).isSymbolicLink()) {
          return null;
        }
      } catch {
        // Segment truly does not exist yet; continue walking to nearest existing ancestor
      }
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

/** Strict directory containment check (immune to sibling prefix collisions and symlink escapes). */
export function isInsideDir(parentDir, targetPath) {
  const realParent = resolveRealPath(parentDir);
  const realTarget = resolveRealPath(targetPath);
  if (!realParent || !realTarget) return false;
  const rel = path.relative(realParent, realTarget);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Validate Host & Origin headers on POST endpoints to block DNS rebinding & cross-site POSTs. */
function isAllowedLocalOrigin(req, expectedPort) {
  const host = String(req.headers.host || '').toLowerCase();
  const validHosts = new Set([`127.0.0.1:${expectedPort}`, `localhost:${expectedPort}`]);
  if (!validHosts.has(host)) return false;

  const origin = req.headers.origin;
  if (origin) {
    const norm = String(origin).toLowerCase();
    const validOrigins = new Set([`http://127.0.0.1:${expectedPort}`, `http://localhost:${expectedPort}`]);
    if (!validOrigins.has(norm)) return false;
  }
  return true;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Reads and drops the rest of a rejected upload. Closing a connection with unread data resets it,
 * and the client can lose the 413 response. An upload that never ends is cut off after `timeoutMs`.
 */
function drainUpload(req, timeoutMs) {
  if (req.readableEnded || req.destroyed) return;
  const timer = setTimeout(() => req.destroy(), timeoutMs);
  req.once('close', () => clearTimeout(timer));
  req.resume();
}

function readBody(req, maxBytes = MAX_PNG_BYTES) {
  const limitMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
  const rawContentLength = req.headers?.['content-length'];
  if (rawContentLength !== undefined) {
    const declared = Number(rawContentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      const err = new Error(`Payload exceeds ${limitMb} MB limit`);
      err.statusCode = 413;
      return Promise.reject(err);
    }
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    let ended = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(err);
    };
    req.on('data', (c) => {
      if (settled) return;
      total += c.length;
      if (total > maxBytes) {
        const err = new Error(`Payload exceeds ${limitMb} MB limit`);
        err.statusCode = 413;
        fail(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      ended = true;
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('aborted', () => {
      const err = new Error('Request aborted');
      err.statusCode = 400;
      fail(err);
    });
    req.on('close', () => {
      if (!ended && !req.complete) {
        const err = new Error('Request closed prematurely');
        err.statusCode = 400;
        fail(err);
      }
    });
    req.on('error', (err) => fail(err));
  });
}

/**
 * Full server-side PNG validation: checks size, 8-byte signature, full pngjs decode
 * (rejecting truncated streams & corrupted CRCs), and WebGL max dimension guard.
 */
function validatePngBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, error: 'Empty payload: expected a valid PNG file.' };
  }
  if (buf.length > MAX_PNG_BYTES) {
    return { ok: false, error: `PNG exceeds ${Math.round(MAX_PNG_BYTES / (1024 * 1024))} MB limit.` };
  }
  if (!hasPngSignature(buf)) {
    return { ok: false, error: 'Invalid PNG signature.' };
  }
  let decoded;
  try {
    decoded = PNG.sync.read(buf);
  } catch (err) {
    return {
      ok: false,
      error: `Corrupted or truncated PNG: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!(decoded.width > 0) || !(decoded.height > 0)) {
    return { ok: false, error: 'PNG has invalid zero dimensions.' };
  }
  if (decoded.width > MAX_TEXTURE_DIM || decoded.height > MAX_TEXTURE_DIM) {
    return {
      ok: false,
      error: `PNG dimensions (${decoded.width}x${decoded.height}) exceed ${MAX_TEXTURE_DIM}x${MAX_TEXTURE_DIM} WebGL limit.`,
    };
  }
  const colorType = buf.length > 25 ? buf[25] : -1;
  return {
    ok: true,
    width: decoded.width,
    height: decoded.height,
    bytes: buf.length,
    colorType,
  };
}

// Order synchronous snapshots on this viewer even when two writes share a filesystem timestamp.
let pngReadOrder = 0;
function readPngStats(filePath) {
  const buf = fs.readFileSync(filePath);
  const stat = fs.statSync(filePath);
  let width = 0;
  let height = 0;
  let colorType = -1;
  if (buf.length >= 26 && hasPngSignature(buf)) {
    width = buf.readUInt32BE(16);
    height = buf.readUInt32BE(20);
    colorType = buf[25];
  } else {
    const png = PNG.sync.read(buf);
    width = png.width;
    height = png.height;
  }
  // A second viewer can replace a PNG without changing its dimensions or file size.
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { width, height, bytes: stat.size, colorType, sha256, readOrder: ++pngReadOrder };
}

/**
 * Backup original PNG, then write replacement atomically (temp file + rename,
 * with Windows EPERM/EBUSY retry & safe fallback).
 */
export function atomicWriteWithBackup(targetPath, backupDir, partId, buf) {
  fs.mkdirSync(backupDir, { recursive: true });
  const safePartId = path.basename(String(partId || 'part')).replace(/[^a-zA-Z0-9._-]/g, '_');
  const suffix = crypto.randomBytes(8).toString('hex');
  const backupPath = path.join(backupDir, `${safePartId}.${Date.now()}-${suffix}.png`);
  if (!isInsideDir(backupDir, backupPath)) {
    throw new Error(`Invalid backup path for part: ${partId}`);
  }
  fs.copyFileSync(targetPath, backupPath, fs.constants.COPYFILE_EXCL);

  const tmpPath = `${targetPath}.tmp-${process.pid}-${suffix}`;
  try {
    fs.writeFileSync(tmpPath, buf);
    let renamed = false;
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, targetPath);
        renamed = true;
        break;
      } catch (err) {
        lastErr = err;
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
          continue;
        }
        throw err;
      }
    }
    if (!renamed) {
      if (lastErr && (lastErr.code === 'EPERM' || lastErr.code === 'EBUSY')) {
        fs.copyFileSync(tmpPath, targetPath);
      } else {
        throw lastErr;
      }
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // best-effort cleanup
      }
    }
  }
  return backupPath;
}

export function createTextureViewerServer({
  repoRoot = REPO_ROOT,
  publicDir = DEFAULT_PUBLIC_DIR,
  charsSrcDir = DEFAULT_CHARS_SRC_DIR,
  studioUrl = DEFAULT_STUDIO_URL,
  maxPngBytes = MAX_PNG_BYTES,
  uploadDrainTimeoutMs = 10_000,
} = {}) {
  function listCharacterPacks(requestedId) {
    const packs = [];
    const errors = [];
    if (!fs.existsSync(charsSrcDir)) return { packs, errors };
    for (const dir of fs.readdirSync(charsSrcDir, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const pJson = path.join(charsSrcDir, dir.name, 'pack.json');
      if (!fs.existsSync(pJson)) continue;
      let id = dir.name;
      let file = 'pack.json';
      try {
        const raw = JSON.parse(fs.readFileSync(pJson, 'utf-8'));
        if (typeof raw?.id !== 'string' || !raw.id.trim()) throw new Error('Missing character ID');
        id = raw.id;
        if (requestedId && requestedId !== id) continue;
        const assetBaseRel = texturePath(raw.assetBase || `./characters/${id}`).replace(/\/+$/, '');
        file = typeof raw.rig === 'string' && raw.rig ? raw.rig : 'rig.json';
        const rigPath = path.resolve(publicDir, assetBaseRel, file);
        if (!isInsideDir(publicDir, rigPath)) throw new Error('Invalid rig path');
        const rig = JSON.parse(fs.readFileSync(rigPath, 'utf-8'));
        const allParts = filterPartsByScope(rig, 'all');
        if (allParts.length === 0) throw new Error('No texture layers found');
        packs.push({
          id,
          order: raw.order ?? 99,
          name: raw.i18n?.en?.name || raw.i18n?.['zh-CN']?.name || id,
          assetBaseRel,
          rig,
          partCount: allParts.length,
          mouthCount: filterPartsByScope(rig, 'mouth').length,
          eyeCount: filterPartsByScope(rig, 'eyes').length,
        });
      } catch (err) {
        errors.push({ id, error: `${file}: ${err.message}` });
      }
    }
    packs.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    return { packs, errors };
  }

  function resolvePack(charId) {
    const { packs, errors } = listCharacterPacks(charId);
    if (packs.length) return packs[0];
    const problem = errors.find(e => e.id === charId);
    const err = new Error(problem ? `${charId}: ${problem.error}` : `Unknown character pack: ${charId || '(none)'}`);
    err.statusCode = problem ? 422 : 404;
    throw err;
  }

  function resolvePartFile(rig, partId) {
    if (typeof partId !== 'string' || !partId.trim()) {
      const err = new Error('Missing or invalid part ID.');
      err.statusCode = 400;
      throw err;
    }
    const part = filterPartsByScope(rig, 'all').find((p) => p.id === partId);
    if (!part) {
      const err = new Error(`Layer not found in rig: ${partId}`);
      err.statusCode = 404;
      throw err;
    }
    const rel = texturePath(part.src);
    const full = path.resolve(publicDir, rel);
    if (!isInsideDir(publicDir, full) || !fs.existsSync(full)) {
      const err = new Error(`Invalid part path: ${rel}`);
      err.statusCode = 400;
      throw err;
    }
    return { part, full, rel };
  }

  function enrichDrawPlan(drawPlan) {
    return drawPlan.map((entry) => {
      const rel = texturePath(entry.src);
      const full = path.resolve(publicDir, rel);
      const canSavePng = path.extname(full).toLowerCase() === '.png';
      const stats = canSavePng && isInsideDir(publicDir, full) && fs.existsSync(full)
        ? { ...readPngStats(full), relPath: rel }
        : null;
      return { ...entry, stats, canSavePng };
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const addr = server.address();
      const activePort = typeof addr === 'object' && addr ? addr.port : DEFAULT_PORT;
      const url = new URL(req.url || '/', `http://127.0.0.1:${activePort}`);
      const pathname = url.pathname;

      if (req.method === 'POST' && !isAllowedLocalOrigin(req, activePort)) {
        sendJson(res, 403, { error: 'Forbidden: cross-origin or non-loopback POST blocked.' });
        return;
      }

      if (req.method === 'GET' && pathname === '/') {
        const html = fs.readFileSync(HTML_PATH, 'utf-8');
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/model.mjs') {
        const js = fs.readFileSync(MODEL_PATH, 'utf-8');
        res.writeHead(200, { 'Content-Type': MIME['.mjs'], 'Cache-Control': 'no-store' });
        res.end(js);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/packs') {
        const { packs, errors } = listCharacterPacks();
        sendJson(res, 200, { packs: packs.map(({ rig, ...info }) => info), errors, studioUrl });
        return;
      }

      if (req.method === 'GET' && (pathname === '/api/parts' || pathname === '/api/mouth')) {
        const pack = resolvePack(url.searchParams.get('char'));
        const reqScope = pathname === '/api/mouth' ? 'mouth' : (url.searchParams.get('scope') || 'all');
        const scope = VIEWER_SCOPES.includes(reqScope) ? reqScope : 'all';
        const { rig } = pack;
        const parts = enrichDrawPlan(planPartsDraw(rig, scope));
        sendJson(res, 200, {
          pack: { id: pack.id, name: pack.name, assetBaseRel: pack.assetBaseRel },
          schema: rig.schema === 2 ? 2 : 1,
          scope,
          canvas: {
            width: Number(rig.canvasWidth) || 864,
            height: Number(rig.canvasHeight) || 1152,
          },
          parts,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/save-part') {
        const partId = url.searchParams.get('part');
        let charId = url.searchParams.get('char');
        let selectedSrc = url.searchParams.get('src');
        // Older clients send only IDs. Bind their selection before the first upload chunk.
        if (selectedSrc === null) {
          const initial = resolvePack(charId);
          charId = initial.id;
          selectedSrc = resolvePartFile(initial.rig, partId).part.src;
        }

        const pngBuf = await readBody(req, maxPngBytes);
        const validation = validatePngBuffer(pngBuf);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error });
          return;
        }

        // Resolve the current manifest after the upload. The client path is only a precondition.
        const pack = resolvePack(charId);
        const { full, rel, part } = resolvePartFile(pack.rig, partId);
        if (part.src !== selectedSrc) {
          sendJson(res, 409, { error: 'Layer path changed. Download your staged PNG, then reload and reselect the layer.' });
          return;
        }
        if (path.extname(full).toLowerCase() !== '.png') {
          sendJson(res, 415, { error: 'Preview only. Saving a PNG would change the texture format.' });
          return;
        }
        const backupRoot = path.resolve(repoRoot, 'assets-src');
        const backupDir = path.resolve(backupRoot, pack.id, '.part-backups');
        if (
          !pack.id ||
          pack.id.includes('/') ||
          pack.id.includes('\\') ||
          pack.id === '.' ||
          pack.id === '..' ||
          !isInsideDir(backupRoot, backupDir)
        ) {
          sendJson(res, 400, { error: `Invalid backup directory for pack: ${pack.id}` });
          return;
        }
        atomicWriteWithBackup(full, backupDir, partId, pngBuf);

        const stats = { ...readPngStats(full), relPath: rel };
        sendJson(res, 200, { ok: true, partId, src: part.src, stats });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/assets/')) {
        let rel;
        try {
          rel = decodeURIComponent(pathname.slice('/assets/'.length));
        } catch {
          sendJson(res, 400, { error: 'Invalid URL encoding in asset path.' });
          return;
        }
        const full = path.resolve(publicDir, rel);
        if (!isInsideDir(publicDir, full) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(full).pipe(res);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      const status = err && typeof err.statusCode === 'number' ? err.statusCode : 500;
      if (res.writableEnded || res.destroyed) return;
      const payload = { error: err instanceof Error ? err.message : String(err) };
      if (status !== 413) return sendJson(res, status, payload);
      if (res.shouldKeepAlive) {
        sendJson(res, status, payload);
      } else {
        // With Connection: close, ending the response early can reset an active upload.
        res.setHeader('Cache-Control', 'no-store');
        rejectOversizedBody(req, res, payload);
      }
      drainUpload(req, uploadDrainTimeoutMs);
    }
  });

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = createTextureViewerServer();
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(
        `Texture Viewer port ${DEFAULT_PORT} is already in use. Set TEXTURE_VIEWER_PORT to choose another port.`
      );
    } else {
      console.error(
        `Texture Viewer failed to start: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    process.exitCode = 1;
  });
  server.listen(DEFAULT_PORT, '127.0.0.1', () => {
    console.log(`Texture Viewer ready at http://127.0.0.1:${DEFAULT_PORT}/`);
  });
}
