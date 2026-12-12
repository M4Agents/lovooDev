import type { MetaWhatsAppTemplate } from '../../../types/meta-whatsapp'

export interface TemplateQuickReply {
  index: number
  text: string
}

export interface TemplateButtonSummary {
  index: number
  type: string
  text: string
  urlKind: string | null
}

const HEADER_LABEL: Record<string, string> = {
  none: 'Sem cabeçalho',
  text: 'Texto',
  image: 'Imagem',
  video: 'Vídeo',
  document: 'Documento',
}

export function headerLabel(kind: string | null | undefined) {
  return HEADER_LABEL[kind || 'none'] || 'Sem cabeçalho'
}

export function templateNodePresentation(template: MetaWhatsAppTemplate) {
  const header = template.components?.find((component) => component.type === 'HEADER')
  const headerKind = template.header_media_format
    ? template.header_media_format.toLowerCase()
    : header?.format === 'TEXT' || header?.text
      ? 'text'
      : 'none'
  const body = template.components?.find((component) => component.type === 'BODY')?.text || ''
  const buttons: TemplateButtonSummary[] = (template.buttons || []).map((button) => ({
    index: button.index,
    type: button.type,
    text: button.type === 'COPY_CODE' ? 'Copiar código' : (button.text || '').trim(),
    urlKind: button.url_kind || null,
  }))
  const quickReplies: TemplateQuickReply[] = buttons
    .filter((button) => button.type === 'QUICK_REPLY' && button.text)
    .map((button) => ({ index: button.index, text: button.text }))
  const dynamicUrls = (template.buttons || [])
    .filter((button) => button.type === 'URL' && button.url_kind === 'dynamic')
    .map((button) => ({ index: button.index }))
  return {
    templateHeaderKind: headerKind,
    templateBodySummary: body.trim().slice(0, 180),
    templateButtons: buttons,
    templateQuickReplies: quickReplies,
    templateDynamicUrls: dynamicUrls,
    templateHasCoupon: (template.buttons || []).some((button) => button.type === 'COPY_CODE'),
  }
}

export function sameQuickReplies(left: TemplateQuickReply[] | undefined, right: TemplateQuickReply[]) {
  const current = Array.isArray(left) ? left : []
  if (current.length !== right.length) return false
  return current.every((button, index) => button.index === right[index]?.index && button.text === right[index]?.text)
}

export function buttonTypeLabel(button: TemplateButtonSummary) {
  if (button.type === 'URL' && button.urlKind === 'dynamic') return `${button.text} · URL dinâmica · índice ${button.index}`
  if (button.type === 'URL') return `${button.text} · URL estática`
  if (button.type === 'PHONE_NUMBER') return `${button.text} · Ligação`
  if (button.type === 'COPY_CODE') return 'Copiar código'
  return button.text
}

function validHandles(config: any) {
  const replies = Array.isArray(config?.templateQuickReplies) ? config.templateQuickReplies : []
  const handles = new Set(replies.map((button: TemplateQuickReply) => `button-${button.index}`))
  handles.add('other')
  handles.add('timeout')
  return handles
}

export function templateWaitProblems(nodes: Array<{ id: string; data?: any }>, edges: Array<{ source: string; sourceHandle?: string | null }>) {
  for (const node of nodes) {
    const config = node.data?.config
    if (config?.provider !== 'meta' || config?.messageType !== 'template') continue
    const outgoing = edges.filter((edge) => edge.source === node.id)
    const branch = outgoing.filter((edge) =>
      edge.sourceHandle === 'other'
      || edge.sourceHandle === 'timeout'
      || String(edge.sourceHandle || '').startsWith('button-'),
    )
    if (config.awaitButtonReply === true) {
      const replies = Array.isArray(config.templateQuickReplies) ? config.templateQuickReplies : []
      if (replies.length === 0) {
        return 'A espera por botões está ativa, mas o template não tem respostas rápidas. As conexões foram mantidas.'
      }
      const allowed = validHandles(config)
      const stale = outgoing.filter((edge) => !edge.sourceHandle || !allowed.has(edge.sourceHandle))
      if (stale.length > 0) {
        return 'Há saídas que não correspondem aos botões atuais. Elas foram mantidas e não foram religadas. Ajuste as conexões antes de ativar.'
      }
    } else if (branch.length > 0) {
      return 'Há saídas de resposta rápida com a espera desligada. Elas foram mantidas. Ligue a espera ou desconecte essas saídas antes de ativar.'
    }
  }
  return null
}
