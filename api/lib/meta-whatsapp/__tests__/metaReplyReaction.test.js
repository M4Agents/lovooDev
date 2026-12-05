import { describe, expect, it } from 'vitest';
import {
  inboundReaction,
  presentMetaThread,
  quotedWamid,
} from '../metaReplyReaction.js';

const scope = {
  companyId: 'company-a',
  instanceId: 'instance-a',
  conversationId: 'conversation-a',
};

describe('reply e reações Meta', () => {
  it('ignora citação vazia ou da própria mensagem', () => {
    expect(quotedWamid({ id: 'wamid.1', context: { id: '  wamid.2  ' } })).toBe('wamid.2');
    expect(quotedWamid({ id: 'wamid.1', context: { id: 'wamid.1' } })).toBeNull();
    expect(quotedWamid({ id: 'wamid.1' })).toBeNull();
  });

  it('trata emoji vazio como remoção e rejeita alvo vazio', () => {
    expect(inboundReaction({
      type: 'reaction',
      reaction: { message_id: ' wamid.alvo ', emoji: '' },
    })).toEqual({ targetWamid: 'wamid.alvo', emoji: null });
    expect(inboundReaction({ type: 'reaction', reaction: { emoji: '👍' } })).toBeNull();
    expect(inboundReaction({ type: 'text' })).toBeNull();
  });

  it('não exibe citação nem reação de outra empresa, instância ou conversa', () => {
    const rows = [{
      meta_message_id: 'wamid.msg',
      reply_to_wamid: 'wamid.original',
    }];
    const foreign = {
      id: 'quote-1',
      meta_message_id: 'wamid.original',
      body: 'segredo',
      direction: 'inbound',
      message_type: 'text',
      company_id: 'company-b',
      instance_id: 'instance-a',
      conversation_id: 'conversation-a',
    };
    const [hidden] = presentMetaThread(rows, [foreign], [{
      target_wamid: 'wamid.msg',
      actor: 'customer',
      emoji: '👍',
      company_id: 'company-a',
      instance_id: 'instance-b',
      conversation_id: 'conversation-a',
    }], scope);

    expect(hidden.reply_to).toBeNull();
    expect(hidden.reply_unavailable).toBe(true);
    expect(hidden.reactions).toEqual([]);
  });

  it('mostra a citação quando o original chega na mesma conversa', () => {
    const rows = [{
      meta_message_id: 'wamid.msg',
      reply_to_wamid: 'wamid.original',
    }];
    const [shown] = presentMetaThread(rows, [{
      id: 'quote-1',
      meta_message_id: 'wamid.original',
      body: 'oi',
      direction: 'inbound',
      message_type: 'text',
      company_id: scope.companyId,
      instance_id: scope.instanceId,
      conversation_id: scope.conversationId,
    }], [{
      target_wamid: 'wamid.msg',
      actor: 'business',
      emoji: '❤️',
      company_id: scope.companyId,
      instance_id: scope.instanceId,
      conversation_id: scope.conversationId,
    }], scope);

    expect(shown.reply_unavailable).toBe(false);
    expect(shown.reply_to).toMatchObject({ id: 'quote-1', body: 'oi' });
    expect(shown.my_reaction).toBe('❤️');
    expect(shown.reactions).toEqual([{ emoji: '❤️', count: 1, reacted_by_me: true }]);
  });
});
