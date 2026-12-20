import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { patchUnifiedPlayer } from '../../desktop/scripts/unified-player-adapter.mjs'
import { isPreviewVideo, targetFromMediaUrl } from '../insights-addon/host.js'

test('seek previews sharing the main stream are excluded from subtitle and insights binding', () => {
  const video = (name) => ({
    matches: (selector) => selector.split(', ').includes('.' + name),
  })
  assert.equal(isPreviewVideo(video('nyxia-seek-preview-engine')), true)
  assert.equal(isPreviewVideo(video('progress-scrub-preview-engine')), true)
  assert.equal(isPreviewVideo(video('theater-video')), false)
})

const require = createRequire(import.meta.url)
const packages = fileURLToPath(new URL('../node_modules/.pnpm/', import.meta.url))
const parser = readdirSync(packages).find((name) => name.startsWith('@babel+parser@'))
const { parse } = require(`${packages}/${parser}/node_modules/@babel/parser`)

const fixture = `
const hLocal = () => null;
const refLocal = (v) => ({ value: v });
const watchLocal = () => () => {};
const mountedLocal = () => {};
const unmountLocal = () => {};
const OverlayComp = { __name: "ProgressScrubPreviewOverlay", setup() { return () => null; } };
const MarkerComp = { __name: "VideoTimestampMarkerBar", setup() { return () => null; } };
export { hLocal as s, refLocal as z, watchLocal as l, mountedLocal as m, unmountLocal as q };
`

test('patchUnifiedPlayer replaces overlay and marker setup with idempotent valid ESM', () => {
  const patched = patchUnifiedPlayer(fixture, {
    parse,
    moduleUrl: '/insights-addon/unifiedPlayer-hash.js',
  })
  parse(patched, { sourceType: 'module' })
  assert.ok(patched.includes('OverlayComp.setup = __createUnifiedOverlaySetup'))
  assert.ok(patched.includes('MarkerComp.setup = __createTimestampMarkerBridgeSetup'))
  assert.ok(patched.includes('h: hLocal'))
  assert.ok(patched.includes('ref: refLocal'))
  assert.ok(patched.includes('watch: watchLocal'))
  assert.ok(patched.includes('onMounted: mountedLocal'))
  assert.ok(patched.includes('onBeforeUnmount: unmountLocal'))

  // Idempotent when called a second time
  const second = patchUnifiedPlayer(patched, {
    parse,
    moduleUrl: '/insights-addon/unifiedPlayer-hash.js',
  })
  assert.equal(second, patched)
})

test('patchUnifiedPlayer throws on missing or ambiguous anchors', () => {
  assert.throws(
    () => patchUnifiedPlayer('const a = 1; export { a as s };', { parse, moduleUrl: '/x.js' }),
    /ProgressScrubPreviewOverlay/
  )
  assert.throws(
    () =>
      patchUnifiedPlayer(fixture.replace('refLocal as z,', ''), {
        parse,
        moduleUrl: '/x.js',
      }),
    /runtime exports missing: z/
  )
})

test('host targetFromMediaUrl keeps matching local library streams', () => {
  assert.equal(
    targetFromMediaUrl('/nassav/api/downloads/ABC-123/stream', 'http://localhost'),
    'ABC-123'
  )
  assert.equal(targetFromMediaUrl('/nassav/api/xvideos/42/stream', 'http://localhost'), 'x:42')
})
