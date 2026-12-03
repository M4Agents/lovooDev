import { describe, expect, it } from 'vitest'
import { resolveOpportunity } from '../whatsappSender.js'

function chain(result) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    maybeSingle: () => Promise.resolve(result),
  }
  return builder
}

describe('oportunidade compartilhada', () => {
  it('mantém a leitura da Uazapi e exige o lead só quando informado', async () => {
    const row = { id: 'opp-1', lead_id: 'lead-1', title: 'Negócio' }
    const supabase = { from: () => chain({ data: row, error: null }) }
    await expect(resolveOpportunity('opp-1', 'company-1', supabase)).resolves.toMatchObject({ title: 'Negócio' })
    await expect(resolveOpportunity('opp-1', 'company-1', supabase, 'outro')).resolves.toBeNull()
  })
})
