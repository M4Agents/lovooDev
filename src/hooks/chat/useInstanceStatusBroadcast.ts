import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import {
  listenInstanceStatus,
  type InstanceStatusEvent,
} from '../../services/whatsapp/instanceStatusBroadcast'

interface UseInstanceStatusBroadcastArgs {
  companyId: string
  getInstanceIds: () => Promise<string[]>
  onStatus: (event: InstanceStatusEvent) => void
}

export function useInstanceStatusBroadcast({
  companyId,
  getInstanceIds,
  onStatus,
}: UseInstanceStatusBroadcastArgs): void {
  const onStatusRef = useRef(onStatus)
  const getIdsRef = useRef(getInstanceIds)
  const [generation, setGeneration] = useState(0)
  onStatusRef.current = onStatus
  getIdsRef.current = getInstanceIds

  useEffect(() => {
    if (!companyId) return undefined
    const recover = () => setGeneration((value) => value + 1)
    window.addEventListener('online', recover)
    return () => window.removeEventListener('online', recover)
  }, [companyId])

  useEffect(() => {
    if (!companyId) return undefined
    let cancelled = false
    const stops: Array<() => void> = []
    void getIdsRef.current()
      .then((ids) => {
        if (cancelled) return
        for (const instanceId of new Set(ids)) {
          stops.push(listenInstanceStatus(supabase, companyId, instanceId, (event) => {
            onStatusRef.current(event)
          }))
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
      for (const stop of stops) stop()
    }
  }, [companyId, generation])
}
