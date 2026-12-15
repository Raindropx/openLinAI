import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

const MOUSE_DRAG_THRESHOLD_PX = 6
const TOUCH_CANCEL_THRESHOLD_PX = 8
const TOUCH_HOLD_DELAY_MS = 200
const AUTO_SCROLL_EDGE_PX = 40
const AUTO_SCROLL_MAX_SPEED_PX = 12
const CLICK_SUPPRESS_WINDOW_MS = 80

export interface ReorderDisplayEntry {
  url: string
  originalIndex: number
}

export interface ActiveImageDrag {
  url: string
  fromIndex: number
  toIndex: number
  clientX: number
  clientY: number
  grabOffsetX: number
  grabOffsetY: number
  width: number
  height: number
}

interface PendingDrag {
  pointerId: number
  pointerType: string
  fromIndex: number
  url: string
  startX: number
  startY: number
  grabOffsetX: number
  grabOffsetY: number
  width: number
  height: number
  holdTimer: number | null
}

export function reorderItems<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items]
  }
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

function isInteractiveTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    Boolean(target.closest('button, a, input, textarea, [data-no-drag="true"]'))
  )
}

interface UseImageReorderOptions {
  urls: readonly string[]
  disabled?: boolean
  onReorder: (fromIndex: number, toIndex: number) => void
}

export function useImageReorder({
  urls,
  disabled = false,
  onReorder,
}: UseImageReorderOptions) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const slotRefs = useRef<Array<HTMLDivElement | null>>([])
  const [activeDrag, setActiveDrag] = useState<ActiveImageDrag | null>(null)

  const pendingRef = useRef<PendingDrag | null>(null)
  const activeDragRef = useRef<ActiveImageDrag | null>(null)
  const onReorderRef = useRef(onReorder)
  onReorderRef.current = onReorder
  const urlsRef = useRef(urls)
  urlsRef.current = urls

  const bodyStylesRef = useRef<{
    userSelect: string
    cursor: string
  } | null>(null)
  const rafRef = useRef<number | null>(null)
  const clickSuppressCleanupRef = useRef<(() => void) | null>(null)

  slotRefs.current.length = urls.length

  const computeTargetIndex = useCallback((draggedCenterX: number, fallback: number) => {
    const count = urlsRef.current.length
    let bestIndex = fallback
    let bestDistance = Number.POSITIVE_INFINITY

    for (let index = 0; index < count; index += 1) {
      const node = slotRefs.current[index]
      if (!node) continue
      const rect = node.getBoundingClientRect()
      const centerX = rect.left + rect.width / 2
      const distance = Math.abs(draggedCenterX - centerX)
      if (distance < bestDistance) {
        bestDistance = distance
        bestIndex = index
      }
    }

    return bestIndex
  }, [])

  const restoreBodyStyles = useCallback(() => {
    if (!bodyStylesRef.current) return
    document.body.style.userSelect = bodyStylesRef.current.userSelect
    document.body.style.cursor = bodyStylesRef.current.cursor
    bodyStylesRef.current = null
  }, [])

  const stopAutoScroll = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const clearPending = useCallback(() => {
    const pending = pendingRef.current
    if (pending?.holdTimer !== null && pending?.holdTimer !== undefined) {
      window.clearTimeout(pending.holdTimer)
    }
    pendingRef.current = null
  }, [])

  const suppressNextClick = useCallback(() => {
    clickSuppressCleanupRef.current?.()
    let timerId: number | null = null

    const cleanup = () => {
      window.removeEventListener('click', handleClick, true)
      if (timerId !== null) {
        window.clearTimeout(timerId)
        timerId = null
      }
      if (clickSuppressCleanupRef.current === cleanup) {
        clickSuppressCleanupRef.current = null
      }
    }

    const handleClick = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      cleanup()
    }

    window.addEventListener('click', handleClick, true)
    timerId = window.setTimeout(cleanup, CLICK_SUPPRESS_WINDOW_MS)
    clickSuppressCleanupRef.current = cleanup
  }, [])

  const stopTrackingListenersRef = useRef<(() => void) | null>(null)

  const finishDrag = useCallback(
    (commit: boolean) => {
      const current = activeDragRef.current
      clearPending()
      stopAutoScroll()
      stopTrackingListenersRef.current?.()
      stopTrackingListenersRef.current = null
      restoreBodyStyles()

      if (current) {
        activeDragRef.current = null
        setActiveDrag(null)
        suppressNextClick()
        if (commit && current.fromIndex !== current.toIndex) {
          onReorderRef.current(current.fromIndex, current.toIndex)
        }
      }
    },
    [clearPending, restoreBodyStyles, stopAutoScroll, suppressNextClick],
  )

  const startAutoScroll = useCallback(() => {
    if (rafRef.current !== null) return

    const step = () => {
      const drag = activeDragRef.current
      const container = listRef.current
      if (!drag || !container) {
        rafRef.current = null
        return
      }

      const rect = container.getBoundingClientRect()
      const maxScrollLeft = container.scrollWidth - container.clientWidth
      if (maxScrollLeft > 0) {
        let delta = 0
        if (drag.clientX < rect.left + AUTO_SCROLL_EDGE_PX && container.scrollLeft > 0) {
          const ratio = Math.min(
            1,
            (rect.left + AUTO_SCROLL_EDGE_PX - drag.clientX) / AUTO_SCROLL_EDGE_PX,
          )
          delta = -Math.ceil(ratio * AUTO_SCROLL_MAX_SPEED_PX)
        } else if (
          drag.clientX > rect.right - AUTO_SCROLL_EDGE_PX &&
          container.scrollLeft < maxScrollLeft
        ) {
          const ratio = Math.min(
            1,
            (drag.clientX - (rect.right - AUTO_SCROLL_EDGE_PX)) /
              AUTO_SCROLL_EDGE_PX,
          )
          delta = Math.ceil(ratio * AUTO_SCROLL_MAX_SPEED_PX)
        }

        if (delta !== 0) {
          container.scrollLeft += delta
          const draggedCenterX = drag.clientX - drag.grabOffsetX + drag.width / 2
          const nextToIndex = computeTargetIndex(draggedCenterX, drag.toIndex)
          if (nextToIndex !== drag.toIndex) {
            const updated: ActiveImageDrag = { ...drag, toIndex: nextToIndex }
            activeDragRef.current = updated
            setActiveDrag(updated)
          }
        }
      }

      rafRef.current = window.requestAnimationFrame(step)
    }

    rafRef.current = window.requestAnimationFrame(step)
  }, [computeTargetIndex])

  const activateDrag = useCallback(
    (pending: PendingDrag, clientX: number, clientY: number) => {
      if (pending.holdTimer !== null) {
        window.clearTimeout(pending.holdTimer)
        pending.holdTimer = null
      }

      window.getSelection()?.removeAllRanges()
      if (!bodyStylesRef.current) {
        bodyStylesRef.current = {
          userSelect: document.body.style.userSelect,
          cursor: document.body.style.cursor,
        }
        document.body.style.userSelect = 'none'
        document.body.style.cursor = 'grabbing'
      }

      const draggedCenterX = clientX - pending.grabOffsetX + pending.width / 2
      const next: ActiveImageDrag = {
        url: pending.url,
        fromIndex: pending.fromIndex,
        toIndex: computeTargetIndex(draggedCenterX, pending.fromIndex),
        clientX,
        clientY,
        grabOffsetX: pending.grabOffsetX,
        grabOffsetY: pending.grabOffsetY,
        width: pending.width,
        height: pending.height,
      }

      activeDragRef.current = next
      setActiveDrag(next)
      startAutoScroll()
    },
    [computeTargetIndex, startAutoScroll],
  )

  const handleItemPointerDown = useCallback(
    (index: number, event: ReactPointerEvent<HTMLDivElement>) => {
      if (disabled || urlsRef.current.length <= 1) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (isInteractiveTarget(event.target)) return

      const url = urlsRef.current[index]
      if (!url) return

      finishDrag(false)

      const rect = event.currentTarget.getBoundingClientRect()
      const pending: PendingDrag = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        fromIndex: index,
        url,
        startX: event.clientX,
        startY: event.clientY,
        grabOffsetX: event.clientX - rect.left,
        grabOffsetY: event.clientY - rect.top,
        width: rect.width,
        height: rect.height,
        holdTimer: null,
      }
      pendingRef.current = pending

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const currentPending = pendingRef.current
        if (!currentPending || moveEvent.pointerId !== currentPending.pointerId) {
          return
        }

        const currentActive = activeDragRef.current
        if (!currentActive) {
          const dx = moveEvent.clientX - currentPending.startX
          const dy = moveEvent.clientY - currentPending.startY
          const distance = Math.hypot(dx, dy)

          if (currentPending.pointerType === 'touch') {
            if (distance > TOUCH_CANCEL_THRESHOLD_PX) {
              finishDrag(false)
            }
            return
          }

          if (distance >= MOUSE_DRAG_THRESHOLD_PX) {
            activateDrag(currentPending, moveEvent.clientX, moveEvent.clientY)
          }
          return
        }

        const draggedCenterX =
          moveEvent.clientX - currentActive.grabOffsetX + currentActive.width / 2
        const nextToIndex = computeTargetIndex(
          draggedCenterX,
          currentActive.toIndex,
        )
        const updated: ActiveImageDrag = {
          ...currentActive,
          clientX: moveEvent.clientX,
          clientY: moveEvent.clientY,
          toIndex: nextToIndex,
        }
        activeDragRef.current = updated
        setActiveDrag(updated)
      }

      const handlePointerUp = (upEvent: PointerEvent) => {
        const currentPending = pendingRef.current
        if (!currentPending || upEvent.pointerId !== currentPending.pointerId) {
          return
        }
        finishDrag(Boolean(activeDragRef.current))
      }

      const handlePointerCancel = (cancelEvent: PointerEvent) => {
        const currentPending = pendingRef.current
        if (
          !currentPending ||
          cancelEvent.pointerId !== currentPending.pointerId
        ) {
          return
        }
        finishDrag(false)
      }

      const handleTouchMove = (touchEvent: TouchEvent) => {
        if (touchEvent.touches.length > 1) {
          finishDrag(false)
          return
        }
        if (activeDragRef.current && touchEvent.cancelable) {
          touchEvent.preventDefault()
        }
      }

      const handleKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          finishDrag(false)
        }
      }

      const handleWindowBlur = () => {
        finishDrag(false)
      }

      const removeListeners = () => {
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', handlePointerUp)
        window.removeEventListener('pointercancel', handlePointerCancel)
        window.removeEventListener('touchmove', handleTouchMove)
        window.removeEventListener('keydown', handleKeyDown)
        window.removeEventListener('blur', handleWindowBlur)
      }

      stopTrackingListenersRef.current = removeListeners
      window.addEventListener('pointermove', handlePointerMove)
      window.addEventListener('pointerup', handlePointerUp)
      window.addEventListener('pointercancel', handlePointerCancel)
      window.addEventListener('touchmove', handleTouchMove, { passive: false })
      window.addEventListener('keydown', handleKeyDown)
      window.addEventListener('blur', handleWindowBlur)

      if (event.pointerType === 'touch') {
        pending.holdTimer = window.setTimeout(() => {
          if (pendingRef.current !== pending || activeDragRef.current) return
          try {
            navigator.vibrate?.(10)
          } catch {
            // Vibration is optional.
          }
          activateDrag(pending, pending.startX, pending.startY)
        }, TOUCH_HOLD_DELAY_MS)
      }
    },
    [activateDrag, computeTargetIndex, disabled, finishDrag],
  )

  const handleItemContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (
        activeDragRef.current ||
        pendingRef.current?.pointerType === 'touch'
      ) {
        event.preventDefault()
      }
    },
    [],
  )

  // Cancel active drag if the image list contents change externally (e.g. async upload completes).
  const previousUrlsRef = useRef(urls)
  useEffect(() => {
    const prev = previousUrlsRef.current
    previousUrlsRef.current = urls
    const changed =
      prev.length !== urls.length ||
      prev.some((item, index) => item !== urls[index])
    if (changed && (activeDragRef.current || pendingRef.current)) {
      finishDrag(false)
    }
  }, [urls, finishDrag])

  useEffect(() => {
    if (disabled && (activeDragRef.current || pendingRef.current)) {
      finishDrag(false)
    }
  }, [disabled, finishDrag])

  useEffect(
    () => () => {
      finishDrag(false)
      clickSuppressCleanupRef.current?.()
    },
    [finishDrag],
  )

  const displayEntries = useMemo<ReorderDisplayEntry[]>(() => {
    const entries = urls.map((url, originalIndex) => ({ url, originalIndex }))
    if (!activeDrag) return entries
    return reorderItems(entries, activeDrag.fromIndex, activeDrag.toIndex)
  }, [urls, activeDrag])

  const setSlotRef = useCallback(
    (displayIndex: number, node: HTMLDivElement | null) => {
      slotRefs.current[displayIndex] = node
    },
    [],
  )

  return {
    listRef,
    activeDrag,
    displayEntries,
    setSlotRef,
    handleItemPointerDown,
    handleItemContextMenu,
  }
}
