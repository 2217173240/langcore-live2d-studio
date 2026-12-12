import assert from 'node:assert/strict'
import test from 'node:test'
import { compileAgentKeyframes, evaluateAgentKeyframes } from '../src/engine/agentTimeline.ts'
import {
  buildVisemeTimeline, concatTimelines, consonantAt, findSegmentAt, findSegmentByChar,
  scaleTimeline, VISEME_SHAPES,
} from '../src/engine/viseme.ts'
import { VOWEL_PRESETS, createDefaultParams } from '../src/types/live2d.ts'

test('compiled tracks support scrubbing, independent channels, ties and in-place playback', () => {
  const frames = [
    { t: 2, ease: 'linear', params: { ParamAngleX: 20 } },
    { t: 0, params: { ParamAngleX: 0, ParamArmR: -1 } },
    { t: 1, params: { ParamArmR: 0, ParamEyeLOpen: 0 } },
    { t: 1, ease: 'linear', params: { ParamArmR: 1 } },
  ]
  const sample = compileAgentKeyframes(frames)
  const out = createDefaultParams()
  out.ParamBodyAngleY = 3
  for (const [time, angle, arm] of [[3, 20, 1], [0.5, 5, 0], [1.5, 15, 1], [-1, 0, -1]]) {
    assert.equal(sample(time, out), out)
    assert.equal(out.ParamAngleX, angle)
    assert.equal(out.ParamArmR, arm)
    assert.equal(out.ParamEyeLOpen, 0)
    assert.equal(out.ParamBodyAngleY, 3)
  }
  frames[0].params.ParamAngleX = -20
  assert.equal(sample(1).ParamAngleX, 10)
  assert.equal(evaluateAgentKeyframes(frames, 1).ParamAngleX, -10)
})

test('each sparse track uses the destination easing and ignores invalid samples', () => {
  const sample = compileAgentKeyframes([
    { t: 0, params: { ParamAngleX: 0, ParamAngleY: 0 } },
    { t: 1, params: { ParamAngleX: NaN } },
    { t: NaN, params: { ParamArmR: 1 } },
    { t: 2, ease: 'easeOut', params: { ParamAngleX: 8 } },
    { t: 3, ease: 'linear', params: { ParamAngleY: 9 } },
  ])
  assert.deepEqual(sample(1), { ParamAngleX: 7, ParamAngleY: 3 })
  assert.deepEqual(sample(0), { ParamAngleX: 0, ParamAngleY: 0 })
  assert.deepEqual(sample(2), { ParamAngleX: 8, ParamAngleY: 6 })
  assert.deepEqual(compileAgentKeyframes([])(0), {})
})

test('speech and agent visemes match the user-selectable mouth presets', () => {
  for (const { id, params } of VOWEL_PRESETS) {
    const { open, form, funnel, pucker } = VISEME_SHAPES[id]
    assert.deepEqual([open, form, funnel, pucker],
      [params.ParamMouthOpenY, params.ParamMouthForm, params.ParamMouthFunnel, params.ParamMouthPucker])
  }
})

test('Mandarin mouth closures, kana extensions and English boundaries retain speech time', async () => {
  const cn = await buildVisemeTimeline('妈妈，别跑')
  assert.equal(cn.totalMs, 940)
  assert.equal(findSegmentAt(cn, 0).viseme, 'REST')
  assert.equal(findSegmentAt(cn, 60).viseme, 'A')
  assert.equal(findSegmentAt(cn, 205).viseme, 'REST')
  assert.equal(findSegmentAt(cn, 480).viseme, 'REST')
  const jp = await buildVisemeTimeline('ユーザー')
  assert.equal(jp.totalMs, 580)
  assert.equal(findSegmentAt(jp, 210).viseme, 'U')
  const kana = await buildVisemeTimeline('やゆよを')
  assert.deepEqual([40, 210, 380, 550].map(t => findSegmentAt(kana, t).viseme), ['A', 'U', 'O', 'O'])
  const en = await buildVisemeTimeline('🍁see me')
  assert.equal(findSegmentByChar(en, 2).charIndex, 2)
  assert.equal(findSegmentAt(en, 50).viseme, 'I')
})

test('five consonant gestures overlay the same vowels in Mandarin, English and Japanese', async () => {
  for (const text of ['妈发丝拉吃', 'ma fa see la she', 'まふさらし']) {
    const basic = await buildVisemeTimeline(text)
    const extended = await buildVisemeTimeline(text, 1, true)
    assert.equal(basic.consonants, undefined)
    assert.equal(extended.totalMs, basic.totalMs)
    assert.deepEqual(extended.segments, basic.segments)
    assert.deepEqual(extended.consonants.map(c => c.id), ['MBP', 'FV', 'SZ', 'L', 'CHSH'])
    const [lips, bite, hiss, tongue, round] = extended.consonants.map(c => consonantAt(extended, c.startMs))
    assert.equal(lips.lipPress, 1)
    assert.equal(lips.open, 0)
    assert.ok(bite.lowerBite > hiss.lowerBite && hiss.lowerBite > 0)
    assert.equal(tongue.tongueUp, 1)
    assert.ok(round.funnel > 0)
    for (const c of extended.consonants) {
      assert.equal(consonantAt(extended, c.startMs + c.durMs), undefined)
    }
  }
})

test('consonants follow clip duration and cannot leak into leading or trailing pauses', async () => {
  const raw = await buildVisemeTimeline('，妈妈。', 1, true)
  const scaled = scaleTimeline(raw, 1.5)
  const joined = concatTimelines([raw, scaled])
  assert.equal(consonantAt(joined, 0), undefined)
  assert.equal(consonantAt(joined, 140).lipPress, 1)
  assert.equal(consonantAt(joined, raw.totalMs), undefined)
  assert.equal(consonantAt(joined, raw.totalMs + 210).lipPress, 1)
  assert.equal(consonantAt(joined, joined.totalMs), undefined)
  assert.equal(raw.consonants[0].startMs, 140)
})

test('compound finals retain their weighted transition and the next character starts on time', async () => {
  const timeline = await buildVisemeTimeline('台球圆')
  assert.deepEqual(timeline.segments.map(s => [s.viseme, s.startMs, s.durMs]), [
    ['A', 0, 136], ['I', 136, 128], ['U', 264, 204], ['A', 468, 132],
  ])
  assert.equal(timeline.totalMs, 600)
  assert.equal(findSegmentAt(timeline, 135.99).viseme, 'A')
  assert.equal(findSegmentAt(timeline, 136).viseme, 'I')
})

test('Latin runs preserve initial y, consonant groups, and UTF-16 indices around other scripts', async () => {
  const timeline = await buildVisemeTimeline('🍁yoyo6し', 1, true)
  const vowels = timeline.segments.filter(s => s.viseme !== 'REST')
  assert.deepEqual(vowels.map(s => s.viseme), ['O', 'I', 'O', 'I', 'U', 'I'])
  assert.deepEqual(vowels.map(s => s.charIndex), [2, 2, 2, 6, 6, 7])
  assert.deepEqual(timeline.consonants.map(c => c.id), ['CHSH'])
  assert.equal(timeline.totalMs, 785)
})
