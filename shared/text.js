// Call Helper — text: search over cards, "is this a question?", "was this
// covered?". No AI and no library: these run on every turn, so they must be
// instant, and they are what makes the extension useful before (or without)
// an AI answer. English and Spanish.

const CH_STOP = new Set((
  'a an the and or but if then so to of in on at by for with from as is are was were be been being it its '
  + 'this that these those i you he she we they me my your our their us them do does did have has had can could '
  + 'would should will just not no yes um uh like okay ok really very also there here what how why when where who '
  + 'which about into over than too more most some any all each other such only own same get got going want '
  + 'el la los las un una unos unas y o pero si entonces de del al en con por para es son fue ser esta estan esto '
  + 'eso este estos estas yo tu usted nosotros ellos ellas me mi mis su sus nuestro que como pues bueno no muy '
  + 'tambien hay lo le les se ya mas menos todo todos cada otro'
).split(' '));

function chNorm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// Just enough stemming that "reports" finds "report".
function chStem(w) {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function chTokens(s) {
  return chNorm(s).split(' ').filter((w) => w && !CH_STOP.has(w)).map(chStem);
}

// BM25 over a handful of small documents (the playbook's cards).
function chIndex(docs) {
  const df = new Map();
  const items = docs.map((d) => {
    const toks = chTokens(d.text);
    const tf = new Map();
    toks.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1));
    tf.forEach((_, t) => df.set(t, (df.get(t) || 0) + 1));
    return { id: d.id, len: toks.length, tf };
  });
  const n = items.length;
  const avg = items.reduce((a, it) => a + it.len, 0) / (n || 1) || 1;
  return {
    search(query, k = 3) {
      const terms = [...new Set(chTokens(query))];
      return items.map((it) => {
        let score = 0;
        terms.forEach((t) => {
          const f = it.tf.get(t);
          if (!f) return;
          const d = df.get(t);
          const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
          score += idf * ((f * 2.2) / (f + 1.2 * (0.25 + (0.75 * it.len) / avg)));
        });
        return { id: it.id, score };
      }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, k);
    },
  };
}

function chCardIndex(cards) {
  return chIndex((cards || []).map((c) => ({ id: c.id, text: `${c.title} ${c.title} ${c.body} ${c.keywords || ''}` })));
}

// Speech-to-text rarely adds "?", so look at how the sentence starts too.
const CH_Q_START = new RegExp('^(what|whats|how|why|when|where|who|whom|which|can|could|would|will|do|does|did|is|are|'
  + 'was|were|should|shall|have|has|any|que|como|cuando|donde|quien|quienes|cual|cuales|cuanto|cuanta|cuantos|'
  + 'cuantas|por que|puede|pueden|puedo|podemos|podria|podrian|hay|tienen|tiene|existe|se puede|es posible)\\b');
const CH_Q_ANY = /\b(do you|can you|could you|would you|is there|are there|how much|how many|how did|what made|what about|how about|tell me|tell us|walk me through|walk us through|wondering|curious|se puede|es posible|que pasa con|y si|cuentame|cuentanos|como fue)\b/;
const CH_FILLER = /^((so|and|okay|ok|well|um|uh|yeah|right|also|pues|y|bueno|entonces|oye|mira|vale)\s+)+/;

function chLooksLikeQuestion(text) {
  const raw = String(text || '');
  if (/[?¿]/.test(raw)) return true;
  const n = chNorm(raw).replace(CH_FILLER, '');
  return CH_Q_START.test(n) || CH_Q_ANY.test(n);
}

// The verbs of a must-cover item say what to do, not what it's about.
const CH_DO = new Set(['ask', 'show', 'mention', 'tell', 'explain', 'share', 'find', 'cover', 'talk', 'discus', 'confirm',
  'agree', 'book', 'state', 'leave', 'pregunta', 'preguntar', 'mostrar', 'mencionar', 'explicar', 'contar', 'compartir']);

// Did this turn cover a must-cover item? Its own keywords if it has any
// (comma-separated phrases); otherwise at least half of what it's about.
// An "Ask…" item only counts when the turn is a question, so "let's get
// started" doesn't tick "Ask how they got started".
function chCoverMatch(item, text) {
  const t = ` ${chNorm(text)} `;
  const kws = String(item.keywords || '').split(',').map(chNorm).filter(Boolean);
  if (kws.length) return kws.some((k) => t.includes(` ${k} `));
  const words = [...new Set(chTokens(item.text))].filter((w) => w.length >= 4 && !CH_DO.has(w));
  if (!words.length) return false; // nothing specific enough; tick it by hand or add keywords
  if (/^(ask|pregunta)/.test(chNorm(item.text)) && !chLooksLikeQuestion(text)) return false;
  const have = new Set(chTokens(text));
  return words.filter((w) => have.has(w)).length >= Math.max(1, Math.ceil(words.length / 2));
}

function chClipWords(s, n) {
  const w = String(s || '').trim().split(/\s+/).filter(Boolean);
  return w.length <= n ? w.join(' ') : `${w.slice(0, n).join(' ')}…`;
}

const chEstTokens = (s) => Math.ceil(String(s || '').length / 4);
