import test from 'node:test'
import assert from 'node:assert/strict'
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
