// =============================================================================
// MetaTemplatePicker — MVP4A
//
// Seletor de templates Meta WhatsApp com form dinâmico e preview textual.
//
// Responsabilidades:
//   - Carregar templates via listTemplates (máx 3 páginas)
//   - Filtrar somente supported=true
//   - Selecionar template + coletar parâmetros HEADER/BODY independentemente
//   - MVP4C.3C: 1 URL dynamic POSITIONAL — suffix em parameter_values.url["0"]
//   - MVP4C.8.A3: 1 URL dinâmica POSITIONAL + 1 PHONE_NUMBER (qualquer ordem)
//     — suffix em parameter_values.url[String(url.index)]; sem campo de telefone
//   - MVP4C.11: 1–9 QR contíguos + 1 URL dinâmica POSITIONAL nas pontas
//     — suffix em parameter_values.url[String(url.index)]
//   - Exibir preview textual local (não porta templateEngine.js)
//   - Solicitar envio via onSend — parent é responsável pela chamada real
//
// Isolamento:
//   - Zero conhecimento de recipient/to/wa_id/phone_number_id/token
//   - Nunca acessa Graph API diretamente
//   - example usado somente como placeholder — nunca como valor pré-preenchido
//   - Paginação limitada a 3 páginas; truncated=true se houver mais
//   - Proteção de stale: generation ref (reopen) + cancelled flag (unmount)
// =============================================================================

import { useState, useRef, useEffect, useCallback } from 'react'
import { metaWhatsAppApi }    from '../../../services/metaWhatsAppApi'
import { MetaMediaAssetSelector } from './MetaMediaAssetSelector'
import type { MediaAssetFormat }  from './MetaMediaAssetSelector'
import type {
  MetaWhatsAppTemplate,
  MetaTemplateButton,
  MetaTemplateParameterValues,
  MetaTemplateComponent,
  MetaTemplateParameter,
} from '../../../types/meta-whatsapp'
import { MetaAutomationParameterField } from '../../Automation/MetaAutomationParameterField'
import {
  applySavedParameters,
  previewParameterValue,
} from '../../Automation/metaAutomationVariableCatalog'
import { useMetaAutomationVariables } from '../../Automation/useMetaAutomationVariables'

// ── Props ─────────────────────────────────────────────────────────────────────

export interface MetaTemplatePickerProps {
  companyId:  string
  instanceId: string
  open:       boolean
  sending:    boolean
  onClose:    () => void
  onSend:     (
    template:        MetaWhatsAppTemplate,
    parameterValues: MetaTemplateParameterValues,
    headerPickerId?: string,
  ) => Promise<void>
  submitLabel?: string
  bindVariables?: boolean
  initialParameterValues?: MetaTemplateParameterValues | null
  initialTemplateName?: string | null
  initialTemplateLanguage?: string | null
  initialHeaderPickerId?: string | null
}

// ── Helpers puros ─────────────────────────────────────────────────────────────

/** Constrói paramValues inicial a partir dos parâmetros do template selecionado. */
function initParamValues(tmpl: MetaWhatsAppTemplate): MetaTemplateParameterValues {
  const header: Record<string, string> = {}
  const body: Record<string, string> = {}
  for (const parameter of tmpl.parameters) {
    if (parameter.component === 'HEADER') header[parameter.key] = ''
    else if (parameter.component === 'BODY') body[parameter.key] = ''
  }
  const base: MetaTemplateParameterValues = Object.keys(header).length > 0 ? { header, body } : { body }
  const urlButtons = listDynamicUrlButtons(tmpl.buttons)
  const copyButtons = listCopyCodeButtons(tmpl.buttons)
  return {
    ...base,
    ...(urlButtons.length > 0
      ? { url: Object.fromEntries(urlButtons.map((button) => [String(button.index), ''])) }
      : {}),
    ...(copyButtons.length > 0
      ? { coupon: Object.fromEntries(copyButtons.map((button) => [String(button.index), ''])) }
      : {}),
  }
}

function listDynamicUrlButtons(buttons: MetaTemplateButton[] | undefined): MetaTemplateButton[] {
  if (!Array.isArray(buttons)) return []
  return buttons.filter(isPickerPositionalDynamicUrl)
}

function listCopyCodeButtons(buttons: MetaTemplateButton[] | undefined): MetaTemplateButton[] {
  if (!Array.isArray(buttons)) return []
  return buttons.filter((button) => button.type === 'COPY_CODE' && Number.isInteger(button.index))
}

/**
 * Primeiro slice 4C.3C: exatamente 1 botão URL dynamic no index 0.
 * Fonte: DTO sanitizado. Nunca components[].buttons.
 */
function findSingleDynamicUrlButton(
  buttons: MetaTemplateButton[] | undefined,
): MetaTemplateButton | null {
  if (!Array.isArray(buttons) || buttons.length !== 1) return null
  const b = buttons[0]
  if (b.type !== 'URL') return null
  if (b.url_kind !== 'dynamic') return null
  if (b.index !== 0) return null
  return b
}

/** URL dinâmica POSITIONAL com {{1}} único no FINAL. Só DTO; sem validar Graph. */
function isPickerPositionalDynamicUrl(button: MetaTemplateButton): boolean {
  if (button.type !== 'URL') return false
  if (button.url_kind !== 'dynamic') return false
  if (typeof button.url !== 'string' || !button.url.endsWith('{{1}}')) return false
  const matches = button.url.match(/\{\{([^}]*)\}\}/g)
  return matches !== null && matches.length === 1
}

/**
 * Slice 4C.8.A3: exatamente 1 URL dinâmica POSITIONAL + 1 PHONE_NUMBER
 * (qualquer ordem), índices originais 0 e 1. Devolve o botão URL.
 * Não autoriza QR/FLOW/URL estática/segunda URL/segundo PHONE.
 */
function findDynamicUrlInPhoneMix(
  buttons: MetaTemplateButton[] | undefined,
): MetaTemplateButton | null {
  if (!Array.isArray(buttons) || buttons.length !== 2) return null

  let urlButton: MetaTemplateButton | null = null
  let phoneCount = 0

  for (let i = 0; i < 2; i++) {
    const b = buttons[i]
    if (!Number.isInteger(b.index) || b.index !== i) return null

    if (b.type === 'URL') {
      if (urlButton) return null
      if (!isPickerPositionalDynamicUrl(b)) return null
      urlButton = b
      continue
    }

    if (b.type === 'PHONE_NUMBER') {
      phoneCount += 1
      if (typeof b.text !== 'string' || b.text.trim().length === 0) return null
      continue
    }

    return null
  }

  if (urlButton === null || phoneCount !== 1) return null
  return urlButton
}

/**
 * Slice 4C.11: 1 URL dinâmica POSITIONAL nas pontas + 1–9 QUICK_REPLY
 * contíguos. Devolve o botão URL. Sem PHONE/FLOW/segunda URL/intercalação.
 */
function findDynamicUrlInQrMix(
  buttons: MetaTemplateButton[] | undefined,
): MetaTemplateButton | null {
  if (!Array.isArray(buttons) || buttons.length < 2 || buttons.length > 10) return null

  let urlButton: MetaTemplateButton | null = null
  let urlPos = -1
  let qrCount = 0

  for (let i = 0; i < buttons.length; i++) {
    const b = buttons[i]
    if (!Number.isInteger(b.index) || b.index !== i) return null

    if (b.type === 'QUICK_REPLY') {
      if (typeof b.text !== 'string' || b.text.trim().length === 0) return null
      qrCount += 1
      continue
    }

    if (b.type === 'URL') {
      if (urlButton) return null
      if (!isPickerPositionalDynamicUrl(b)) return null
      urlButton = b
      urlPos = i
      continue
    }

    return null
  }

  if (urlButton === null || qrCount < 1 || qrCount > 9) return null
  if (qrCount + 1 !== buttons.length) return null
  if (urlPos !== 0 && urlPos !== buttons.length - 1) return null
  return urlButton
}

/** URL dinâmica sendable: single 4C.3C, mix 4C.8.A3 ou mix 4C.11. */
function findSendableDynamicUrlButton(
  buttons: MetaTemplateButton[] | undefined,
): MetaTemplateButton | null {
  return findSingleDynamicUrlButton(buttons)
    ?? findDynamicUrlInPhoneMix(buttons)
    ?? findDynamicUrlInQrMix(buttons)
}

/** Prefixo visual: remove somente o {{1}} FINAL. Sem concatenar URL de envio. */
function visualUrlPrefix(url: string | undefined): string | null {
  if (typeof url !== 'string' || !url.endsWith('{{1}}')) return null
  return url.slice(0, -'{{1}}'.length)
}

/**
 * Substitui {{key}} no texto com o valor do mapa fornecido.
 * Mantém placeholder original se o valor estiver vazio.
 * HEADER e BODY usam mapas independentes — nunca cruzados.
 */
function substituteKeys(
  text:   string,
  params: MetaTemplateParameter[],
  values: Record<string, string>,
): string {
  let result = text
  for (const p of params) {
    const val = values[p.key]
    if (val) result = result.replace(new RegExp(`\\{\\{${p.key}\\}\\}`, 'g'), val)
  }
  return result
}

/** Monta preview textual a partir dos components + valores atuais. */
function buildPreview(
  components:  MetaTemplateComponent[],
  parameters:  MetaTemplateParameter[],
  paramValues: MetaTemplateParameterValues,
): { header: string | null; body: string | null; footer: string | null } {
  const headerParams = parameters.filter(p => p.component === 'HEADER')
  const bodyParams   = parameters.filter(p => p.component === 'BODY')
  let header: string | null = null
  let body:   string | null = null
  let footer: string | null = null
  for (const c of components) {
    if (c.type === 'HEADER' && typeof c.text === 'string')
      header = substituteKeys(c.text, headerParams, paramValues.header ?? {})
    else if (c.type === 'BODY' && typeof c.text === 'string')
      body = substituteKeys(c.text, bodyParams, paramValues.body)
    else if (c.type === 'FOOTER' && typeof c.text === 'string')
      footer = c.text // FOOTER é estático
  }
  return { header, body, footer }
}

/** QUICK_REPLY sanitizados, em ordem de index. Só text — nunca payload. */
function previewQuickReplies(buttons: MetaTemplateButton[] | undefined): { index: number; text: string }[] {
  if (!Array.isArray(buttons)) return []
  return buttons
    .filter((b): b is MetaTemplateButton & { text: string } =>
      b.type === 'QUICK_REPLY' && typeof b.text === 'string' && b.text.trim().length > 0,
    )
    .slice()
    .sort((a, b) => a.index - b.index)
    .map(b => ({ index: b.index, text: b.text.trim() }))
}

/** True quando todos os parâmetros do template têm valor não vazio. */
function paramsComplete(tmpl: MetaWhatsAppTemplate, vals: MetaTemplateParameterValues): boolean {
  for (const p of tmpl.parameters) {
    const v = p.component === 'HEADER' ? (vals.header?.[p.key] ?? '') : (vals.body[p.key] ?? '')
    if (!v.trim()) return false
  }
  for (const urlButton of listDynamicUrlButtons(tmpl.buttons)) {
    const suffix = vals.url?.[String(urlButton.index)] ?? ''
    if (typeof suffix !== 'string' || !suffix.trim()) return false
  }
  for (const copyButton of listCopyCodeButtons(tmpl.buttons)) {
    const code = vals.coupon?.[String(copyButton.index)] ?? ''
    if (!/^[A-Za-z0-9]{1,20}$/.test(code.trim())) return false
  }
  return true
}

// ── Componente ────────────────────────────────────────────────────────────────

export function MetaTemplatePicker({
  companyId, instanceId, open, sending, onClose, onSend, submitLabel = 'Enviar',
  bindVariables = false, initialParameterValues = null, initialTemplateName = null,
  initialTemplateLanguage = null, initialHeaderPickerId = null,
}: MetaTemplatePickerProps) {
  type LoadState = 'idle' | 'loading' | 'done' | 'error'

  const [loadState, setLoadState]     = useState<LoadState>('idle')
  const [loadError, setLoadError]     = useState<string | null>(null)
  const [templates, setTemplates]     = useState<MetaWhatsAppTemplate[]>([])
  const [truncated, setTruncated]     = useState(false)
  const [selected, setSelected]       = useState<MetaWhatsAppTemplate | null>(null)
  const [paramValues, setParamValues] = useState<MetaTemplateParameterValues>({ body: {} })
  const [loadTrigger, setLoadTrigger] = useState(0)   // incrementar → retry
  // MVP4B.4D.2C: picker_id do asset selecionado ('cml:<uuid>' ou 'lmu:<uuid>').
  // Limpo a cada troca de template — nunca persiste entre seleções diferentes.
  const [selectedPickerId, setSelectedPickerId] = useState<string | null>(null)
  const restoredRef = useRef(false)
  const automationVariables = useMetaAutomationVariables(companyId, bindVariables)

  // loadGenRef: invalidar loads stale ao reabrir ou ao retomar
  const loadGenRef = useRef(0)

  // Carregamento paginado ao abrir (ou ao retomar via loadTrigger)
  useEffect(() => {
    if (!open) return

    loadGenRef.current += 1
    const gen = loadGenRef.current

    setLoadState('loading')
    setLoadError(null)
    setTemplates([])
    setTruncated(false)
    setSelected(null)
    setParamValues({ body: {} })

    let cancelled = false

    async function load() {
      const collected: MetaWhatsAppTemplate[] = []
      let afterCursor: string | undefined = undefined
      let wasTruncated = false
      const MAX_PAGES = 3

      try {
        for (let page = 0; page < MAX_PAGES; page++) {
          if (cancelled || loadGenRef.current !== gen) return

          const opts = afterCursor ? { after: afterCursor } : undefined
          const res  = await metaWhatsAppApi.listTemplates(companyId, instanceId, opts)

          if (cancelled || loadGenRef.current !== gen) return

          for (const t of res.templates) {
            if (t.supported) collected.push(t)
          }

          if (!res.next_cursor) { afterCursor = undefined; break }

          afterCursor = res.next_cursor
          if (page === MAX_PAGES - 1) wasTruncated = true
        }

        if (cancelled || loadGenRef.current !== gen) return

        setTemplates(collected)
        setTruncated(wasTruncated)
        setLoadState('done')
      } catch (err) {
        if (cancelled || loadGenRef.current !== gen) return
        setLoadError(err instanceof Error ? err.message : 'Erro ao carregar templates')
        setLoadState('error')
      }
    }

    load()
    return () => { cancelled = true }
  }, [open, companyId, instanceId, loadTrigger])

  useEffect(() => {
    if (!bindVariables || restoredRef.current || loadState !== 'done' || !initialTemplateName) return
    const match = templates.find((item) => item.name === initialTemplateName && item.language === initialTemplateLanguage)
    if (!match) return
    restoredRef.current = true
    setSelected(match)
    setParamValues(applySavedParameters(initParamValues(match), initialParameterValues))
    if (initialHeaderPickerId) setSelectedPickerId(initialHeaderPickerId)
  }, [
    bindVariables, loadState, templates, initialTemplateName, initialTemplateLanguage,
    initialParameterValues, initialHeaderPickerId,
  ])

  const handleSelect = useCallback((tmpl: MetaWhatsAppTemplate) => {
    setSelected(tmpl)
    setParamValues(initParamValues(tmpl))
    // MVP4B: resetar picker ao trocar de template — seleção anterior é incompatível.
    setSelectedPickerId(null)
  }, [])

  const handleParamChange = useCallback((component: 'HEADER' | 'BODY', key: string, value: string) => {
    setParamValues(prev =>
      component === 'HEADER'
        ? { ...prev, header: { ...(prev.header ?? {}), [key]: value } }
        : { ...prev, body: { ...prev.body, [key]: value } },
    )
  }, [])

  const handleUrlSuffixChange = useCallback((indexKey: string, value: string) => {
    setParamValues(prev => ({ ...prev, url: { ...(prev.url ?? {}), [indexKey]: value } }))
  }, [])

  const handleCouponChange = useCallback((indexKey: string, value: string) => {
    setParamValues(prev => ({ ...prev, coupon: { ...(prev.coupon ?? {}), [indexKey]: value } }))
  }, [])

  // MVP4B: template tem HEADER media se header_media_format for IMAGE/VIDEO/DOCUMENT.
  // undefined é tratado como null (templates MVP4A sem este campo).
  const hasMediaHeader = selected?.header_media_format != null

  const handleSend = useCallback(async () => {
    if (!selected || sending || !paramsComplete(selected, paramValues)) return
    if (hasMediaHeader && !selectedPickerId) return
    await onSend(
      selected,
      paramValues,
      hasMediaHeader ? (selectedPickerId ?? undefined) : undefined,
    )
  }, [selected, sending, paramValues, hasMediaHeader, selectedPickerId, onSend])

  if (!open) return null

  const textComplete = !!selected && paramsComplete(selected, paramValues)
  const mediaComplete = !hasMediaHeader || Boolean(selectedPickerId)
  const canSend      = textComplete && mediaComplete && !sending
  const previewValues = bindVariables ? {
    body: Object.fromEntries(Object.entries(paramValues.body).map(([key, value]) => [key, previewParameterValue(value, automationVariables)])),
    ...(paramValues.header ? { header: Object.fromEntries(Object.entries(paramValues.header).map(([key, value]) => [key, previewParameterValue(value, automationVariables)])) } : {}),
    ...(paramValues.url ? { url: Object.fromEntries(Object.entries(paramValues.url).map(([key, value]) => [key, previewParameterValue(value, automationVariables)])) } : {}),
    ...(paramValues.coupon ? { coupon: Object.fromEntries(Object.entries(paramValues.coupon).map(([key, value]) => [key, previewParameterValue(value, automationVariables)])) } : {}),
  } : paramValues
  const preview      = selected ? buildPreview(selected.components, selected.parameters, previewValues) : null
  const previewUsesVariable = bindVariables && [paramValues.body, paramValues.header, paramValues.url, paramValues.coupon]
    .some((group) => Object.values(group || {}).some((value) => previewParameterValue(value, automationVariables) !== value))
  const qrChips      = selected ? previewQuickReplies(selected.buttons) : []
  const urlButtons   = selected ? listDynamicUrlButtons(selected.buttons) : []
  const copyButtons  = selected ? listCopyCodeButtons(selected.buttons) : []
  const headerParams = selected?.parameters.filter(p => p.component === 'HEADER') ?? []
  const bodyParams   = selected?.parameters.filter(p => p.component === 'BODY')   ?? []
  const showPreview  = !!(preview && (preview.header || preview.body || preview.footer || qrChips.length > 0 || urlButtons.length > 0 || copyButtons.length > 0))

  return (
    <div
      className="fixed inset-0 bg-black/30 z-[80] flex items-end sm:items-center justify-center p-4"
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
      data-testid="template-picker-overlay"
    >
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg flex flex-col max-h-[80vh]">

        {/* ── Header ── */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200/60 flex-shrink-0">
          <h2 className="font-semibold text-slate-800 text-sm">Templates de mensagem</h2>
          <button type="button" onClick={onClose} aria-label="Fechar picker"
            className="text-slate-400 hover:text-slate-600 transition-colors text-lg leading-none">✕</button>
        </div>

        {/* ── Content ── */}
        <div className="flex-1 overflow-y-auto min-h-0">

          {loadState === 'loading' && (
            <div className="flex items-center justify-center p-8">
              <div className="animate-spin h-6 w-6 rounded-full border-2 border-blue-500 border-t-transparent" />
            </div>
          )}

          {loadState === 'error' && (
            <div className="p-6 text-center">
              <p className="text-sm text-red-600 mb-3">{loadError ?? 'Erro ao carregar templates.'}</p>
              <button type="button" onClick={() => setLoadTrigger(t => t + 1)}
                className="text-sm text-blue-600 hover:text-blue-700 font-medium">
                Tentar novamente
              </button>
            </div>
          )}

          {loadState === 'done' && (
            <div className="flex flex-col">
              {truncated && (
                <p className="text-xs text-amber-600 bg-amber-50 px-4 py-2 border-b border-amber-100">
                  Alguns templates não foram carregados.
                </p>
              )}

              {templates.length === 0 ? (
                <p className="text-sm text-slate-500 text-center p-8">Nenhum template disponível.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {templates.map(tmpl => {
                    const isSelected = selected?.id === tmpl.id && selected?.language === tmpl.language
                    return (
                      <button key={`${tmpl.id}:${tmpl.language}`} type="button"
                        onClick={() => handleSelect(tmpl)}
                        data-selected={isSelected}
                        className={`w-full text-left px-4 py-3 transition-colors ${
                          isSelected ? 'bg-blue-50 border-l-2 border-blue-500' : 'hover:bg-slate-50'
                        }`}>
                        <p className="text-sm font-medium text-slate-800">{tmpl.name}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{tmpl.language} · {tmpl.category}</p>
                      </button>
                    )
                  })}
                </div>
              )}

              {/* Parâmetros */}
              {selected && selected.parameters.length > 0 && (
                <div className="px-4 py-4 border-t border-slate-100 space-y-3">
                  <p className="text-xs font-medium text-slate-600 uppercase tracking-wide">Parâmetros</p>
                  {headerParams.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-400">Cabeçalho</p>
                      {headerParams.map(p => (
                        bindVariables ? (
                          <MetaAutomationParameterField
                            key={`header-${p.key}`}
                            section="HEADER"
                            parameterKey={p.key}
                            value={paramValues.header?.[p.key] ?? ''}
                            variables={automationVariables}
                            onChange={(value) => handleParamChange('HEADER', p.key, value)}
                          />
                        ) : (
                        <input key={`header-${p.key}`} type="text"
                          aria-label={`Parâmetro HEADER ${p.key}`}
                          placeholder={p.example ?? p.key}
                          value={paramValues.header?.[p.key] ?? ''}
                          onChange={e => handleParamChange('HEADER', p.key, e.target.value)}
                          className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
                        )
                      ))}
                    </div>
                  )}
                  {bodyParams.length > 0 && (
                    <div className="space-y-2">
                      {headerParams.length > 0 && <p className="text-xs text-slate-400">Corpo</p>}
                      {bodyParams.map(p => (
                        bindVariables ? (
                          <MetaAutomationParameterField
                            key={`body-${p.key}`}
                            section="BODY"
                            parameterKey={p.key}
                            value={paramValues.body[p.key] ?? ''}
                            variables={automationVariables}
                            onChange={(value) => handleParamChange('BODY', p.key, value)}
                          />
                        ) : (
                        <input key={`body-${p.key}`} type="text"
                          aria-label={`Parâmetro BODY ${p.key}`}
                          placeholder={p.example ?? p.key}
                          value={paramValues.body[p.key] ?? ''}
                          onChange={e => handleParamChange('BODY', p.key, e.target.value)}
                          className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
                        )
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* MVP4B — Seletor de mídia (somente para templates com HEADER media) */}
              {selected && hasMediaHeader && (
                <MetaMediaAssetSelector
                  companyId={companyId}
                  mediaFormat={selected.header_media_format as MediaAssetFormat}
                  selectedPickerId={selectedPickerId}
                  onSelect={asset => setSelectedPickerId(asset.picker_id)}
                  disabled={sending}
                />
              )}

              {/* Preview */}
              {showPreview && preview && (
                <div className="mx-4 mb-4 rounded-xl bg-slate-50 p-3 border border-slate-200/60">
                  <p className="text-xs font-medium text-slate-500 mb-2">Pré-visualização</p>
                  {previewUsesVariable && (
                    <p className="text-xs text-slate-500 mb-2">O valor real entra no momento do envio.</p>
                  )}
                  {preview.header && <p className="text-xs font-semibold text-slate-700 mb-1" data-testid="preview-header">{preview.header}</p>}
                  {preview.body   && <p className="text-sm text-slate-700 leading-relaxed break-words whitespace-pre-wrap" data-testid="preview-body">{preview.body}</p>}
                  {preview.footer && <p className="text-xs text-slate-400 mt-1 italic" data-testid="preview-footer">{preview.footer}</p>}
                  {urlButtons.map((urlButton) => {
                    const urlPrefix = visualUrlPrefix(urlButton.url)
                    return (
                    <div
                      key={`url-${urlButton.index}`}
                      data-testid="preview-url-button"
                      className={`space-y-1.5${preview.header || preview.body || preview.footer ? ' mt-2' : ''}`}
                    >
                      {typeof urlButton.text === 'string' && urlButton.text.trim().length > 0 && (
                        <span
                          data-testid="preview-url-label"
                          className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs text-slate-700"
                        >
                          {urlButton.text}
                        </span>
                      )}
                      <div className="flex items-center gap-1 min-w-0">
                        {urlPrefix != null && (
                          <span
                            data-testid="preview-url-prefix"
                            className="text-xs text-slate-500 truncate"
                          >
                            {urlPrefix}
                          </span>
                        )}
                        {bindVariables ? (
                          <MetaAutomationParameterField
                            section="URL"
                            parameterKey={String(urlButton.index)}
                            value={paramValues.url?.[String(urlButton.index)] ?? ''}
                            variables={automationVariables}
                            onChange={(value) => handleUrlSuffixChange(String(urlButton.index), value)}
                          />
                        ) : (
                        <input
                          type="text"
                          aria-label={`Sufixo do botão URL ${urlButton.index}`}
                          data-testid={`url-suffix-${urlButton.index}`}
                          value={paramValues.url?.[String(urlButton.index)] ?? ''}
                          onChange={e => handleUrlSuffixChange(String(urlButton.index), e.target.value)}
                          className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                        />
                        )}
                      </div>
                    </div>
                    )
                  })}
                  {copyButtons.map((copyButton) => (
                    <label key={`copy-${copyButton.index}`} className="mt-2 block space-y-1">
                      <span className="text-xs text-slate-500">Código promocional</span>
                      <input
                        type="text"
                        aria-label={`Código do botão ${copyButton.index}`}
                        maxLength={20}
                        value={paramValues.coupon?.[String(copyButton.index)] ?? ''}
                        onChange={(event) => handleCouponChange(String(copyButton.index), event.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs"
                      />
                    </label>
                  ))}
                  {qrChips.length > 0 && (
                    <div
                      data-testid="preview-buttons"
                      className={`flex flex-wrap gap-1.5${preview.header || preview.body || preview.footer ? ' mt-2' : ''}`}
                    >
                      {qrChips.map(chip => (
                        <span
                          key={`qr-${chip.index}`}
                          data-testid={`preview-button-${chip.index}`}
                          className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs text-slate-700"
                        >
                          {chip.text}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Footer ── */}
        <div className="flex-shrink-0 px-4 py-3 border-t border-slate-200/60 flex justify-end gap-2">
          <button type="button" onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm text-slate-600 hover:text-slate-800 transition-colors">
            Cancelar
          </button>
          <button type="button" onClick={handleSend} disabled={!canSend} aria-label="Enviar template"
            className="rounded-lg bg-blue-500 px-4 py-2 text-sm font-medium text-white hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
            {sending ? 'Enviando…' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
