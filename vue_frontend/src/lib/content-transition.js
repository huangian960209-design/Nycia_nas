// Only cancel effects started here. A view may also have its own refresh or glass animation.
const running = new WeakMap()

export function cancelContentTransition(element) {
  running.get(element)?.cancel()
  running.delete(element)
}

function enter(element, frames) {
  if (!element?.animate) return
  cancelContentTransition(element)
  const win = element.ownerDocument.defaultView
  if (win.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const style = win.getComputedStyle(element.ownerDocument.documentElement)
  // The production CSS optimizer shortens 220ms to .22s.
  const time = style.getPropertyValue('--duration-normal').trim()
  const duration = Number.parseFloat(time) * (time.endsWith('ms') ? 1 : 1000)
  const animation = element.animate(frames, {
    duration: duration >= 0 ? duration : 220,
    easing: style.getPropertyValue('--ease-standard').trim() || 'ease-out',
  })
  running.set(element, animation)
  animation.onfinish = () => {
    if (running.get(element) === animation) running.delete(element)
  }
}

export function animatePanel(element) {
  enter(element, [
    { opacity: 0.2, transform: 'translateY(6px)' },
    { opacity: 1, transform: 'none' },
  ])
}

// Both embedded views put their panels after the navigation rows. Vue runs
// updated after swapping the children, including tabs that reuse the same section.
export const vPanelMotion = {
  updated(root, { value, oldValue }) {
    if (value === oldValue) return
    root.querySelectorAll(':scope > nav ~ :not(nav)').forEach(animatePanel)
  },
}

function animateDetailTab(to, from, doc) {
  if (!/^\/(actors|genres)\/[^/]+\/?$/.test(to.path)) return
  const tab = to.query?.tab || 'local'
  if (tab === (from.query?.tab || 'local') || !['local', 'external'].includes(tab)) return

  // In the preserved host the two v-show panels follow the bordered tab row.
  const page = doc.querySelector('main.main-content > :first-child')
  const local = page?.querySelector(':scope > div.border-b + div')
  const external = local?.nextElementSibling
  if (!external) return
  cancelContentTransition(tab === 'external' ? local : external)
  animatePanel(tab === 'external' ? external : local)
}

export function animateReusedPage(to, from, failure, doc = document) {
  if (failure) return
  if (to.path === from.path) return animateDetailTab(to, from, doc)
  const page = doc.querySelector('main.main-content > :first-child')
  if (!page) return
  const component = to.matched.at(-1)?.components?.default
  if (!component || component !== from.matched.at(-1)?.components?.default) {
    // Allow a fast switch to another view to start its native leave immediately.
    cancelContentTransition(page)
    return
  }

  // Vue's out-in transition skips reused views. A fade preserves fixed overlays,
  // sticky tools and the photo wall's viewport measurements.
  if (!page.matches('.page-enter-active, .page-leave-active')) {
    enter(page, [{ opacity: 0.2 }, { opacity: 1 }])
  }
}
