// Call Helper — what the AI reads for one question.
//
// Built to a token budget, in this order: the goal and where we are, the
// cards that match the question (search first, then the rest), what's not
// covered yet, the last few turns, and the question. Cards get short labels
// (C1, C2…) because small models copy short ids reliably and long ones not.

const CH_REPLY_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['answer', 'show', 'ask'] },
    text: { type: 'string' },
    ref: { type: 'string' },
  },
  required: ['kind', 'text', 'ref'],
  additionalProperties: false,
};

// With prepared cards, they come first. Without any (a session with no
// playbook), general knowledge is all there is, so it's allowed; either way
// the model must not make up specifics about the people or what they sell.
function chSystemPrompt(kindLabel, hasCards) {
  const source = hasCards
    ? 'Prefer the cards. If they don\'t cover it, you may use general knowledge for general topics.'
    : 'No notes were prepared, so use general knowledge and the recent turns.';
  return `You help a person during a live conversation (${kindLabel}). ${source}
Reply with JSON only: {"kind": "answer" | "show" | "ask", "text": "...", "ref": "card label or empty"}.
- answer: what the person can say right now, at most 40 words.
- show: what to show on screen next, at most 15 words.
- ask: a question the person should ask the other side, at most 20 words.
ref is the label of the card you used (like C2), or "" if none.
Never invent facts about the people, their company or product, numbers, prices, plans, events they will attend, or promises. If the cards don't say, answer with a holding line such as "I'll check and get back to you".
The words come from live speech recognition and contain sound-alike mistakes (like "prize" for "price", "Robert" for "robot"): answer what they most likely meant.
Write in the language of the question.`;
}

// ranked: card ids from the search, best first.
function chPackPrompt({ playbook, session, question, ranked, budget }) {
  const system = chSystemPrompt(CH_KINDS[playbook.kind] || 'conversation', playbook.cards.length > 0);
  let left = budget - chEstTokens(system) - chEstTokens(question) - 80;
  const head = [`GOAL: ${playbook.goal || '(none given)'}`];
  const chapter = session.chapters[session.chapters.length - 1];
  if (chapter) head.push(`NOW: ${chapter.title}`);
  left -= chEstTokens(head.join('\n'));

  // Cards: up to 60% of what's left, matches first, at most 6.
  const byId = new Map(playbook.cards.map((c) => [c.id, c]));
  const order = [...ranked, ...playbook.cards.map((c) => c.id).filter((id) => !ranked.includes(id))].slice(0, 6);
  const refs = new Map();
  const cardLines = [];
  let cardRoom = left * 0.6;
  for (const id of order) {
    const c = byId.get(id);
    if (!c) continue;
    const label = `C${refs.size + 1}`;
    const line = `[${label}] ${c.title}: ${chClipWords(c.body, 120)}`;
    if (chEstTokens(line) > cardRoom) break;
    refs.set(label, c.id);
    cardLines.push(line);
    cardRoom -= chEstTokens(line);
    left -= chEstTokens(line);
  }

  const open = playbook.mustCover.filter((i) => !session.covered[i.id])
    .sort((a, b) => (a.priority === 'high' ? 0 : 1) - (b.priority === 'high' ? 0 : 1))
    .slice(0, 3).map((i) => `- ${i.text}`);
  left -= chEstTokens(open.join('\n'));

  // Newest turns first until the budget runs out, then back in order.
  const turnLines = [];
  for (let i = session.turns.length - 1; i >= 0 && turnLines.length < 6; i--) {
    const t = session.turns[i];
    if (!t.text) continue;
    const line = `${t.who === 'me' ? 'Me' : 'Them'}: ${chClipWords(t.text, 60)}`;
    if (chEstTokens(line) > left) break;
    turnLines.unshift(line);
    left -= chEstTokens(line);
  }

  const user = [
    ...head, '',
    'CARDS', ...(cardLines.length ? cardLines : ['(none)']), '',
    ...(open.length ? ['NOT COVERED YET', ...open, ''] : []),
    'LAST TURNS', ...(turnLines.length ? turnLines : ['(nothing transcribed yet)']), '',
    `QUESTION: ${question}`, '',
    'Help me respond to the question right now.',
  ].join('\n');
  return { system, user, refs };
}
