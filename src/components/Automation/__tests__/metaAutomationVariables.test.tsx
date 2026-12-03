// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import MetaTemplateNodeForm from '../forms/MetaTemplateNodeForm'
import { MetaAutomationParameterField } from '../MetaAutomationParameterField'
import {
  META_AUTOMATION_VARIABLES,
  applySavedParameters,
  knownVariable,
  previewParameterValue,
} from '../metaAutomationVariableCatalog'

vi.mock('../../WhatsAppChat/MetaChatArea/MetaTemplatePicker', () => ({
  MetaTemplatePicker: (props: { initialParameterValues: { body: Record<string, string> } }) => (
    <div data-testid="picker">{props.initialParameterValues.body.nome}</div>
  ),
}))

const variables = META_AUTOMATION_VARIABLES

describe('variáveis do template Meta', () => {
  it('não anuncia campos ainda sem resolução', () => {
    const keys = variables.map((item) => item.key)
    expect(keys).toContain('lead.nome')
    expect(keys).not.toContain('empresa.nome')
    expect(keys).not.toContain('usuario.nome')
    expect(keys).not.toContain('lead.status')
    expect(keys).not.toContain('lead.origem')
  })

  it('distingue valor fixo, variável e prévia', () => {
    expect(knownVariable('nome', variables)).toBeNull()
    expect(knownVariable('{{nome}}', variables)).toBeNull()
    expect(knownVariable('{{lead.nome}}', variables)?.label).toBe('Nome do lead')
    expect(previewParameterValue('{{lead.nome}}', variables)).toBe('[Nome do lead]')
    expect(previewParameterValue('nome', variables)).toBe('nome')
    const saved = applySavedParameters(
      { body: { nome: '' } },
      { body: { nome: '{{lead.nome}}' } },
    )
    expect(saved.body.nome).toBe('{{lead.nome}}')
  })

  it('reabre o formulário com o parâmetro salvo', () => {
    render(
      <MetaTemplateNodeForm
        companyId="company-1"
        instanceId="instance-1"
        config={{
          templateName: 'teste',
          templateLanguage: 'pt_BR',
          parameterValues: { body: { nome: '{{lead.nome}}' } },
        }}
        onChange={vi.fn()}
      />
    )
    expect(screen.getByTestId('saved-template-parameter').textContent).toContain('{{nome}}')
    expect(screen.getByTestId('saved-template-parameter').textContent).toContain('{{lead.nome}}')
    fireEvent.click(screen.getByText('Escolher template'))
    expect(screen.getByTestId('picker').textContent).toBe('{{lead.nome}}')
  })

  it('agrupa as variáveis no seletor', () => {
    render(
      <MetaAutomationParameterField
        section="BODY"
        parameterKey="nome"
        value="{{lead.nome}}"
        variables={variables}
        onChange={vi.fn()}
      />
    )
    expect(screen.getByText('Parâmetro Meta {{nome}}')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Nome do lead', pressed: true })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Título da oportunidade' })).toBeTruthy()
    expect(screen.getByText('Lead')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Nome da empresa' })).toBeNull()
  })
})
