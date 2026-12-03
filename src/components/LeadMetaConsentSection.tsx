import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'

const MANAGE_ROLES = new Set(['super_admin', 'system_admin', 'admin', 'manager', 'seller', 'partner'])
const SOURCES = [
  { id: 'operador', label: 'Registro do operador' },
  { id: 'cadastro', label: 'Registro no cadastro' },
  { id: 'documento', label: 'Documento' },
] as const

interface ConsentRow {
  id: string
  lead_id: number
  phone_digits: string
  status: 'granted' | 'revoked'
  source: string
  evidence: string
  granted_at: string
  revoked_at: string | null
}

interface LeadMetaConsentSectionProps {
  companyId: string
  leadId: number
  phone: string | null
}

function digitsOf(phone: string | null): string {
  const digits = String(phone || '').replace(/\D/g, '')
  return /^[1-9][0-9]{7,14}$/.test(digits) ? digits : ''
}

export function LeadMetaConsentSection({ companyId, leadId, phone }: LeadMetaConsentSectionProps) {
  const { currentRole } = useAuth()
  const canManage = MANAGE_ROLES.has(currentRole || '')
  const currentPhone = digitsOf(phone)
  const [rows, setRows] = useState<ConsentRow[]>([])
  const [phoneStatus, setPhoneStatus] = useState('none')
  const [source, setSource] = useState<(typeof SOURCES)[number]['id']>('operador')
  const [evidence, setEvidence] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)

  const load = useCallback(async () => {
    const [{ data, error }, status] = await Promise.all([
      supabase
        .from('lead_whatsapp_consents')
        .select('id, lead_id, phone_digits, status, source, evidence, granted_at, revoked_at')
        .eq('company_id', companyId)
        .eq('lead_id', leadId)
        .order('granted_at', { ascending: false }),
      currentPhone
        ? supabase.rpc('meta_whatsapp_phone_status', {
          p_company_id: companyId,
          p_lead_id: leadId,
          p_phone: currentPhone,
        })
        : Promise.resolve({ data: 'none', error: null }),
    ])
    if (error) {
      setMessage('Não foi possível consultar o contato da API Oficial.')
      return
    }
    const loaded = (data || []) as ConsentRow[]
    loaded.sort((left, right) => Date.parse(right.revoked_at || right.granted_at || '') - Date.parse(left.revoked_at || left.granted_at || ''))
    setRows(loaded)
    setPhoneStatus(typeof status.data === 'string' ? status.data : 'none')
  }, [companyId, currentPhone, leadId])

  useEffect(() => { load() }, [load])

  const active = rows.find((row) => row.status === 'granted' && row.phone_digits === currentPhone && Number(row.lead_id) === Number(leadId))
  const blocked = phoneStatus === 'blocked'

  const optOut = async () => {
    if (!canManage || !confirmed || evidence.trim().length < 3 || !currentPhone || blocked) return
    setMessage('')
    const { error } = active
      ? await supabase.from('lead_whatsapp_consents').update({ status: 'revoked' }).eq('id', active.id).eq('company_id', companyId)
      : await supabase.from('lead_whatsapp_consents').insert({
        company_id: companyId,
        lead_id: leadId,
        phone_digits: currentPhone,
        status: 'revoked',
        source,
        evidence: evidence.trim(),
      })
    if (error) {
      setMessage('O descadastramento não foi registrado.')
      return
    }
    setEvidence('')
    setConfirmed(false)
    await load()
  }

  const grant = async () => {
    if (!canManage || !confirmed || evidence.trim().length < 3 || !currentPhone || !blocked) return
    setMessage('')
    const { error } = await supabase.from('lead_whatsapp_consents').insert({
      company_id: companyId,
      lead_id: leadId,
      phone_digits: currentPhone,
      status: 'granted',
      source,
      evidence: evidence.trim(),
    })
    if (error) {
      setMessage('A nova autorização não foi registrada.')
      return
    }
    setEvidence('')
    setConfirmed(false)
    await load()
  }

  return (
    <section className="rounded-lg border border-gray-200 p-4 space-y-3">
      <h4 className="text-sm font-medium text-gray-900">Contato — API Oficial Meta</h4>
      <p className="text-sm text-gray-600">
        Vale só para a API Oficial. A Uazapi não usa este controle.
        A empresa é responsável pela autorização exigida pela Meta. A ausência de opt-out não comprova essa autorização.
        Telefone atual: {currentPhone || 'indisponível'}.
      </p>
      <p className="text-sm text-gray-800">
        {blocked
          ? 'Contato bloqueado por solicitação de descadastramento.'
          : 'Contato liberado, por padrão.'}
      </p>
      {message && <p role="alert" className="text-sm text-amber-800">{message}</p>}
      {canManage && currentPhone && (
        <div className="space-y-2">
          <select value={source} onChange={(event) => setSource(event.target.value as typeof source)} className="w-full border rounded-lg px-3 py-2 text-sm">
            {SOURCES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <input
            value={evidence}
            onChange={(event) => setEvidence(event.target.value)}
            placeholder={blocked ? 'Evidência da nova autorização' : 'Evidência da solicitação de descadastramento'}
            className="w-full border rounded-lg px-3 py-2 text-sm"
          />
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            {blocked
              ? 'Confirmo nova autorização explícita para desbloquear este telefone'
              : 'Confirmo a solicitação de descadastramento deste telefone'}
          </label>
          {blocked ? (
            <button type="button" onClick={grant} disabled={!confirmed || evidence.trim().length < 3} className="px-3 py-2 bg-blue-600 text-white rounded-lg text-sm disabled:opacity-50">
              Desbloquear com nova autorização
            </button>
          ) : (
            <button type="button" onClick={optOut} disabled={!confirmed || evidence.trim().length < 3} className="px-3 py-2 border border-red-300 text-red-700 rounded-lg text-sm disabled:opacity-50">
              Registrar descadastramento
            </button>
          )}
        </div>
      )}
      <button type="button" onClick={() => setHistoryOpen((open) => !open)} className="text-sm text-blue-700">
        {historyOpen ? 'Ocultar histórico' : 'Consultar histórico'}
      </button>
      {historyOpen && (
        <ul className="text-sm text-gray-700 space-y-1">
          {rows.map((row) => (
            <li key={row.id}>
              {row.status === 'granted' ? 'Autorização' : 'Bloqueio'} · {row.phone_digits} · {row.evidence}
            </li>
          ))}
          {rows.length === 0 && <li>Nenhum registro.</li>}
        </ul>
      )}
    </section>
  )
}
