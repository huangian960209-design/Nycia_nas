import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as layer from '../src/lib/liquid-glass/layer.ts'

test('transparent iframe backdrops use the active theme instead of the browser default', (t) => {
  const root = { backgroundColor: 'rgba(0, 0, 0, 0)', colorScheme: 'normal' }
  const panel = { backgroundColor: 'transparent', parentElement: root }
  const originalDocument = globalThis.document
  const originalStyle = globalThis.getComputedStyle
  globalThis.document = { documentElement: root }
  globalThis.getComputedStyle = (element) => element
  t.after(() => {
    globalThis.document = originalDocument
    globalThis.getComputedStyle = originalStyle
  })
  panel.getPropertyValue = (name) => (name === '--bg-primary' ? 'rgb(17, 17, 17)' : '')
  assert.equal(layer.glassBackdropColor(panel), 'rgb(17, 17, 17)')
  panel.getPropertyValue = (name) => (name === '--bg-primary' ? 'rgb(247, 247, 247)' : '')
  assert.equal(layer.glassBackdropColor(panel), 'rgb(247, 247, 247)')
  panel.backgroundColor = 'rgb(28, 28, 28)'
  assert.equal(layer.glassBackdropColor(panel), 'rgb(28, 28, 28)')
})

test('theater and dialog overlays isolate Liquid Glass backdrop snapshots', () => {
  const source = readFileSync(new URL('../src/lib/liquid-glass/layer.ts', import.meta.url), 'utf8')
  const match = source.match(/const DEFAULT_LOCAL_BACKDROP_SELECTOR =\s*'([^']+)'/)
  assert.ok(match, 'DEFAULT_LOCAL_BACKDROP_SELECTOR must be defined')
  const selectors = match[1].split(',').map((s) => s.trim())
  for (const required of [
    '.theater-overlay',
    '.quad-theater-overlay',
    '.saved-queue-editor',
    '[role="dialog"]',
  ]) {
    assert.ok(selectors.includes(required), `Missing backdrop isolation selector: ${required}`)
  }
})
