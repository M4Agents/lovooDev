const REACTION_ACTORS = new Set(['business', 'customer']);

export function quotedWamid(message) {
  const quoted = message?.context?.id;
  if (typeof quoted !== 'string') return null;
  const target = quoted.trim();
  if (!target || target === message?.id) return null;
  return target;
}

export function inboundReaction(message) {
  if (message?.type !== 'reaction') return null;
  const target = message.reaction?.message_id;
  if (typeof target !== 'string' || target.trim().length === 0) return null;
  const raw = message.reaction?.emoji;
  const emoji = typeof raw === 'string' ? raw.trim() : '';
  if (emoji.length > 32) return null;
  return {
    targetWamid: target.trim(),
    emoji: emoji.length > 0 ? emoji : null,
  };
}

function sameScope(row, scope) {
  return row?.company_id === scope.companyId
    && row?.instance_id === scope.instanceId
    && row?.conversation_id === scope.conversationId;
}

function groupReactions(rows) {
  const byEmoji = new Map();
  let mine = null;
  for (const row of rows) {
    if (!row?.emoji || !REACTION_ACTORS.has(row.actor)) continue;
    const current = byEmoji.get(row.emoji) ?? {
      emoji: row.emoji,
      count: 0,
      reacted_by_me: false,
    };
    current.count += 1;
    if (row.actor === 'business') {
      current.reacted_by_me = true;
      mine = row.emoji;
    }
    byEmoji.set(row.emoji, current);
  }
  return { reactions: [...byEmoji.values()], my_reaction: mine };
}

export function presentMetaThread(rows, quotes, reactionRows, scope) {
  const quotesByWamid = new Map();
  for (const quote of quotes ?? []) {
    if (!sameScope(quote, scope) || typeof quote.meta_message_id !== 'string') continue;
    quotesByWamid.set(quote.meta_message_id, quote);
  }

  const reactionsByTarget = new Map();
  for (const reaction of reactionRows ?? []) {
    if (!sameScope(reaction, scope) || typeof reaction.target_wamid !== 'string') continue;
    const list = reactionsByTarget.get(reaction.target_wamid) ?? [];
    list.push(reaction);
    reactionsByTarget.set(reaction.target_wamid, list);
  }

  return (rows ?? []).map((row) => {
    const quoted = typeof row.reply_to_wamid === 'string' ? row.reply_to_wamid : null;
    const quote = quoted ? quotesByWamid.get(quoted) : null;
    const visibleQuote = quote && quote.meta_message_id !== row.meta_message_id ? quote : null;
    const grouped = groupReactions(reactionsByTarget.get(row.meta_message_id) ?? []);
    return {
      reply_to: visibleQuote ? {
        id: visibleQuote.id,
        body: visibleQuote.body ?? null,
        direction: visibleQuote.direction,
        message_type: visibleQuote.message_type,
      } : null,
      reply_unavailable: Boolean(quoted) && !visibleQuote,
      reactions: grouped.reactions,
      my_reaction: grouped.my_reaction,
    };
  });
}
