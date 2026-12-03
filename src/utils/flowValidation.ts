// =====================================================
// UTILS: FLOW VALIDATION
// Data: 13/03/2026
// Objetivo: Validar fluxos de automação antes de salvar
// FASE 6.3 - Interface Avançada
// =====================================================

import { Node, Edge } from 'reactflow'

export interface ValidationError {
  nodeId?: string
  type: 'error' | 'warning'
  message: string
}

export interface ValidationResult {
  isValid: boolean
  errors: ValidationError[]
  warnings: ValidationError[]
}

/**
 * Valida um fluxo de automação completo
 */
export function validateFlow(nodes: Node[], edges: Edge[]): ValidationResult {
  const errors: ValidationError[] = []
  const warnings: ValidationError[] = []

  // 1. Verificar se tem pelo menos um nó
  if (nodes.length === 0) {
    errors.push({
      type: 'error',
      message: 'O fluxo deve ter pelo menos um bloco'
    })
    return { isValid: false, errors, warnings }
  }

  // 2. Verificar se tem um StartNode com triggers configurados
  const startNode = nodes.find(n => n.type === 'start')
  if (!startNode) {
    errors.push({
      type: 'error',
      message: 'O fluxo deve ter um nó inicial (Start)'
    })
  } else {
    // Verificar se o StartNode tem triggers configurados
    const triggers = startNode.data?.triggers || []
    if (triggers.length === 0) {
      errors.push({
        type: 'error',
        message: 'O fluxo deve ter pelo menos um gatilho configurado no nó inicial'
      })
    }
    for (const trigger of triggers) {
      const triggerConfig = trigger?.config || {}
      if (triggerConfig.channel === 'meta' && !triggerConfig.instanceId) {
        errors.push({
          nodeId: startNode.id,
          type: 'error',
          message: 'O gatilho da API Oficial precisa de uma conexão autorizada'
        })
      }
    }
  }

  // 3. Verificar nós órfãos (sem conexões)
  nodes.forEach(node => {
    if (node.type === 'start') return // StartNode não precisa de entrada

    const hasIncoming = edges.some(e => e.target === node.id)
    const hasOutgoing = edges.some(e => e.source === node.id)

    if (!hasIncoming && node.type !== 'end') {
      warnings.push({
        nodeId: node.id,
        type: 'warning',
        message: `Bloco "${node.data.label}" não está conectado a nenhum bloco anterior`
      })
    }

    if (!hasOutgoing && node.type !== 'end') {
      warnings.push({
        nodeId: node.id,
        type: 'warning',
        message: `Bloco "${node.data.label}" não está conectado a nenhum bloco seguinte`
      })
    }
  })

  // 4. Verificar configurações obrigatórias
  nodes.forEach(node => {
    const config = node.data.config || {}

    switch (node.type) {
      case 'message':
        // Verificar se tem tipo de mensagem configurado
        if (!config.messageType) {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de mensagem "${node.data.label}" não tem tipo de mensagem configurado`
          })
        } else {
          // Validar configuração específica por tipo
          switch (config.messageType) {
            case 'text':
              if (!config.message || config.message.trim() === '') {
                errors.push({
                  nodeId: node.id,
                  type: 'error',
                  message: `Bloco de mensagem "${node.data.label}" não tem mensagem configurada`
                })
              }
              break
            case 'user_input':
              if (!config.question || config.question.trim() === '') {
                errors.push({
                  nodeId: node.id,
                  type: 'error',
                  message: `Bloco de entrada "${node.data.label}" não tem pergunta configurada`
                })
              }
              break
            case 'delay':
              if (!config.duration || config.duration <= 0) {
                errors.push({
                  nodeId: node.id,
                  type: 'error',
                  message: `Bloco de atraso "${node.data.label}" não tem duração configurada`
                })
              }
              break
            case 'audio':
              if (!config.audioFile && !config.audioUrl && !config.libraryFileId) {
                errors.push({
                  nodeId: node.id,
                  type: 'error',
                  message: `Bloco de áudio "${node.data.label}" não tem arquivo configurado`
                })
              }
              break
            case 'file':
              if (!config.file && !config.fileUrl && !config.libraryFileId) {
                errors.push({
                  nodeId: node.id,
                  type: 'error',
                  message: `Bloco de arquivo "${node.data.label}" não tem arquivo configurado`
                })
              }
              break
            case 'dynamic_url':
              if (config.provider === 'meta') {
                errors.push({
                  nodeId: node.id,
                  type: 'error',
                  message: `Bloco "${node.data.label}" usa URL dinâmica, que não existe na API Oficial`
                })
              } else if (!config.url || config.url.trim() === '') {
                errors.push({
                  nodeId: node.id,
                  type: 'error',
                  message: `Bloco de URL dinâmica "${node.data.label}" não tem URL configurada`
                })
              }
              break
            case 'template':
              if (config.provider !== 'meta' || !config.templateName || !config.templateLanguage) {
                errors.push({
                  nodeId: node.id,
                  type: 'error',
                  message: `Bloco "${node.data.label}" precisa de um template aprovado da API Oficial`
                })
              }
              break
          }
        }
        break

      case 'condition': {
        // Tipos que NÃO usam config.field — têm operador/valor próprios
        const FIELDLESS_CONDITION_TYPES = new Set([
          'lead_tags',
          'lead_source',
          'lead_created_date',
          'last_interaction',
          'lead_score',
          'opportunity_stage',
          'opportunity_value',
          'opportunity_owner',
          'opportunity_stage_duration',
          'day_of_week',
          'time_of_day',
          'day_of_month',
          'meta_window',
        ])

        const condType = config.type as string | undefined

        if (!condType) {
          // Modo legado (sem config.type): exige config.field
          if (!config.field) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de condição "${node.data.label}" não tem campo configurado`
            })
          }
        } else if (!FIELDLESS_CONDITION_TYPES.has(condType)) {
          // Tipos que usam field (ex: lead_field): exige config.field
          if (!config.field) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de condição "${node.data.label}" não tem campo configurado`
            })
          }
        }
        if (condType === 'meta_window' && !['is_open', 'is_closed', 'is_unknown'].includes(config.operator)) {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de condição "${node.data.label}" não define se a janela está aberta, fechada ou desconhecida`
          })
        }
        if (condType === 'meta_window' && !config.instanceId) {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de condição "${node.data.label}" não tem a conexão Meta`
          })
        }
        if (condType === 'last_interaction' && config.channel === 'meta' && !config.instanceId) {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de condição "${node.data.label}" não tem a conexão Meta`
          })
        }
        break
      }

      case 'delay': {
        // ── Duração obrigatória para todos os modos ────────────────────────────
        if (!config.duration || config.duration <= 0) {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de delay "${node.data.label}" não tem duração configurada`
          })
        }

        const waitMode   = config.wait_mode as string | undefined
        const outgoing   = edges.filter(e => e.source === node.id)

        if (waitMode === 'time_or_response') {
          // ── Novo modo: validar handles responded + timeout ──────────────────
          //
          // Estado estrutural válido:
          //   exatamente 1 edge responded
          //   exatamente 1 edge timeout
          //   nenhuma outra edge de saída
          //
          // Ordem dos handles: responded e timeout são os únicos permitidos.
          // next, null, undefined, ou qualquer outro texto são inválidos.

          const respondedCount = outgoing.filter(e => e.sourceHandle === 'responded').length
          const timeoutCount   = outgoing.filter(e => e.sourceHandle === 'timeout').length
          const nextCount      = outgoing.filter(e => e.sourceHandle === 'next').length
          // Edges com handle não reconhecido (exceto next, tratado separadamente)
          const unknownEdges   = outgoing.filter(
            e => e.sourceHandle !== 'responded'
              && e.sourceHandle !== 'timeout'
              && e.sourceHandle !== 'next'
          )

          // Regra 1 — ausência de responded
          if (respondedCount === 0) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de espera "${node.data.label}" precisa de uma conexão para "Lead respondeu"`
            })
          }

          // Regra 2 — ausência de timeout
          if (timeoutCount === 0) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de espera "${node.data.label}" precisa de uma conexão para "Sem resposta (timeout)"`
            })
          }

          // Regra 4 — duplicidade de responded
          if (respondedCount > 1) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de espera "${node.data.label}": o caminho "Lead respondeu" possui mais de uma conexão`
            })
          }

          // Regra 5 — duplicidade de timeout
          if (timeoutCount > 1) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de espera "${node.data.label}": o caminho "Sem resposta (timeout)" possui mais de uma conexão`
            })
          }

          // Regra 3 — handle legado "next" (conversão incompleta de modo)
          if (nextCount > 0) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de espera "${node.data.label}" possui uma conexão antiga "next". Reconecte os caminhos.`
            })
          }

          // Regra 8/9 — handle sem sourceHandle ou handle desconhecido
          // (null, undefined, string arbitrária além de responded/timeout/next)
          if (unknownEdges.length > 0) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de espera "${node.data.label}" possui conexões com handles incompatíveis`
            })
          }

        } else {
          // ── Modo legado (wait_mode ausente ou 'time') ────────────────────────
          //
          // Validação de handles incompatíveis em modo legado:
          // Edges com sourceHandle 'responded' ou 'timeout' foram criadas para o
          // modo time_or_response. No executor legado, getNextNodes seguiria todas
          // as edges de saída sem filtrar por handle — o que produziria bifurcação
          // incorreta. Bloquear publicação previne comportamento não determinístico.
          const hasIncompatibleEdges = outgoing.some(
            e => e.sourceHandle === 'responded' || e.sourceHandle === 'timeout'
          )
          if (hasIncompatibleEdges) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de delay "${node.data.label}" possui conexões incompatíveis com o modo atual. Altere o modo para "Aguardar resposta" ou reconecte os caminhos.`
            })
          }
        }
        break
      }

      case 'action':
        if (!config.actionType) {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de ação "${node.data.label}" não tem tipo de ação configurado`
          })
        }
        break

      case 'execute_agent': {
        const VARIABLE_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/

        if (!config.agentId || typeof config.agentId !== 'string' || !config.agentId.trim()) {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de agente "${node.data.label}" não tem agente selecionado`
          })
        }

        if (!config.promptTemplate || typeof config.promptTemplate !== 'string' || !config.promptTemplate.trim()) {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de agente "${node.data.label}" não tem prompt configurado`
          })
        }

        if (!config.saveToVariable || typeof config.saveToVariable !== 'string') {
          errors.push({
            nodeId: node.id,
            type: 'error',
            message: `Bloco de agente "${node.data.label}" não tem variável de saída configurada`
          })
        } else {
          const varName = config.saveToVariable.trim().slice(0, 64)
          if (!VARIABLE_NAME_RE.test(varName)) {
            errors.push({
              nodeId: node.id,
              type: 'error',
              message: `Bloco de agente "${node.data.label}": variável de saída inválida — use apenas letras, números e underscores`
            })
          }
        }
        break
      }
    }
  })

  // 5. Verificar condições com múltiplas saídas
  nodes.forEach(node => {
    if (node.type === 'condition') {
      const outgoingEdges = edges.filter(e => e.source === node.id)
      const hasTruePath = outgoingEdges.some(e => e.sourceHandle === 'true')
      const hasFalsePath = outgoingEdges.some(e => e.sourceHandle === 'false')

      if (!hasTruePath) {
        warnings.push({
          nodeId: node.id,
          type: 'warning',
          message: `Condição "${node.data.label}" não tem caminho para "Verdadeiro"`
        })
      }

      if (!hasFalsePath) {
        warnings.push({
          nodeId: node.id,
          type: 'warning',
          message: `Condição "${node.data.label}" não tem caminho para "Falso"`
        })
      }
    }
  })

  // 6. Verificar loops infinitos
  const hasLoop = detectLoop(nodes, edges)
  if (hasLoop) {
    warnings.push({
      type: 'warning',
      message: 'O fluxo pode conter um loop infinito. Certifique-se de ter uma condição de saída.'
    })
  }

  // 7. Verificar se tem pelo menos um bloco End
  const hasEnd = nodes.some(n => n.type === 'end')
  if (!hasEnd) {
    warnings.push({
      type: 'warning',
      message: 'O fluxo não tem um bloco de finalização (End). Recomenda-se adicionar um.'
    })
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings
  }
}

/**
 * Detecta loops no fluxo usando DFS
 */
function detectLoop(nodes: Node[], edges: Edge[]): boolean {
  const visited = new Set<string>()
  const recursionStack = new Set<string>()

  function dfs(nodeId: string): boolean {
    visited.add(nodeId)
    recursionStack.add(nodeId)

    const outgoingEdges = edges.filter(e => e.source === nodeId)
    
    for (const edge of outgoingEdges) {
      if (!visited.has(edge.target)) {
        if (dfs(edge.target)) {
          return true
        }
      } else if (recursionStack.has(edge.target)) {
        return true // Loop detectado
      }
    }

    recursionStack.delete(nodeId)
    return false
  }

  // Começar do trigger
  const triggerNode = nodes.find(n => n.type === 'trigger')
  if (triggerNode) {
    return dfs(triggerNode.id)
  }

  return false
}

/**
 * Formata erros e warnings para exibição
 */
export function formatValidationMessages(result: ValidationResult): string {
  const messages: string[] = []

  if (result.errors.length > 0) {
    messages.push('❌ ERROS:')
    result.errors.forEach(err => {
      messages.push(`  • ${err.message}`)
    })
  }

  if (result.warnings.length > 0) {
    if (messages.length > 0) messages.push('')
    messages.push('⚠️ AVISOS:')
    result.warnings.forEach(warn => {
      messages.push(`  • ${warn.message}`)
    })
  }

  return messages.join('\n')
}
