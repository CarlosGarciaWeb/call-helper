// Call Helper — the session engine.
//
// Runs in the hidden background page (offscreen document), so a session keeps
// going when the side panel closes. It listens (mic = me, call tab = them),
// cuts speech into turns, ticks must-cover items, answers questions (cards at
// once, the AI after), and keeps the record. The side panel is only a view:
// it asks for a snapshot when it opens and then follows the events sent here.

const CH_FINAL_GRACE_MS = 1000; // wait this long after a turn for the last words

const E = {
  s: null, // the session being recorded
  pb: null, // its playbook, as it was when the session started
  t0: 0,
  settings: null,
  ctx: null,
  watch: { me: null, them: null },
  tr: { me: null, them: null },
  src: { me: null, them: null }, // the captured streams, to pause one
  b: { me: null, them: null }, // turn being assembled per speaker
  index: null,
  queue: null,
  saveTimer: null,
  level: { me: 0, them: 0 },
  stray: 0, // call-audio words heard while the call was silent
};

const now = () => Math.round(performance.now() - E.t0);

// Opening a device can hang (a prompt this hidden page can't show, a busy
// tab); never let that freeze Start.
function withTimeout(promise, ms, what) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} didn't open within ${ms / 1000}s`)), ms))]);
}

function emit(type, data = {}) {
  chrome.runtime.sendMessage({ target: 'panel', type, ...data }).catch(() => { /* panel closed */ });
}

function status(text) {
  emit('status', { text });
}

function save() {
  clearTimeout(E.saveTimer);
  E.saveTimer = setTimeout(() => {
    if (E.s) chSessionPut(E.s).catch((e) => status(`Couldn't save the session: ${e.message}`));
  }, 1500);
}

const chapterId = () => {
  const c = E.s.chapters[E.s.chapters.length - 1];
  return c ? c.id : '';
};

// ---------- the AI queue: one request at a time ----------
// Lower number = more important. A job of equal or higher importance cancels
// the one running; only the most important waiting job is kept.

function chQueue() {
  let cur = null;
  let next = null;
  async function run() {
    if (cur || !next) return;
    cur = next;
    next = null;
    cur.ctrl = new AbortController();
    try { await cur.run(cur.ctrl.signal); } finally { cur = null; run(); }
  }
  return {
    push(job) {
      if (cur && job.priority <= cur.priority) cur.ctrl.abort();
      if (next && job.priority > next.priority) { if (job.onDrop) job.onDrop(); return; }
      if (next && next.onDrop) next.onDrop();
      next = job;
      run();
    },
    clear() {
      if (next && next.onDrop) next.onDrop();
      next = null;
      if (cur) cur.ctrl.abort();
    },
  };
}

// ---------- start and stop ----------

// The service worker sends the settings and the playbook: an offscreen
// document can't read chrome.storage itself.
async function engineStart(o) {
  if (E.s) throw new Error('A session is already running.');
  E.settings = o.settings;
  const pb = o.playbook;
  E.pb = JSON.parse(JSON.stringify(pb));
  E.t0 = performance.now();
  E.stray = 0;
  E.s = {
    id: chUid('s'),
    title: `${pb.name} · ${new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`,
    startedAt: Date.now(),
    endedAt: null,
    playbook: E.pb,
    lang: E.settings.lang,
    sources: { me: false, them: false },
    chapters: E.pb.agenda.length ? [{ id: E.pb.agenda[0].id, title: E.pb.agenda[0].title, at: 0 }] : [],
    turns: [],
    covered: {},
    suggestions: [],
    marks: [],
    muted: {}, // who: true while Call Helper isn't listening to them
    pauses: [], // {who, from, to}: when, for the record
  };
  E.index = chCardIndex(E.pb.cards);
  E.queue = chQueue();
  try {
    E.ctx = await withTimeout(chAudioContext(E.ctx), 6000, 'Chrome\'s audio engine');
    if (E.ctx.state !== 'running') status(`Chrome's audio engine is ${E.ctx.state}; levels may not show.`);

    try {
      const mic = await withTimeout(navigator.mediaDevices.getUserMedia({
        // autoGainControl off: the call app owns the mic volume.
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      }), 8000, 'The microphone');
      listen('me', mic, false);
    } catch (e) {
      status(e.name === 'NotAllowedError'
        ? 'The microphone isn\'t allowed yet. Open Settings → "Allow the microphone" once, then start again.'
        : `Microphone failed: ${e.message}`);
    }
    if (o.streamId) {
      try {
        const tab = await withTimeout(navigator.mediaDevices.getUserMedia({
          audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: o.streamId } },
        }), 8000, 'The call tab');
        listen('them', tab, true); // Chrome mutes a captured tab; play it back
      } catch (e) {
        status(`Couldn't capture the call tab: ${e.message}`);
      }
    }
    if (!E.s.sources.me && !E.s.sources.them) {
      throw new Error('Nothing to listen to: neither the microphone nor the call tab could be opened.');
    }
  } catch (e) {
    // A failed start leaves nothing behind, so the next Start works.
    ['me', 'them'].forEach((who) => {
      if (E.tr[who]) { E.tr[who].stop(); E.tr[who] = null; }
      if (E.watch[who]) { E.watch[who].stop(); E.watch[who] = null; }
      E.src[who] = null;
    });
    E.ctx = null;
    E.s = null;
    throw e;
  }
  await chSessionPut(E.s);
  emit('session', { session: E.s });
  if (chAiReady(E.settings.ai)) {
    chAiWarm(E.settings.ai)
      .then(() => status(`AI ready: ${chAiLabel(E.settings.ai)}`))
      .catch((e) => status(`The AI isn't reachable, cards still work. ${e.message}`));
  }
}

async function engineStop() {
  if (!E.s) return null;
  if (E.askAfter) { clearTimeout(E.askAfter.timer); E.askAfter = null; }
  (E.s.pauses || []).forEach((p) => { if (p.to === null) p.to = now(); });
  ['me', 'them'].forEach((who) => {
    if (E.b[who] && E.b[who].pending) flush(who);
    if (E.tr[who]) { E.tr[who].stop(); E.tr[who] = null; }
    if (E.watch[who]) { E.watch[who].stop(); E.watch[who] = null; }
    E.src[who] = null;
    E.b[who] = null;
  });
  E.queue.clear();
  clearTimeout(E.saveTimer);
  E.s.endedAt = Date.now();
  await chSessionPut(E.s);
  const id = E.s.id;
  E.s = null;
  emit('ended', { id });
  return id;
}

// ---------- listening ----------

function listen(who, stream, passthrough) {
  E.s.sources[who] = true;
  E.src[who] = stream;
  E.b[who] = { speaking: false, pending: null, finals: [], partial: '', timer: null, last: null };
  E.watch[who] = chWatchStream(E.ctx, stream, {
    passthrough,
    hangMs: E.settings.hangMs,
    onLevel: (db, speaking) => { if (++E.level[who] % 5 === 0) emit('level', { who, db, speaking }); },
    onStart: () => turnStart(who),
    onEnd: (seg) => turnEnd(who, seg),
    onBlip: () => { E.b[who].speaking = false; },
    onEnded: () => status(who === 'them'
      ? 'The call audio stopped: the tab closed or its capture ended.' : 'The microphone stopped.'),
  });
  if (!ChSR || (who === 'them' && !E.settings.transcribeThem)) return;
  E.tr[who] = new ChTranscriber({
    lang: E.settings.lang,
    local: E.settings.speechLocal,
    track: who === 'them' ? stream.getAudioTracks()[0] : null,
    onPartial: (text) => { if (E.s.muted[who]) return; E.b[who].partial = text; emit('partial', { who, text }); },
    onFinal: (text) => gotFinal(who, text),
    onError: (m) => status(`Transcribing ${who === 'me' ? 'you' : 'the call'}: ${m}`),
  });
  E.tr[who].start();
}

function turnStart(who) {
  if (E.s.muted[who]) return;
  const b = E.b[who];
  if (b.pending) flush(who); // a new turn began before the last one's words arrived
  b.speaking = true;
  b.finals = [];
}

function turnEnd(who, seg) {
  if (E.s.muted[who]) return;
  const b = E.b[who];
  b.speaking = false;
  b.pending = { start: Math.round(seg.start - E.t0), end: Math.round(seg.end - E.t0) };
  clearTimeout(b.timer);
  b.timer = setTimeout(() => flush(who), CH_FINAL_GRACE_MS);
}

function flush(who) {
  const b = E.b[who];
  if (!b || !b.pending) return;
  clearTimeout(b.timer);
  const text = (b.finals.join(' ') || b.partial || '').trim();
  if (b.absorbed && !text && b.last) {
    // This turn's only words went to the last turn: one turn, not two.
    b.last.end = b.pending.end;
    b.pending = null;
    b.absorbed = false;
    emit('turn', { turn: b.last });
    save();
    return;
  }
  b.absorbed = false;
  const turn = {
    id: chUid('t'), who, start: b.pending.start, end: b.pending.end, text,
    provisional: !b.finals.length && !!b.partial, chapterId: chapterId(),
  };
  b.pending = null;
  b.finals = [];
  b.partial = '';
  b.last = turn;
  E.s.turns.push(turn);
  emit('turn', { turn });
  emit('partial', { who, text: '' });
  save();
  onTurn(turn);
}

// True when two texts start with the same first few words (a partial and the
// final that grew from it).
function sameOpening(a, b) {
  const words = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean);
  const x = words(a), y = words(b);
  const n = Math.min(4, x.length, y.length);
  return n >= 2 && x.slice(0, n).join(' ') === y.slice(0, n).join(' ');
}

function gotFinal(who, text) {
  const b = E.b[who];
  if (!b || !text || E.s.muted[who]) return;
  b.partial = '';
  emit('partial', { who, text: '' });
  if ((b.speaking || b.pending) && !b.finals.length && b.last && b.last.provisional
      && sameOpening(b.last.text, text)) {
    // The last turn's words, arriving after a new turn began: they belong to
    // the last turn, or the record shows the same sentence twice.
    b.last.text = text;
    b.last.provisional = false;
    b.absorbed = true;
    emit('turn', { turn: b.last });
    save();
    return;
  }
  if (b.speaking || b.pending) { b.finals.push(text); return; }
  const quietFor = now() - (b.last ? b.last.end : -1e9);
  if (b.last && quietFor < 4000) {
    // Words that arrived after their turn was closed.
    b.last.text = b.last.provisional ? text : `${b.last.text} ${text}`.trim();
    b.last.provisional = false;
    emit('turn', { turn: b.last });
    save();
    return;
  }
  if (who === 'them') {
    // Words "from the call" while the call itself was silent: Chrome is
    // transcribing the mic instead of the call audio. Drop them; after the
    // second time, stop transcribing the call (its turns are still timed).
    E.stray++;
    if (E.stray >= 2 && E.tr.them) {
      E.tr.them.stop();
      E.tr.them = null;
      status('Stopped transcribing the call: this Chrome was transcribing your microphone instead. Their turns are still timed.');
    }
    return;
  }
  // You spoke too quietly for the level detector; keep the words anyway.
  const t = now();
  const turn = { id: chUid('t'), who, start: Math.max(0, t - 1500), end: t, text, chapterId: chapterId() };
  E.s.turns.push(turn);
  b.last = turn;
  emit('turn', { turn });
  save();
  onTurn(turn);
}

// ---------- after each turn ----------

function onTurn(turn) {
  // Ask was pressed while they were still talking: this is the question.
  if (turn.who === 'them' && E.askAfter) {
    clearTimeout(E.askAfter.timer);
    E.askAfter = null;
    ask({ trigger: 'hotkey', question: turn.text || '', priority: 0 });
    return;
  }
  if (!turn.text) return;
  if (turn.who === 'me') { coverCheck(turn); answeredCheck(turn); }
  if (turn.who === 'them' && chLooksLikeQuestion(turn.text)) {
    ask({ trigger: 'question', question: turn.text, priority: 1, useAi: E.settings.autoAsk });
  }
}

// You've answered a question once you've said a dozen words or so after the
// help for it appeared; the panel then folds it away. A slip ("let me
// check") isn't enough. Ticked by hand with ANSWERED.
const CH_ANSWERED_WORDS = 12;
function answeredCheck(turn) {
  const words = turn.text.split(/\s+/).filter(Boolean).length;
  E.s.suggestions.forEach((g) => {
    if (g.answered || turn.end <= g.at) return;
    g.saidAfter = (g.saidAfter || 0) + words;
    if (g.saidAfter < CH_ANSWERED_WORDS) return;
    g.answered = { at: turn.end, how: 'heard' };
    emit('suggestion', { suggestion: g });
  });
  save();
}

function coverCheck(turn) {
  let changed = false;
  E.pb.mustCover.forEach((item) => {
    if (E.s.covered[item.id] || !chCoverMatch(item, turn.text)) return;
    E.s.covered[item.id] = { at: turn.end, how: 'heard' };
    changed = true;
  });
  if (changed) { emit('covered', { covered: E.s.covered }); save(); }
}

// Ask with nothing typed (the button or Alt+Shift+A). Pressed while they're
// still mid-sentence, wait for their turn to end and answer that, not the
// question before it. Half a minute at most, then use what's there.
function askNow(priority) {
  const b = E.b.them;
  if (b && (b.speaking || b.pending)) {
    if (E.askAfter) return;
    E.askAfter = { timer: setTimeout(() => { E.askAfter = null; ask({ trigger: 'hotkey', question: '', priority }); }, 30000) };
    status('Got it: helping as soon as they finish.');
    return;
  }
  ask({ trigger: 'hotkey', question: '', priority });
}

function lastQuestion() {
  const t = now();
  const them = [...E.s.turns].reverse().find((x) => x.who === 'them' && x.text);
  if (them && t - them.end < 60000) return them.text;
  const me = [...E.s.turns].reverse().find((x) => x.who === 'me' && x.text);
  return me ? me.text : '';
}

// What the AI reads first: the best search match, then the cards that belong
// to this section and the one before (a Demo Training step is short, and the
// question is often about what was just shown), then the other matches.
function rankForAi(hitIds) {
  const forChapter = (id) => (id ? E.pb.cards.filter((c) => c.chapterId === id).map((c) => c.id) : []);
  const prev = E.s.chapters.length > 1 ? E.s.chapters[E.s.chapters.length - 2].id : '';
  return [...new Set([...hitIds.slice(0, 1), ...forChapter(chapterId()), ...hitIds.slice(1), ...forChapter(prev)])];
}

// Cards at once, then (optionally) the AI.
function ask({ trigger, question, priority, useAi = true }) {
  const q = String(question || lastQuestion()).trim();
  if (!q) {
    status('Nothing to ask about yet: no words have been transcribed. Type the question instead.');
    return;
  }
  const hits = E.index.search(q, 3);
  const withAi = useAi && chAiReady(E.settings.ai);
  const sug = {
    id: chUid('q'), at: now(), trigger, question: q, cards: hits.map((h) => h.id),
    state: withAi ? 'queued' : useAi ? 'no-ai' : 'cards', ai: null, ms: null,
  };
  E.s.suggestions.push(sug);
  emit('suggestion', { suggestion: sug });
  save();
  if (!withAi) return;
  E.queue.push({
    priority,
    run: (signal) => runAsk(sug, rankForAi(hits.map((h) => h.id)), signal),
    onDrop: () => { sug.state = 'replaced'; emit('suggestion', { suggestion: sug }); },
  });
}

async function runAsk(sug, ranked, signal) {
  sug.state = 'thinking';
  emit('suggestion', { suggestion: sug });
  const size = CH_MODEL_SIZES[E.settings.modelSize];
  const { system, user, refs } = chPackPrompt({
    playbook: E.pb, session: E.s, question: sug.question, ranked, budget: size.budget,
  });
  const t = performance.now();
  try {
    const text = await chAiComplete(E.settings.ai, {
      system, user, schema: CH_REPLY_SCHEMA, maxTokens: 200, signal,
      onText: (partial) => { sug.partial = partial; emit('suggestion', { suggestion: sug }); },
    });
    const j = chParseJson(text);
    const ref = j && String(j.ref || '').trim().toUpperCase();
    sug.ai = j && j.text
      ? { kind: ['answer', 'show', 'ask'].includes(j.kind) ? j.kind : 'answer', text: String(j.text), cardId: refs.get(ref) || '' }
      : { kind: 'answer', text: String(text).slice(0, 400), cardId: '' };
    sug.state = 'done';
  } catch (e) {
    if (signal.aborted) sug.state = 'replaced';
    else { sug.state = 'error'; sug.error = e.message; }
  }
  sug.ms = Math.round(performance.now() - t);
  delete sug.partial;
  emit('suggestion', { suggestion: sug });
  save();
}

// ---------- commands from the side panel and hotkeys ----------

// Pause listening to one side (normally you): what's being said stops being
// transcribed, saved or sent anywhere. Only inside Call Helper: the call
// still hears you. A turn in progress is kept up to the pause.
function setMuted(who, on) {
  if (!E.s || !E.s.sources[who] || !!E.s.muted[who] === !!on) return;
  const b = E.b[who];
  const tracks = E.src[who] ? E.src[who].getAudioTracks() : [];
  if (on) {
    if (b && b.speaking && !b.pending) b.pending = { start: Math.max(0, now() - 3000), end: now() };
    if (b) { b.speaking = false; flush(who); b.partial = ''; }
    emit('partial', { who, text: '' });
    if (E.tr[who]) E.tr[who].stop();
    tracks.forEach((t) => { t.enabled = false; });
    E.s.muted[who] = true;
    E.s.pauses.push({ who, from: now(), to: null });
  } else {
    tracks.forEach((t) => { t.enabled = true; });
    delete E.s.muted[who];
    if (E.tr[who]) E.tr[who].start();
    const open = [...E.s.pauses].reverse().find((p) => p.who === who && p.to === null);
    if (open) open.to = now();
  }
  emit('muted', { muted: E.s.muted, pauses: E.s.pauses });
  save();
}

function setChapter({ delta, id }) {
  const agenda = E.pb.agenda;
  if (!agenda.length) return;
  const curIdx = agenda.findIndex((a) => a.id === chapterId());
  const idx = id ? agenda.findIndex((a) => a.id === id) : Math.min(agenda.length - 1, Math.max(0, curIdx + (delta || 1)));
  if (idx < 0 || agenda[idx].id === chapterId()) return;
  E.s.chapters.push({ id: agenda[idx].id, title: agenda[idx].title, at: now() });
  emit('chapters', { chapters: E.s.chapters });
  save();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'engine') return undefined;
  const done = (p) => p.then((r) => sendResponse({ ok: true, ...(r || {}) }), (e) => sendResponse({ ok: false, error: e.message }));
  switch (msg.type) {
    case 'START': done(engineStart(msg)); return true;
    case 'STOP': done(engineStop().then((id) => ({ id }))); return true;
    case 'SNAPSHOT': sendResponse({ ok: true, session: E.s }); return undefined;
    default:
      if (!E.s) { sendResponse({ ok: false, error: 'No session is running.' }); return undefined; }
  }
  switch (msg.type) {
    case 'ASK':
      if (msg.question) ask({ trigger: 'typed', question: msg.question, priority: 0 });
      else askNow(0);
      break;
    case 'CHAPTER': setChapter(msg); break;
    case 'COVER':
      if (msg.on) E.s.covered[msg.itemId] = { at: now(), how: 'ticked' };
      else delete E.s.covered[msg.itemId];
      emit('covered', { covered: E.s.covered });
      save();
      break;
    case 'MUTE': {
      const who = msg.who || 'me';
      if (E.s) setMuted(who, typeof msg.on === 'boolean' ? msg.on : !E.s.muted[who]);
      break;
    }
    case 'ANSWERED': {
      const g = E.s && E.s.suggestions.find((x) => x.id === msg.id);
      if (g) {
        g.answered = msg.on === false ? null : { at: now(), how: 'ticked' };
        emit('suggestion', { suggestion: g });
        save();
      }
      break;
    }
    case 'AUTO_ASK': if (E.settings) E.settings.autoAsk = !!msg.on; break;
    case 'MARK': {
      const mark = { id: chUid('k'), at: now(), note: msg.note || '' };
      E.s.marks.push(mark);
      emit('marks', { marks: E.s.marks });
      save();
      break;
    }
    default: sendResponse({ ok: false, error: `unknown command ${msg.type}` }); return undefined;
  }
  sendResponse({ ok: true });
  return undefined;
});
