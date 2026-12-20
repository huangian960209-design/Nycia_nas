import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildStackedMonthlyChart,
  computeDonutSegments,
  computeRadarGeometry,
  coverUrlForTarget,
  formatDateWithWeekday,
  formatPercent,
  normalizeReplayData,
} from '../src/lib/insights-replay.js'

test('formatPercent and formatDateWithWeekday format edge cases cleanly', () => {
  assert.equal(formatPercent(0), '0%')
  assert.equal(formatPercent(0.4), '<1%')
  assert.equal(formatPercent(25.6), '26%')
  assert.equal(formatDateWithWeekday('2026-11-12'), '11月12日週四')
  assert.equal(coverUrlForTarget('x:42'), '/nassav/api/xvideos/42/cover')
  assert.equal(coverUrlForTarget('ABC-123'), '/nassav/api/resource/cover?avid=ABC-123&size=medium')
})

test('normalizeReplayData synthesizes fallback view-model for legacy snapshots', () => {
  const legacy = {
    provisional: false,
    summary: { year: 2025, watch_seconds: 600, videos: 1, active_days: 2, streak: 2 },
    videos: [{ target: 'VID-1', title: 'Sample', seconds: 600, coverage: 0.8 }],
    tags: [{ name: 'TagA', seconds: 600 }],
    people: [{ name: 'Person1', seconds: 600 }],
    timeline: { '2025-05-01': 300, '2025-05-02': 300 },
    achievements: [
      { key: 'k1', name: 'Ach', rarity: '稀有', unlocked: true, value: 1, threshold: 1 },
    ],
    chapters: [{ title: 'T', text: 'B' }],
  }
  const normalized = normalizeReplayData(legacy)
  assert.equal(normalized.year, 2025)
  assert.equal(normalized.unlockedCount, 1)
  assert.equal(normalized.rareUnlockedCount, 1)
  assert.equal(normalized.streakDetail.days, 2)
  assert.equal(normalized.streakDetail.start, '2025-05-01')
  assert.equal(normalized.topSpotlights.length, 1)
  assert.equal(normalized.monthlyBreakdown.length, 12)
  assert.equal(normalized.monthlyBreakdown[4].share_pct, 100)
})

test('computeDonutSegments, computeRadarGeometry, and buildStackedMonthlyChart return valid SVG geometry', () => {
  const segs = computeDonutSegments({ new_pct: 10, recent_pct: 60, classic_pct: 30 }, 62)
  assert.equal(segs.length, 3)
  assert.equal(segs[0].strokeDashoffset, '0.00')

  const radar = computeRadarGeometry([
    { label: 'A', score: 100, seconds: 100 },
    { label: 'B', score: 50, seconds: 50 },
    { label: 'C', score: 25, seconds: 25 },
  ])
  assert.equal(radar.rings.length, 4)
  assert.equal(radar.vertices.length, 3)
  assert.ok(radar.dataPoints.includes(','))

  const stacked = buildStackedMonthlyChart(
    [
      {
        month: 6,
        seconds: 100,
        share_pct: 100,
        videos: [
          { target: 'V1', title: 'One', seconds: 70, month_share_pct: 70 },
          { target: 'V9', title: 'Other', seconds: 30, month_share_pct: 30 },
        ],
      },
    ],
    ['V1']
  )
  assert.equal(stacked.bars.length, 12)
  assert.equal(stacked.bars[5].segments.length, 2)
  assert.equal(stacked.bars[5].segments[0].target, '__other__')
  assert.equal(stacked.bars[5].segments[1].target, 'V1')
})
