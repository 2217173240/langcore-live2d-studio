import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Keep the identities and transforms of the collections checked with OBS Studio 33.
function uuid(key) {
  const bytes = createHash('sha256').update('LangCore/OBS/presets/v1/' + key).digest()
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const h = bytes.toString('hex', 0, 16)
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-')
}

function collection(url, key, label, width, height, fps, live) {
  const sourceName = '语核酱 · 透明浏览器源'
  const name = '语核酱 · ' + (live ? '半身直播 · ' : '') + label
  const ref = uuid(key + '/browser')
  const resolution = { x: width, y: height }
  const offset = live ? height / 18 : 0
  return {
    name: 'LangCore · ' + name, version: 2, resolution,
    current_scene: name, current_program_scene: name, scene_order: [{ name }],
    sources: [{
      name: sourceName, uuid: ref, id: 'browser_source', versioned_id: 'browser_source', prev_ver: 553648131,
      enabled: true, muted: true, mixers: 0,
      settings: {
        is_local_file: false, url, width, height, fps_custom: true, fps,
        webpage_control_level: 0, reroute_audio: true, shutdown: false, restart_when_active: false,
      },
    }, {
      name, uuid: uuid(key + '/scene'), id: 'scene', versioned_id: 'scene', prev_ver: 553648131,
      settings: { id_counter: 1, items: [{
        name: sourceName, source_uuid: ref, id: 1, visible: true, locked: false,
        align: 0, pos: { x: width / 2, y: height / 2 + offset }, pos_rel: { x: 0, y: 2 * offset / height },
        scale: { x: 1, y: 1 }, scale_rel: { x: 1, y: 1 }, scale_ref: resolution,
      }] },
    }],
  }
}

export function yuheScenes(studioURL) {
  const url = new URL(studioURL)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Use a Studio HTTP(S) address without credentials')
  }
  // Keep the deployment subpath. Never copy a user query, token or hash into a collection.
  url.search = 'obs=1&char=langcore&mode=demo'
  url.hash = ''
  const scenes = new Map()
  for (const [key, size, w, h] of [['fullhd', '1080p60', 1920, 1080], ['ultrahd', '4K60', 3840, 2160]]) {
    scenes.set('recommended/LangCore-Yuhe-Live-' + size + '.json', collection(url.href, key, size, w, h, 60, true))
    scenes.set('standard/LangCore-Yuhe-' + size + '.json', collection(url.href, key, size, w, h, 60, false))
  }
  scenes.set('experimental/LangCore-Yuhe-1080p60-CEF120.json',
    collection(url.href, 'smooth', '实验 1080p60 · CEF 120 Hz', 1920, 1080, 120, false))
  scenes.set('experimental/LangCore-Yuhe-1080p120-CEF240.json',
    collection(url.href, 'review', '实验 1080p120 · CEF 240 Hz', 1920, 1080, 240, false))
  return scenes
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [url, folder = 'exports/obs-scenes'] = process.argv.slice(2)
  if (!url || !folder || process.argv.length > 4) {
    throw new Error('Usage: node scripts/export-obs-scenes.mjs <studio-url> [new-output-directory]')
  }
  const scenes = yuheScenes(url)
  mkdirSync(dirname(folder), { recursive: true })
  mkdirSync(folder)
  for (const [file, scene] of scenes) {
    const dest = join(folder, file)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, JSON.stringify(scene, null, 2) + '\n', { flag: 'wx' })
  }
  console.log('Exported', scenes.size, 'OBS scene collections to', folder)
}
