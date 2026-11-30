import { useEffect, useMemo, useState } from 'react'
import { chatApi } from '../../services/chat/chatApi'
import { buildInstanceLabels, metaInstanceLabelName } from '../../services/chat/unifiedInbox'

export function useInstanceLabels(
  companyId: string,
  metaInstances: Array<{ id: string; display_name?: string | null; verified_name?: string | null }>,
): Record<string, string> {
  const [uazapiNames, setUazapiNames] = useState<Array<{ id: string; name: string | null }>>([])

  useEffect(() => {
    let active = true
    setUazapiNames([])
    chatApi.listInstanceNames(companyId)
      .then((rows) => {
        if (!active) return
        setUazapiNames(rows.map((row) => ({ id: row.id, name: row.instance_name })))
      })
      .catch(() => {
        if (active) setUazapiNames([])
      })
    return () => {
      active = false
    }
  }, [companyId])

  return useMemo(() => buildInstanceLabels([
    ...uazapiNames,
    ...metaInstances.map((instance) => ({
      id: instance.id,
      name: metaInstanceLabelName(instance),
    })),
  ]), [metaInstances, uazapiNames])
}
