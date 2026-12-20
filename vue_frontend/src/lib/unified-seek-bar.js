/**
 * Pure math and interaction controller for UnifiedSeekBar.
 * Zero DOM dependencies so it can be unit-tested in Node directly.
 */

export const UNIFIED_SEEK_DRAG_THRESHOLD_PX = 4
export const UNIFIED_POINT_HIT_RADIUS_PX = 10
export const UNIFIED_RANGE_MIN_HIT_WIDTH_PX = 10
export const UNIFIED_PREVIEW_WIDTH_PX = 168
export const UNIFIED_PREVIEW_HEIGHT_PX = 94
export const UNIFIED_PREVIEW_COMPACT_WIDTH_PX = 128
export const UNIFIED_PREVIEW_COMPACT_HEIGHT_PX = 72
export const UNIFIED_SEEK_THROTTLE_MS = 120
export const UNIFIED_MIN_SEEK_DELTA_SECONDS = 0.2

export const UNIFIED_ZOOM_LEVELS = [1, 2, 5, 10, 20]
export const UNIFIED_SNAP_THRESHOLD_PX = 8
export const UNIFIED_LOOP_MIN_SPAN_SECONDS = 0.25
export const UNIFIED_FINE_SCRUB_TIERS = [
  { minLiftPx: 150, rate: 0.1 },
  { minLiftPx: 90, rate: 0.25 },
  { minLiftPx: 40, rate: 0.5 },
  { minLiftPx: 0, rate: 1 },
]

/**
 * Clamp a number into [0, 1]. Returns 0 for non-finite values.
 * @param {number} ratio
 * @returns {number}
 */
export function clampRatio(ratio) {
  const value = Number(ratio)
  if (!Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

/**
 * Prefer live HTMLMediaElement duration over fallback metadata duration.
 * @param {number} liveDuration
 * @param {number} fallbackDuration
 * @returns {number}
 */
export function resolveSeekBarDuration(liveDuration, fallbackDuration) {
  const live = Number(liveDuration)
  if (Number.isFinite(live) && live > 0) return live
  const fallback = Number(fallbackDuration)
  return Number.isFinite(fallback) && fallback > 0 ? fallback : 0
}

/**
 * Convert pointer clientX to normalized [0, 1] ratio along the unified track rect.
 * @param {number} clientX
 * @param {{ left: number, width: number } | null | undefined} trackRect
 * @returns {number}
 */
export function ratioFromClientX(clientX, trackRect) {
  if (!trackRect) return 0
  const width = Number(trackRect.width)
  if (!Number.isFinite(width) || width <= 0) return 0
  return clampRatio((Number(clientX) - Number(trackRect.left)) / width)
}

/**
 * Convert normalized ratio to clamped seconds in [0, duration].
 * @param {number} ratio
 * @param {number} duration
 * @returns {number}
 */
export function timeFromRatio(ratio, duration) {
  const dur = Number(duration)
  if (!Number.isFinite(dur) || dur <= 0) return 0
  return clampRatio(ratio) * dur
}

/**
 * Convert seconds to normalized [0, 1] ratio for the given duration.
 * @param {number} seconds
 * @param {number} duration
 * @returns {number}
 */
export function ratioFromTime(seconds, duration) {
  const dur = Number(duration)
  if (!Number.isFinite(dur) || dur <= 0) return 0
  return clampRatio(Number(seconds) / dur)
}

/**
 * Compute left offset (px) to center preview popover at ratio, clamped within track.
 * @param {number} ratio
 * @param {number} trackWidthPx
 * @param {number} [previewWidthPx]
 * @returns {number}
 */
export function previewLeftPx(ratio, trackWidthPx, previewWidthPx = UNIFIED_PREVIEW_WIDTH_PX) {
  const width = Math.max(0, Number(trackWidthPx) || 0)
  const previewWidth = Math.max(0, Number(previewWidthPx) || 0)
  const center = clampRatio(ratio) * width
  const rawLeft = center - previewWidth / 2
  const maxLeft = Math.max(0, width - previewWidth)
  return Math.min(Math.max(0, rawLeft), maxLeft)
}

/**
 * Resolve fine-scrubbing sensitivity multiplier based on upward pointer lift distance.
 * @param {number} liftPx
 * @returns {number}
 */
export function resolveFineScrubRate(liftPx) {
  const lift = Math.max(0, Number(liftPx) || 0)
  for (const tier of UNIFIED_FINE_SCRUB_TIERS) {
    if (lift >= tier.minLiftPx) return tier.rate
  }
  return 1
}

/**
 * Compute zoomed timeline viewport centered on anchorSeconds and clamped to [0, duration].
 * @param {number} duration
 * @param {number} [zoomLevel]
 * @param {number} [anchorSeconds]
 * @returns {{ start: number, end: number, span: number, zoom: number, duration: number }}
 */
export function computeZoomViewport(duration, zoomLevel = 1, anchorSeconds = 0) {
  const dur = Number(duration)
  if (!Number.isFinite(dur) || dur <= 0) {
    return { start: 0, end: 0, span: 0, zoom: 1, duration: 0 }
  }
  const zoom = Number(zoomLevel)
  if (!Number.isFinite(zoom) || zoom <= 1) {
    return { start: 0, end: dur, span: dur, zoom: 1, duration: dur }
  }
  const span = dur / zoom
  const anchor = Number.isFinite(Number(anchorSeconds)) ? Number(anchorSeconds) : 0
  const clampedAnchor = Math.min(dur, Math.max(0, anchor))
  const maxStart = Math.max(0, dur - span)
  const start = Math.min(maxStart, Math.max(0, clampedAnchor - span / 2))
  return {
    start,
    end: start + span,
    span,
    zoom,
    duration: dur,
  }
}

/**
 * Pan an existing zoom viewport to nextStartSeconds, clamped within [0, duration - span].
 * @param {{ start: number, end: number, span: number, zoom: number, duration: number }} viewport
 * @param {number} nextStartSeconds
 */
export function panZoomViewport(viewport, nextStartSeconds) {
  if (!viewport || !Number.isFinite(viewport.duration) || viewport.duration <= 0) {
    return { start: 0, end: 0, span: 0, zoom: 1, duration: 0 }
  }
  if (!Number.isFinite(viewport.zoom) || viewport.zoom <= 1) {
    return {
      start: 0,
      end: viewport.duration,
      span: viewport.duration,
      zoom: 1,
      duration: viewport.duration,
    }
  }
  const span = Math.min(viewport.duration, Math.max(0, Number(viewport.span) || viewport.duration))
  const maxStart = Math.max(0, viewport.duration - span)
  const start = Math.min(maxStart, Math.max(0, Number(nextStartSeconds) || 0))
  return {
    ...viewport,
    start,
    end: start + span,
    span,
  }
}

/**
 * Keep the playhead inside the visible viewport when zoomed in.
 * @param {{ start: number, end: number, span: number, zoom: number, duration: number }} viewport
 * @param {number} currentTime
 */
export function followPlaybackViewport(viewport, currentTime) {
  if (!viewport || !Number.isFinite(viewport.zoom) || viewport.zoom <= 1) return viewport
  const t = Number(currentTime)
  if (!Number.isFinite(t)) return viewport
  if (t >= viewport.start && t <= viewport.end) return viewport
  return panZoomViewport(viewport, t - viewport.span * 0.15)
}

/**
 * Convert normalized ratio within a viewport to seconds.
 * @param {number} ratio
 * @param {{ start: number, end: number, span: number, duration: number } | null | undefined} viewport
 * @returns {number}
 */
export function timeFromViewportRatio(ratio, viewport) {
  if (!viewport || !Number.isFinite(viewport.span) || viewport.span <= 0) return 0
  const raw = viewport.start + clampRatio(ratio) * viewport.span
  const dur = Number.isFinite(viewport.duration) ? viewport.duration : viewport.end
  return Math.min(dur, Math.max(0, raw))
}

/**
 * Convert seconds to normalized [0, 1] ratio within a viewport.
 * @param {number} seconds
 * @param {{ start: number, end: number, span: number } | null | undefined} viewport
 * @returns {number}
 */
export function viewportRatioFromTime(seconds, viewport) {
  if (!viewport || !Number.isFinite(viewport.span) || viewport.span <= 0) return 0
  return clampRatio((Number(seconds) - viewport.start) / viewport.span)
}

/**
 * Project a [startSeconds, endSeconds] range onto viewport percentage coordinates.
 * Returns null if the range lies completely outside the viewport.
 * @param {number} startSeconds
 * @param {number} endSeconds
 * @param {{ start: number, end: number, span: number } | null | undefined} viewport
 * @returns {{ leftPct: number, widthPct: number } | null}
 */
export function projectRangeToViewport(startSeconds, endSeconds, viewport) {
  if (!viewport || !Number.isFinite(viewport.span) || viewport.span <= 0) return null
  const s = Math.min(Number(startSeconds), Number(endSeconds))
  const e = Math.max(Number(startSeconds), Number(endSeconds))
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null
  const clippedStart = Math.max(viewport.start, s)
  const clippedEnd = Math.min(viewport.end, e)
  if (clippedEnd <= clippedStart) return null
  return {
    leftPct: ((clippedStart - viewport.start) / viewport.span) * 100,
    widthPct: ((clippedEnd - clippedStart) / viewport.span) * 100,
  }
}

function resolveEffectiveViewport(duration, viewport) {
  if (viewport && Number.isFinite(viewport.span) && viewport.span > 0 && viewport.zoom > 1) {
    return viewport
  }
  return computeZoomViewport(duration, 1, 0)
}

/**
 * Convert a TimeRanges-like object or array of { start, end } into merged percentage segments.
 * @param {{ length: number, start(i: number): number, end(i: number): number } | Array<{ start: number, end: number }> | null | undefined} buffered
 * @param {number} duration
 * @param {{ start: number, end: number, span: number, zoom: number } | null} [viewport]
 * @returns {Array<{ leftPct: number, widthPct: number }>}
 */
export function computeBufferedRanges(buffered, duration, viewport = null) {
  const dur = Number(duration)
  if (!buffered || !Number.isFinite(dur) || dur <= 0) return []

  const raw = []
  if (Array.isArray(buffered)) {
    for (const item of buffered) {
      if (!item) continue
      const start = Math.max(0, Math.min(dur, Number(item.start)))
      const end = Math.max(0, Math.min(dur, Number(item.end)))
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        raw.push([start, end])
      }
    }
  } else if (typeof buffered.length === 'number' && typeof buffered.start === 'function') {
    for (let i = 0; i < buffered.length; i += 1) {
      const start = Math.max(0, Math.min(dur, Number(buffered.start(i))))
      const end = Math.max(0, Math.min(dur, Number(buffered.end(i))))
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        raw.push([start, end])
      }
    }
  }

  if (!raw.length) return []
  raw.sort((a, b) => a[0] - b[0])

  const merged = [raw[0]]
  for (let i = 1; i < raw.length; i += 1) {
    const prev = merged[merged.length - 1]
    const curr = raw[i]
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1])
    } else {
      merged.push(curr)
    }
  }

  if (viewport && Number.isFinite(viewport.span) && viewport.span > 0 && viewport.zoom > 1) {
    const projected = []
    for (const [start, end] of merged) {
      const seg = projectRangeToViewport(start, end, viewport)
      if (seg) projected.push(seg)
    }
    return projected
  }

  return merged.map(([start, end]) => ({
    leftPct: (start / dur) * 100,
    widthPct: ((end - start) / dur) * 100,
  }))
}

/**
 * Find the closest point marker within hitRadiusPx of ratio on the track.
 * @param {number} ratio
 * @param {Array<{ seconds: number }>} pointMarkers
 * @param {number} duration
 * @param {number} trackWidthPx
 * @param {number} [hitRadiusPx]
 * @param {{ start: number, end: number, span: number, zoom: number } | null} [viewport]
 */
export function findNearestPointMarker(
  ratio,
  pointMarkers,
  duration,
  trackWidthPx,
  hitRadiusPx = UNIFIED_POINT_HIT_RADIUS_PX,
  viewport = null
) {
  const dur = Number(duration)
  const width = Number(trackWidthPx)
  if (!Array.isArray(pointMarkers) || !pointMarkers.length) return null
  if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(width) || width <= 0) return null

  const vp = resolveEffectiveViewport(dur, viewport)
  const targetX = clampRatio(ratio) * width
  let best = null
  let bestDist = hitRadiusPx

  for (const marker of pointMarkers) {
    if (!marker || !Number.isFinite(marker.seconds)) continue
    if (marker.seconds < vp.start || marker.seconds > vp.end) continue
    const markerX = ((marker.seconds - vp.start) / vp.span) * width
    const dist = Math.abs(markerX - targetX)
    if (dist <= bestDist) {
      bestDist = dist
      best = marker
    }
  }
  return best
}

/**
 * Find a range marker under ratio, expanding ultra-short ranges to minHitWidthPx around midpoint.
 * @param {number} ratio
 * @param {Array<{ startSeconds: number, endSeconds: number }>} rangeMarkers
 * @param {number} duration
 * @param {number} trackWidthPx
 * @param {number} [minHitWidthPx]
 * @param {{ start: number, end: number, span: number, zoom: number } | null} [viewport]
 */
export function findRangeMarkerAtRatio(
  ratio,
  rangeMarkers,
  duration,
  trackWidthPx,
  minHitWidthPx = UNIFIED_RANGE_MIN_HIT_WIDTH_PX,
  viewport = null
) {
  const dur = Number(duration)
  const width = Number(trackWidthPx)
  if (!Array.isArray(rangeMarkers) || !rangeMarkers.length) return null
  if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(width) || width <= 0) return null

  const vp = resolveEffectiveViewport(dur, viewport)
  const targetX = clampRatio(ratio) * width
  let best = null
  let bestSpan = Infinity

  for (const marker of rangeMarkers) {
    if (!marker) continue
    const s = Number(marker.startSeconds)
    const e = Number(marker.endSeconds)
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue
    const start = Math.max(0, Math.min(s, e))
    const end = Math.min(dur, Math.max(s, e))
    if (end <= start) continue
    if (end < vp.start || start > vp.end) continue

    let leftX = ((start - vp.start) / vp.span) * width
    let rightX = ((end - vp.start) / vp.span) * width
    const span = rightX - leftX
    if (span < minHitWidthPx) {
      const mid = (leftX + rightX) / 2
      leftX = mid - minHitWidthPx / 2
      rightX = mid + minHitWidthPx / 2
    }

    if (targetX >= leftX && targetX <= rightX && span < bestSpan) {
      bestSpan = span
      best = marker
    }
  }
  return best
}

/**
 * Collect snap targets from point markers, range marker boundaries, and A-B loop points.
 * @param {Array<object>} markers
 * @param {{ a?: number | null, b?: number | null } | null | undefined} loopRange
 * @param {number} duration
 * @returns {Array<{ timeSeconds: number, kind: string, label: string }>}
 */
export function collectSnapTargets(markers, loopRange, duration) {
  const dur = Number(duration)
  if (!Number.isFinite(dur) || dur <= 0) return []
  const targets = []

  if (Array.isArray(markers)) {
    for (const item of markers) {
      if (!item) continue
      const label = String(item.label || item.text || item.title || '').trim()
      if (item.kind === 'point' && Number.isFinite(item.seconds)) {
        if (item.seconds >= 0 && item.seconds <= dur) {
          targets.push({ timeSeconds: item.seconds, kind: 'point', label })
        }
      } else if (item.kind === 'range') {
        const s = Number(item.startSeconds)
        const e = Number(item.endSeconds)
        if (Number.isFinite(s) && s >= 0 && s <= dur) {
          targets.push({ timeSeconds: s, kind: 'range-start', label })
        }
        if (Number.isFinite(e) && e >= 0 && e <= dur) {
          targets.push({ timeSeconds: e, kind: 'range-end', label })
        }
      }
    }
  }

  if (loopRange) {
    if (Number.isFinite(loopRange.a) && loopRange.a >= 0 && loopRange.a <= dur) {
      targets.push({ timeSeconds: loopRange.a, kind: 'loop-a', label: 'A' })
    }
    if (Number.isFinite(loopRange.b) && loopRange.b >= 0 && loopRange.b <= dur) {
      targets.push({ timeSeconds: loopRange.b, kind: 'loop-b', label: 'B' })
    }
  }

  return targets
}

/**
 * Find the closest snap target within thresholdPx in current viewport coordinates.
 * @param {number} targetTime
 * @param {Array<{ timeSeconds: number, kind: string, label: string }>} snapTargets
 * @param {{ start: number, end: number, span: number, duration: number }} viewport
 * @param {number} trackWidthPx
 * @param {number} [thresholdPx]
 */
export function findSnapTarget(
  targetTime,
  snapTargets,
  viewport,
  trackWidthPx,
  thresholdPx = UNIFIED_SNAP_THRESHOLD_PX
) {
  const width = Number(trackWidthPx)
  if (!Array.isArray(snapTargets) || !snapTargets.length) return null
  if (!viewport || !Number.isFinite(viewport.span) || viewport.span <= 0) return null
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(targetTime)) return null

  const targetX = ((targetTime - viewport.start) / viewport.span) * width
  let best = null
  let bestDist = thresholdPx

  for (const snap of snapTargets) {
    if (!snap || !Number.isFinite(snap.timeSeconds)) continue
    if (snap.timeSeconds < viewport.start || snap.timeSeconds > viewport.end) continue
    const snapX = ((snap.timeSeconds - viewport.start) / viewport.span) * width
    const dist = Math.abs(snapX - targetX)
    if (dist <= bestDist) {
      bestDist = dist
      best = snap
    }
  }
  return best
}

/**
 * Build a sorted, deduplicated list of jumpable timestamps from point markers and range starts.
 * @param {Array<object>} markers
 * @param {number} duration
 * @returns {Array<{ timeSeconds: number, label: string, kind: string }>}
 */
export function collectJumpTargets(markers, duration) {
  const dur = Number(duration)
  if (!Array.isArray(markers) || !Number.isFinite(dur) || dur <= 0) return []
  const raw = []
  for (const item of markers) {
    if (!item) continue
    const label = String(item.label || item.text || item.title || '').trim()
    if (item.kind === 'point' && Number.isFinite(item.seconds)) {
      if (item.seconds >= 0 && item.seconds <= dur) {
        raw.push({ timeSeconds: item.seconds, label, kind: 'point' })
      }
    } else if (item.kind === 'range') {
      const s = Number(item.startSeconds)
      const e = Number(item.endSeconds)
      if (Number.isFinite(s) && Number.isFinite(e) && Math.max(s, e) > Math.min(s, e)) {
        const start = Math.max(0, Math.min(dur, Math.min(s, e)))
        raw.push({ timeSeconds: start, label, kind: 'range' })
      }
    }
  }
  raw.sort((a, b) => a.timeSeconds - b.timeSeconds)
  const deduped = []
  for (const item of raw) {
    const prev = deduped[deduped.length - 1]
    if (prev && Math.abs(item.timeSeconds - prev.timeSeconds) < 0.05) continue
    deduped.push(item)
  }
  return deduped
}

/**
 * Find the previous or next marker/segment jump target relative to currentTime.
 * @param {number} currentTime
 * @param {Array<object>} markers
 * @param {'prev' | 'next'} direction
 * @param {number} duration
 */
export function findAdjacentJumpTarget(currentTime, markers, direction, duration) {
  const t = Number(currentTime)
  if (!Number.isFinite(t)) return null
  const targets = collectJumpTargets(markers, duration)
  if (!targets.length) return null

  if (direction === 'next') {
    return targets.find((item) => item.timeSeconds > t + 0.5) || null
  }
  if (direction === 'prev') {
    for (let i = targets.length - 1; i >= 0; i -= 1) {
      if (targets[i].timeSeconds < t - 1.5) return targets[i]
    }
    return null
  }
  return null
}

/**
 * Return the narrowest range marker containing currentTime (inclusive).
 * @param {number} currentTime
 * @param {Array<object>} markers
 * @param {number} duration
 */
export function findContainingRangeMarker(currentTime, markers, duration) {
  const t = Number(currentTime)
  const dur = Number(duration)
  if (!Array.isArray(markers) || !Number.isFinite(t) || !Number.isFinite(dur) || dur <= 0) {
    return null
  }
  let best = null
  let bestSpan = Infinity
  for (const item of markers) {
    if (!item || item.kind !== 'range') continue
    const s = Number(item.startSeconds)
    const e = Number(item.endSeconds)
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue
    const start = Math.max(0, Math.min(s, e))
    const end = Math.min(dur, Math.max(s, e))
    if (end <= start) continue
    if (t >= start && t <= end) {
      const span = end - start
      if (span < bestSpan) {
        bestSpan = span
        best = { ...item, startSeconds: start, endSeconds: end }
      }
    }
  }
  return best
}

/**
 * Normalize A-B loop endpoints into a sorted, clamped loop descriptor.
 * @param {number | null | undefined} pointA
 * @param {number | null | undefined} pointB
 * @param {number} duration
 * @returns {{ a: number | null, b: number | null, active: boolean }}
 */
export function normalizeLoopRange(pointA, pointB, duration) {
  const dur = Number(duration)
  const hasA = pointA != null && Number.isFinite(Number(pointA))
  const hasB = pointB != null && Number.isFinite(Number(pointB))
  if (!Number.isFinite(dur) || dur <= 0 || (!hasA && !hasB)) {
    return { a: null, b: null, active: false }
  }
  const clampSec = (v) => Math.min(dur, Math.max(0, Number(v)))
  if (hasA && !hasB) {
    return { a: clampSec(pointA), b: null, active: false }
  }
  if (!hasA && hasB) {
    return { a: clampSec(pointB), b: null, active: false }
  }
  const aVal = clampSec(pointA)
  const bVal = clampSec(pointB)
  const a = Math.min(aVal, bVal)
  const b = Math.max(aVal, bVal)
  const active = b - a >= UNIFIED_LOOP_MIN_SPAN_SECONDS
  return { a, b, active }
}

/**
 * Determine whether playback should wrap back to loopRange.a.
 * @param {number} currentTime
 * @param {{ a: number | null, b: number | null, active: boolean } | null | undefined} loopRange
 * @returns {boolean}
 */
export function shouldLoopWrap(currentTime, loopRange) {
  if (!loopRange || !loopRange.active) return false
  if (!Number.isFinite(loopRange.a) || !Number.isFinite(loopRange.b)) return false
  const t = Number(currentTime)
  if (!Number.isFinite(t)) return false
  return t >= loopRange.b - 0.05
}

/**
 * Pure state machine for single-interactive-layer seek bar interactions.
 * - Only one pointer ID owns an active drag.
 * - timeupdate cannot override display ratio while dragging.
 * - Actual seek is committed once on release (never mid-drag).
 */
export function createUnifiedSeekController({
  getDuration,
  getViewport = null,
  getSnapTargets = null,
  isSnapEnabled = () => false,
  onPreviewChange = () => {},
  onCommitSeek = () => {},
  onMarkerSeek = null,
}) {
  const state = {
    isDragging: false,
    dragPointerId: null,
    dragRatio: 0,
    rawDragRatio: 0,
    dragTime: 0,
    hoverActive: false,
    hoverRatio: 0,
    moved: false,
    originX: 0,
    originY: 0,
    lastClientX: 0,
    scrubRate: 1,
    fineScrubUsed: false,
    snappedTarget: null,
  }

  function safeDuration() {
    const dur = Number(typeof getDuration === 'function' ? getDuration() : 0)
    return Number.isFinite(dur) && dur > 0 ? dur : 0
  }

  function safeViewport() {
    const dur = safeDuration()
    if (typeof getViewport === 'function') {
      return resolveEffectiveViewport(dur, getViewport())
    }
    return computeZoomViewport(dur, 1, 0)
  }

  function emitPreview(active, ratio, dragging, timeOverride = null) {
    const vp = safeViewport()
    const clampedRatio = clampRatio(ratio)
    const timeSeconds =
      timeOverride != null && Number.isFinite(timeOverride)
        ? timeOverride
        : timeFromViewportRatio(clampedRatio, vp)
    onPreviewChange({
      active,
      ratio: clampedRatio,
      timeSeconds,
      dragging,
      scrubRate: dragging ? state.scrubRate : 1,
      snappedTarget: dragging ? state.snappedTarget : null,
    })
  }

  function getDisplayRatio(playbackRatio) {
    if (state.isDragging) return state.dragRatio
    return clampRatio(playbackRatio)
  }

  function startDrag(pointerId, clientX, clientY, trackRect) {
    const vp = safeViewport()
    const ratio = ratioFromClientX(clientX, trackRect)
    const time = timeFromViewportRatio(ratio, vp)
    state.isDragging = true
    state.dragPointerId = pointerId
    state.dragRatio = ratio
    state.rawDragRatio = ratio
    state.dragTime = time
    state.hoverActive = true
    state.hoverRatio = ratio
    state.moved = false
    state.originX = Number(clientX) || 0
    state.originY = Number(clientY) || 0
    state.lastClientX = Number(clientX) || 0
    state.scrubRate = 1
    state.fineScrubUsed = false
    state.snappedTarget = null
    emitPreview(true, ratio, true, time)
    return ratio
  }

  function movePointer(pointerId, clientX, clientY, trackRect, options = {}) {
    const vp = safeViewport()
    const cx = Number(clientX) || 0
    const cy = Number(clientY) || 0

    if (state.isDragging) {
      if (pointerId !== state.dragPointerId) return null
      const dx = cx - state.originX
      const dy = cy - state.originY
      if (Math.hypot(dx, dy) >= UNIFIED_SEEK_DRAG_THRESHOLD_PX) {
        state.moved = true
      }

      const liftPx = Math.max(0, state.originY - cy)
      const scrubRate = resolveFineScrubRate(liftPx)
      state.scrubRate = scrubRate
      if (scrubRate < 1) {
        state.fineScrubUsed = true
      }

      const width = trackRect ? Number(trackRect.width) : 0
      let rawRatio
      if (state.fineScrubUsed && Number.isFinite(width) && width > 0) {
        const deltaRatio = ((cx - state.lastClientX) / width) * scrubRate
        rawRatio = clampRatio(state.rawDragRatio + deltaRatio)
      } else {
        rawRatio = ratioFromClientX(cx, trackRect)
      }
      state.lastClientX = cx
      state.rawDragRatio = rawRatio

      let effectiveTime = timeFromViewportRatio(rawRatio, vp)
      let effectiveRatio = rawRatio
      let snappedTarget = null

      const canSnap =
        typeof isSnapEnabled === 'function' &&
        isSnapEnabled() &&
        !options.disableSnap &&
        typeof getSnapTargets === 'function' &&
        trackRect &&
        Number.isFinite(Number(trackRect.width)) &&
        Number(trackRect.width) > 0

      if (canSnap) {
        const targets = getSnapTargets() || []
        const snap = findSnapTarget(effectiveTime, targets, vp, trackRect.width)
        if (snap) {
          snappedTarget = snap
          effectiveTime = snap.timeSeconds
          effectiveRatio = viewportRatioFromTime(effectiveTime, vp)
        }
      }

      state.snappedTarget = snappedTarget
      state.dragTime = effectiveTime
      state.dragRatio = effectiveRatio
      state.hoverRatio = effectiveRatio
      state.hoverActive = true
      emitPreview(true, effectiveRatio, true, effectiveTime)
      return effectiveRatio
    }

    const ratio = ratioFromClientX(cx, trackRect)
    state.hoverActive = true
    state.hoverRatio = ratio
    emitPreview(true, ratio, false)
    return ratio
  }

  function resetDragFlags() {
    state.isDragging = false
    state.dragPointerId = null
    state.moved = false
    state.scrubRate = 1
    state.fineScrubUsed = false
    state.snappedTarget = null
  }

  function endDrag(pointerId, clientX, trackRect, pointMarkers = []) {
    if (!state.isDragging || pointerId !== state.dragPointerId) return false
    const vp = safeViewport()
    const dur = safeDuration()
    const wasMoved = state.moved
    const usedFineOrSnap = state.fineScrubUsed || Boolean(state.snappedTarget)
    const committedDragTime = state.dragTime
    const ratio = ratioFromClientX(clientX, trackRect)

    resetDragFlags()

    if (usedFineOrSnap) {
      state.dragRatio = viewportRatioFromTime(committedDragTime, vp)
      emitPreview(state.hoverActive, state.hoverRatio, false)
      onCommitSeek(committedDragTime)
      return true
    }

    state.dragRatio = ratio
    emitPreview(state.hoverActive, state.hoverRatio, false)

    if (!wasMoved && typeof onMarkerSeek === 'function' && pointMarkers.length > 0 && trackRect) {
      const marker = findNearestPointMarker(
        ratio,
        pointMarkers,
        dur,
        trackRect.width,
        UNIFIED_POINT_HIT_RADIUS_PX,
        vp
      )
      if (marker) {
        onMarkerSeek(marker.seconds, marker)
        return true
      }
    }

    onCommitSeek(timeFromViewportRatio(ratio, vp))
    return true
  }

  function cancelDrag(pointerId) {
    if (!state.isDragging) return false
    if (pointerId != null && pointerId !== state.dragPointerId) return false
    resetDragFlags()
    emitPreview(state.hoverActive, state.hoverRatio, false)
    return true
  }

  function leaveTrack() {
    state.hoverActive = false
    if (!state.isDragging) {
      emitPreview(false, state.hoverRatio, false)
    }
  }

  return {
    state,
    getDisplayRatio,
    startDrag,
    movePointer,
    endDrag,
    cancelDrag,
    leaveTrack,
  }
}
