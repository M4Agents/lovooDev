import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { supabase } from '../../../lib/supabase'
import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'

type Kind = 'text' | 'image' | 'video' | 'audio' | 'document' | 'template'
type Row = {
  id: string
  message_kind: Kind
  body: string | null
  template_name: string | null
  template_language: string | null
  media_asset_id: string | null
  timezone: string
  scheduled_local_date: string
  scheduled_local_time: string
  recurring_type: string
  recurring_config: { end_date?: string; days_of_week?: number[]; day_of_month?: number }
  cancel_if_lead_replies: boolean
  cancel_scope: 'next_only' | 'all_future'
  status: string
  failure_reason: string | null
}

type ListedTemplate = {
  name: string
  language: string
  supported?: boolean
  header_media_format?: string | null
  parameters?: { component: string; key: string }[]
  buttons?: { index: number; type: string; text?: string; url_kind?: string }[]
}

const EMPTY_TEMPLATE_PARAMS = {
  header: {} as Record<string, string>,
  body: {} as Record<string, string>,
  url: {} as Record<string, string>,
  coupon: {} as Record<string, string>,
  header_media_asset_id: '',
}

const EMPTY = {
  message_kind: 'text' as Kind,
  body: '',
  media_asset_id: '',
  template_name: '',
  template_language: 'pt_BR',
  timezone: 'America/Sao_Paulo',
  scheduled_local_date: '',
  scheduled_local_time: '',
  recurring_type: 'none',
  end_date: '',
  days_of_week: [] as number[],
  day_of_month: '',
  cancel_if_lead_replies: false,
  cancel_scope: 'next_only' as const,
}

export function MetaSchedulePanel({
  companyId,
  instanceId,
  conversationId,
}: {
  companyId: string
  instanceId: string
  conversationId: string
}) {
  const { t } = useTranslation('chat')
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [form, setForm] = useState(EMPTY)
  const [editing, setEditing] = useState<string | null>(null)
  const [assets, setAssets] = useState<{ id: string; original_filename: string }[]>([])
  const [templates, setTemplates] = useState<ListedTemplate[]>([])
  const [templateParams, setTemplateParams] = useState(EMPTY_TEMPLATE_PARAMS)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async () => {
    const messages = await metaWhatsAppApi.listScheduledMessages(companyId, instanceId, conversationId)
    setRows(messages as Row[])
  }

  useEffect(() => {
    load().catch(() => setRows([]))
  }, [companyId, instanceId, conversationId])

  useEffect(() => {
    if (!open || form.message_kind === 'text' || form.message_kind === 'template') return
    supabase.from('company_media_library')
      .select('id, original_filename')
      .eq('company_id', companyId)
      .eq('file_type', form.message_kind)
      .limit(100)
      .then(({ data }) => setAssets((data || []) as { id: string; original_filename: string }[]))
  }, [open, companyId, form.message_kind])

  useEffect(() => {
    if (!open || form.message_kind !== 'template') return
    metaWhatsAppApi.listTemplates(companyId, instanceId)
      .then((result) => {
        const items = (result as { templates?: ListedTemplate[] }).templates || []
        setTemplates(items.filter((item) => item.supported !== false))
      })
      .catch(() => setTemplates([]))
  }, [open, companyId, instanceId, form.message_kind])

  const selectedTemplate = templates.find((item) => item.name === form.template_name && item.language === form.template_language) || null

  useEffect(() => {
    if (!open || !selectedTemplate?.header_media_format) return
    const fileType = selectedTemplate.header_media_format.toLowerCase()
    supabase.from('company_media_library')
      .select('id, original_filename')
      .eq('company_id', companyId)
      .eq('file_type', fileType)
      .limit(100)
      .then(({ data }) => setAssets((data || []) as { id: string; original_filename: string }[]))
  }, [open, companyId, selectedTemplate?.header_media_format])

  const scheduleComponents = () => {
    if (!selectedTemplate) return null
    const dynamicButtons = (selectedTemplate.buttons || []).filter((button) => button.url_kind === 'dynamic')
    const copyButtons = (selectedTemplate.buttons || []).filter((button) => button.type === 'COPY_CODE')
    const needs = (selectedTemplate.parameters || []).length > 0
      || Boolean(selectedTemplate.header_media_format)
      || dynamicButtons.length > 0
      || copyButtons.length > 0
    if (!needs) return null
    return {
      parameter_values: {
        body: templateParams.body,
        ...(Object.keys(templateParams.header).length > 0 ? { header: templateParams.header } : {}),
        ...(dynamicButtons.length > 0 ? { url: templateParams.url } : {}),
        ...(copyButtons.length > 0 ? { coupon: templateParams.coupon } : {}),
      },
      ...(selectedTemplate.header_media_format && templateParams.header_media_asset_id
        ? { header_media_asset_id: templateParams.header_media_asset_id }
        : {}),
    }
  }

  const payload = () => ({
    company_id: companyId,
    instance_id: instanceId,
    conversation_id: conversationId,
    message_kind: form.message_kind,
    body: form.message_kind === 'text' ? form.body : null,
    media_asset_id: form.message_kind === 'text' || form.message_kind === 'template' ? null : (form.media_asset_id || null),
    template_name: form.message_kind === 'template' ? form.template_name || null : null,
    template_language: form.message_kind === 'template' ? form.template_language || null : null,
    template_components: form.message_kind === 'template' ? scheduleComponents() : null,
    timezone: form.timezone,
    scheduled_local_date: form.scheduled_local_date,
    scheduled_local_time: form.scheduled_local_time,
    recurring_type: form.recurring_type,
    recurring_config: {
      end_date: form.end_date || null,
      days_of_week: form.days_of_week,
      day_of_month: form.day_of_month ? Number(form.day_of_month) : null,
    },
    cancel_if_lead_replies: form.cancel_if_lead_replies,
    cancel_scope: form.cancel_scope,
  })

  const submit = async () => {
    setBusy(true)
    setError('')
    if (form.message_kind === 'template' && selectedTemplate) {
      const missingParam = (selectedTemplate.parameters || []).some((parameter) => {
        const group = parameter.component === 'HEADER' ? templateParams.header : templateParams.body
        return !(group[parameter.key] || '').trim()
      })
      const missingUrl = (selectedTemplate.buttons || []).some((button) => button.url_kind === 'dynamic' && !(templateParams.url[String(button.index)] || '').trim())
      const missingCode = (selectedTemplate.buttons || []).some((button) => button.type === 'COPY_CODE' && !/^[A-Za-z0-9]{1,20}$/.test((templateParams.coupon[String(button.index)] || '').trim()))
      const missingMedia = Boolean(selectedTemplate.header_media_format) && !templateParams.header_media_asset_id
      if (missingParam || missingUrl || missingCode || missingMedia) {
        setError('Preencha os dados do modelo antes de agendar.')
        setBusy(false)
        return
      }
    }
    try {
      if (editing) await metaWhatsAppApi.updateScheduledMessage(editing, payload())
      else await metaWhatsAppApi.createScheduledMessage(payload())
      setForm(EMPTY)
      setEditing(null)
      setOpen(false)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'invalid_request')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
      >
        {open ? t('leadPanel.schedule.scheduleMessageClose') : t('leadPanel.schedule.scheduleMessageOpen')}
      </button>
      {open && (
        <div className="space-y-4 p-4 border border-gray-200 rounded-lg">
          <h4 className="text-sm font-medium text-gray-700">
            {editing ? t('leadPanel.schedule.editTitle') : t('leadPanel.schedule.newTitle')}
          </h4>
          <select
            aria-label="tipo"
            value={form.message_kind}
            onChange={(event) => setForm({ ...form, message_kind: event.target.value as Kind })}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
          >
            {(['text', 'image', 'video', 'audio', 'document', 'template'] as Kind[]).map((kind) => (
              <option key={kind} value={kind}>{kind}</option>
            ))}
          </select>
          {form.message_kind === 'template' ? (
            <select
              aria-label="template"
              value={`${form.template_name}|${form.template_language}`}
              onChange={(event) => {
                const [name, language] = event.target.value.split('|')
                setForm({ ...form, template_name: name, template_language: language })
                setTemplateParams(EMPTY_TEMPLATE_PARAMS)
              }}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            >
              <option value="|pt_BR">{t('leadPanel.schedule.messagePlaceholder')}</option>
              {templates.map((item) => (
                <option key={`${item.name}-${item.language}`} value={`${item.name}|${item.language}`}>{item.name}</option>
              ))}
            </select>
          ) : null}
          {form.message_kind === 'template' && selectedTemplate ? (
            <div className="space-y-2">
              {(selectedTemplate.parameters || []).map((parameter) => (
                <input
                  key={`${parameter.component}-${parameter.key}`}
                  aria-label={`${parameter.component} ${parameter.key}`}
                  value={(parameter.component === 'HEADER' ? templateParams.header : templateParams.body)[parameter.key] || ''}
                  onChange={(event) => {
                    const group = parameter.component === 'HEADER' ? 'header' : 'body'
                    setTemplateParams((current) => ({
                      ...current,
                      [group]: { ...current[group], [parameter.key]: event.target.value },
                    }))
                  }}
                  placeholder={parameter.key}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              ))}
              {(selectedTemplate.buttons || []).filter((button) => button.url_kind === 'dynamic').map((button) => (
                <input
                  key={`url-${button.index}`}
                  aria-label={`Sufixo do botão URL ${button.index}`}
                  value={templateParams.url[String(button.index)] || ''}
                  onChange={(event) => setTemplateParams((current) => ({
                    ...current,
                    url: { ...current.url, [String(button.index)]: event.target.value },
                  }))}
                  placeholder={button.text || 'Parte final do link'}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              ))}
              {(selectedTemplate.buttons || []).filter((button) => button.type === 'COPY_CODE').map((button) => (
                <input
                  key={`coupon-${button.index}`}
                  aria-label={`Código do botão ${button.index}`}
                  maxLength={20}
                  value={templateParams.coupon[String(button.index)] || ''}
                  onChange={(event) => setTemplateParams((current) => ({
                    ...current,
                    coupon: { ...current.coupon, [String(button.index)]: event.target.value },
                  }))}
                  placeholder="Código promocional"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              ))}
              {selectedTemplate.header_media_format ? (
                <select
                  aria-label="arquivo do cabeçalho"
                  value={templateParams.header_media_asset_id}
                  onChange={(event) => setTemplateParams((current) => ({ ...current, header_media_asset_id: event.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                >
                  <option value="">{t('leadPanel.schedule.upload')}</option>
                  {assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_filename}</option>)}
                </select>
              ) : null}
            </div>
          ) : null}
          {form.message_kind === 'text' ? (
            <textarea
              value={form.body}
              onChange={(event) => setForm({ ...form, body: event.target.value })}
              placeholder={t('leadPanel.schedule.messagePlaceholder')}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            />
          ) : form.message_kind !== 'template' ? (
            <select
              aria-label="midia"
              value={form.media_asset_id}
              onChange={(event) => setForm({ ...form, media_asset_id: event.target.value })}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            >
              <option value="">{t('leadPanel.schedule.upload')}</option>
              {assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_filename}</option>)}
            </select>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            <input type="date" aria-label={t('leadPanel.schedule.date')} value={form.scheduled_local_date} onChange={(event) => setForm({ ...form, scheduled_local_date: event.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
            <input type="time" aria-label={t('leadPanel.schedule.time')} value={form.scheduled_local_time} onChange={(event) => setForm({ ...form, scheduled_local_time: event.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
          </div>
          <select aria-label="recorrencia" value={form.recurring_type} onChange={(event) => setForm({ ...form, recurring_type: event.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
            <option value="none">{t('leadPanel.schedule.recurrenceNone')}</option>
            <option value="daily">{t('leadPanel.schedule.recurrenceDaily')}</option>
            <option value="weekly">{t('leadPanel.schedule.recurrenceWeekly')}</option>
            <option value="monthly">{t('leadPanel.schedule.recurrenceMonthly')}</option>
          </select>
          {form.recurring_type === 'weekly' && (
            <div className="flex flex-wrap gap-2 text-sm">
              {[0, 1, 2, 3, 4, 5, 6].map((day) => (
                <label key={day} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={form.days_of_week.includes(day)}
                    onChange={(event) => setForm({
                      ...form,
                      days_of_week: event.target.checked
                        ? [...form.days_of_week, day]
                        : form.days_of_week.filter((value) => value !== day),
                    })}
                  />
                  {day}
                </label>
              ))}
            </div>
          )}
          {form.recurring_type === 'monthly' && (
            <input type="number" min={1} max={31} aria-label={t('leadPanel.schedule.dayOfMonth')} value={form.day_of_month} onChange={(event) => setForm({ ...form, day_of_month: event.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
          )}
          {form.recurring_type !== 'none' && (
            <input type="date" aria-label={t('leadPanel.schedule.repeatUntil')} value={form.end_date} onChange={(event) => setForm({ ...form, end_date: event.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
          )}
          <div className="space-y-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.cancel_if_lead_replies} onChange={(event) => setForm({ ...form, cancel_if_lead_replies: event.target.checked })} />
              <span className="text-sm font-medium text-gray-700">{t('leadPanel.schedule.cancelIfLeadReplies')}</span>
            </label>
            {form.cancel_if_lead_replies && (
              <div className="ml-6 space-y-2">
                <label className="flex items-center gap-2"><input type="radio" checked={form.cancel_scope === 'next_only'} onChange={() => setForm({ ...form, cancel_scope: 'next_only' })} /><span className="text-sm">{t('leadPanel.schedule.cancelNextOnly')}</span></label>
                <label className="flex items-center gap-2"><input type="radio" checked={form.cancel_scope === 'all_future'} onChange={() => setForm({ ...form, cancel_scope: 'all_future' })} /><span className="text-sm">{t('leadPanel.schedule.cancelAllFuture')}</span></label>
              </div>
            )}
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button type="button" onClick={submit} disabled={busy} className="w-full px-4 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 disabled:opacity-50">
            {editing ? t('leadPanel.schedule.updateMessage') : t('leadPanel.schedule.confirmSchedule')}
          </button>
        </div>
      )}
      <div>
        <h4 className="text-sm font-medium text-gray-700 mb-3">{t('leadPanel.schedule.scheduledList', { count: rows.length })}</h4>
        {rows.map((row) => (
          <div key={row.id} className="mb-2 rounded-lg border border-gray-200 p-3 text-sm">
            <div className="font-medium text-gray-800">{row.body || row.template_name || row.message_kind}</div>
            <div className="text-gray-500">{row.scheduled_local_date} {String(row.scheduled_local_time).slice(0, 5)} · {row.timezone} · {row.status}</div>
            {row.failure_reason && <div className="text-red-600">{row.failure_reason}</div>}
            {row.status === 'pending' && (
              <div className="mt-2 flex gap-2">
                <button type="button" className="text-blue-600" onClick={() => {
                  setEditing(row.id)
                  setOpen(true)
                  setForm({
                    ...EMPTY,
                    message_kind: row.message_kind,
                    body: row.body || '',
                    media_asset_id: row.media_asset_id || '',
                    template_name: row.template_name || '',
                    template_language: row.template_language || 'pt_BR',
                    timezone: row.timezone,
                    scheduled_local_date: row.scheduled_local_date,
                    scheduled_local_time: String(row.scheduled_local_time).slice(0, 5),
                    recurring_type: row.recurring_type,
                    end_date: row.recurring_config?.end_date || '',
                    days_of_week: row.recurring_config?.days_of_week || [],
                    day_of_month: row.recurring_config?.day_of_month ? String(row.recurring_config.day_of_month) : '',
                    cancel_if_lead_replies: row.cancel_if_lead_replies,
                    cancel_scope: row.cancel_scope,
                  })
                }}>{t('leadPanel.schedule.editTitle')}</button>
                <button type="button" className="text-red-600" onClick={() => metaWhatsAppApi.cancelScheduledMessage(row.id, {
                  company_id: companyId, instance_id: instanceId, conversation_id: conversationId,
                }).then(load)}>{t('leadPanel.schedule.cancel')}</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
