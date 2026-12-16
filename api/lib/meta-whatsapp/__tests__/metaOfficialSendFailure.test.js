import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  describeMetaSendFailure,
  isMetaSendFailureCode,
  listMetaSendFailures,
  publicFailureCode,
} from '../metaOfficialSendFailure.js'

const source = readFileSync(new URL('../metaOfficialSendFailure.js', import.meta.url), 'utf8')

describe('catálogo de falhas da API Oficial', () => {
  const catalog = listMetaSendFailures()

  it('permanece puro: sem banco, rede, React ou segredo de servidor', () => {
    expect(source).not.toMatch(/supabase|process\.env|react|from 'fs'|from 'node:|fetch\(|access_token|Bearer/)
  })

  it('não promete mudanças futuras da Meta ao usuário', () => {
    expect(source).not.toMatch(/2027|131066/)
  })

  it('cobre os códigos documentados com texto completo e único', () => {
    expect(catalog).toHaveLength(50)
    const codes = new Set()
    for (const item of catalog) {
      expect(isMetaSendFailureCode(item.code)).toBe(true)
      expect(item.category.length).toBeGreaterThan(0)
      expect(item.title.length).toBeGreaterThan(0)
      expect(item.description.length).toBeGreaterThan(0)
      expect(item.action.length).toBeGreaterThan(0)
      expect(codes.has(item.code)).toBe(false)
      codes.add(item.code)
      expect(describeMetaSendFailure(item.code)).toEqual(item)
    }
  })

  it('131042 explica pagamento sem escolher uma causa interna', () => {
    expect(describeMetaSendFailure(131042)).toEqual({
      code: 131042,
      category: 'billing',
      title: 'Problema de pagamento',
      description: 'A Meta não conseguiu validar a forma de pagamento da sua conta do WhatsApp Business.',
      action: 'Verifique as configurações de cobrança e pagamento no Gerenciador da Meta.',
    })
  })

  it('131047 orienta a janela de 24 horas', () => {
    const item = describeMetaSendFailure(131047)
    expect(item.title).toBe('Janela de 24 horas encerrada')
    expect(item.action).toMatch(/modelo de mensagem/)
  })

  it('132001 não trata idioma e aprovação como a mesma certeza', () => {
    const item = describeMetaSendFailure(132001)
    expect(item.title).toBe('Modelo indisponível')
    expect(item.description).toMatch(/idioma ou ainda não foi aprovado/)
  })

  it('131026 não afirma uma única causa', () => {
    const item = describeMetaSendFailure(131026)
    expect(item.description).toMatch(/não informa qual/)
    expect(`${item.description} ${item.action}`).not.toMatch(/bloqueou (a|sua) empresa|não possui WhatsApp/)
  })

  it('o código zero permanece válido', () => {
    expect(isMetaSendFailureCode(0)).toBe(true)
    expect(publicFailureCode('failed', 0)).toBe(0)
    expect(describeMetaSendFailure(0).title).toBe('Falha de autenticação')
    expect(describeMetaSendFailure(0).code).toBe(0)
  })

  it('código desconhecido mostra a falha genérica e conserva o número', () => {
    expect(describeMetaSendFailure(999001)).toMatchObject({
      code: 999001,
      category: 'unknown',
      title: 'Falha no envio',
    })
  })

  it('código ausente ou inválido não inventa motivo nem número', () => {
    for (const value of [null, undefined, -1, 1.5, '131042', Number.NaN, 2147483648]) {
      const item = describeMetaSendFailure(value)
      expect(item.code).toBeNull()
      expect(item.title).toBe('Falha no envio')
      expect(publicFailureCode('failed', value)).toBeNull()
    }
  })

  it('só publica o código quando o status é failed', () => {
    expect(publicFailureCode('sent', 131042)).toBeNull()
    expect(publicFailureCode('delivered', 0)).toBeNull()
    expect(publicFailureCode('failed', 131042)).toBe(131042)
  })
})
