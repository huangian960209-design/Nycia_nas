<script setup>
import { computed, onBeforeUnmount, ref, unref, watch } from 'vue'
import '../styles/unified-player.css'
import UnifiedSeekBar from './UnifiedSeekBar.vue'
import {
  UNIFIED_ZOOM_LEVELS,
  computeBufferedRanges,
  computeZoomViewport,
  findAdjacentJumpTarget,
  findContainingRangeMarker,
  followPlaybackViewport,
  normalizeLoopRange,
  panZoomViewport,
  resolveSeekBarDuration,
  shouldLoopWrap,
} from '../lib/unified-seek-bar.js'
import { formatVideoTime } from '../lib/video-seek.js'
import { subscribeSubtitleControl } from '../lib/subtitle-controls-bridge.js'

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]
const AUTO_HIDE_MS = 2500

const props = defineProps({
  videoRef: { type: [Object, null], default: null },
  hostRef: { type: [Object, null], default: null },
  streamUrl: { type: String, default: '' },
  duration: { type: Number, default: 0 },
  currentTime: { type: Number, default: 0 },
  markers: { type: Array, default: () => [] },
  pendingRange: { type: [Object, null], default: null },
  pinVisible: { type: Boolean, default: false },
  rangeAdjustable: { type: Boolean, default: false },
  previewEnabled: { type: Boolean, default: true },
})

const emit = defineEmits(['seek', 'adjust-range', 'adjust-pending-start'])

const isPaused = ref(true)
const isMuted = ref(false)
const volume = ref(1)
const playbackRate = ref(1)
const liveDuration = ref(0)
const liveCurrentTime = ref(0)
const bufferedRanges = ref([])
const isFullscreen = ref(false)
const pseudoFullscreen = ref(false)
const controlsRootRef = ref(null)
const controlsVisible = ref(true)
const controlsHovered = ref(false)
const isScrubbing = ref(false)
const scrubPreviewTime = ref(0)
const rateMenuOpen = ref(false)
const subtitleMenuOpen = ref(false)
const subtitleOptions = ref([])
const subtitleSelected = ref('')
const isCompact = ref(false)
const pipSupported = ref(false)

// Phase 2 Smart Timeline state
const timelineToolsOpen = ref(false)
const zoomLevel = ref(1)
const viewportStart = ref(0)
const snapEnabled = ref(true)
const loopPointA = ref(null)
const loopPointB = ref(null)

let boundVideo = null
let boundHost = null
let pseudoFullscreenHost = null
let enteredDesktopFullscreen = false
let hideTimer = null
let hostResizeObserver = null
let subtitleSelectFn = null
let unsubscribeSubtitle = null

function resolveElement(source) {
  if (!source) return null
  const value = unref(source)
  if (typeof HTMLElement !== 'undefined' && value instanceof HTMLElement) return value
  if (value && typeof value === 'object' && 'value' in value) {
    const inner = value.value
    return typeof HTMLElement !== 'undefined' && inner instanceof HTMLElement ? inner : null
  }
  return null
}

const effectiveDuration = computed(() => resolveSeekBarDuration(liveDuration.value, props.duration))
const effectiveCurrentTime = computed(() => {
  if (isScrubbing.value) return scrubPreviewTime.value
  return liveCurrentTime.value
})
const formattedCurrentTime = computed(() => formatVideoTime(effectiveCurrentTime.value))
const formattedDuration = computed(() => formatVideoTime(effectiveDuration.value))
const rateLabel = computed(() => `${playbackRate.value}x`)
const shouldShowControls = computed(
  () =>
    controlsVisible.value ||
    isPaused.value ||
    controlsHovered.value ||
    isScrubbing.value ||
    props.pinVisible ||
    rateMenuOpen.value ||
    subtitleMenuOpen.value ||
    timelineToolsOpen.value
)
const hasSubtitleTracks = computed(() => subtitleOptions.value.length > 1)
const subtitleActive = computed(() => Boolean(subtitleSelected.value))
const subtitleButtonTitle = computed(() => {
  if (!subtitleActive.value) return '字幕'
  const current = subtitleOptions.value.find((option) => option.value === subtitleSelected.value)
  return current ? `字幕：${current.label}` : '字幕'
})

const effectiveViewport = computed(() => {
  const dur = effectiveDuration.value
  if (dur <= 0 || zoomLevel.value <= 1) {
    return computeZoomViewport(dur, 1, 0)
  }
  const base = computeZoomViewport(dur, zoomLevel.value, 0)
  return panZoomViewport(base, viewportStart.value)
})

const loopRange = computed(() =>
  normalizeLoopRange(loopPointA.value, loopPointB.value, effectiveDuration.value)
)

const prevMarkerTarget = computed(() =>
  findAdjacentJumpTarget(
    effectiveCurrentTime.value,
    props.markers,
    'prev',
    effectiveDuration.value
  )
)

const nextMarkerTarget = computed(() =>
  findAdjacentJumpTarget(
    effectiveCurrentTime.value,
    props.markers,
    'next',
    effectiveDuration.value
  )
)

const containingRange = computed(() =>
  findContainingRangeMarker(effectiveCurrentTime.value, props.markers, effectiveDuration.value)
)

const canZoomOut = computed(() => zoomLevel.value > UNIFIED_ZOOM_LEVELS[0])
const canZoomIn = computed(
  () => zoomLevel.value < UNIFIED_ZOOM_LEVELS[UNIFIED_ZOOM_LEVELS.length - 1]
)
const hasAnyMarkers = computed(() => Array.isArray(props.markers) && props.markers.length > 0)

const abLoopLabel = computed(() => {
  if (loopRange.value.active) {
    return `循環中 ${formatVideoTime(loopRange.value.a)}–${formatVideoTime(loopRange.value.b)}`
  }
  if (loopRange.value.a != null) {
    return `設終點 B（A ${formatVideoTime(loopRange.value.a)}）`
  }
  return '設循環起點 A'
})

const hasActiveTimelineState = computed(
  () =>
    timelineToolsOpen.value ||
    zoomLevel.value > 1 ||
    loopRange.value.a != null ||
    loopRange.value.active
)

function resetTimelineState() {
  zoomLevel.value = 1
  viewportStart.value = 0
  loopPointA.value = null
  loopPointB.value = null
}

function refreshBufferedRanges() {
  if (!boundVideo) {
    bufferedRanges.value = []
    return
  }
  bufferedRanges.value = computeBufferedRanges(
    boundVideo.buffered,
    effectiveDuration.value,
    effectiveViewport.value
  )
}

function setZoomLevel(level) {
  const dur = effectiveDuration.value
  const next = UNIFIED_ZOOM_LEVELS.includes(level) ? level : 1
  zoomLevel.value = next
  const vp = computeZoomViewport(dur, next, effectiveCurrentTime.value)
  viewportStart.value = vp.start
  refreshBufferedRanges()
  revealControls()
}

function stepZoomLevel(delta) {
  const idx = UNIFIED_ZOOM_LEVELS.indexOf(zoomLevel.value)
  const currentIndex = idx >= 0 ? idx : 0
  const nextIndex = Math.min(UNIFIED_ZOOM_LEVELS.length - 1, Math.max(0, currentIndex + delta))
  setZoomLevel(UNIFIED_ZOOM_LEVELS[nextIndex])
}

function toggleOrResetZoom() {
  setZoomLevel(zoomLevel.value > 1 ? 1 : 2)
}

function onPanViewport(payload) {
  const nextStart =
    payload && typeof payload === 'object' ? payload.startSeconds : Number(payload) || 0
  const vp = panZoomViewport(effectiveViewport.value, nextStart)
  viewportStart.value = vp.start
  refreshBufferedRanges()
  revealControls()
}

function jumpAdjacentMarker(direction) {
  const target = direction === 'prev' ? prevMarkerTarget.value : nextMarkerTarget.value
  if (!target) return
  handleMarkerSeek(target.timeSeconds)
  if (zoomLevel.value > 1) {
    const vp = computeZoomViewport(effectiveDuration.value, zoomLevel.value, target.timeSeconds)
    viewportStart.value = vp.start
    refreshBufferedRanges()
  }
}

function cycleAbLoop() {
  const dur = effectiveDuration.value
  if (dur <= 0) return
  const t = Math.min(dur, Math.max(0, effectiveCurrentTime.value))
  if (loopRange.value.active) {
    loopPointA.value = null
    loopPointB.value = null
  } else if (loopPointA.value == null) {
    loopPointA.value = t
    loopPointB.value = null
  } else {
    loopPointB.value = t
    const normalized = normalizeLoopRange(loopPointA.value, loopPointB.value, dur)
    if (!normalized.active) {
      loopPointB.value = null
    }
  }
  revealControls()
}

function loopCurrentSegment() {
  const seg = containingRange.value
  if (!seg) return
  loopPointA.value = seg.startSeconds
  loopPointB.value = seg.endSeconds
  revealControls()
}

function clearAbLoop() {
  loopPointA.value = null
  loopPointB.value = null
  revealControls()
}

function disableNativeControls(video) {
  if (!video) return
  if (video.controls) video.controls = false
  if (video.hasAttribute?.('controls')) video.removeAttribute('controls')
}

function disableHostNativeControls(host) {
  if (!host?.querySelectorAll) return
  host.querySelectorAll('video').forEach(disableNativeControls)
}

function clearHideTimer() {
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

function scheduleHide() {
  clearHideTimer()
  if (
    isPaused.value ||
    controlsHovered.value ||
    isScrubbing.value ||
    props.pinVisible ||
    rateMenuOpen.value ||
    subtitleMenuOpen.value ||
    timelineToolsOpen.value
  ) {
    controlsVisible.value = true
    return
  }
  hideTimer = setTimeout(() => {
    controlsVisible.value = false
  }, AUTO_HIDE_MS)
}

function revealControls() {
  controlsVisible.value = true
  scheduleHide()
}

function syncFromVideo() {
  const video = boundVideo
  if (!video) return
  isPaused.value = Boolean(video.paused)
  isMuted.value = Boolean(video.muted || video.volume === 0)
  volume.value = Number.isFinite(video.volume) ? video.volume : 1
  playbackRate.value =
    Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1
  const dur = resolveSeekBarDuration(video.duration, props.duration)
  liveDuration.value = dur
  if (!isScrubbing.value) {
    liveCurrentTime.value = Math.max(0, Number(video.currentTime) || 0)
  }
  bufferedRanges.value = computeBufferedRanges(video.buffered, dur, effectiveViewport.value)
  pipSupported.value = Boolean(
    typeof document !== 'undefined' &&
    document.pictureInPictureEnabled &&
    !video.disablePictureInPicture
  )
}

function onVideoPlay() {
  isPaused.value = false
  scheduleHide()
}

function onVideoPause() {
  isPaused.value = true
  controlsVisible.value = true
  clearHideTimer()
}

function onTimeUpdate() {
  if (!boundVideo || isScrubbing.value) return
  const current = Math.max(0, Number(boundVideo.currentTime) || 0)
  if (shouldLoopWrap(current, loopRange.value)) {
    const target = loopRange.value.a
    boundVideo.currentTime = target
    liveCurrentTime.value = target
    return
  }
  liveCurrentTime.value = current
  if (zoomLevel.value > 1) {
    const followed = followPlaybackViewport(effectiveViewport.value, current)
    if (followed && followed.start !== viewportStart.value) {
      viewportStart.value = followed.start
      refreshBufferedRanges()
    }
  }
}

function onProgress() {
  refreshBufferedRanges()
}

function onMetadata() {
  syncFromVideo()
}

function onVolumeChange() {
  if (!boundVideo) return
  isMuted.value = Boolean(boundVideo.muted || boundVideo.volume === 0)
  volume.value = Number.isFinite(boundVideo.volume) ? boundVideo.volume : 1
}

function onRateChange() {
  if (!boundVideo) return
  playbackRate.value =
    Number.isFinite(boundVideo.playbackRate) && boundVideo.playbackRate > 0
      ? boundVideo.playbackRate
      : 1
}

function clearSubtitleBinding() {
  if (unsubscribeSubtitle) {
    unsubscribeSubtitle()
    unsubscribeSubtitle = null
  }
  subtitleOptions.value = []
  subtitleSelected.value = ''
  subtitleSelectFn = null
  subtitleMenuOpen.value = false
}

function unbindVideo(video) {
  clearSubtitleBinding()
  if (!video) return
  delete video.dataset.nassavUnifiedPlayer
  video.removeEventListener('play', onVideoPlay)
  video.removeEventListener('pause', onVideoPause)
  video.removeEventListener('ended', onVideoPause)
  video.removeEventListener('timeupdate', onTimeUpdate)
  video.removeEventListener('progress', onProgress)
  video.removeEventListener('loadedmetadata', onMetadata)
  video.removeEventListener('durationchange', onMetadata)
  video.removeEventListener('volumechange', onVolumeChange)
  video.removeEventListener('ratechange', onRateChange)
  video.removeEventListener('seeking', onTimeUpdate)
  video.removeEventListener('seeked', onTimeUpdate)
}

function bindVideo(video) {
  if (boundVideo === video) {
    if (video) disableNativeControls(video)
    return
  }
  unbindVideo(boundVideo)
  boundVideo = video
  if (!video) return
  // The host also contains a hidden seek preview using the same stream.
  video.dataset.nassavUnifiedPlayer = 'true'
  disableNativeControls(video)
  video.addEventListener('play', onVideoPlay)
  video.addEventListener('pause', onVideoPause)
  video.addEventListener('ended', onVideoPause)
  video.addEventListener('timeupdate', onTimeUpdate)
  video.addEventListener('progress', onProgress)
  video.addEventListener('loadedmetadata', onMetadata)
  video.addEventListener('durationchange', onMetadata)
  video.addEventListener('volumechange', onVolumeChange)
  video.addEventListener('ratechange', onRateChange)
  video.addEventListener('seeking', onTimeUpdate)
  video.addEventListener('seeked', onTimeUpdate)
  unsubscribeSubtitle = subscribeSubtitleControl(video, (ctrl) => {
    subtitleOptions.value = Array.isArray(ctrl?.options) ? ctrl.options : []
    subtitleSelected.value = String(ctrl?.selected ?? '')
    subtitleSelectFn = typeof ctrl?.select === 'function' ? ctrl.select : null
    if (!ctrl || subtitleOptions.value.length <= 1) {
      subtitleMenuOpen.value = false
    }
  })
  syncFromVideo()
}

function onHostPointerLeave() {
  if (
    !isPaused.value &&
    !controlsHovered.value &&
    !isScrubbing.value &&
    !props.pinVisible &&
    !rateMenuOpen.value &&
    !subtitleMenuOpen.value &&
    !timelineToolsOpen.value
  ) {
    controlsVisible.value = false
    clearHideTimer()
  }
}

function updateCompact(host) {
  const width = host ? host.getBoundingClientRect().width : 0
  isCompact.value = width > 0 && width < 520
}

function unbindHost(host) {
  if (!host) return
  host.removeEventListener('pointermove', revealControls)
  host.removeEventListener('pointerdown', revealControls)
  host.removeEventListener('touchstart', revealControls)
  host.removeEventListener('pointerleave', onHostPointerLeave)
  hostResizeObserver?.disconnect()
  hostResizeObserver = null
}

function bindHost(host) {
  if (boundHost === host) {
    if (host) disableHostNativeControls(host)
    return
  }
  unbindHost(boundHost)
  boundHost = host
  if (!host) return
  host.dataset.nyxiaPlayerHost = 'true'
  disableHostNativeControls(host)
  host.addEventListener('pointermove', revealControls, { passive: true })
  host.addEventListener('pointerdown', revealControls, { passive: true })
  host.addEventListener('touchstart', revealControls, { passive: true })
  host.addEventListener('pointerleave', onHostPointerLeave)
  updateCompact(host)
  if (typeof ResizeObserver !== 'undefined') {
    hostResizeObserver = new ResizeObserver(() => updateCompact(host))
    hostResizeObserver.observe(host)
  }
}

function resolveFullscreenHost() {
  if (boundHost?.isConnected) return boundHost
  const closest =
    boundVideo?.closest?.(
      '[data-nyxia-player-host="true"], .theater-video-host, .quad-theater-video-host, .x-detail-player'
    ) ||
    controlsRootRef.value?.closest?.(
      '[data-nyxia-player-host="true"], .theater-video-host, .quad-theater-video-host, .x-detail-player'
    )
  if (closest) return closest
  return boundVideo?.parentElement || controlsRootRef.value?.parentElement?.parentElement || null
}

function requestNativeFullscreenWithTimeout(fn, timeoutMs = 350) {
  return new Promise((resolve) => {
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      done(Boolean(document.fullscreenElement || document.webkitFullscreenElement))
    }, timeoutMs)
    try {
      Promise.resolve(fn()).then(
        () => done(Boolean(document.fullscreenElement || document.webkitFullscreenElement)),
        () => done(false)
      )
    } catch {
      done(false)
    }
  })
}

function syncFullscreenState() {
  const host = resolveFullscreenHost()
  const fsEl =
    typeof document !== 'undefined'
      ? document.fullscreenElement || document.webkitFullscreenElement
      : null
  isFullscreen.value = Boolean(
    pseudoFullscreen.value ||
    (fsEl &&
      (fsEl === host || fsEl === boundVideo || (boundVideo && fsEl.contains?.(boundVideo)))) ||
    boundVideo?.webkitDisplayingFullscreen
  )
}

function enterPseudoFullscreen(host) {
  if (!host || typeof document === 'undefined') return
  if (pseudoFullscreenHost && pseudoFullscreenHost !== host) {
    pseudoFullscreenHost.classList.remove('nyxia-player-host--fullscreen')
  }
  pseudoFullscreenHost = host
  pseudoFullscreen.value = true
  host.classList.add('nyxia-player-host--fullscreen')
  document.documentElement.classList.add('nyxia-has-pseudo-fullscreen')
  if (
    typeof window !== 'undefined' &&
    typeof window.nassavDesktop?.setWindowFullscreen === 'function'
  ) {
    enteredDesktopFullscreen = true
    void Promise.resolve(window.nassavDesktop.setWindowFullscreen(true)).catch(() => {})
  }
  syncFullscreenState()
}

function exitPseudoFullscreen() {
  if (pseudoFullscreenHost) {
    pseudoFullscreenHost.classList.remove('nyxia-player-host--fullscreen')
    pseudoFullscreenHost = null
  }
  pseudoFullscreen.value = false
  if (typeof document !== 'undefined') {
    document.documentElement.classList.remove('nyxia-has-pseudo-fullscreen')
  }
  if (
    enteredDesktopFullscreen &&
    typeof window !== 'undefined' &&
    typeof window.nassavDesktop?.setWindowFullscreen === 'function'
  ) {
    enteredDesktopFullscreen = false
    void Promise.resolve(window.nassavDesktop.setWindowFullscreen(false)).catch(() => {})
  } else {
    enteredDesktopFullscreen = false
  }
  syncFullscreenState()
}

function togglePlay() {
  const video = boundVideo
  if (!video) return
  if (video.paused) void video.play().catch(() => {})
  else video.pause()
  revealControls()
}

function toggleMute() {
  const video = boundVideo
  if (!video) return
  if (video.muted || video.volume === 0) {
    video.muted = false
    if (video.volume === 0) video.volume = 0.7
  } else {
    video.muted = true
  }
  revealControls()
}

function onVolumeInput(event) {
  const video = boundVideo
  if (!video) return
  const next = Math.min(1, Math.max(0, Number(event.target.value) || 0))
  video.volume = next
  video.muted = next === 0
  revealControls()
}

function setRate(rate) {
  if (boundVideo) boundVideo.playbackRate = rate
  rateMenuOpen.value = false
  revealControls()
}

function toggleSubtitleMenu() {
  rateMenuOpen.value = false
  subtitleMenuOpen.value = !subtitleMenuOpen.value
  revealControls()
}

function toggleRateMenu() {
  subtitleMenuOpen.value = false
  rateMenuOpen.value = !rateMenuOpen.value
  revealControls()
}

function selectSubtitleOption(value) {
  if (typeof subtitleSelectFn === 'function') {
    subtitleSelectFn(value)
  }
  subtitleMenuOpen.value = false
  revealControls()
}

async function togglePip() {
  const video = boundVideo
  if (!video || typeof document === 'undefined') return
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture()
    } else {
      await video.requestPictureInPicture()
    }
  } catch {
    /* ignore unsupported PiP transitions */
  }
  revealControls()
}

async function toggleFullscreen() {
  const host = resolveFullscreenHost()
  const video = boundVideo
  if (typeof document === 'undefined') return
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement
  try {
    if (pseudoFullscreen.value) {
      exitPseudoFullscreen()
      revealControls()
      return
    }
    if (fsEl) {
      await (document.exitFullscreen?.() || document.webkitExitFullscreen?.())
      syncFullscreenState()
      revealControls()
      return
    }
    if (video?.webkitDisplayingFullscreen && typeof video.webkitExitFullscreen === 'function') {
      video.webkitExitFullscreen()
      syncFullscreenState()
      revealControls()
      return
    }
  } catch {
    /* fall through to ensure state stays synced */
  }

  let enteredNative = false
  if (host) {
    if (host.requestFullscreen) {
      enteredNative = await requestNativeFullscreenWithTimeout(() => host.requestFullscreen())
    } else if (host.webkitRequestFullscreen) {
      enteredNative = await requestNativeFullscreenWithTimeout(() => host.webkitRequestFullscreen())
    }
  }

  if (!enteredNative && video) {
    if (video.requestFullscreen) {
      enteredNative = await requestNativeFullscreenWithTimeout(() => video.requestFullscreen())
    } else if (video.webkitRequestFullscreen) {
      enteredNative = await requestNativeFullscreenWithTimeout(() =>
        video.webkitRequestFullscreen()
      )
    } else if (video.webkitEnterFullscreen) {
      try {
        video.webkitEnterFullscreen()
        enteredNative = Boolean(video.webkitDisplayingFullscreen)
      } catch {
        enteredNative = false
      }
    }
  }

  if (!enteredNative && host) {
    enterPseudoFullscreen(host)
  }

  syncFullscreenState()
  revealControls()
}

function onScrubStart() {
  isScrubbing.value = true
  controlsVisible.value = true
  clearHideTimer()
}

function onScrubTime(seconds) {
  scrubPreviewTime.value = Math.max(0, Number(seconds) || 0)
}

function onScrubEnd(seconds) {
  isScrubbing.value = false
  if (typeof seconds === 'number' && Number.isFinite(seconds)) {
    liveCurrentTime.value = Math.max(0, seconds)
  }
  scheduleHide()
}

function handleSeek(seconds) {
  const target = Math.max(0, Number(seconds) || 0)
  if (boundVideo) {
    boundVideo.currentTime = target
    liveCurrentTime.value = target
  }
  revealControls()
}

function handleMarkerSeek(seconds) {
  const target = Math.max(0, Number(seconds) || 0)
  emit('seek', target)
  if (boundVideo && Math.abs((boundVideo.currentTime || 0) - target) > 0.25) {
    boundVideo.currentTime = target
    liveCurrentTime.value = target
  }
  revealControls()
}

function onControlsEnter() {
  controlsHovered.value = true
  controlsVisible.value = true
  clearHideTimer()
}

function onControlsLeave() {
  controlsHovered.value = false
  scheduleHide()
}

function onDocumentClick(event) {
  if (rateMenuOpen.value && !event.target?.closest?.('.nyxia-rate-anchor')) {
    rateMenuOpen.value = false
  }
  if (subtitleMenuOpen.value && !event.target?.closest?.('.nyxia-subtitle-anchor')) {
    subtitleMenuOpen.value = false
  }
}

function onDocumentKeyDown(event) {
  if (event.key === 'Escape' && pseudoFullscreen.value) {
    event.preventDefault()
    exitPseudoFullscreen()
    revealControls()
  }
}

watch(
  () => [resolveElement(props.videoRef), resolveElement(props.hostRef)],
  ([video, host], prev) => {
    if (prev && prev[0] !== video) {
      resetTimelineState()
    }
    bindVideo(video)
    bindHost(host)
  },
  { immediate: true, flush: 'post' }
)

watch(
  () => String(props.streamUrl || '').trim(),
  (url, prev) => {
    if (prev !== undefined && url !== prev) {
      resetTimelineState()
    }
  }
)

watch(
  () => props.duration,
  () => {
    if (boundVideo) {
      liveDuration.value = resolveSeekBarDuration(boundVideo.duration, props.duration)
    } else {
      liveDuration.value = resolveSeekBarDuration(0, props.duration)
    }
  },
  { immediate: true }
)

if (typeof document !== 'undefined') {
  document.addEventListener('fullscreenchange', syncFullscreenState)
  document.addEventListener('webkitfullscreenchange', syncFullscreenState)
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onDocumentKeyDown)
}

onBeforeUnmount(() => {
  clearHideTimer()
  exitPseudoFullscreen()
  unbindVideo(boundVideo)
  unbindHost(boundHost)
  boundVideo = null
  boundHost = null
  if (typeof document !== 'undefined') {
    document.removeEventListener('fullscreenchange', syncFullscreenState)
    document.removeEventListener('webkitfullscreenchange', syncFullscreenState)
    document.removeEventListener('click', onDocumentClick)
    document.removeEventListener('keydown', onDocumentKeyDown)
  }
})
</script>

<template>
  <div
    ref="controlsRootRef"
    class="nyxia-player-controls"
    :class="{
      'nyxia-player-controls--hidden': !shouldShowControls,
      'nyxia-player-controls--compact': isCompact,
    }"
    @pointerenter="onControlsEnter"
    @pointerleave="onControlsLeave"
    @click.stop
  >
    <UnifiedSeekBar
      :duration="effectiveDuration"
      :current-time="effectiveCurrentTime"
      :buffered-ranges="bufferedRanges"
      :video-ref="videoRef"
      :stream-url="streamUrl"
      :preview-enabled="previewEnabled"
      :markers="markers"
      :pending-range="pendingRange"
      :range-adjustable="rangeAdjustable"
      :compact="isCompact"
      :zoom-level="zoomLevel"
      :viewport="effectiveViewport"
      :snap-enabled="snapEnabled"
      :loop-range="loopRange"
      @scrub-start="onScrubStart"
      @scrub-time="onScrubTime"
      @scrub-end="onScrubEnd"
      @seek="handleSeek"
      @marker-seek="handleMarkerSeek"
      @adjust-range="emit('adjust-range', $event)"
      @adjust-pending-start="emit('adjust-pending-start', $event)"
      @pan-viewport="onPanViewport"
      @reset-zoom="setZoomLevel(1)"
    />

    <!-- Collapsible Smart Timeline Toolbar (Phase 2) -->
    <div
      v-if="timelineToolsOpen"
      class="nyxia-timeline-toolbar"
      role="toolbar"
      aria-label="時間軸工具"
    >
      <div class="nyxia-timeline-group" role="group" aria-label="時間軸放大倍率">
        <span class="nyxia-timeline-label">放大</span>
        <button
          type="button"
          class="nyxia-timeline-chip nyxia-timeline-chip--icon"
          data-liquid-glass="off"
          :disabled="!canZoomOut"
          aria-label="縮小時間軸"
          title="縮小時間軸"
          @click="stepZoomLevel(-1)"
        >
          <svg
            class="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            aria-hidden="true"
          >
            <path stroke-linecap="round" d="M5 12h14" />
          </svg>
        </button>
        <button
          type="button"
          class="nyxia-timeline-chip"
          :class="{ 'nyxia-timeline-chip--active': zoomLevel > 1 }"
          data-liquid-glass="off"
          :title="zoomLevel > 1 ? '點擊還原 1×' : '點擊放大 2×'"
          @click="toggleOrResetZoom"
        >
          {{ zoomLevel }}×
        </button>
        <button
          type="button"
          class="nyxia-timeline-chip nyxia-timeline-chip--icon"
          data-liquid-glass="off"
          :disabled="!canZoomIn"
          aria-label="放大時間軸"
          title="放大時間軸"
          @click="stepZoomLevel(1)"
        >
          <svg
            class="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            aria-hidden="true"
          >
            <path stroke-linecap="round" d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>

      <span class="nyxia-timeline-divider" aria-hidden="true" />

      <div class="nyxia-timeline-group" role="group" aria-label="A–B 區間循環播放">
        <button
          type="button"
          class="nyxia-timeline-chip"
          :class="{ 'nyxia-timeline-chip--active': loopRange.a != null || loopRange.active }"
          data-liquid-glass="off"
          :title="
            loopRange.active
              ? '點擊取消循環'
              : loopRange.a != null
                ? '點擊設定循環終點 B'
                : '點擊設定循環起點 A'
          "
          @click="cycleAbLoop"
        >
          <svg
            class="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4m14-1v2a4 4 0 0 1-4 4H3"
            />
          </svg>
          <span>{{ abLoopLabel }}</span>
        </button>
        <button
          v-if="containingRange"
          type="button"
          class="nyxia-timeline-chip"
          data-liquid-glass="off"
          title="循環播放目前所在片段"
          @click="loopCurrentSegment"
        >
          循環此段
        </button>
        <button
          v-if="loopRange.a != null || loopRange.active"
          type="button"
          class="nyxia-timeline-chip"
          data-liquid-glass="off"
          aria-label="取消 A-B 循環"
          title="取消 A-B 循環"
          @click="clearAbLoop"
        >
          取消
        </button>
      </div>

      <span class="nyxia-timeline-divider" aria-hidden="true" />

      <div class="nyxia-timeline-group" role="group" aria-label="標記跳轉">
        <button
          type="button"
          class="nyxia-timeline-chip"
          data-liquid-glass="off"
          :disabled="!prevMarkerTarget"
          :title="hasAnyMarkers ? '跳到上一個標記' : '此影片尚無時間標記'"
          @click="jumpAdjacentMarker('prev')"
        >
          <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
          </svg>
          <span>上一標記</span>
        </button>
        <button
          type="button"
          class="nyxia-timeline-chip"
          data-liquid-glass="off"
          :disabled="!nextMarkerTarget"
          :title="hasAnyMarkers ? '跳到下一個標記' : '此影片尚無時間標記'"
          @click="jumpAdjacentMarker('next')"
        >
          <span>下一標記</span>
          <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
          </svg>
        </button>
      </div>

      <span class="nyxia-timeline-divider" aria-hidden="true" />

      <div class="nyxia-timeline-group">
        <button
          type="button"
          class="nyxia-timeline-chip"
          :class="{ 'nyxia-timeline-chip--active': snapEnabled }"
          data-liquid-glass="off"
          :aria-pressed="snapEnabled"
          title="拖曳時自動對齊標記（按住 Shift 可暫停吸附）"
          @click="snapEnabled = !snapEnabled"
        >
          <svg
            class="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M12 3v18M5 8l4 4-4 4M19 8l-4 4 4 4"
            />
          </svg>
          <span>{{ snapEnabled ? '吸附：開' : '吸附：關' }}</span>
        </button>
      </div>

      <span v-if="!isCompact" class="nyxia-timeline-hint">拖曳進度條時上拉可精細微調</span>
    </div>

    <div class="nyxia-controls-row">
      <div class="nyxia-controls-group">
        <button
          type="button"
          class="nyxia-ctrl-btn"
          :aria-label="isPaused ? '播放' : '暫停'"
          :title="isPaused ? '播放' : '暫停'"
          @click="togglePlay"
        >
          <svg
            v-if="isPaused"
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M8 5v14l11-7z" />
          </svg>
          <svg v-else class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
          </svg>
        </button>

        <div class="nyxia-volume-group">
          <button
            type="button"
            class="nyxia-ctrl-btn"
            :aria-label="isMuted ? '取消靜音' : '靜音'"
            :title="isMuted ? '取消靜音' : '靜音'"
            @click="toggleMute"
          >
            <svg
              v-if="isMuted"
              class="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6"
              />
            </svg>
            <svg
              v-else
              class="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M11 5L6 9H2v6h4l5 4V5z" />
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"
              />
            </svg>
          </button>
          <input
            type="range"
            class="nyxia-volume-slider"
            min="0"
            max="1"
            step="0.05"
            :value="isMuted ? 0 : volume"
            aria-label="音量"
            @input="onVolumeInput"
          />
        </div>

        <span class="nyxia-time-readout">
          <span>{{ formattedCurrentTime }}</span>
          <span class="nyxia-time-sep"> / </span>
          <span class="nyxia-time-duration">{{ formattedDuration }}</span>
        </span>
      </div>

      <div class="nyxia-controls-group">
        <button
          type="button"
          class="nyxia-ctrl-btn nyxia-ctrl-btn--timeline"
          :class="{ 'nyxia-ctrl-btn--active': hasActiveTimelineState }"
          :aria-expanded="timelineToolsOpen"
          aria-label="時間軸工具"
          title="時間軸工具（縮放、吸附、A–B 循環）"
          @click="timelineToolsOpen = !timelineToolsOpen"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M4 6h16M4 12h16M4 18h16"
            />
            <circle cx="9" cy="6" r="2" fill="currentColor" />
            <circle cx="15" cy="12" r="2" fill="currentColor" />
            <circle cx="11" cy="18" r="2" fill="currentColor" />
          </svg>
        </button>

        <div v-if="hasSubtitleTracks" class="nyxia-subtitle-anchor">
          <button
            type="button"
            class="nyxia-ctrl-btn nyxia-ctrl-btn--subtitle"
            :class="{ 'nyxia-ctrl-btn--active': subtitleActive }"
            aria-label="字幕"
            aria-haspopup="menu"
            :aria-expanded="subtitleMenuOpen"
            :title="subtitleButtonTitle"
            @click.stop="toggleSubtitleMenu"
          >
            <svg
              class="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M10 10.25a2.1 2.1 0 0 0-3.25 1.75 2.1 2.1 0 0 0 3.25 1.75M17.25 10.25A2.1 2.1 0 0 0 14 12a2.1 2.1 0 0 0 3.25 1.75"
              />
            </svg>
          </button>
          <div
            v-if="subtitleMenuOpen"
            class="nyxia-subtitle-menu"
            role="menu"
            aria-label="字幕選擇"
          >
            <button
              v-for="option in subtitleOptions"
              :key="option.value"
              type="button"
              class="nyxia-subtitle-option"
              :class="{ 'nyxia-subtitle-option--active': option.value === subtitleSelected }"
              data-liquid-glass="off"
              role="menuitemradio"
              :aria-checked="option.value === subtitleSelected"
              @click="selectSubtitleOption(option.value)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="nyxia-rate-anchor">
          <button
            type="button"
            class="nyxia-ctrl-btn nyxia-ctrl-btn--rate"
            aria-label="播放速度"
            :title="`播放速度 ${rateLabel}`"
            @click.stop="toggleRateMenu"
          >
            {{ rateLabel }}
          </button>
          <div v-if="rateMenuOpen" class="nyxia-rate-menu" role="menu">
            <button
              v-for="rate in PLAYBACK_RATES"
              :key="rate"
              type="button"
              class="nyxia-rate-option"
              :class="{ 'nyxia-rate-option--active': rate === playbackRate }"
              data-liquid-glass="off"
              role="menuitem"
              @click="setRate(rate)"
            >
              {{ rate }}x
            </button>
          </div>
        </div>

        <button
          v-if="pipSupported"
          type="button"
          class="nyxia-ctrl-btn"
          aria-label="畫中畫"
          title="畫中畫"
          @click="togglePip"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <rect x="3" y="4" width="18" height="14" rx="2" />
            <rect x="12" y="10" width="7" height="5" rx="1" fill="currentColor" />
          </svg>
        </button>

        <button
          type="button"
          class="nyxia-ctrl-btn"
          :aria-label="isFullscreen ? '退出全螢幕' : '全螢幕'"
          :title="isFullscreen ? '退出全螢幕' : '全螢幕'"
          @click.stop="toggleFullscreen"
        >
          <svg
            v-if="isFullscreen"
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M9 3v4a2 2 0 0 1-2 2H3m18 0h-4a2 2 0 0 1-2-2V3m0 18v-4a2 2 0 0 1 2-2h4M3 15h4a2 2 0 0 1 2 2v4"
            />
          </svg>
          <svg
            v-else
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"
            />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>
