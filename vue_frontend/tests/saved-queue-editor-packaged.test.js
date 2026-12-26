import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { patchSavedQueueEditor } from '../../desktop/scripts/saved-queue-editor-adapter.mjs'
import {
  createSavedQueueEditorSetup,
  formatSegmentDurationBadge,
} from '../insights-addon/saved-queue-editor.js'

const require = createRequire(import.meta.url)
const packages = fileURLToPath(new URL('../node_modules/.pnpm/', import.meta.url))
const parser = readdirSync(packages).find((name) => name.startsWith('@babel+parser@'))
const { parse } = require(`${packages}/${parser}/node_modules/@babel/parser`)

const fixture = `
const hLocal = () => null;
const refLocal = (v) => ({ value: v });
const computedLocal = (fn) => ({ get value() { return fn(); } });
const watchLocal = () => () => {};
const teleportLocal = {};
const queueStoreLocal = () => ({});
const toastStoreLocal = () => ({});
const resourceApiLocal = {};
const EditorComp = { __name: "SavedQueuePresetEditor", setup() { return () => null; } };
export {
  hLocal as s,
  refLocal as z,
  computedLocal as c,
  watchLocal as l,
  teleportLocal as a6,
  queueStoreLocal as a2,
  toastStoreLocal as G,
  resourceApiLocal as r,
};
`

test('patchSavedQueueEditor replaces editor setup with idempotent valid ESM', () => {
  const patched = patchSavedQueueEditor(fixture, {
    parse,
    moduleUrl: '/insights-addon/savedQueueEditor-hash.js',
  })
  parse(patched, { sourceType: 'module' })
  assert.ok(patched.includes('EditorComp.setup = __createSavedQueueEditorSetup'))
  assert.ok(patched.includes('h: hLocal'))
  assert.ok(patched.includes('Teleport: teleportLocal'))
  assert.ok(patched.includes('usePlaybackQueueStore: queueStoreLocal'))
  assert.ok(patched.includes('useToastStore: toastStoreLocal'))
  assert.ok(patched.includes('resourceApi: resourceApiLocal'))

  const second = patchSavedQueueEditor(patched, {
    parse,
    moduleUrl: '/insights-addon/savedQueueEditor-hash.js',
  })
  assert.equal(second, patched)
})

test('patchSavedQueueEditor throws on missing component or runtime exports', () => {
  assert.throws(
    () => patchSavedQueueEditor('const a = 1; export { a as s };', { parse, moduleUrl: '/x.js' }),
    /SavedQueuePresetEditor/
  )
  assert.throws(
    () =>
      patchSavedQueueEditor(fixture.replace('teleportLocal as a6,', ''), {
        parse,
        moduleUrl: '/x.js',
      }),
    /runtime exports missing: a6/
  )
})

test('formatSegmentDurationBadge formats valid durations and flags invalid ranges', () => {
  assert.deepEqual(formatSegmentDurationBadge({ startLabel: '1:14:22', endLabel: '1:14:32' }), {
    text: '10 秒',
    valid: true,
  })
  assert.deepEqual(formatSegmentDurationBadge({ startLabel: '0:00', endLabel: '2:00' }), {
    text: '2 分',
    valid: true,
  })
  assert.deepEqual(formatSegmentDurationBadge({ startLabel: '0:00', endLabel: '1:25' }), {
    text: '1分25秒',
    valid: true,
  })
  assert.deepEqual(formatSegmentDurationBadge({ startLabel: '2:00', endLabel: '1:00' }), {
    text: '無效',
    valid: false,
  })
})

function findNodes(node, predicate, out = []) {
  if (!node) return out
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, predicate, out)
    return out
  }
  if (typeof node === 'object') {
    if (predicate(node)) out.push(node)
    findNodes(node.children, predicate, out)
  }
  return out
}

test('createSavedQueueEditorSetup supports collapsed list, switch toggles, segments, and save', async () => {
  let savedPayload = null
  let reloadedId = ''
  const emitted = []
  const toasts = []

  const h = (tag, props, children) => ({ tag, props: props || {}, children })
  const ref = (value) => ({ value })
  const computed = (fn) => ({
    get value() {
      return fn()
    },
  })
  const watch = (source, cb, opts) => {
    if (opts?.immediate) cb(source(), [])
  }
  const Teleport = 'Teleport'

  const queue = {
    presetEditDraft: null,
    savedQueuePresets: [
      {
        id: 'p1',
        name: '測試佇列',
        createdAt: '2026-01-01T00:00:00Z',
        settings: {
          autoPlayNext: true,
          skipOnFailure: true,
          playSegmentsOnly: false,
          randomSegmentPlayback: false,
        },
        items: [
          {
            id: 'i1',
            avid: 'AAA-001',
            title: '第一部',
            hasVideo: true,
            segments: [{ startSeconds: 10, endSeconds: 20 }],
          },
          {
            id: 'i2',
            avid: 'BBB-002',
            title: '第二部',
            hasVideo: true,
            segments: [],
          },
        ],
      },
    ],
    updateSavedQueuePreset(payload) {
      savedPayload = payload
      return payload
    },
    reloadPresetEditDraftFromStore(id) {
      reloadedId = id
    },
  }

  const setup = createSavedQueueEditorSetup({
    h,
    ref,
    computed,
    watch,
    Teleport,
    usePlaybackQueueStore: () => queue,
    useToastStore: () => ({
      warning: (m) => toasts.push(['w', m]),
      info: (m) => toasts.push(['i', m]),
      success: (m) => toasts.push(['s', m]),
      error: (m) => toasts.push(['e', m]),
    }),
    resourceApi: { getMetadata: async () => ({ data: { user_note: '' } }) },
  })

  const render = setup({ show: true, presetId: 'p1' }, { emit: (e, v) => emitted.push([e, v]) })

  // Starts collapsed: no segment inputs rendered initially
  let tree = render()
  assert.equal(findNodes(tree, (n) => n.props?.class === 'sqe-segments').length, 0)
  const countBtns = findNodes(
    tree,
    (n) => Array.isArray(n.props?.class) && n.props.class.includes('sqe-count-btn')
  )
  assert.equal(countBtns.length, 2)

  // Expand first item
  countBtns[0].props.onClick()
  tree = render()
  assert.equal(findNodes(tree, (n) => n.props?.class === 'sqe-segments').length, 1)

  // Toggle playSegmentsOnly switch
  const switches = findNodes(tree, (n) => n.props?.role === 'switch')
  assert.equal(switches.length, 4)
  switches[0].props.onClick({ stopPropagation() {} })
  tree = render()
  const updatedSwitches = findNodes(tree, (n) => n.props?.role === 'switch')
  assert.equal(updatedSwitches[0].props['aria-checked'], 'true')

  // Save draft
  const saveBtn = findNodes(tree, (n) => n.props?.class === 'sqe-btn sqe-btn--primary')[0]
  await saveBtn.props.onClick()
  assert.equal(savedPayload.name, '測試佇列')
  assert.equal(savedPayload.settings.playSegmentsOnly, true)
  assert.equal(savedPayload.items[0].segments.length, 1)
  assert.equal(reloadedId, 'p1')
  assert.equal(
    emitted.some(([e]) => e === 'saved'),
    true
  )
  assert.equal(
    emitted.some(([e, v]) => e === 'update:show' && v === false),
    true
  )
  assert.equal(
    toasts.some(([k]) => k === 's'),
    true
  )
})
