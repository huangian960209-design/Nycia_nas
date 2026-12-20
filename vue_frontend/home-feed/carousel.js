import { preloadImages } from './media.js'

export function clampIndex(index, count) {
  if (!Number.isFinite(count) || count <= 0) return 0
  if (!Number.isFinite(index)) return 0
  return Math.max(0, Math.min(count - 1, Math.trunc(index)))
}

export function applyEdgeDamping(deltaX, index, count, factor = 0.28) {
  if (count <= 1) return deltaX * factor
  if ((index <= 0 && deltaX > 0) || (index >= count - 1 && deltaX < 0)) {
    return deltaX * factor
  }
  return deltaX
}

export function detectSwipeLock(dx, dy, threshold = 8) {
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absX < threshold && absY < threshold) return null
  return absX >= absY ? 'horizontal' : 'vertical'
}

export function shouldSnapSlide(deltaX, width, velocity = 0, ratio = 0.2) {
  const safeWidth = width > 0 ? width : 320
  if (velocity <= -0.35 || deltaX <= -safeWidth * ratio) return 1
  if (velocity >= 0.35 || deltaX >= safeWidth * ratio) return -1
  return 0
}

export function visibleSlideRange(index, count) {
  if (!Number.isFinite(count) || count <= 0) return [0, -1]
  const current = clampIndex(index, count)
  return [Math.max(0, current - 1), Math.min(count - 1, current + 1)]
}

export function itemAspectRatio(item) {
  if (!item) return 1
  const width = Number(item.width)
  const height = Number(item.height)
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return Math.max(0.5, Math.min(2.2, width / height))
  }
  return item.media_type === 'video' ? 1.5 : 1
}

export function mediaSlideUrl(item, xVideoApi) {
  if (!item) return ''
  if (item.media_type === 'video') {
    return item.has_cover && xVideoApi?.coverUrl ? xVideoApi.coverUrl(item.id) : ''
  }
  return item.thumbnail_large_url || item.thumbnail_url || item.url || ''
}

export function adjacentPreloadUrls(items, index, xVideoApi) {
  if (!Array.isArray(items) || items.length <= 1) return []
  const current = clampIndex(index, items.length)
  const urls = []
  for (const offset of [-1, 1]) {
    const target = items[current + offset]
    const url = mediaSlideUrl(target, xVideoApi)
    if (url) urls.push(url)
  }
  return urls
}

export function createMediaCarousel({
  h,
  ref,
  computed,
  onMounted,
  onBeforeUnmount,
  InlinePlayer,
  xVideoApi,
  icon,
}) {
  return {
    name: 'MediaCarousel',
    props: {
      items: { type: Array, default: () => [] },
      modelValue: { type: Number, default: 0 },
      playing: { type: Boolean, default: false },
      postTitle: { type: String, default: '' },
    },
    emits: ['update:modelValue', 'update:playing', 'open-viewer'],
    setup(props, { emit }) {
      const strip = ref(null)
      const dragging = ref(false)
      const canPrev = ref(false)
      const canNext = ref(false)
      const reducedMotion = ref(false)

      const count = computed(() => props.items.length)
      const current = computed(() => clampIndex(props.modelValue, count.value))
      const hasMultiple = computed(() => count.value > 1)

      let pointerId = null
      let startX = 0
      let startScrollLeft = 0
      let moved = false
      let scrollFrame = 0
      let motionQuery = null

      function updateMotion() {
        reducedMotion.value = !!motionQuery?.matches
      }

      function preloadNeighbors(idx) {
        const urls = adjacentPreloadUrls(props.items, idx, xVideoApi)
        if (urls.length) void preloadImages(urls)
      }

      function updateScrollState() {
        const el = strip.value
        if (!el) return
        const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
        canPrev.value = el.scrollLeft > 4
        canNext.value = el.scrollLeft < maxScroll - 4

        const children = el.querySelectorAll('[data-carousel-index]')
        if (!children.length) return
        const targetX = el.scrollLeft + el.clientWidth * 0.28
        let activeIdx = current.value
        let bestDist = Infinity
        for (const child of children) {
          const idx = Number(child.getAttribute('data-carousel-index'))
          const center = child.offsetLeft + child.offsetWidth * 0.5
          const dist = Math.abs(center - targetX)
          if (dist < bestDist) {
            bestDist = dist
            activeIdx = idx
          }
        }
        if (el.scrollLeft <= 2) activeIdx = 0
        else if (maxScroll > 0 && el.scrollLeft >= maxScroll - 2) activeIdx = count.value - 1

        if (activeIdx !== current.value) {
          if (props.playing) emit('update:playing', false)
          preloadNeighbors(activeIdx)
          emit('update:modelValue', activeIdx)
        }
      }

      function onScroll() {
        if (scrollFrame) return
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = 0
          updateScrollState()
        })
      }

      function scrollByDirection(dir) {
        const el = strip.value
        if (!el) return
        const step = Math.max(200, el.clientWidth * 0.75)
        el.scrollBy({
          left: dir * step,
          behavior: reducedMotion.value ? 'instant' : 'smooth',
        })
      }

      function onPointerDown(event) {
        if (!hasMultiple.value || props.playing) return
        if (event.pointerType === 'touch') return
        if (event.button != null && event.button !== 0) return
        if (event.target?.closest?.('button, a, video')) return
        const el = strip.value
        if (!el) return
        pointerId = event.pointerId
        startX = event.clientX
        startScrollLeft = el.scrollLeft
        moved = false
        dragging.value = true
      }

      function onPointerMove(event) {
        if (pointerId === null || event.pointerId !== pointerId) return
        const el = strip.value
        if (!el) return
        const dx = event.clientX - startX
        if (Math.abs(dx) > 6) {
          moved = true
          el.setPointerCapture?.(pointerId)
        }
        if (moved) {
          el.scrollLeft = startScrollLeft - dx
        }
      }

      function finishPointer(event) {
        if (pointerId === null || (event && event.pointerId !== pointerId)) return
        pointerId = null
        dragging.value = false
        if (moved) {
          setTimeout(() => {
            moved = false
          }, 0)
        }
      }

      function onItemActivate(item, index) {
        if (moved) return
        if (index !== current.value) emit('update:modelValue', index)
        if (item.media_type === 'video') {
          if (item.file_exists || item.has_video) emit('update:playing', true)
        } else {
          emit('open-viewer', index)
        }
      }

      function renderItemMedia(item, index) {
        const isVideo = item.media_type === 'video'
        const isCurrent = index === current.value
        if (isVideo && isCurrent && props.playing) {
          return [
            h(InlinePlayer, {
              resource: { ...item, avid: `x:${item.id}`, feedType: 'x' },
            }),
          ]
        }
        if (isVideo) {
          return [
            item.has_cover
              ? h('img', {
                  src: xVideoApi.coverUrl(item.id),
                  alt: item.title || props.postTitle || '影片封面',
                  loading: index <= 2 ? 'eager' : 'lazy',
                  draggable: false,
                })
              : h('span', { class: 'home-feed-carousel-empty' }, '無封面'),
            h('span', { class: 'home-feed-carousel-play-hint', 'aria-hidden': 'true' }, [
              icon('m9 5 11 7-11 7z'),
            ]),
          ]
        }
        return [
          h('img', {
            src: mediaSlideUrl(item, xVideoApi),
            alt: item.title || props.postTitle || '照片',
            loading: index <= 2 ? 'eager' : 'lazy',
            draggable: false,
          }),
        ]
      }

      onMounted(() => {
        if (typeof matchMedia === 'function') {
          motionQuery = matchMedia('(prefers-reduced-motion: reduce)')
          updateMotion()
          motionQuery.addEventListener?.('change', updateMotion)
        }
        const el = strip.value
        if (el && hasMultiple.value) {
          if (current.value > 0) {
            const target = el.querySelector(`[data-carousel-index="${current.value}"]`)
            if (target) el.scrollLeft = Math.max(0, target.offsetLeft - 4)
          }
          updateScrollState()
        }
        preloadNeighbors(current.value)
      })

      onBeforeUnmount(() => {
        motionQuery?.removeEventListener?.('change', updateMotion)
        if (scrollFrame) cancelAnimationFrame(scrollFrame)
        pointerId = null
      })

      return () => {
        if (!count.value) return null

        if (!hasMultiple.value) {
          const item = props.items[0]
          return h(
            'div',
            {
              class: 'home-feed-carousel-single',
              role: 'region',
              'aria-label': props.postTitle || '媒體貼文',
              onClick: () => {
                if (!props.playing) onItemActivate(item, 0)
              },
            },
            renderItemMedia(item, 0)
          )
        }

        return h(
          'div',
          {
            class: 'home-feed-carousel-shell',
            role: 'region',
            'aria-roledescription': '橫向媒體列',
            'aria-label': props.postTitle || '媒體貼文',
          },
          [
            h(
              'div',
              {
                ref: strip,
                class: ['home-feed-carousel-strip', { 'is-dragging': dragging.value }],
                tabindex: 0,
                onScroll,
                onPointerdown: onPointerDown,
                onPointermove: onPointerMove,
                onPointerup: finishPointer,
                onPointercancel: finishPointer,
                onKeydown: (event) => {
                  if (event.key === 'ArrowLeft') {
                    event.preventDefault()
                    scrollByDirection(-1)
                  } else if (event.key === 'ArrowRight') {
                    event.preventDefault()
                    scrollByDirection(1)
                  }
                },
              },
              props.items.map((item, index) =>
                h(
                  'div',
                  {
                    key: `${item.media_type}:${item.id}`,
                    'data-carousel-index': String(index),
                    class: 'home-feed-carousel-item',
                    style: { aspectRatio: String(itemAspectRatio(item)) },
                    onClick: () => {
                      if (!props.playing) onItemActivate(item, index)
                    },
                  },
                  renderItemMedia(item, index)
                )
              )
            ),
            h(
              'span',
              { class: 'home-feed-carousel-counter', 'aria-live': 'polite' },
              `${current.value + 1} / ${count.value}`
            ),
            canPrev.value
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'home-feed-carousel-arrow is-prev',
                    'aria-label': '向左捲動媒體',
                    onClick: (event) => {
                      event.stopPropagation()
                      scrollByDirection(-1)
                    },
                  },
                  [icon('M15 18l-6-6 6-6')]
                )
              : null,
            canNext.value
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'home-feed-carousel-arrow is-next',
                    'aria-label': '向右捲動媒體',
                    onClick: (event) => {
                      event.stopPropagation()
                      scrollByDirection(1)
                    },
                  },
                  [icon('M9 18l6-6-6-6')]
                )
              : null,
          ]
        )
      }
    },
  }
}
