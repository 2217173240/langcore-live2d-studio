import fs from 'node:fs';
import path from 'node:path';

function isWithinDir(parentAbs, childAbs) {
  const rel = path.relative(parentAbs, childAbs);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Resolve a "/"-, "./"- or bare relative path inside `baseDir`, or return null when it is empty,
 * contains a ".." segment, or escapes `baseDir` (including through a symlink).
 */
function resolveWithinDir(baseDir, rawPath) {
  const segments = String(rawPath).replaceAll('\\', '/').split('/');
  if (segments.includes('..')) return null;
  const kept = segments.filter((seg) => seg.length > 0 && seg !== '.');
  if (kept.length === 0) return null;
  const baseAbs = path.resolve(baseDir);
  const target = path.resolve(baseAbs, ...kept);
  if (!isWithinDir(baseAbs, target)) return null;
  if (fs.existsSync(target)) {
    try {
      if (!isWithinDir(fs.realpathSync(baseAbs), fs.realpathSync(target))) return null;
    } catch {
      return null;
    }
  }
  return target;
}

/**
 * Rig file of a pack: `<baseDir>/<pack.assetBase ?? defaultAssetBase>/<pack.rig ?? 'rig.json'>`.
 * `baseDir` is public/ for bundled packs and the folder holding pack.json for package-format packs.
 * Returns null when the path escapes `baseDir`.
 */
export function resolveRigFile({ pack, baseDir, defaultAssetBase = '.' }) {
  const assetBase = typeof pack?.assetBase === 'string' && pack.assetBase ? pack.assetBase : defaultAssetBase;
  const rig = typeof pack?.rig === 'string' && pack.rig.length > 0 ? pack.rig : 'rig.json';
  return resolveWithinDir(baseDir, `${assetBase}/${rig}`);
}

/**
 * Locate the file behind a rig part `src`, the way the app loads it.
 * A rig inside `publicDir` is bundled: `src` is a web-root URL ("/x", "./x" or "x" all mean public/x).
 * Any other rig is a package (?pkg= or local folder): `src` is relative to the rig file, a leading "/"
 * or a backslash is rejected, and a prefix before "parts/" is dropped (`./characters/<id>/parts/a.png` -> `parts/a.png`).
 * `kind` is 'remote' (http/https URL), 'unsafe' (empty, "..", "/" or "\\" in a package, or escaping its
 * base directory), 'missing', or 'local' with `filePath`.
 */
export function resolvePartFile({ rigFile, src, publicDir }) {
  const cleanSrc = String(src || '').split(/[?#]/, 1)[0].trim();
  if (/^https?:\/\//i.test(cleanSrc)) return { kind: 'remote', cleanSrc };
  const rigDir = path.dirname(path.resolve(rigFile));
  let filePath;
  if (publicDir && (rigDir === path.resolve(publicDir) || isWithinDir(path.resolve(publicDir), rigDir))) {
    filePath = resolveWithinDir(publicDir, cleanSrc);
  } else {
    const rel = cleanSrc.replace(/^(?:\.\/)+/, '');
    const partsIdx = rel.indexOf('parts/');
    const unsafe = rel.startsWith('/') || rel.includes('\\') || rel.split('/').includes('..');
    filePath = unsafe ? null : resolveWithinDir(rigDir, partsIdx > 0 ? rel.slice(partsIdx) : rel);
  }
  if (!filePath) return { kind: 'unsafe', cleanSrc };
  if (!fs.existsSync(filePath)) return { kind: 'missing', cleanSrc, filePath };
  return { kind: 'local', cleanSrc, filePath };
}
