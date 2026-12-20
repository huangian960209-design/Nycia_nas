<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { calendarWeeks, durationLabel } from '../lib/insights-presentation.js'

const props = defineProps({
  start: { type: String, required: true },
  end: { type: String, required: true },
  timeline: { type: Object, default: () => ({}) },
})

const scroller = ref(null)
const hoveredDay = ref(null)
const weeks = computed(() => calendarWeeks(props.start, props.end, props.timeline))
const maximum = computed(() => Math.max(1, ...Object.values(props.timeline)))

function cellStyle(day) {
  if (!day.valid) return { visibility: 'hidden' }
  if (!day.seconds) {
    return { backgroundColor: 'color-mix(in srgb, var(--text-muted) 16%, var(--bg-primary))' }
  }
  const ratio = day.seconds / maximum.value
  const opacity = ratio >= 0.75 ? 1 : ratio >= 0.45 ? 0.78 : ratio >= 0.2 ? 0.56 : 0.36
  return { backgroundColor: 'var(--accent-primary)', opacity }
}

function scrollToLatest() {
  if (scroller.value) {
    scroller.value.scrollLeft = scroller.value.scrollWidth
  }
}

onMounted(() => {
  void nextTick(scrollToLatest)
})

watch(weeks, () => {
  void nextTick(scrollToLatest)
})
</script>

<template>
  <div class="flex flex-col gap-3">
    <div ref="scroller" class="overflow-x-auto pb-2" aria-label="每日觀看日曆熱力圖">
      <div class="flex min-w-max gap-1.5">
        <div
          class="grid shrink-0 gap-1 pt-6 pr-1 text-[11px] leading-3 text-text-muted"
          style="grid-template-rows: repeat(7, 12px)"
        >
          <span v-for="day in ['一', '二', '三', '四', '五', '六', '日']" :key="day">
            {{ day }}
          </span>
        </div>
        <div v-for="(week, index) in weeks" :key="index" class="flex flex-col gap-1">
          <span
            class="h-5 w-3 overflow-visible whitespace-nowrap text-[11px] leading-5 text-text-muted"
          >
            {{ week.find((day) => day.month)?.month || '' }}
          </span>
          <span
            v-for="day in week"
            :key="day.date"
            class="h-3 w-3 rounded-sm transition-transform duration-150 hover:scale-125"
            :style="cellStyle(day)"
            :title="day.valid ? `${day.date} · ${durationLabel(day.seconds)}` : ''"
            @mouseenter="day.valid && (hoveredDay = day)"
            @mouseleave="hoveredDay = null"
          />
        </div>
      </div>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
      <span>
        {{
          hoveredDay
            ? `${hoveredDay.date} · ${durationLabel(hoveredDay.seconds)}`
            : '滑過方格查看單日紀錄'
        }}
      </span>
      <div class="flex items-center gap-1.5">
        <span>較少</span>
        <span
          class="h-3 w-3 rounded-sm"
          style="background-color: color-mix(in srgb, var(--text-muted) 16%, var(--bg-primary))"
        />
        <span
          v-for="opacity in [0.36, 0.56, 0.78, 1]"
          :key="opacity"
          class="h-3 w-3 rounded-sm bg-accent-primary"
          :style="{ opacity }"
        />
        <span>較多</span>
      </div>
    </div>
  </div>
</template>
