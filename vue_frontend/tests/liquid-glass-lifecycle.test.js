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
    documentElement: { dataset: {} },
    body,
    getElementById: (id) => (id === 'app' ? app : null),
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
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  }
  t.after(() => {
    if (previous) globalThis.MutationObserver = previous
    else delete globalThis.MutationObserver
  })
  return { win, doc, app }
}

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
