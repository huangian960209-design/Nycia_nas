import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { fetchFeedPage, mergeResources, unfinished } from '../home-feed/state.js'
import { patchHomeFeed } from '../../desktop/scripts/home-feed-adapter.mjs'

test('feed merges duplicate works while retaining the existing object and action state', () => {
  const item = { avid: 'DEMO-1', rating: 1 }
  const merged = mergeResources([item], [{ avid: 'DEMO-1', rating: 4 }, { avid: 'DEMO-2' }])
  assert.equal(merged.length, 2)
  assert.equal(merged[0], item)
  assert.equal(item.rating, 4)
})

test('continue watching excludes completed, zero-position and absent histories', () => {
  const item = { last_watched_at: '2026-12-04', duration: 100, playback_position_seconds: 30 }
  assert.equal(unfinished(item), true)
  assert.equal(unfinished({ ...item, watched: true }), false)
  assert.equal(unfinished({ ...item, playback_position_seconds: 100 }), false)
  assert.equal(unfinished({ ...item, playback_position_seconds: 0 }), false)
  assert.equal(unfinished({ ...item, last_watched_at: null }), false)
})

test('continue watching preserves mixed server order, card identities and page boundaries', async () => {
  const calls = []
  const av = {
    avid: 'AV-1',
    last_watched_at: '2026-12-04T00:00:00.200Z',
    playback_position_seconds: 10,
  }
  const x = {
    media_kind: 'x',
    id: 7,
    file_exists: true,
    last_watched_at: 1796342400,
    playback_position_seconds: 4,
  }
  const api = {
    async getList(query) {
      calls.push(query)
      return {
        data: query.page === 1 ? [x, av] : [{ ...x, id: 8, file_exists: false }],
        pagination: { total: 11, feed: 'continue' },
      }
    },
  }
  const xApi = { list: () => assert.fail('mixed pages already include X videos') }
  const first = await fetchFeedPage(api, 'continue', 1, xApi)
  const last = await fetchFeedPage(api, 'continue', 2, xApi)
  assert.equal(calls[0].feed, 'continue')
  assert.equal(calls[0].sort_by, 'last_watched_time')
  assert.equal(calls[0].watched, false)
  assert.equal(calls[0].page_size, 10)
  assert.equal(calls[1].page, 2)
  assert.deepEqual(first.items, [{ ...x, avid: 'x:7', feedType: 'x', has_video: true }, av])
  assert.equal(first.more, true)
  assert.equal(last.items[0].avid, 'x:8')
  assert.equal(last.items[0].has_video, false)
  assert.equal(last.more, false)
})

test('continue watching keeps both sources when a previous backend ignores the feed option', async () => {
  const progress = { last_watched_at: 1796342400, playback_position_seconds: 10 }
  const api = {
    getList: async () => ({ data: [{ ...progress, avid: 'AV-1' }], pagination: { total: 1 } }),
  }
  const xApi = {
    async list(params) {
      assert.deepEqual(params, { page: 1, page_size: 10 })
      return {
        data: [
          { ...progress, id: 4 },
          { ...progress, id: 5, watched: true },
        ],
        pagination: { total: 12 },
      }
    },
  }
  const result = await fetchFeedPage(api, 'continue', 1, xApi)
  assert.deepEqual(
    result.items.map((item) => item.avid),
    ['AV-1', 'x:4']
  )
  assert.equal(result.more, true)
})

test('favorites combines existing favorite and high-rating filters without losing pagination', async () => {
  const params = []
  const api = {
    async getList(query) {
      params.push(query)
      return {
        data: [{ avid: 'DEMO-1', rating: 4 }],
        pagination: { total: query.is_favorite ? 1 : 23 },
      }
    },
  }
  const page = await fetchFeedPage(api, 'favorite', 1)
  assert.equal(page.items.length, 1)
  assert.equal(page.more, true)
  assert.equal(params[0].is_favorite, true)
  assert.equal(params[1].min_rating, 3)
  assert.equal(params[0].page_size, 10)
})

test('latest feed keeps mixed page order and counts X videos exactly once', async () => {
  const x = { id: 1, media_kind: 'x', file_exists: false, watched: true }
  const av = { avid: 'AV-1', metadata_create_time: null }
  const calls = []
  const api = {
    async getList(query) {
      calls.push(query)
      return {
        data: query.page === 1 ? [x, av] : [{ ...x, id: 2 }],
        pagination: { feed: 'added', total: 11 },
      }
    },
  }
  const xApi = { list: () => assert.fail('X videos are already included') }
  const first = await fetchFeedPage(api, 'added', 1, xApi)
  const last = await fetchFeedPage(api, 'added', 2, xApi)
  assert.deepEqual(calls[0], {
    page: 1,
    page_size: 10,
    order: 'desc',
    sort_by: 'metadata_create_time',
    feed: 'added',
  })
  assert.equal(calls[1].page, 2)
  assert.deepEqual(first.items, [{ ...x, avid: 'x:1', feedType: 'x', has_video: false }, av])
  assert.equal(first.total, 11)
  assert.equal(first.more, true)
  assert.equal(last.items[0].avid, 'x:2')
  assert.equal(last.more, false)
})

test('latest feed preserves both sources and totals on an older backend', async () => {
  const api = {
    getList: async () => ({ data: [{ avid: 'AV-1' }], pagination: { total: 1 } }),
  }
  const xApi = {
    async list({ page, page_size }) {
      assert.equal(page_size, 10)
      return { data: [{ id: page, watched: true }], pagination: { total: 11 } }
    },
  }
  const first = await fetchFeedPage(api, 'added', 1, xApi)
  assert.deepEqual(
    first.items.map((item) => item.avid),
    ['AV-1', 'x:1']
  )
  assert.equal(first.total, 12)
  assert.equal(first.more, true)
  const second = await fetchFeedPage(api, 'added', 2, xApi)
  assert.deepEqual(
    second.items.map((item) => item.avid),
    ['x:2']
  )
  assert.equal(second.more, false)
})

test('latest feed uses the existing paged resource endpoint and total', async () => {
  const api = {
    async getList(params) {
      assert.equal(params.sort_by, 'metadata_create_time')
      assert.equal(params.page, 2)
      return { data: [{ avid: 'DEMO-11' }], pagination: { total: 11 } }
    },
  }
  assert.deepEqual(await fetchFeedPage(api, 'added', 2), {
    items: [{ avid: 'DEMO-11' }],
    more: false,
    total: 11,
  })
})

const packages = fileURLToPath(new URL('../node_modules/.pnpm/', import.meta.url))
const parser = readdirSync(packages).find((name) => name.startsWith('@babel+parser@'))
const require = createRequire(import.meta.url)
const { parse } = require(path.join(packages, parser, 'node_modules/@babel/parser'))
const names = 's z C c m q B R u r M aU E a2 k T G a p f'.split(' ')
const entryCode = `const bridge={updateStatus:1,submitDownload:1};export{${names.map((name) => `bridge as ${name}`).join(',')}}`
const fixture = `import {s as h} from './index-base.js';import {R as Card} from './ResourceCard-base.js';
const Queue={__name:"DownloadQueueMini"};const Home={__name:"HomeView"};export{Home as default};`

test('home adapter changes only the home export and shares the host runtime and actions', () => {
  const patched = patchHomeFeed(fixture, {
    parse,
    entryCode,
    collectionFile: 'AddToCollectionMenu-base.js',
    homeUrl: '/insights-addon/home.js',
  })
  parse(patched, { sourceType: 'module' })
  assert.ok(patched.includes('const Home={__name:"HomeView"}'))
  assert.ok(patched.includes('ResourceCard:Card,DownloadQueueMini:Queue'))
  assert.ok(patched.includes('export {__homeFeed as default}'))
  assert.ok(!patched.includes('addRoute'))
  assert.throws(() => patchHomeFeed('export default {}', { parse, entryCode }), /safely identify/)
  assert.throws(
    () => patchHomeFeed(fixture, { parse, entryCode: 'export const s=1' }),
    /safely identify/
  )
})

test('cover strategy protects unusual aspect ratios and avoids upscaling small images', async () => {
  const { coverPresentation } = await import('../home-feed/media.js')
  assert.equal(coverPresentation(1700, 1000), 'cover')
  assert.equal(coverPresentation(2400, 800), 'contain')
  assert.equal(coverPresentation(1000, 1600), 'contain')
  assert.equal(coverPresentation(640, 360), 'low-resolution')
  assert.equal(coverPresentation(1700, 1000, true), 'contain')
  assert.equal(coverPresentation(900, 750), 'cover')
  assert.equal(coverPresentation(1600, 800), 'cover')
  assert.equal(coverPresentation(0, 0), 'cover')
})

test('random feed visits every page once and a new session produces a new order', async () => {
  const { createRandomFeed } = await import('../home-feed/state.js')
  const calls = []
  const resources = Array.from({ length: 23 }, (_, index) => ({ avid: `R-${index}` }))
  const api = {
    async getList({ page, page_size }) {
      calls.push(page)
      assert.equal(page_size, 10)
      return { data: resources.slice((page - 1) * 10, page * 10), pagination: { total: 23 } }
    },
  }
  async function collect(next) {
    const items = []
    let response
    do {
      response = await next()
      items.push(...response.items)
    } while (response.more)
    assert.deepEqual(await next(), { items: [], more: false, total: 23 })
    return items.map((item) => item.avid)
  }
  const first = await collect(createRandomFeed(api, () => 0))
  assert.deepEqual([...calls].sort(), [1, 2, 3])
  const second = await collect(createRandomFeed(api, () => 0.999))
  assert.equal(new Set(first).size, 23)
  assert.deepEqual([...first].sort(), resources.map((item) => item.avid).sort())
  assert.notDeepEqual(first, second)
})

test('random feed retries the same page after a network failure', async () => {
  const { createRandomFeed } = await import('../home-feed/state.js')
  let failed = false
  const calls = []
  const next = createRandomFeed(
    {
      async getList({ page }) {
        calls.push(page)
        if (page === 2 && !failed) {
          failed = true
          throw new Error('offline')
        }
        return { data: [{ avid: String(page) }], pagination: { total: 20 } }
      },
    },
    () => 0
  )
  await assert.rejects(next(), /offline/)
  assert.deepEqual((await next()).items, [{ avid: '2' }])
  assert.deepEqual((await next()).items, [{ avid: '1' }])
  assert.deepEqual(calls, [1, 2, 2])
})

test('refresh image preload deduplicates URLs and tolerates failures and timeouts', async () => {
  const { preloadImages } = await import('../home-feed/media.js')
  const requests = []
  class FakeImage {
    set src(url) {
      requests.push(url)
      if (url === 'ok') queueMicrotask(() => this.onload?.())
      if (url === 'failed') queueMicrotask(() => this.onerror?.())
    }
  }
  await preloadImages(['ok', 'ok', 'failed', 'stalled', ''], { ImageClass: FakeImage, timeout: 10 })
  assert.deepEqual(requests, ['ok', 'failed', 'stalled'])
})

test('carousel helpers clamp indices, damp edges, lock swipe direction and preload neighbors', async () => {
  const {
    adjacentPreloadUrls,
    applyEdgeDamping,
    clampIndex,
    detectSwipeLock,
    shouldSnapSlide,
    visibleSlideRange,
  } = await import('../home-feed/carousel.js')
  assert.equal(clampIndex(-2, 4), 0)
  assert.equal(clampIndex(9, 4), 3)
  assert.equal(clampIndex(2, 4), 2)
  assert.equal(applyEdgeDamping(100, 0, 4, 0.25), 25)
  assert.equal(applyEdgeDamping(-100, 3, 4, 0.25), -25)
  assert.equal(applyEdgeDamping(-100, 1, 4, 0.25), -100)
  assert.equal(detectSwipeLock(3, 2, 8), null)
  assert.equal(detectSwipeLock(12, 4, 8), 'horizontal')
  assert.equal(detectSwipeLock(4, 12, 8), 'vertical')
  assert.equal(shouldSnapSlide(-100, 400, 0), 1)
  assert.equal(shouldSnapSlide(100, 400, 0), -1)
  assert.equal(shouldSnapSlide(-20, 400, 0), 0)
  assert.equal(shouldSnapSlide(-10, 400, -0.5), 1)
  assert.deepEqual(visibleSlideRange(0, 5), [0, 1])
  assert.deepEqual(visibleSlideRange(2, 5), [1, 3])
  assert.deepEqual(visibleSlideRange(4, 5), [3, 4])
  const items = [
    { media_type: 'photo', id: 'p1', thumbnail_large_url: '/p1.webp' },
    { media_type: 'video', id: 7, has_cover: true },
    { media_type: 'photo', id: 'p3', url: '/p3.jpg' },
  ]
  const xApi = { coverUrl: (id) => `/x/${id}/cover` }
  assert.deepEqual(adjacentPreloadUrls(items, 1, xApi), ['/p1.webp', '/p3.jpg'])
  assert.deepEqual(adjacentPreloadUrls(items, 0, xApi), ['/x/7/cover'])
  assert.deepEqual(adjacentPreloadUrls([items[0]], 0, xApi), [])
})

test('latest feed normalizes server-grouped photo posts alongside AV and X items', async () => {
  const post = {
    media_kind: 'post',
    id: 'post:x:1234567890123456789',
    photo_count: 2,
    video_count: 1,
    media_items: [],
  }
  const api = {
    getList: async () => ({
      data: [post, { avid: 'AV-1' }],
      pagination: { feed: 'added', total: 2 },
    }),
  }
  const page = await fetchFeedPage(api, 'added', 1)
  assert.equal(page.items[0].avid, 'post:x:1234567890123456789')
  assert.equal(page.items[0].feedType, 'post')
  assert.equal(page.items[1].avid, 'AV-1')
})

test('itemAspectRatio clamps extreme photo ratios and falls back for videos', async () => {
  const { itemAspectRatio } = await import('../home-feed/carousel.js')
  assert.equal(itemAspectRatio({ width: 1000, height: 1500 }), 1000 / 1500)
  assert.equal(itemAspectRatio({ width: 300, height: 1000 }), 0.5)
  assert.equal(itemAspectRatio({ width: 3000, height: 1000 }), 2.2)
  assert.equal(itemAspectRatio({ media_type: 'video' }), 1.5)
  assert.equal(itemAspectRatio({ media_type: 'photo' }), 1)
})
