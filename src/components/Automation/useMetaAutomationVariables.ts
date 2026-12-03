import { useEffect, useState } from 'react'
import {
  META_AUTOMATION_VARIABLES,
  type MetaAutomationVariable,
} from './metaAutomationVariableCatalog'

export function useMetaAutomationVariables(companyId: string, enabled: boolean) {
  const [custom, setCustom] = useState<MetaAutomationVariable[]>([])

  useEffect(() => {
    if (!enabled || !companyId) return
    let cancelled = false
    import('../../services/api')
      .then(({ api }) => api.getCustomFields(companyId))
      .then((rows) => {
        if (cancelled) return
        setCustom((rows || []).flatMap((row) => {
          const name = String(row?.field_name || '')
          if (!/^[A-Za-z0-9_]+$/.test(name)) return []
          return [{
            key: `custom.${name}`,
            label: row.field_label || name,
            category: 'Campos personalizados',
          }]
        }))
      })
      .catch(() => { if (!cancelled) setCustom([]) })
    return () => { cancelled = true }
  }, [companyId, enabled])

  return enabled ? [...META_AUTOMATION_VARIABLES, ...custom] : META_AUTOMATION_VARIABLES
}
