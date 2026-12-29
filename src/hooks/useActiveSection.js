import { useEffect, useState } from 'react'

/**
 * Sub-sections that the desktop bar rolls up under "Engineering" (see
 * data/navigation.js). While the reading position is inside one of them, the
 * Engineering item should stay highlighted instead of clearing the indicator.
 */
const NAV_GROUP = {
  architecture: 'engineering',
  database: 'engineering',
  security: 'engineering',
  api: 'engineering',
  activity: 'engineering',
}

/**
 * Scroll-spy backed by IntersectionObserver rather than scroll offsets, so it
 * stays accurate when sections change height (expanding cards, opened panels).
 *
 * Picks the entry closest to the viewport's upper third — the reading position
 * — instead of simply the first intersecting one, which would flip early on
 * tall sections.
 *
 * Sections below the fold are lazy chunks, so they are often absent when this
 * effect first runs. A MutationObserver re-syncs the observed elements as the
 * chunks mount; otherwise the spy would observe only the eager hero and stay
 * stuck on the first item.
 */
export function useActiveSection(sectionIds, { enabled = true } = {}) {
  const [activeId, setActiveId] = useState(sectionIds[0] ?? null)

  useEffect(() => {
    if (!enabled || typeof IntersectionObserver === 'undefined') return

    const visible = new Map()
    let observer = null
    let observedKey = ''

    const pickActive = () => {
      if (visible.size === 0) return

      const anchor = window.innerHeight / 3
      let best = null
      let bestDistance = Infinity

      for (const entry of visible.values()) {
        const distance = Math.abs(entry.boundingClientRect.top - anchor)
        if (distance < bestDistance) {
          bestDistance = distance
          best = entry.target.id
        }
      }

      if (best) setActiveId(NAV_GROUP[best] ?? best)
    }

    const connect = () => {
      const elements = sectionIds.map((id) => document.getElementById(id)).filter(Boolean)
      const key = elements.map((element) => element.id).join('|')
      if (key === observedKey) return

      observedKey = key
      observer?.disconnect()
      visible.clear()

      if (elements.length === 0) {
        observer = null
        return
      }

      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              visible.set(entry.target.id, entry)
            } else {
              visible.delete(entry.target.id)
            }
          }
          pickActive()
        },
        {
          // A band across the middle of the viewport keeps the active item stable.
          rootMargin: '-20% 0px -55% 0px',
          threshold: [0, 0.15, 0.5, 1],
        },
      )

      elements.forEach((element) => observer.observe(element))
    }

    connect()

    const mutations = new MutationObserver(connect)
    mutations.observe(document.body, { childList: true, subtree: true })

    return () => {
      mutations.disconnect()
      observer?.disconnect()
    }
  }, [sectionIds, enabled])

  return activeId
}
