import test from 'node:test'
import assert from 'node:assert/strict'
import { agentClipDuration } from '../src/engine/agentDriver.ts'
import { analyzeMonoPcm, approachMouth, prepareRecordedMouth } from '../src/engine/audioLipSync.ts'
import { buildVisemeTimeline, VISEME_SHAPES } from '../src/engine/viseme.ts'

test('audio replaces the transcript estimate, including a short queued Japanese utterance', async () => {
  // Kyoko 原声共 105,894 个采样点，文本时间轴比实际录音多约 558 ms。
  const text = 'ママ、パパ。ふうせん、そら、しろいはな。ラーメンはおいしいよ！'
  const input = { speech: { text } }
  const { totalMs } = await buildVisemeTimeline(text, 1, true)
  const actual = 105894 / 22050
  assert.equal(totalMs, 5360)
  assert.equal(agentClipDuration(input, totalMs, actual), actual)
  assert.equal(agentClipDuration(input, totalMs, 7), 7)
  assert.equal(agentClipDuration(input, totalMs, 0.18), 0.18)
  for (const missing of [undefined, null, NaN, 0, -1, Infinity]) {
    assert.equal(agentClipDuration(input, totalMs, missing), 5.36)
  }
  assert.equal(agentClipDuration({}, 0), 0.25)
})

test('media cannot truncate an explicit hold or a later independent pose', () => {
  const keyframes = [{ t: 6.5, params: { ParamAngleX: 15 } }, { t: 0, params: { ParamAngleX: 0 } }]
  assert.equal(agentClipDuration({ durationSec: 6 }, 9000, 5), 6)
  assert.equal(agentClipDuration({ speech: { durationSec: 6.5 } }, 9000, 5), 6.5)
  assert.equal(agentClipDuration({ keyframes }, 9000, 5), 6.5)
  assert.equal(agentClipDuration({ keyframes, durationSec: 7, speech: { durationSec: 8 } }, 9000, 5), 8)
  assert.equal(agentClipDuration({ keyframes }, 9000), 9)
})

test('silent PCM overrides a nonempty transcript without modifying the samples', async () => {
  const pcm = new Float32Array(10143) // 460 ms of digital silence at 22,050 Hz
  const analysis = analyzeMonoPcm(pcm, 22050)
  const text = await buildVisemeTimeline('妈妈，别跑。', 1, true)
  const voice = prepareRecordedMouth(text, analysis)
  assert.equal(analysis.durationMs, 460)
  assert.equal(analysis.islands.length, 0)
  for (const fps of [30, 60, 120]) {
    const pose = { ...VISEME_SHAPES.REST }
    for (let n = 0; n < 0.46 * fps; n++) {
      voice.sample(pose, n * 1000 / fps, 1 / fps, true)
      assert.equal(pose.open, 0)
      assert.equal(pose.lipPress, 0)
      assert.equal(pose.energy, 0)
    }
  }
  assert.equal(pcm.some(v => v !== 0), false)
})

test('interruption smoothly closes a speaking pose within 50 ms at 60 Hz and 120 Hz', () => {
  for (const fps of [60, 120]) {
    const pose = { ...VISEME_SHAPES.A }
    for (let n = 0; n < fps * 0.05; n++) {
      const prev = pose.open
      approachMouth(pose, VISEME_SHAPES.REST, undefined, 1 / fps, 0.75, true, true, true)
      assert.ok(pose.open > 0 && pose.open < prev)
    }
    assert.ok(pose.open < 0.045)
  }
})
