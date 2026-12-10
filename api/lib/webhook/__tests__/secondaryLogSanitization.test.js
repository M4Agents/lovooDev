import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const FILES = [
  '../../automation/whatsappSender.js',
  '../../automation/executor.js',
  '../../automation/dispatchOpportunityTrigger.js',
  '../../automation/dispatchMessageReceivedTrigger.js',
  '../../automation/crmActions.js',
  '../../agents/toolExecutor.js',
  '../../agents/contextBuilder.js',
  '../../agents/agentExecutor.js',
  '../../agents/whatsappGateway.js',
]

test('os módulos secundários não enviam payload de depuração nem telefone no log', () => {
  for (const relative of FILES) {
    const source = readFileSync(new URL(relative, import.meta.url), 'utf8')
    assert.equal(source.includes('127.0.0.1:'), false, relative)
    assert.equal(source.includes('user_message_preview'), false, relative)
    assert.equal(source.includes('memory_summary'), false, relative)
    assert.equal(source.includes('memory_payload_facts'), false, relative)
  }
  const sender = readFileSync(new URL('../../automation/whatsappSender.js', import.meta.url), 'utf8')
  assert.equal(sender.includes('tel: ${lead.phone}'), false)
  const executor = readFileSync(new URL('../../automation/executor.js', import.meta.url), 'utf8')
  assert.equal(executor.includes('sendResult.to'), false)
  const gateway = readFileSync(new URL('../../agents/whatsappGateway.js', import.meta.url), 'utf8')
  assert.equal(gateway.includes('JSON.stringify(responseBody)'), false)
})
