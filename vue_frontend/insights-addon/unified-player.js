// Mounts the single UnifiedPlayerControls / UnifiedSeekBar inside preserved host players.
import { createApp, h as vueH, reactive } from 'vue'
import UnifiedPlayerControls from '../src/components/UnifiedPlayerControls.vue'

const hostMarkerRegistry = new WeakMap()

function getOrCreateMarkerState(host) {
  if (!host || typeof host !== 'object') return null
  let entry = hostMarkerRegistry.get(host)
  if (!entry) {
    entry = reactive({
      markers: [],
      pendingRange: null,
      pinVisible: false,
      rangeAdjustable: false,
      onMarkerSeek: null,
      onAdjustRange: null,
      onAdjustPendingStart: null,
    })
    hostMarkerRegistry.set(host, entry)
  }
  return entry
}

function clearMarkerState(host) {
  const entry = host && typeof host === 'object' ? hostMarkerRegistry.get(host) : null
  if (!entry) return
  entry.markers = []
  entry.pendingRange = null
  entry.pinVisible = false
  entry.rangeAdjustable = false
  entry.onMarkerSeek = null
  entry.onAdjustRange = null
  entry.onAdjustPendingStart = null
}

function resolveHost(raw) {
  if (!raw) return null
  if (typeof HTMLElement !== 'undefined' && raw instanceof HTMLElement) return raw
  if (typeof raw === 'object' && 'value' in raw) {
    const inner = raw.value
    return typeof HTMLElement !== 'undefined' && inner instanceof HTMLElement ? inner : null
  }
  return null
}

/**
 * Replaces ProgressScrubPreviewOverlay.setup in the preserved host bundle.
 * Renders a single UnifiedPlayerControls instance merging overlay props and marker bridge state.
 */
export function createUnifiedOverlaySetup({ h, ref, watch, onMounted, onBeforeUnmount }) {
  return function setup(props) {
    const mountRef = ref(null)
    let subApp = null
    let markerState = null

    const state = reactive({
      videoRef: null,
      hostRef: null,
      streamUrl: '',
      duration: 0,
      previewEnabled: true,
    })

    function syncProps() {
      const host = resolveHost(props.hostRef)
      state.videoRef = props.videoRef ?? null
      state.hostRef = host
      state.streamUrl = String(props.streamUrl || '')
      state.duration = Number(props.duration) || 0
      state.previewEnabled = props.enabled !== false
      if (host) markerState = getOrCreateMarkerState(host)
    }

    const stopWatch = watch(
      () => [props.videoRef, props.hostRef, props.streamUrl, props.duration, props.enabled],
      syncProps,
      { immediate: true, flush: 'sync' }
    )

    onMounted(() => {
      syncProps()
      const el = mountRef.value
      if (!el) return
      subApp = createApp({
        setup() {
          return () => {
            const activeHost = state.hostRef
            const markers = activeHost ? markerState || getOrCreateMarkerState(activeHost) : null
            return vueH(UnifiedPlayerControls, {
              videoRef: state.videoRef,
              hostRef: activeHost,
              streamUrl: state.streamUrl,
              duration: state.duration,
              previewEnabled: state.previewEnabled,
              markers: markers?.markers || [],
              pendingRange: markers?.pendingRange ?? null,
              pinVisible: Boolean(markers?.pinVisible),
              rangeAdjustable: Boolean(markers?.rangeAdjustable),
              onSeek: (seconds) => {
                if (typeof markers?.onMarkerSeek === 'function') {
                  markers.onMarkerSeek(seconds)
                }
              },
              onAdjustRange: (payload) => {
                if (typeof markers?.onAdjustRange === 'function') {
                  markers.onAdjustRange(payload)
                }
              },
              onAdjustPendingStart: (seconds) => {
                if (typeof markers?.onAdjustPendingStart === 'function') {
                  markers.onAdjustPendingStart(seconds)
                }
              },
            })
          }
        },
      })
      subApp.mount(el)
    })

    onBeforeUnmount(() => {
      stopWatch?.()
      if (subApp) {
        subApp.unmount()
        subApp = null
      }
      markerState = null
    })

    return () => h('div', { ref: mountRef, class: 'nyxia-unified-player-mount' })
  }
}

/**
 * Replaces VideoTimestampMarkerBar.setup in the preserved host bundle.
 * Renders zero DOM; forwards markers and range editing events to the shared host registry.
 */
export function createTimestampMarkerBridgeSetup({ watch, onBeforeUnmount }) {
  return function setup(props, { emit }) {
    let lastHost = null

    function syncMarkers() {
      const host = resolveHost(props.hostRef)
      if (lastHost && lastHost !== host) {
        clearMarkerState(lastHost)
      }
      lastHost = host
      if (!host) return
      const entry = getOrCreateMarkerState(host)
      if (!entry) return
      entry.markers = Array.isArray(props.markers) ? props.markers : []
      entry.pendingRange = props.pendingRange ?? null
      entry.pinVisible = Boolean(props.pinVisible)
      entry.rangeAdjustable = Boolean(props.rangeAdjustable)
      entry.onMarkerSeek = (seconds) => emit('seek', seconds)
      entry.onAdjustRange = (payload) => emit('adjust-range', payload)
      entry.onAdjustPendingStart = (seconds) => emit('adjust-pending-start', seconds)
    }

    const stopWatch = watch(
      () => [
        props.hostRef,
        props.markers,
        props.pendingRange,
        props.pinVisible,
        props.rangeAdjustable,
        props.duration,
        props.currentTime,
      ],
      syncMarkers,
      { immediate: true, deep: true, flush: 'sync' }
    )

    onBeforeUnmount(() => {
      stopWatch?.()
      if (lastHost) {
        clearMarkerState(lastHost)
        lastHost = null
      }
    })

    return () => null
  }
}

/**
 * Mounts UnifiedPlayerControls on standalone <video> containers (e.g., XVideoDetailView).
 */
export function mountStandaloneUnifiedPlayer(video, host) {
  if (!video || !host) return () => {}
  if (host.querySelector('.nyxia-unified-player-mount')) return () => {}
  const prevPosition = host.style.position
  const computedPos = typeof getComputedStyle === 'function' ? getComputedStyle(host).position : ''
  if (computedPos === 'static') {
    host.style.position = 'relative'
  }
  const holder = document.createElement('div')
  holder.className = 'nyxia-unified-player-mount'
  host.appendChild(holder)

  const state = reactive({
    streamUrl: String(video.currentSrc || video.src || ''),
    duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0,
  })

  function syncMedia() {
    state.streamUrl = String(video.currentSrc || video.src || '')
    state.duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
  }

  video.addEventListener('loadstart', syncMedia)
  video.addEventListener('loadedmetadata', syncMedia)
  video.addEventListener('durationchange', syncMedia)

  const app = createApp({
    setup() {
      return () =>
        vueH(UnifiedPlayerControls, {
          videoRef: video,
          hostRef: host,
          streamUrl: state.streamUrl,
          duration: state.duration,
          previewEnabled: true,
        })
    },
  })
  app.mount(holder)

  return () => {
    video.removeEventListener('loadstart', syncMedia)
    video.removeEventListener('loadedmetadata', syncMedia)
    video.removeEventListener('durationchange', syncMedia)
    app.unmount()
    holder.remove()
    if (computedPos === 'static') {
      host.style.position = prevPosition
    }
  }
}
