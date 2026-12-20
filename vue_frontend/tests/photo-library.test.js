import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { test } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { computed, h, nextTick, ref, watch } from 'vue'
import { photoApi } from '../photo-library/api.js'
import { masonry, columnCount, visibleTiles } from '../photo-library/layout.js'
import { mergePhotos } from '../photo-library/paging.js'
import { buildPhotoBridge, patchPhotoEntry } from '../../desktop/scripts/photo-library-adapter.mjs'

test('leaving photos keeps density by route without collecting loaded rows, tags or albums', async (t) => {
  // Load the component without a CSS loader or browser-only globals on Node 18.
  const file = new URL('../photo-library/index.js', import.meta.url)
  const source = readFileSync(file, 'utf8')
    .replace("import './style.css'", '')
    .replace(
      /from ['"](\.\/[^'"]+\.js)['"]/g,
      (_, target) => `from '${new URL(target, file).href}'`
    )
  const { createPhotoLibrary } = await import(
    'data:text/javascript;base64,' +
      Buffer.from("import { webcrypto as crypto } from 'node:crypto'\n" + source).toString('base64')
  )
  // Node's EventTarget needs an options object to remove a capturing listener.
  globalThis.window = new (class extends EventTarget {
    removeEventListener(type, listener, options) {
      super.removeEventListener(type, listener, options === true ? { capture: true } : options)
    }
  })()
  globalThis.IntersectionObserver = globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  t.after(() => {
    delete globalThis.window
    delete globalThis.IntersectionObserver
    delete globalThis.ResizeObserver
  })
  let requests = 0
  t.mock.method(photoApi, 'list', async () => ({
    data: { items: [{ id: ++requests, width: 10, height: 10 }], tags: ['tag'], albums: ['album'] },
    pagination: { total: 1 },
  }))
  const route = { path: '/photos', query: {} }
  let mount, unmount, density, leaving
  const reads = []
  const gallery = createPhotoLibrary({
    computed,
    nextTick,
    watch,
    ref(initial) {
      const state = ref(initial)
      if (!Array.isArray(initial)) return state
      return {
        get value() {
          if (leaving) reads.push(state.value)
          return state.value
        },
        set value(next) {
          state.value = next
        },
      }
    },
    h(type, props, children) {
      if (props?.['aria-label'] === '縮圖密度') density = props
      return h(type, props, children)
    },
    useRoute: () => route,
    useRouter: () => ({}),
    onMounted: (fn) => (mount = fn),
    onBeforeUnmount: (fn) => (unmount = fn),
    SearchBar: 'search-bar',
    CustomSelect: 'custom-select',
    ConfirmDialog: 'confirm-dialog',
  })
  async function visit(path, expected, change, logout = false) {
    route.path = path
    const render = gallery.setup()
    try {
      await mount()
      await nextTick()
      render()
      assert.equal(density.modelValue, expected)
      if (change) density['onUpdate:modelValue'](change)
      if (logout) {
        const detail = { config: { url: '/auth/logout' } }
        window.dispatchEvent(Object.assign(new Event('nassav:insights:api'), { detail }))
      }
    } finally {
      leaving = true
      unmount()
      leaving = false
    }
  }
  await visit('/photos', 'normal', 'compact')
  await visit('/photos/favorites', 'normal', 'large')
  await visit('/photos', 'compact', undefined, true)
  await visit('/photos/favorites', 'normal')
  await visit('/photos', 'normal')
  assert.equal(requests, 5)
  assert.deepEqual(reads, [])
  assert.equal(getEventListeners(window, 'scroll').length, 0)
})

test('photo masonry preserves aspect ratio and packs the shortest column', () => {
  assert.deepEqual(
    [400, 700, 1000, 1400, 1800, 2200].map((width) => columnCount(width)),
    [2, 3, 4, 6, 7, 8]
  )
  const rows = [
    { id: 'a', width: 100, height: 200 },
    { id: 'b', width: 100, height: 100 },
    { id: 'c', width: 100, height: 300 },
  ]
  const { tiles } = masonry(rows, 410)
  assert.equal(tiles[0].height, 398)
  assert.equal(tiles[1].x, 211)
  assert.equal(tiles[2].y, 215)
  assert.equal(tiles[2].x, 211)
  for (const tile of tiles)
    assert.equal(tile.height / tile.width, tile.item.height / tile.item.width)
  assert.deepEqual(
    visibleTiles(tiles, 500, 100, 0).map((tile) => tile.item.id),
    ['c']
  )
})

for (const count of [3, 48, 200, 1000]) {
  test(`infinite gallery packs ${count} photos without duplicates or moving existing tiles`, () => {
    const input = Array.from({ length: count }, (_, id) => ({
      id: String(id),
      width: 400,
      height: [200, 600, 900][id % 3],
    }))
    let loaded = []
    for (let offset = 0; offset < count; offset += 48) {
      const before = masonry(loaded, 1200).tiles
      const batch = input.slice(offset, offset + 48)
      loaded = mergePhotos(loaded, [...batch, ...batch])
      const after = masonry(loaded, 1200).tiles
      assert.deepEqual(after.slice(0, before.length), before)
    }
    assert.deepEqual(
      loaded.map((item) => item.id),
      input.map((item) => item.id)
    )
    const layout = masonry(loaded, 1200)
    assert.ok(visibleTiles(layout.tiles, 0, 800).length <= 48)
    assert.equal(
      masonry(input.slice(0, 3), 1800).tiles[0].width,
      masonry(input, 1800).tiles[0].width
    )
  })
}

const root = fileURLToPath(new URL('../../', import.meta.url))
const packages = path.join(root, 'vue_frontend/node_modules/.pnpm')
const require = createRequire(import.meta.url)
const { parse } = require(
  path.join(
    packages,
    readdirSync(packages).find((name) => name.startsWith('@babel+parser@')),
    'node_modules/@babel/parser'
  )
)
const compiler = require(
  path.join(
    packages,
    readdirSync(packages).find((name) => name.startsWith('@vue+compiler-sfc@')),
    'node_modules/@vue/compiler-sfc'
  )
)
const baseline = path.join(root, 'desktop/build/native-runtime/frontend/dist')
const exists = (() => {
  try {
    return readFileSync(path.join(baseline, 'insights-base-index.html'), 'utf8')
  } catch {
    return null
  }
})()

test(
  'photo shell integration compiles shared search and cycles all three libraries',
  { skip: !exists && 'Preserved sidebar base unavailable' },
  () => {
    const entry = exists.match(/src="\/assets\/([^"?]+\.js)"/)[1]
    const source = readFileSync(path.join(baseline, 'assets', entry), 'utf8')
    const patched = patchPhotoEntry(source, { parse, bridge: 'PhotoLibrary.js' })
    assert.ok(patched.includes('const modes=["resources","x","photos"]'))
    assert.ok(patched.includes('"/photos/favorites"'))
    assert.ok(patched.includes('path:"/x"'))
    assert.throws(() =>
      patchPhotoEntry(source.replace('function ye(){if(sw()', 'function ye(){if(other()'), {
        parse,
        bridge: 'PhotoLibrary.js',
      })
    )
    const bridge = buildPhotoBridge({
      compiler,
      parse,
      searchSource: readFileSync(
        path.join(root, 'vue_frontend/src/components/ResourceSearchBar.vue'),
        'utf8'
      ),
      entry,
      entryCode: source,
      pagination: 'ResourcePagination.js',
      photoUrl: '/photos.js',
    })
    assert.ok(bridge.includes('SearchBar:PhotoSearchBar'))
    assert.ok(!bridge.includes('from "vue"'))
    assert.ok(bridge.includes('searchOnly'))
    parse(bridge, { sourceType: 'module' })
  }
)
