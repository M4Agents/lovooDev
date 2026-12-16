import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import {
  INSTANCE_DIRECTORY_CHANGED,
  listenInstanceStatus,
  readAuthorizedInstanceStatus,
  type InstanceStatusEvent,
} from '../../services/whatsapp/instanceStatusBroadcast'

interface UseInstanceStatusBroadcastArgs {
  companyId: string
  directoryKey?: string
  getInstanceIds: () => Promise<string[]>
  onStatus: (event: InstanceStatusEvent) => void
}

export function useInstanceStatusBroadcast({
  companyId,
  directoryKey = '',
  getInstanceIds,
  onStatus,
}: UseInstanceStatusBroadcastArgs): void {
  const onStatusRef = useRef(onStatus)
  const getIdsRef = useRef(getInstanceIds)
  const [generation, setGeneration] = useState(0)
  const [sessionAlive, setSessionAlive] = useState(true)
  onStatusRef.current = onStatus
  getIdsRef.current = getInstanceIds

  useEffect(() => {
    const recover = () => setGeneration((value) => value + 1)
    const onVisible = () => {
      if (document.visibilityState === 'visible') recover()
    }
    window.addEventListener('online', recover)
    window.addEventListener(INSTANCE_DIRECTORY_CHANGED, recover)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', recover)
      window.removeEventListener(INSTANCE_DIRECTORY_CHANGED, recover)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') setSessionAlive(false)
      if (event === 'SIGNED_IN') {
        setSessionAlive(true)
        setGeneration((value) => value + 1)
      }
    })
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!companyId || !sessionAlive) return undefined
    let cancelled = false
    const stops: Array<() => void> = []
    void getIdsRef.current()
      .then((ids) => {
        if (cancelled) return
        for (const instanceId of new Set(ids)) {
          stops.push(listenInstanceStatus(supabase, companyId, instanceId, () => {
            void readAuthorizedInstanceStatus(supabase, companyId, instanceId)
              .then((event) => {
                if (cancelled || !event) return
                onStatusRef.current(event)
              })
              .catch(() => {})
          }))
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
      for (const stop of stops) stop()
    }
  }, [companyId, directoryKey, generation, sessionAlive])
}
