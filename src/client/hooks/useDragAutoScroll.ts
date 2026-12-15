import { useCallback, useEffect, useRef } from 'react'

export interface UseDragAutoScrollOptions {
  getScrollElement: () => HTMLElement | null
  onEnd?: () => void
  edgeSize?: number
  horizontalTolerance?: number
  minSpeed?: number
  maxEdgeSpeed?: number
  maxOvershootSpeed?: number
  overshootDistance?: number
}

interface ViewportRect {
  top: number
  bottom: number
  left: number
  right: number
  height: number
}

function getScrollViewportRect(scrollEl: HTMLElement): ViewportRect {
  if (
    scrollEl === document.scrollingElement ||
    scrollEl === document.documentElement ||
    scrollEl === document.body
  ) {
    return {
      top: 0,
      bottom: window.innerHeight,
      left: 0,
      right: window.innerWidth,
      height: window.innerHeight,
    }
  }
  return scrollEl.getBoundingClientRect()
}

export function useDragAutoScroll({
  getScrollElement,
  onEnd,
  edgeSize = 64,
  horizontalTolerance = 32,
  minSpeed = 180,
  maxEdgeSpeed = 900,
  maxOvershootSpeed = 1400,
  overshootDistance = 80,
}: UseDragAutoScrollOptions) {
  const getScrollElementRef = useRef(getScrollElement)
  const onEndRef = useRef(onEnd)
  getScrollElementRef.current = getScrollElement
  onEndRef.current = onEnd

  const activeRef = useRef(false)
  const dragStartTimeRef = useRef(0)
  const scrollElRef = useRef<HTMLElement | null>(null)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const rafIdRef = useRef<number | null>(null)
  const lastTimeRef = useRef<number | null>(null)
  const remainderRef = useRef(0)
  const cleanupListenersRef = useRef<(() => void) | null>(null)

  const stopLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
    }
    lastTimeRef.current = null
    remainderRef.current = 0
  }, [])

  const computeVelocity = useCallback(
    (pointer: { x: number; y: number }, rect: ViewportRect) => {
      if (
        pointer.x < rect.left - horizontalTolerance ||
        pointer.x > rect.right + horizontalTolerance
      ) {
        return 0
      }

      const effectiveEdge = Math.min(edgeSize, rect.height * 0.35)
      if (effectiveEdge <= 0) return 0

      if (pointer.y < rect.top + effectiveEdge) {
        if (pointer.y < rect.top) {
          const overshoot = Math.min(
            1,
            (rect.top - pointer.y) / overshootDistance,
          )
          return -(
            maxEdgeSpeed +
            (maxOvershootSpeed - maxEdgeSpeed) * overshoot
          )
        }
        const ratio = (rect.top + effectiveEdge - pointer.y) / effectiveEdge
        return -(minSpeed + (maxEdgeSpeed - minSpeed) * ratio * ratio)
      }

      if (pointer.y > rect.bottom - effectiveEdge) {
        if (pointer.y > rect.bottom) {
          const overshoot = Math.min(
            1,
            (pointer.y - rect.bottom) / overshootDistance,
          )
          return (
            maxEdgeSpeed + (maxOvershootSpeed - maxEdgeSpeed) * overshoot
          )
        }
        const ratio = (pointer.y - (rect.bottom - effectiveEdge)) / effectiveEdge
        return minSpeed + (maxEdgeSpeed - minSpeed) * ratio * ratio
      }

      return 0
    },
    [
      edgeSize,
      horizontalTolerance,
      maxEdgeSpeed,
      maxOvershootSpeed,
      minSpeed,
      overshootDistance,
    ],
  )

  const stepRef = useRef<(now: number) => void>(() => {})
  stepRef.current = (now: number) => {
    rafIdRef.current = null
    if (!activeRef.current || !pointerRef.current) {
      stopLoop()
      return
    }

    let scrollEl = scrollElRef.current
    if (!scrollEl || !scrollEl.isConnected) {
      scrollEl = getScrollElementRef.current()
      scrollElRef.current = scrollEl
    }
    if (!scrollEl) {
      stopLoop()
      return
    }

    const maxScrollTop = Math.max(
      0,
      scrollEl.scrollHeight - scrollEl.clientHeight,
    )
    if (maxScrollTop <= 0) {
      stopLoop()
      return
    }

    const rect = getScrollViewportRect(scrollEl)
    const velocity = computeVelocity(pointerRef.current, rect)
    if (velocity === 0) {
      stopLoop()
      return
    }

    if (
      (velocity < 0 && scrollEl.scrollTop <= 0) ||
      (velocity > 0 && scrollEl.scrollTop >= maxScrollTop)
    ) {
      stopLoop()
      return
    }

    const dt =
      lastTimeRef.current === null
        ? 1 / 60
        : Math.min((now - lastTimeRef.current) / 1000, 0.05)
    lastTimeRef.current = now

    if (
      remainderRef.current !== 0 &&
      Math.sign(velocity) !== Math.sign(remainderRef.current)
    ) {
      remainderRef.current = 0
    }

    remainderRef.current += velocity * dt
    const delta = Math.trunc(remainderRef.current)
    if (delta !== 0) {
      remainderRef.current -= delta
      const prevScrollTop = scrollEl.scrollTop
      scrollEl.scrollTop = Math.min(
        maxScrollTop,
        Math.max(0, prevScrollTop + delta),
      )
      if (scrollEl.scrollTop === prevScrollTop) {
        stopLoop()
        return
      }
    }

    rafIdRef.current = requestAnimationFrame((nextNow) =>
      stepRef.current(nextNow),
    )
  }

  const ensureLoop = useCallback(() => {
    if (rafIdRef.current !== null || !activeRef.current || !pointerRef.current) {
      return
    }
    rafIdRef.current = requestAnimationFrame((now) => stepRef.current(now))
  }, [])

  const stop = useCallback(() => {
    const wasActive = activeRef.current
    activeRef.current = false
    pointerRef.current = null
    scrollElRef.current = null
    stopLoop()
    cleanupListenersRef.current?.()
    cleanupListenersRef.current = null
    if (wasActive) {
      onEndRef.current?.()
    }
  }, [stopLoop])

  const start = useCallback(() => {
    cleanupListenersRef.current?.()
    cleanupListenersRef.current = null
    stopLoop()

    const scrollEl = getScrollElementRef.current()
    if (!scrollEl) return

    activeRef.current = true
    dragStartTimeRef.current = performance.now()
    scrollElRef.current = scrollEl
    pointerRef.current = null

    const handleDragOver = (event: DragEvent) => {
      if (!activeRef.current) return
      pointerRef.current = { x: event.clientX, y: event.clientY }
      ensureLoop()
    }

    const handleDragLeave = (event: DragEvent) => {
      if (!activeRef.current) return
      if (
        !event.relatedTarget &&
        (event.target === document.documentElement ||
          event.target === document ||
          event.clientX <= 0 ||
          event.clientY <= 0 ||
          event.clientX >= window.innerWidth ||
          event.clientY >= window.innerHeight)
      ) {
        pointerRef.current = null
        stopLoop()
      }
    }

    const handleFinish = () => {
      stop()
    }

    const handleFallbackPointerEnd = () => {
      if (performance.now() - dragStartTimeRef.current < 80) return
      stop()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        stop()
      }
    }

    window.addEventListener('dragover', handleDragOver, true)
    window.addEventListener('dragleave', handleDragLeave, true)
    window.addEventListener('drop', handleFinish, true)
    window.addEventListener('dragend', handleFinish, true)
    window.addEventListener('pointermove', handleFallbackPointerEnd, true)
    window.addEventListener('mousemove', handleFallbackPointerEnd, true)
    window.addEventListener('mouseup', handleFallbackPointerEnd, true)
    window.addEventListener('blur', handleFinish)
    window.addEventListener('keydown', handleKeyDown, true)

    cleanupListenersRef.current = () => {
      window.removeEventListener('dragover', handleDragOver, true)
      window.removeEventListener('dragleave', handleDragLeave, true)
      window.removeEventListener('drop', handleFinish, true)
      window.removeEventListener('dragend', handleFinish, true)
      window.removeEventListener('pointermove', handleFallbackPointerEnd, true)
      window.removeEventListener('mousemove', handleFallbackPointerEnd, true)
      window.removeEventListener('mouseup', handleFallbackPointerEnd, true)
      window.removeEventListener('blur', handleFinish)
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [ensureLoop, stop, stopLoop])

  useEffect(() => {
    return () => {
      activeRef.current = false
      pointerRef.current = null
      scrollElRef.current = null
      stopLoop()
      cleanupListenersRef.current?.()
      cleanupListenersRef.current = null
    }
  }, [stopLoop])

  return { start, stop }
}
