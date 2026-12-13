import test from 'node:test'
import assert from 'node:assert/strict'
import { yuheScenes } from '../scripts/export-obs-scenes.mjs'

test('OBS scenes preserve the deployment path and discard any selection and private query', () => {
  const base = 'https://studio.example.org/studio/'
  const presets = yuheScenes(base + '?char=idunn&mode=manual#settings')
  assert.equal(presets.size, 6)
  for (const [file, config] of presets) {
    const [browser, scene] = config.sources
    const item = scene.settings.items[0]
    const { x, y } = config.resolution
    const live = file.startsWith('recommended/')
    const fps = Number(file.match(/CEF(\d+)/)?.[1] ?? 60)
    assert.equal(browser.settings.url, base + '?obs=1&char=langcore&mode=demo')
    assert.equal(browser.settings.is_local_file, false)
    assert.equal(browser.settings.webpage_control_level, 0)
    assert(browser.muted && browser.mixers === 0)
    assert.deepEqual([browser.settings.width, browser.settings.height, browser.settings.fps], [x, y, fps])
    assert.equal(item.source_uuid, browser.uuid)
    assert.equal(config.current_scene, scene.name)
    assert.deepEqual(item.pos, { x: x / 2, y: y / 2 + (live ? y / 18 : 0) })
    assert.equal(item.pos_rel.y, live ? 1 / 9 : 0)
    assert.deepEqual(item.scale, { x: 1, y: 1 })
  }
})

test('OBS scene export requires a web address without embedded credentials', () => {
  for (const url of [undefined, './studio/', import.meta.url, 'https://user@studio.example.org/']) {
    assert.throws(() => yuheScenes(url))
  }
})
