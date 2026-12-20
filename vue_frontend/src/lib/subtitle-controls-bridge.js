// Shared bridge between SubtitlePanel and UnifiedPlayerControls across separate Vue roots/chunks.
const BRIDGE_KEY = Symbol.for('nyxia.subtitleControlsBridge')

function getRegistry() {
  if (!globalThis[BRIDGE_KEY]) {
    globalThis[BRIDGE_KEY] = new WeakMap()
  }
  return globalThis[BRIDGE_KEY]
}

function getOrCreateEntry(video) {
  const registry = getRegistry()
  let entry = registry.get(video)
  if (!entry) {
    entry = { snapshot: null, listeners: new Set() }
    registry.set(video, entry)
  }
  return entry
}

export function publishSubtitleControl(video, control) {
  if (!video || typeof video !== 'object') return
  const entry = getOrCreateEntry(video)
  entry.snapshot = {
    options: Array.isArray(control?.options) ? [...control.options] : [],
    selected: String(control?.selected ?? ''),
    select: control?.select,
  }
  for (const listener of entry.listeners) {
    listener(entry.snapshot)
  }
}

export function clearSubtitleControl(video) {
  if (!video || typeof video !== 'object') return
  const registry = getRegistry()
  const entry = registry.get(video)
  if (!entry) return
  entry.snapshot = null
  for (const listener of entry.listeners) {
    listener(null)
  }
  if (entry.listeners.size === 0) {
    registry.delete(video)
  }
}

export function subscribeSubtitleControl(video, listener) {
  if (!video || typeof video !== 'object' || typeof listener !== 'function') {
    return () => {}
  }
  const registry = getRegistry()
  const entry = getOrCreateEntry(video)
  entry.listeners.add(listener)
  listener(entry.snapshot ?? null)
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0 && !entry.snapshot) {
      registry.delete(video)
    }
  }
}

export function getSubtitleControl(video) {
  if (!video || typeof video !== 'object') return null
  return getRegistry().get(video)?.snapshot ?? null
}
