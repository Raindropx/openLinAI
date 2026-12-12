import { useEffect } from 'react'
import { create } from 'zustand'

type Resource = 'tasks' | 'templates' | 'images' | 'pending-images' | 'studio'
const listeners = new Map<Resource, Set<() => void>>()
let source: EventSource | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let hasOpenedSource = false
const refreshAll = () => listeners.forEach((set) => set.forEach((listener) => listener()))
export function subscribeResource(resource: Resource, listener: () => void) {
  let set = listeners.get(resource)
  if (!set) listeners.set(resource, set = new Set())
  set.add(listener)
  if (timer) { clearTimeout(timer); timer = undefined }
  if (!source) {
    hasOpenedSource = false
    source = new EventSource('/api/resources/events')
    source.onopen = () => {
      if (hasOpenedSource) refreshAll()
      else hasOpenedSource = true
    }
    source.addEventListener('change', (event: MessageEvent) => {
      try {
        const changes = JSON.parse(event.data) as { resource: Resource }[]
        for (const { resource } of changes) listeners.get(resource)?.forEach((notify) => notify())
      } catch (error) { console.error('资源同步失败', error) }
    })
    document.addEventListener('visibilitychange', onVisible)
  }
  return () => {
    set?.delete(listener)
    if (!set?.size) listeners.delete(resource)
    if (!listeners.size) timer = setTimeout(() => {
      source?.close(); source = undefined; hasOpenedSource = false
      document.removeEventListener('visibilitychange', onVisible)
    }, 100)
  }
}
function onVisible() { if (document.visibilityState === 'visible') refreshAll() }

/** Retain successful data; serialize refreshes and reject obsolete responses. */
export function createResourceCache<T>(resource: Resource, initialValue: T, load: (previous: T) => Promise<T>, refreshWindowMs = 0) {
  const useStore = create<{ data: T; loading: boolean; loaded: boolean; error: Error | null; version: number }>(() => ({ data: initialValue, loading: true, loaded: false, error: null, version: 0 }))
  let subscribers = 0
  let epoch = 0
  let requested = 0
  let running: Promise<void> | undefined
  let unsubscribe: (() => void) | undefined
  const refreshAsync = () => {
    requested++
    if (!running) {
      running = (async () => {
        let handled = 0
        while (handled !== requested) {
          handled = requested
          const round = epoch
          useStore.setState({ loading: !useStore.getState().loaded })
          try {
            const data = await load(useStore.getState().data)
            if (round === epoch && handled === requested) {
              useStore.setState((state) =>
                state.loaded && Object.is(state.data, data)
                  ? { loading: false, error: null }
                  : { data, loading: false, loaded: true, error: null, version: state.version + 1 },
              )
            }
          } catch (reason) {
            const error = reason instanceof Error ? reason : new Error(String(reason))
            if (round === epoch && handled === requested) useStore.setState({ loading: false, error })
            if (handled === requested) throw error
          }
        }
      })().finally(() => { running = undefined })
    }
    return running
  }
  const refresh = () => { void refreshAsync().catch(() => {}) }
  let scheduled: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    if (!refreshWindowMs) return refresh()
    if (scheduled) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      refresh()
    }, refreshWindowMs)
  }
  const subscribe = () => {
    if (subscribers++ === 0) {
      epoch++
      unsubscribe = subscribeResource(resource, schedule)
      refresh()
    }
    return () => {
      if (--subscribers === 0) {
        epoch++
        unsubscribe?.()
        unsubscribe = undefined
        clearTimeout(scheduled)
        scheduled = undefined
      }
    }
  }
  const useCache = (enabled = true) => {
    const state = useStore()
    useEffect(() => enabled ? subscribe() : undefined, [enabled])
    return { ...state, refresh, refreshAsync }
  }
  return { useCache, refresh, refreshAsync, getState: useStore.getState }
}

const etagCache = new Map<string, { etag: string; data: unknown }>()

export async function resourceData<T>(url: string, init?: RequestInit, useEtag = true): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase()
  const cached = useEtag && method === 'GET' ? etagCache.get(url) : undefined
  const headers = new Headers(init?.headers)
  if (cached?.etag && !headers.has('If-None-Match')) {
    headers.set('If-None-Match', cached.etag)
  }
  const response = await fetch(url, { ...init, headers, cache: 'no-store' })
  if (response.status === 304 && cached) {
    return cached.data as T
  }
  const result = await response.json()
  if (!response.ok || !result.success) throw new Error(result.error || `HTTP ${response.status}`)
  const etag = response.headers.get('etag')
  if (useEtag && method === 'GET' && etag) {
    if (etagCache.size >= 32 && !etagCache.has(url)) {
      const oldest = etagCache.keys().next().value
      if (oldest !== undefined) etagCache.delete(oldest)
    }
    etagCache.set(url, { etag, data: result.data })
  }
  return result.data as T
}
