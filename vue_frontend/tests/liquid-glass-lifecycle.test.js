import test from 'node:test'
import assert from 'node:assert/strict'
import { installLiquidGlassButtons } from '../insights-addon/liquid-glass-buttons.js'

// The packaged host installs the addon before Vue replaces the contents of #app.
function environment(t) {
  const app = {
    appendChild(node) {
      this.child = node
    },
  }
  const body = {
    appendChild(node) {
      this.child = node
    },
  }
  const doc = {
    documentElement: { dataset: {}, classList: { contains: () => false } },
    body,
    getElementById: (id) => (id === 'app' ? app : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement() {
      const button = new EventTarget()
      button.setAttribute = (key, value) => {
        button[key] = value
      }
      const label = {}
      button.querySelector = () => label
      button.remove = () => {
        if (body.child === button) delete body.child
      }
      return button
    },
  }
  const win = new EventTarget()
  const previous = globalThis.MutationObserver
  let notify
  globalThis.MutationObserver = class {
    constructor(callback) {
      notify = callback
    }
    observe() {}
    disconnect() {}
  }
  t.after(() => {
    if (previous) globalThis.MutationObserver = previous
    else delete globalThis.MutationObserver
  })
  return { win, doc, app, notify: (records) => notify(records) }
}

test('the same toggle follows the mounted navigation even when glass is off', (t) => {
  const { win, doc, notify } = environment(t)
  win.innerWidth = 1024
  const dock = () => ({
    prepend(button) {
      button.parentElement = this
      button.isConnected = true
    },
  })
  const sidebar = dock()
  const mobile = dock()
  const titlebar = dock()
  let desktop = null
  let mounted = false
  doc.querySelector = (selector) => {
    if (selector === '.desktop-titlebar-right') return desktop
    if (selector === '.mobile-topbar-actions') return mobile
    if (selector === '#app .sidebar' && mounted) return sidebar
    return null
  }
  const stop = installLiquidGlassButtons({ win, doc })
  t.after(stop)
  const toggle = doc.body.child
  toggle.dispatchEvent(new Event('click'))
  mounted = true
  notify([{ type: 'childList', target: doc.body }])
  assert.equal(toggle.parentElement, sidebar)
  desktop = titlebar
  win.dispatchEvent(new Event('resize'))
  assert.equal(toggle.parentElement, titlebar)
  doc.documentElement.classList.contains = (name) => name === 'desktop-chrome-hidden'
  notify([{ type: 'attributes', target: doc.documentElement, attributeName: 'class' }])
  assert.equal(toggle.parentElement, sidebar)
  doc.documentElement.classList.contains = () => false
  win.innerWidth = 375
  win.dispatchEvent(new Event('resize'))
  assert.equal(toggle.parentElement, mobile)
  win.innerWidth = 1024
  doc.documentElement.dataset.layout = 'mobile'
  win.dispatchEvent(new Event('resize'))
  assert.equal(toggle.parentElement, mobile)
  delete doc.documentElement.dataset.layout
  notify([{ type: 'attributes', target: doc.documentElement, attributeName: 'data-layout' }])
  assert.equal(toggle.parentElement, titlebar)
  assert.equal(toggle['aria-pressed'], 'false')
})

test('the global control survives Vue mounting and can disable glass', (t) => {
  const { win, doc, app } = environment(t)
  const stop = installLiquidGlassButtons({ win, doc })
  t.after(stop)
  delete app.child
  const toggle = doc.body.child
  assert.equal(toggle?.id, 'nyxia-liquid-glass-toggle')
  toggle.dispatchEvent(new Event('click'))
  assert.equal(win.__nyxiaLiquidGlass.isEnabled(), false)
  assert.equal(toggle['aria-pressed'], 'false')
})

test('clearing preferences in another window restores the default without writing it back', (t) => {
  const { win, doc } = environment(t)
  let value = '0'
  win.localStorage = {
    getItem: () => value,
    setItem: (_, next) => {
      value = next
    },
  }
  t.after(installLiquidGlassButtons({ win, doc, showToggle: false }))
  assert.equal(win.__nyxiaLiquidGlass.isEnabled(), false)
  value = null
  win.dispatchEvent(Object.assign(new Event('storage'), { key: null }))
  assert.equal(win.__nyxiaLiquidGlass.isEnabled(), true)
  assert.equal(value, null)
})

test('blocked localStorage does not prevent setup, switching or teardown', (t) => {
  const { win, doc } = environment(t)
  Object.defineProperty(win, 'localStorage', {
    get() {
      throw new DOMException('Blocked by browser', 'SecurityError')
    },
  })
  const stop = installLiquidGlassButtons({ win, doc, showToggle: false })
  assert.equal(win.__nyxiaLiquidGlass.isEnabled(), true)
  assert.equal(win.__nyxiaLiquidGlass.toggle(), false)
  stop()
  assert.equal(win.__nyxiaLiquidGlass, undefined)
})

test('without a renderer the original navigation and input styles remain enabled', async (t) => {
  const { win, doc } = environment(t)
  const stop = installLiquidGlassButtons({ win, doc })
  t.after(stop)
  await Promise.resolve()
  assert.equal(win.__nyxiaLiquidGlass.isEnabled(), true)
  assert.equal(doc.documentElement.dataset.nyxiaLiquidGlass, 'off')
  assert.equal(win.__nyxiaLiquidGlass.getStats().activeSurfaces, 0)
  assert.match(doc.body.child.querySelector('.nyxia-glass-toggle-label').textContent, /無法使用/)
  doc.body.child.dispatchEvent(new Event('click'))
  assert.equal(win.__nyxiaLiquidGlass.isEnabled(), false)
})
