import { useEffect, useMemo, useRef, useState } from 'react'
import type { BeadConversion, CellResult } from './types'

type Mapping = Array<[string, { code: string; hex: string }]>
interface ResolvedConversion {
  baseline: CellResult[][]
  conversion: BeadConversion
  mapping: Mapping
}

/** Reuse a single Worker across edits while keeping CIEDE2000 off the main thread. */
export function useBeadCells(
  baseline: CellResult[][] | null,
  conversion: BeadConversion | null,
  onError: () => void,
) {
  const [resolved, setResolved] = useState<ResolvedConversion | null>(null)
  const workerRef = useRef<Worker | null>(null)
  const requestIdRef = useRef(0)
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  const ready =
    !!baseline &&
    !!conversion &&
    resolved?.baseline === baseline &&
    resolved.conversion === conversion

  useEffect(() => {
    return () => {
      workerRef.current?.terminate()
      workerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!baseline || !conversion) {
      setResolved(null)
      return
    }
    const requestId = ++requestIdRef.current
    let disposed = false

    const fail = () => {
      workerRef.current?.terminate()
      workerRef.current = null
      if (!disposed && requestIdRef.current === requestId) {
        onErrorRef.current()
      }
    }

    try {
      let worker = workerRef.current
      if (!worker) {
        worker = new Worker(
          new URL('./beadPalette.worker.ts', import.meta.url),
          { type: 'module' },
        )
        workerRef.current = worker
      }
      worker.onerror = fail
      worker.onmessage = (
        event: MessageEvent<{
          requestId?: number
          mapping?: Mapping
          error?: boolean
        }>,
      ) => {
        if (disposed || event.data.requestId !== requestId) return
        if (event.data.error || !event.data.mapping) {
          fail()
          return
        }
        setResolved({ baseline, conversion, mapping: event.data.mapping })
      }
      const colors = [...new Set(baseline.flatMap((row) => row.map((cell) => cell.color)))]
      worker.postMessage({ requestId, colors, conversion })
    } catch {
      fail()
    }

    return () => {
      disposed = true
    }
  }, [baseline, conversion])

  const cells = useMemo(() => {
    if (!baseline || !ready || !resolved) return baseline
    const mapping = new Map(resolved.mapping)
    return baseline.map((row) =>
      row.map((cell) => {
        const bead = mapping.get(cell.color)!
        return { ...cell, color: bead.hex, beadCode: bead.code }
      }),
    )
  }, [baseline, ready, resolved])

  return { cells, converting: !!baseline && !!conversion && !ready }
}
