import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  animateReusedPage,
  animatePanel,
  cancelContentTransition,
  vPanelMotion,
} from '../src/lib/content-transition.js'

function surface({ reduced = false, duration = '' } = {}) {
  const animations = []
  const element = {
    ownerDocument: {
      defaultView: {
        matchMedia: () => ({ matches: reduced }),
        getComputedStyle: () => ({
          getPropertyValue: (name) => (name === '--duration-normal' ? duration : ''),
        }),
      },
    },
    matches: () => false,
    animate(frames, options) {
      const animation = {
        frames,
        options,
        cancel() {
          this.cancelled = true
        },
      }
      animations.push(animation)
      return animation
    },
  }
  return { element, animations }
}

const photos = {}
const route = (path, component = photos) => ({
  path,
  matched: [{ components: { default: component } }],
})

test('a reused route fades without moving fixed controls or stacking animations', () => {
  const { element, animations } = surface()
  const doc = { querySelector: () => element }
  animateReusedPage(route('/photos/recent'), route('/photos'), undefined, doc)
  animateReusedPage(route('/photos/favorites'), route('/photos/recent'), undefined, doc)
  assert.equal(animations.length, 2)
  assert.equal(animations[0].cancelled, true)
  assert.deepEqual(Object.keys(animations[1].frames[0]), ['opacity'])
  assert.equal(animations[1].frames.at(-1).opacity, 1)
  assert.equal(animations[1].options.duration, 220)
  animateReusedPage(route('/x/tags', {}), route('/photos/favorites'), undefined, doc)
  assert.equal(animations[1].cancelled, true, 'release opacity before the native leave transition')
  assert.equal(animations.length, 2)
})

test('only the newly visible actor or genre results animate when switching tabs', () => {
  for (const path of ['/actors/1', '/genres/2']) {
    const local = surface()
    const external = surface()
    const page = surface()
    local.element.nextElementSibling = external.element
    page.element.querySelector = () => local.element
    const doc = { querySelector: () => page.element }
    const initial = route(path)
    const search = { ...initial, query: { tab: 'external' } }
    animateReusedPage(search, initial, undefined, doc)
    assert.equal(external.animations.length, 1)
    assert.equal(local.animations.length, 0)
    animateReusedPage({ ...search, query: { tab: 'external', page: 2 } }, search, undefined, doc)
    assert.equal(external.animations.length, 1)
    animateReusedPage(initial, search, undefined, doc)
    assert.equal(local.animations.length, 1)
    assert.equal(external.animations[0].cancelled, true)
    assert.equal(page.animations.length, 0)
  }
})

test('the host disables competing root fades and only the wizard article moves on step changes', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
  assert.match(read('../insights-addon/settings-style.js'), /content-transition\.css/)
  const css = read('../src/styles/content-transition.css')
  assert.match(css, /fadeIn_0\.5s_ease[^{}]*\{\s*animation: none;/)
  assert.match(css, /prefers-reduced-motion: reduce/)
  assert.match(
    read('../src/components/settings/RemoteSettingsPanel.vue'),
    /v-panel-motion="step" class="remote-wizard"/
  )
})

test('host and embedded CSS times both become milliseconds for the Web Animations API', () => {
  for (const duration of ['0.22s', ' 220ms ']) {
    const { element, animations } = surface({ duration })
    animatePanel(element)
    assert.equal(animations[0].options.duration, 220)
  }
})

test('native page transitions, initial navigation, query updates and failures are left alone', () => {
  const { element, animations } = surface()
  const doc = { querySelector: () => element }
  const to = route('/photos')
  animateReusedPage(to, { path: '/', matched: [] }, undefined, doc)
  animateReusedPage(to, route('/resources', {}), undefined, doc)
  animateReusedPage(to, { ...to, query: { search: 'sun' } }, undefined, doc)
  animateReusedPage(to, route('/photos/recent'), new Error('cancelled'), doc)
  element.matches = () => true
  animateReusedPage(to, route('/photos/recent'), undefined, doc)
  assert.equal(animations.length, 0)
})

test('only changed tabs animate content and a separate refresh can cancel the effect', () => {
  const { element, animations } = surface()
  const root = { querySelectorAll: () => [element] }
  vPanelMotion.updated(root, { value: 'people', oldValue: 'people' })
  assert.equal(animations.length, 0)
  vPanelMotion.updated(root, { value: 'tags', oldValue: 'people' })
  assert.equal(animations.length, 1)
  assert.equal(animations[0].frames[0].transform, 'translateY(6px)')
  cancelContentTransition(element)
  assert.equal(animations[0].cancelled, true)
})

test('reduced motion and unavailable animation APIs keep the normal content visible', () => {
  const { element, animations } = surface({ reduced: true })
  animatePanel(element)
  animateReusedPage(route('/x/tags'), route('/x/creators'), undefined, {
    querySelector: () => element,
  })
  animatePanel(null)
  animatePanel({})
  assert.equal(animations.length, 0)
})
