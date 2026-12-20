export function formatPercent(value) {
  const num = Number(value) || 0
  if (num <= 0) return '0%'
  if (num < 1) return '<1%'
  return `${Math.round(num)}%`
}

const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六']

export function formatDateWithWeekday(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return ''
  const parsed = new Date(`${isoDate}T12:00:00`)
  if (!Number.isFinite(+parsed)) return isoDate
  return `${parsed.getMonth() + 1}月${parsed.getDate()}日${WEEKDAYS[parsed.getDay()]}`
}

export function coverUrlForTarget(target) {
  if (!target || typeof target !== 'string') return ''
  if (target.startsWith('x:')) {
    return `/nassav/api/xvideos/${encodeURIComponent(target.slice(2))}/cover`
  }
  return `/nassav/api/resource/cover?avid=${encodeURIComponent(target)}&size=medium`
}

function longestStreakSpan(sortedDays) {
  let bestLen = 0
  let curLen = 0
  let bestStart = null
  let bestEnd = null
  let curStart = null
  let prevTime = null
  for (const day of sortedDays) {
    const t = Date.parse(`${day}T12:00:00`)
    if (!Number.isFinite(t)) continue
    if (prevTime !== null && Math.round((t - prevTime) / 86400000) === 1) {
      curLen += 1
    } else {
      curLen = 1
      curStart = day
    }
    if (curLen > bestLen) {
      bestLen = curLen
      bestStart = curStart
      bestEnd = day
    }
    prevTime = t
  }
  return { days: bestLen, start: bestStart, end: bestEnd }
}

function buildFallbackReplay(recap) {
  const summary = recap?.summary || {}
  const year = summary.year || new Date().getFullYear()
  const videos = Array.isArray(recap?.videos) ? recap.videos : []
  const totalVideoSec = videos.reduce((acc, item) => acc + (Number(item.seconds) || 0), 0)
  const totalWatch = Number(summary.watch_seconds) || 0

  const activeDays = Object.entries(recap?.timeline || {})
    .filter(([, sec]) => Number(sec) > 0)
    .map(([day]) => day)
    .sort()
  const span = longestStreakSpan(activeDays)

  const monthlyMap = Array.from({ length: 12 }, (_, idx) => ({
    month: idx + 1,
    seconds: 0,
    share_pct: 0,
    videos: [],
  }))
  for (const [day, sec] of Object.entries(recap?.timeline || {})) {
    const parsed = new Date(`${day}T12:00:00`)
    if (!Number.isFinite(+parsed) || parsed.getFullYear() !== year) continue
    monthlyMap[parsed.getMonth()].seconds += Number(sec) || 0
  }
  for (const entry of monthlyMap) {
    entry.seconds = Math.round(entry.seconds * 10) / 10
    entry.share_pct = totalWatch > 0 ? Math.round((entry.seconds / totalWatch) * 1000) / 10 : 0
  }

  const allVideos = videos.map((v) => {
    const sec = Number(v.seconds) || 0
    return {
      target: v.target,
      title: v.title || v.target,
      url: v.url || '',
      seconds: Math.round(sec * 10) / 10,
      share_pct: totalVideoSec > 0 ? Math.round((sec / totalVideoSec) * 1000) / 10 : 0,
      sessions: 1,
      longest_streak: 1,
      coverage: v.coverage ?? null,
      replay_seconds: Math.round((Number(v.replay_seconds) || 0) * 10) / 10,
      first_in_year: false,
      first_month: null,
      monthly_seconds: Array(12).fill(0),
      monthly_pcts: Array(12).fill(0),
    }
  })

  const topSpotlights = allVideos.slice(0, 5).map((v, idx) => {
    const raw = videos[idx] || {}
    return {
      ...v,
      tagline: '今年陪伴你最久的作品之一',
      people: Array.isArray(raw.people) ? raw.people.slice(0, 4) : [],
      tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 5) : [],
      segments: (recap?.segments || []).filter((s) => s.target === v.target).slice(0, 3),
    }
  })

  const tags = Array.isArray(recap?.tags) ? recap.tags.slice(0, 6) : []
  const maxRadar = Math.max(0, ...tags.map((t) => Number(t.seconds) || 0))
  const radarAxes = tags.map((t) => ({
    label: t.name,
    seconds: Math.round((Number(t.seconds) || 0) * 10) / 10,
    score: maxRadar > 0 ? Math.round(((Number(t.seconds) || 0) / maxRadar) * 1000) / 10 : 0,
  }))

  return {
    previous_year: {
      year: year - 1,
      has_data: false,
      watch_seconds: 0,
      videos: 0,
      active_days: 0,
      streak: 0,
      deltas: {
        watch_seconds: totalWatch,
        videos: Number(summary.videos) || 0,
        active_days: Number(summary.active_days) || 0,
        streak: Number(summary.streak) || 0,
      },
    },
    streak_detail: {
      days: span.days || Number(summary.streak) || 0,
      start: span.start,
      end: span.end,
      videos: allVideos.slice(0, 4).map((v) => ({
        target: v.target,
        title: v.title,
        url: v.url,
        seconds: v.seconds,
        share_pct: v.share_pct,
      })),
    },
    era_breakdown: {
      new_seconds: 0,
      recent_seconds: 0,
      classic_seconds: totalVideoSec,
      new_pct: 0,
      recent_pct: 0,
      classic_pct: totalVideoSec > 0 ? 100 : 0,
      discovery_seconds: 0,
      discovery_pct: 0,
    },
    top_spotlights: topSpotlights,
    monthly_breakdown: monthlyMap,
    radar_axes: radarAxes,
    all_videos: allVideos,
  }
}

export function normalizeReplayData(recap) {
  if (!recap) return null
  const summary = recap.summary || {}
  const replay = recap.replay || buildFallbackReplay(recap)
  const achievements = Array.isArray(recap.achievements) ? recap.achievements : []
  const unlocked = achievements.filter((a) => a.unlocked)
  const rareUnlocked = unlocked.filter((a) => a.rarity && a.rarity !== '一般')
  return {
    year: summary.year || new Date().getFullYear(),
    provisional: Boolean(recap.provisional),
    summary,
    analysis: recap.analysis || { personalities: [], narrative: '' },
    actions: recap.actions || {},
    achievements,
    unlockedCount: unlocked.length,
    rareUnlockedCount: rareUnlocked.length,
    chapters: Array.isArray(recap.chapters) ? recap.chapters : [],
    previousYear: replay.previous_year,
    streakDetail: replay.streak_detail,
    eraBreakdown: replay.era_breakdown,
    topSpotlights: replay.top_spotlights || [],
    monthlyBreakdown: replay.monthly_breakdown || [],
    radarAxes: replay.radar_axes || [],
    allVideos: replay.all_videos || [],
  }
}

export function computeDonutSegments(era = {}, radius = 64) {
  const circumference = 2 * Math.PI * radius
  const items = [
    { key: 'new', label: '新品', pct: Number(era.new_pct) || 0, token: 'accent-primary' },
    {
      key: 'recent',
      label: '近期作品',
      pct: Number(era.recent_pct) || 0,
      token: 'accent-secondary',
    },
    {
      key: 'classic',
      label: '經典作品',
      pct: Number(era.classic_pct) || 0,
      token: 'accent-tertiary',
    },
  ]
  const total = items.reduce((sum, item) => sum + item.pct, 0) || 1
  let cumulative = 0
  return items.map((item) => {
    const fraction = item.pct / total
    const dashLength = fraction * circumference
    const gapLength = Math.max(0, circumference - dashLength)
    const offset = -cumulative * circumference
    cumulative += fraction
    return {
      ...item,
      strokeDasharray: `${dashLength.toFixed(2)} ${gapLength.toFixed(2)}`,
      strokeDashoffset: offset.toFixed(2),
    }
  })
}

export function computeRadarGeometry(axes = [], cx = 150, cy = 150, radius = 96) {
  const count = axes.length
  if (count < 3) return { rings: [], spokes: [], labels: [], dataPoints: '', vertices: [] }

  const pointAt = (index, ratio) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count
    return {
      x: Math.round((cx + Math.cos(angle) * radius * ratio) * 10) / 10,
      y: Math.round((cy + Math.sin(angle) * radius * ratio) * 10) / 10,
      angle,
    }
  }

  const rings = [0.25, 0.5, 0.75, 1].map((ratio) =>
    Array.from({ length: count }, (_, idx) => {
      const p = pointAt(idx, ratio)
      return `${p.x},${p.y}`
    }).join(' ')
  )

  const spokes = Array.from({ length: count }, (_, idx) => {
    const p = pointAt(idx, 1)
    return { x1: cx, y1: cy, x2: p.x, y2: p.y }
  })

  const labels = axes.map((axis, idx) => {
    const p = pointAt(idx, 1.24)
    const cos = Math.cos(p.angle)
    const textAnchor = Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end'
    return {
      label: axis.label,
      x: p.x,
      y: p.y,
      textAnchor,
    }
  })

  const vertices = axes.map((axis, idx) => {
    const ratio = Math.max(0.06, Math.min(1, (Number(axis.score) || 0) / 100))
    const p = pointAt(idx, ratio)
    return {
      x: p.x,
      y: p.y,
      label: axis.label,
      score: axis.score,
      seconds: axis.seconds,
    }
  })

  const dataPoints = vertices.map((v) => `${v.x},${v.y}`).join(' ')
  return { rings, spokes, labels, dataPoints, vertices }
}

export function buildStackedMonthlyChart(monthly = [], topTargets = []) {
  const rankMap = new Map(topTargets.slice(0, 5).map((target, idx) => [target, idx]))
  const rawMax = Math.max(0, ...monthly.map((m) => Number(m.share_pct) || 0))
  const maxPct = Math.max(10, Math.ceil(rawMax / 5) * 5)
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => Math.round(maxPct * ratio))

  const bars = Array.from({ length: 12 }, (_, idx) => {
    const entry = monthly.find((m) => m.month === idx + 1) || {
      month: idx + 1,
      seconds: 0,
      share_pct: 0,
      videos: [],
    }
    const monthShare = Number(entry.share_pct) || 0
    const mSec = Number(entry.seconds) || 0
    const segments = []
    let otherSec = 0
    const rankedList = Array.isArray(entry.videos) ? entry.videos : []

    for (const v of rankedList) {
      if (rankMap.has(v.target)) {
        const shareOfYear = mSec > 0 ? (Number(v.seconds) / mSec) * monthShare : 0
        segments.push({
          target: v.target,
          title: v.title || v.target,
          rankIndex: rankMap.get(v.target),
          seconds: Number(v.seconds) || 0,
          monthSharePct: Number(v.month_share_pct) || 0,
          yearSharePct: Math.round(shareOfYear * 10) / 10,
        })
      } else {
        otherSec += Number(v.seconds) || 0
      }
    }

    if (otherSec > 0) {
      const otherYearShare = mSec > 0 ? (otherSec / mSec) * monthShare : 0
      segments.unshift({
        target: '__other__',
        title: '其它作品',
        rankIndex: -1,
        seconds: Math.round(otherSec * 10) / 10,
        monthSharePct: mSec > 0 ? Math.round((otherSec / mSec) * 1000) / 10 : 0,
        yearSharePct: Math.round(otherYearShare * 10) / 10,
      })
    }

    return {
      month: idx + 1,
      seconds: mSec,
      sharePct: monthShare,
      segments,
      topVideos: rankedList.slice(0, 6),
    }
  })

  return { maxPct, yTicks, bars }
}
