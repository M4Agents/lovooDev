import { describe, expect, it } from 'vitest'
import {
  buildStartInstanceOptions,
  officialLoadFailureKind,
  resolveStartSelection,
  shouldSkipOfficialListing,
  groupHasStartInstance,
} from '../startConversationInstances'

describe('seletor unificado de instâncias', () => {
  it('identifica o provedor pela chave e diferencia só nomes iguais', () => {
    const options = buildStartInstanceOptions({
      companyId: 'company-1',
      uazapi: [
        { id: 'a', instance_name: 'Atendimento', phone_number: '5511111111111' },
        { id: 'b', instance_name: 'Atendimento', phone_number: '5511222222222' },
        { id: 'c', instance_name: 'Financeiro', phone_number: '5511333333333' },
      ],
      official: [
        { id: 'a', display_name: 'M4 Digital', phone_number: '5511000000001' },
        { id: 'm2', display_name: 'M4 Digital', verified_name: 'Outro', phone_number: '5511000000002' },
      ],
    })

    expect(options.map((option) => option.label)).toEqual([
      'Atendimento (5511111111111)',
      'Atendimento (5511222222222)',
      'Financeiro',
      'M4 Digital — API Oficial (5511000000001)',
      'M4 Digital — API Oficial (5511000000002)',
    ])
    expect(options.map((option) => option.key)).toEqual([
      'uazapi:a',
      'uazapi:b',
      'uazapi:c',
      'meta:a',
      'meta:m2',
    ])
    expect(options.every((option) => option.companyId === 'company-1')).toBe(true)
    expect(options.find((option) => option.key === 'meta:a')?.provider).toBe('meta')
    expect(options.find((option) => option.key === 'uazapi:a')?.provider).toBe('uazapi')
  })

  it('não usa o nome exibido para escolher o provedor', () => {
    const options = buildStartInstanceOptions({
      companyId: 'child-1',
      uazapi: [{ id: 'u', instance_name: 'Loja — API Oficial', phone_number: null }],
      official: [{ id: 'm', display_name: 'Loja', phone_number: null }],
    })

    expect(options[0]).toMatchObject({ key: 'uazapi:u', provider: 'uazapi', label: 'Loja — API Oficial' })
    expect(options[1]).toMatchObject({ key: 'meta:m', provider: 'meta', label: 'Loja — API Oficial' })
  })

  it('pré-seleciona uma opção só depois que a lista oficial terminou', () => {
    const single = buildStartInstanceOptions({
      companyId: 'company-1',
      uazapi: [{ id: 'only', instance_name: 'Eder Comercial' }],
      official: [],
    })
    expect(resolveStartSelection(single, null, 'ready')).toBe('uazapi:only')
    expect(resolveStartSelection(single, null, 'failed')).toBe('')
    expect(resolveStartSelection(single, 'uazapi:gone', 'ready')).toBe('')
  })

  it('não consulta a API Oficial da empresa atual quando a flag está desligada', () => {
    expect(shouldSkipOfficialListing({ id: 'company-1', meta_whatsapp_enabled: false }, 'company-1')).toBe(true)
    expect(shouldSkipOfficialListing({ id: 'company-1', meta_whatsapp_enabled: null }, 'company-1')).toBe(true)
    expect(shouldSkipOfficialListing({ id: 'company-1', meta_whatsapp_enabled: true }, 'company-1')).toBe(false)
    expect(shouldSkipOfficialListing({ id: 'company-1' }, 'company-1')).toBe(false)
    expect(shouldSkipOfficialListing({ id: 'parent', meta_whatsapp_enabled: false }, 'child')).toBe(false)
  })

  it('separa falta de autorização de falha temporária', () => {
    expect(officialLoadFailureKind(Object.assign(new Error('Permissão insuficiente para esta operação'), { status: 403 }))).toBe('denied')
    expect(officialLoadFailureKind(new Error('Meta WhatsApp não habilitado para esta empresa'))).toBe('denied')
    expect(officialLoadFailureKind(Object.assign(new Error('provider_unavailable'), { status: 503 }))).toBe('failed')
    expect(officialLoadFailureKind(new TypeError('Failed to fetch'))).toBe('failed')
  })

  it('exige a instância oficial escolhida para abrir o grupo', () => {
    const group = {
      companyId: 'company-1',
      conversations: [
        { id: 'uaz', provider: 'uazapi', instanceId: 'eder', companyId: 'company-1' },
        { id: 'meta', provider: 'meta', instanceId: 'meta-1', companyId: 'company-1' },
      ],
    }
    expect(groupHasStartInstance(group, 'company-1', 'meta-1')).toBe(true)
    expect(groupHasStartInstance(group, 'company-1', 'meta-2')).toBe(false)
    expect(groupHasStartInstance(group, 'child', 'meta-1')).toBe(false)
  })
})