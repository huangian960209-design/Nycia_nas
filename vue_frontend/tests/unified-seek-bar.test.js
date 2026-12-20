import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  clampRatio,
  collectJumpTargets,
  collectSnapTargets,
  computeBufferedRanges,
  computeZoomViewport,
  createUnifiedSeekController,
  findAdjacentJumpTarget,
  findContainingRangeMarker,
  findNearestPointMarker,
  findRangeMarkerAtRatio,
  findSnapTarget,
  followPlaybackViewport,
  normalizeLoopRange,
  panZoomViewport,
  previewLeftPx,
  projectRangeToViewport,
  ratioFromClientX,
  ratioFromTime,
  resolveFineScrubRate,
  resolveSeekBarDuration,
  shouldLoopWrap,
  timeFromRatio,
  timeFromViewportRatio,
  viewportRatioFromTime,
} from '../src/lib/unified-seek-bar.js'

describe('unified seek bar math', () => {
  const trackRect = { left: 100, width: 400 }

  it('clamps ratios and resolves duration safely', () => {
    assert.equal(clampRatio(-0.5), 0)
    assert.equal(clampRatio(0.42), 0.42)
    assert.equal(clampRatio(2), 1)
    assert.equal(clampRatio(Number.NaN), 0)
    assert.equal(resolveSeekBarDuration(120, 100), 120)
    assert.equal(resolveSeekBarDuration(0, 100), 100)
    assert.equal(resolveSeekBarDuration(Number.NaN, -5), 0)
  })

  it('maps clientX, ratio, and time consistently', () => {
    assert.equal(ratioFromClientX(100, trackRect), 0)
    assert.equal(ratioFromClientX(300, trackRect), 0.5)
    assert.equal(ratioFromClientX(700, trackRect), 1)
    assert.equal(ratioFromClientX(20, trackRect), 0)
    assert.equal(ratioFromClientX(200, { left: 0, width: 0 }), 0)

    assert.equal(timeFromRatio(0.25, 200), 50)
    assert.equal(timeFromRatio(1.5, 200), 200)
    assert.equal(ratioFromTime(50, 200), 0.25)
    assert.equal(ratioFromTime(50, 0), 0)
  })

  it('clamps thumbnail preview popover within track bounds', () => {
    assert.equal(previewLeftPx(0, 400, 168), 0)
    assert.equal(previewLeftPx(0.5, 400, 168), 116)
    assert.equal(previewLeftPx(1, 400, 168), 232)
    assert.equal(previewLeftPx(0.5, 100, 168), 0)
  })

  it('merges overlapping buffered ranges and supports TimeRanges-like objects', () => {
    const merged = computeBufferedRanges(
      [
        { start: 0, end: 25 },
        { start: 20, end: 50 },
        { start: 75, end: 120 },
      ],
      100
    )
    assert.deepEqual(merged, [
      { leftPct: 0, widthPct: 50 },
      { leftPct: 75, widthPct: 25 },
    ])

    const timeRangesLike = {
      length: 2,
      start: (i) => (i === 0 ? 10 : 60),
      end: (i) => (i === 0 ? 30 : 80),
    }
    assert.deepEqual(computeBufferedRanges(timeRangesLike, 100), [
      { leftPct: 10, widthPct: 20 },
      { leftPct: 60, widthPct: 20 },
    ])
    assert.deepEqual(computeBufferedRanges(null, 100), [])
  })

  it('hit-tests point and ultra-short range markers accurately', () => {
    const points = [{ seconds: 25 }, { seconds: 75 }]
    assert.equal(findNearestPointMarker(0.255, points, 100, 400, 10)?.seconds, 25)
    assert.equal(findNearestPointMarker(0.5, points, 100, 400, 10), null)

    const ranges = [
      { id: 'short', startSeconds: 50, endSeconds: 50.1 },
      { id: 'wide', startSeconds: 10, endSeconds: 40 },
    ]
    assert.equal(findRangeMarkerAtRatio(0.5, ranges, 100, 400, 10)?.id, 'short')
    assert.equal(findRangeMarkerAtRatio(0.2, ranges, 100, 400, 10)?.id, 'wide')
    assert.equal(findRangeMarkerAtRatio(0.9, ranges, 100, 400, 10), null)
  })
})

describe('unified seek controller state machine', () => {
  const rect = { left: 0, width: 100 }

  it('updates preview during drag, ignores timeupdate, and commits seek once on release', () => {
    const previews = []
    const seeks = []
    const markerSeeks = []
    const ctrl = createUnifiedSeekController({
      getDuration: () => 200,
      onPreviewChange: (p) => previews.push(p),
      onCommitSeek: (s) => seeks.push(s),
      onMarkerSeek: (s) => markerSeeks.push(s),
    })

    // Hover updates preview without seeking
    ctrl.movePointer(1, 20, 0, rect)
    assert.equal(previews.at(-1).active, true)
    assert.equal(previews.at(-1).timeSeconds, 40)
    assert.equal(seeks.length, 0)

    // Start drag does not seek immediately
    ctrl.startDrag(1, 30, 0, rect)
    assert.equal(ctrl.state.isDragging, true)
    assert.equal(seeks.length, 0)
    assert.equal(ctrl.getDisplayRatio(0.1), 0.3)

    // Secondary pointer is ignored during drag
    assert.equal(ctrl.movePointer(2, 90, 0, rect), null)
    assert.equal(ctrl.getDisplayRatio(0.85), 0.3)

    // Moving active pointer clamps outside bounds and timeupdate still cannot override
    ctrl.movePointer(1, 150, 0, rect)
    assert.equal(ctrl.getDisplayRatio(0.1), 1)
    assert.equal(previews.at(-1).timeSeconds, 200)
    assert.equal(seeks.length, 0)

    // End drag commits seek exactly once
    assert.equal(ctrl.endDrag(1, 60, rect), true)
    assert.deepEqual(seeks, [120])
    assert.equal(markerSeeks.length, 0)
    assert.equal(ctrl.state.isDragging, false)
    assert.equal(ctrl.getDisplayRatio(0.45), 0.45)
  })

  it('snaps stationary click to nearest point marker and ignores cancelled drag', () => {
    const seeks = []
    const markerSeeks = []
    const ctrl = createUnifiedSeekController({
      getDuration: () => 100,
      onCommitSeek: (s) => seeks.push(s),
      onMarkerSeek: (s) => markerSeeks.push(s),
    })

    const markers = [{ seconds: 50 }]
    ctrl.startDrag(1, 51, 0, rect)
    ctrl.endDrag(1, 51, rect, markers)
    assert.deepEqual(markerSeeks, [50])
    assert.equal(seeks.length, 0)

    ctrl.startDrag(2, 10, 0, rect)
    ctrl.movePointer(2, 80, 0, rect)
    assert.equal(ctrl.cancelDrag(1), false) // wrong pointerId
    assert.equal(ctrl.cancelDrag(2), true)
    assert.equal(ctrl.state.isDragging, false)
    assert.equal(seeks.length, 0)
  })

  it('slows down scrubbing smoothly when pointer lifts upward (fine scrubbing)', () => {
    const previews = []
    const seeks = []
    const ctrl = createUnifiedSeekController({
      getDuration: () => 200,
      onPreviewChange: (p) => previews.push(p),
      onCommitSeek: (s) => seeks.push(s),
    })

    ctrl.startDrag(1, 50, 100, rect) // 50% -> 100s
    // Lift 100px upward -> 0.25x sensitivity, move +20px right on 100px track -> +0.2 * 0.25 = +0.05 ratio
    ctrl.movePointer(1, 70, 0, rect)
    assert.equal(previews.at(-1).scrubRate, 0.25)
    assert.ok(Math.abs(previews.at(-1).ratio - 0.55) < 1e-6)
    assert.ok(Math.abs(previews.at(-1).timeSeconds - 110) < 1e-4)

    // Release commits the fine-scrubbed time directly rather than jumping to clientX
    ctrl.endDrag(1, 70, rect)
    assert.equal(seeks.length, 1)
    assert.ok(Math.abs(seeks[0] - 110) < 1e-4)
  })

  it('snaps to markers while dragging and bypasses snap when disableSnap is true', () => {
    const previews = []
    const seeks = []
    const vp = computeZoomViewport(100, 1, 0)
    const markers = [{ kind: 'point', seconds: 50, label: '高潮' }]
    const ctrl = createUnifiedSeekController({
      getDuration: () => 100,
      getViewport: () => vp,
      getSnapTargets: () => collectSnapTargets(markers, null, 100),
      isSnapEnabled: () => true,
      onPreviewChange: (p) => previews.push(p),
      onCommitSeek: (s) => seeks.push(s),
    })

    ctrl.startDrag(1, 10, 0, rect)
    // Within 8px of 50% on a 100px track
    ctrl.movePointer(1, 47, 0, rect)
    assert.equal(previews.at(-1).snappedTarget?.timeSeconds, 50)
    assert.equal(previews.at(-1).timeSeconds, 50)

    // Holding Shift disables snap
    ctrl.movePointer(1, 47, 0, rect, { disableSnap: true })
    assert.equal(previews.at(-1).snappedTarget, null)
    assert.equal(previews.at(-1).timeSeconds, 47)

    // Re-enable snap and release on snapped point
    ctrl.movePointer(1, 47, 0, rect)
    ctrl.endDrag(1, 47, rect)
    assert.deepEqual(seeks, [50])
  })
})

describe('Phase 2 smart timeline math', () => {
  it('resolves fine scrubbing rate tiers by lift distance', () => {
    assert.equal(resolveFineScrubRate(-10), 1)
    assert.equal(resolveFineScrubRate(0), 1)
    assert.equal(resolveFineScrubRate(45), 0.5)
    assert.equal(resolveFineScrubRate(95), 0.25)
    assert.equal(resolveFineScrubRate(160), 0.1)
  })

  it('computes, pans, follows, and projects zoom viewports accurately', () => {
    const vp = computeZoomViewport(1000, 5, 500)
    assert.equal(vp.zoom, 5)
    assert.equal(vp.span, 200)
    assert.equal(vp.start, 400)
    assert.equal(vp.end, 600)

    // Clamps near start and end
    assert.equal(computeZoomViewport(1000, 5, 10).start, 0)
    assert.equal(computeZoomViewport(1000, 5, 990).end, 1000)

    const panned = panZoomViewport(vp, 900)
    assert.equal(panned.start, 800)
    assert.equal(panned.end, 1000)

    // Follow stays put when playhead is inside viewport, pans when outside
    assert.equal(followPlaybackViewport(vp, 520), vp)
    const followed = followPlaybackViewport(vp, 650)
    assert.equal(followed.start, 620)

    assert.equal(timeFromViewportRatio(0.5, vp), 500)
    assert.equal(viewportRatioFromTime(500, vp), 0.5)

    assert.deepEqual(projectRangeToViewport(350, 450, vp), { leftPct: 0, widthPct: 25 })
    assert.equal(projectRangeToViewport(0, 100, vp), null)

    const bufferedZoomed = computeBufferedRanges([{ start: 300, end: 500 }], 1000, vp)
    assert.deepEqual(bufferedZoomed, [{ leftPct: 0, widthPct: 50 }])
  })

  it('finds snap targets, adjacent jump targets, and containing ranges', () => {
    const markers = [
      { kind: 'point', seconds: 10, label: 'P1' },
      { kind: 'range', startSeconds: 20, endSeconds: 40, label: 'R1' },
      { kind: 'range', startSeconds: 25, endSeconds: 30, label: 'R2' },
    ]
    const loopRange = normalizeLoopRange(60, 80, 100)
    const vp = computeZoomViewport(100, 1, 0)

    const snaps = collectSnapTargets(markers, loopRange, 100)
    assert.equal(snaps.length, 7)
    assert.equal(findSnapTarget(21, snaps, vp, 400, 8)?.timeSeconds, 20)
    assert.equal(findSnapTarget(50, snaps, vp, 400, 8), null)

    const jumps = collectJumpTargets(markers, 100)
    assert.deepEqual(
      jumps.map((j) => j.timeSeconds),
      [10, 20, 25]
    )
    assert.equal(findAdjacentJumpTarget(10, markers, 'next', 100)?.timeSeconds, 20)
    assert.equal(findAdjacentJumpTarget(22, markers, 'prev', 100)?.timeSeconds, 20)
    assert.equal(findAdjacentJumpTarget(21, markers, 'prev', 100)?.timeSeconds, 10)
    assert.equal(findAdjacentJumpTarget(90, markers, 'next', 100), null)

    assert.equal(findContainingRangeMarker(27, markers, 100)?.label, 'R2')
    assert.equal(findContainingRangeMarker(22, markers, 100)?.label, 'R1')
    assert.equal(findContainingRangeMarker(5, markers, 100), null)
  })

  it('normalizes A-B loop ranges and detects wrap-around', () => {
    assert.deepEqual(normalizeLoopRange(80, 20, 100), { a: 20, b: 80, active: true })
    assert.deepEqual(normalizeLoopRange(20, 20.1, 100), { a: 20, b: 20.1, active: false })
    assert.deepEqual(normalizeLoopRange(30, null, 100), { a: 30, b: null, active: false })

    const active = normalizeLoopRange(20, 80, 100)
    assert.equal(shouldLoopWrap(79.5, active), false)
    assert.equal(shouldLoopWrap(79.96, active), true)
    assert.equal(shouldLoopWrap(81, active), true)
    assert.equal(shouldLoopWrap(50, normalizeLoopRange(20, 20.1, 100)), false)
  })
})
