import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clearSubtitleControl,
  getSubtitleControl,
  publishSubtitleControl,
  subscribeSubtitleControl,
} from '../src/lib/subtitle-controls-bridge.js'

test('subtitle controls bridge replays latest snapshot, notifies updates, and clears cleanly', () => {
  const video = {}
  const calls = []
  let selectedValue = ''

  assert.equal(getSubtitleControl(video), null)

  publishSubtitleControl(video, {
    options: [
      { value: '', label: '關閉字幕' },
      { value: 'zh-TW', label: '繁體中文' },
    ],
    selected: '',
    select: (value) => {
      selectedValue = value
    },
  })

  const unsubscribe = subscribeSubtitleControl(video, (snapshot) => {
    calls.push(snapshot)
  })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].options.length, 2)
  assert.equal(calls[0].selected, '')

  calls[0].select('zh-TW')
  assert.equal(selectedValue, 'zh-TW')

  publishSubtitleControl(video, {
    options: [
      { value: '', label: '關閉字幕' },
      { value: 'zh-TW', label: '繁體中文' },
      { value: 'ja', label: '日本語' },
    ],
    selected: 'zh-TW',
    select: (value) => {
      selectedValue = value
    },
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[1].options.length, 3)
  assert.equal(calls[1].selected, 'zh-TW')
  assert.equal(getSubtitleControl(video)?.selected, 'zh-TW')

  clearSubtitleControl(video)
  assert.equal(calls.length, 3)
  assert.equal(calls[2], null)
  assert.equal(getSubtitleControl(video), null)

  unsubscribe()

  publishSubtitleControl(video, {
    options: [{ value: '', label: '關閉字幕' }],
    selected: '',
  })
  assert.equal(calls.length, 3)
  clearSubtitleControl(video)
})
