// Call Helper — the side panel.
//
// A view and an editor; it never listens or records itself. The session runs
// in the hidden background page (offscreen/engine.js), so closing this panel
// doesn't stop it: on opening, the panel asks for a snapshot and then follows
// the engine's events.

const $ = (sel) => document.querySelector(sel);
const pad = (n) => String(n).padStart(2, '0');

function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

const LANGS = [
  ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['es-CO', 'Español (Colombia)'], ['es-MX', 'Español (México)'],
  ['es-ES', 'Español (España)'], ['es-US', 'Español (EE. UU.)'], ['pt-BR', 'Português (Brasil)'], ['fr-FR', 'Français'], ['de-DE', 'Deutsch'],
];

const st = {
  view: 'home',
  settings: null,
  playbooks: {},
  sessions: [],
  edit: null, // the playbook being edited
  record: null, // the past session being viewed
  live: null, // the running session, kept in step by the engine's events
  liveIndex: null,
  partial: { me: '', them: '' },
  status: '',
  // picked: the person chose the playbook (stop following Demo Training's).
  // confirmDemo: Start asked "play the demo too?". demoNudge: the tour
  // Demo Training started playing while nothing listened.
  start: { playbookId: '', tabId: '', consent: false, picked: false, confirmDemo: false, demoNudge: '' },
  tabs: [],
  invokedTabId: null,
  mic: 'prompt',
  speech: '',
  commands: [],
  aiWork: null,
  aiModels: [],
  aiStatus: '',
  dtTours: null, // Demo Training's tours, when it's installed
  dtPlayback: null, // the step Demo Training is showing, if a tour is playing
  dtOpen: null, // the tour open in Demo Training's panel: {tourId, tourName}
  confirm: null, // a destructive button waiting for its second click
  find: '',
  earlier: false,
  unfold: null, // an answered question opened again (its id)
  coveredOpen: false, // the "Covered" list in the checklist is open
};

// ---------- tiny DOM helpers ----------

function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  Object.entries(props || {}).forEach(([k, v]) => {
    if (v === undefined || v === null || v === false) return;
    if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  });
  kids.flat(Infinity).forEach((c) => {
    if (c === null || c === undefined || c === false) return;
    e.append(c instanceof Node ? c : String(c));
  });
  return e;
}

function sel(options, value, onchange, props = {}) {
  const s = el('select', { ...props, onchange: (e) => onchange(e.target.value) },
    options.map(([v, label]) => el('option', { value: v }, label)));
  s.value = value || '';
  return s;
}

const inp = (value, oninput, props = {}) => el('input', { type: 'text', ...props, value: value || '', oninput: (e) => oninput(e.target.value) });

function area(value, oninput, props = {}) {
  const t = el('textarea', { ...props, oninput: (e) => oninput(e.target.value) });
  t.value = value || '';
  return t;
}

const btn = (label, onclick, props = {}) => el('button', { ...props, onclick }, label);
const field = (label, control, hint) => el('label', { class: 'field' }, el('span', { class: 'field-label' }, label), control, hint && el('div', { class: 'hint' }, hint));
const check = (label, on, onchange) => el('label', { class: 'check' },
  el('input', { type: 'checkbox', checked: !!on, onchange: (e) => onchange(e.target.checked) }), el('span', {}, label));
const card = (...kids) => el('section', { class: 'card' }, ...kids);

function header(title, { back, right } = {}) {
  return el('header', { class: 'top' },
    back && btn('‹', back, { class: 'icon', title: 'Back' }),
    el('h1', {}, title), el('span', { class: 'grow' }), right);
}

// Click once to arm, again to do it.
function confirmBtn(key, label, armed, action, props = {}) {
  const on = st.confirm === key;
  return btn(on ? armed : label, async () => {
    if (!on) {
      st.confirm = key;
      render();
      setTimeout(() => { if (st.confirm === key) { st.confirm = null; render(); } }, 4000);
      return;
    }
    st.confirm = null;
    await action();
  }, { ...props, class: on ? 'danger' : props.class });
}

function go(view) {
  st.view = view;
  st.confirm = null;
  render();
  window.scrollTo(0, 0);
}

// Inside Demo Training's side panel (see shared/demotraining.js). There the
// strip starts small, and this page shows one glanceable view; opened up,
// it's the whole panel as usual.
const EMBED = chDtEmbedded();
if (EMBED) { document.documentElement.classList.add('embed'); chDtEmbedConnect(); }
const compact = () => EMBED && window.innerHeight < 170;
let wasCompact = compact();

// Ask Demo Training to open the strip up: starting a session needs the full view.
function askForRoom() {
  if (EMBED) window.parent.postMessage({ type: 'ch-expand' }, location.ancestorOrigins[0]);
}

function render() {
  const views = { home: viewHome, edit: viewEdit, live: viewLive, record: viewRecord, settings: viewSettings };
  if (st.view === 'live' && !st.live) st.view = 'home';
  if (compact()) { $('#app').replaceChildren(viewCompact()); return; }
  $('#app').replaceChildren((views[st.view] || viewHome)());
  if (st.view === 'live') renderLiveParts();
}

if (EMBED) {
  window.addEventListener('resize', () => {
    if (compact() === wasCompact) return;
    wasCompact = compact();
    render();
  });
}

// ---------- data ----------

const sortedPlaybooks = () => Object.values(st.playbooks).sort((a, b) => a.name.localeCompare(b.name));

async function refreshTabs() {
  const tabs = await chrome.tabs.query({});
  st.tabs = tabs.filter((t) => /^https?:/.test(t.url || ''))
    .map((t) => ({ id: t.id, title: (t.title || t.url).slice(0, 48) }))
    .sort((a, b) => (b.id === st.invokedTabId) - (a.id === st.invokedTabId));
  if (st.start.tabId && !st.tabs.some((t) => String(t.id) === st.start.tabId)) st.start.tabId = '';
}

async function refreshMic() {
  try {
    const p = await navigator.permissions.query({ name: 'microphone' });
    st.mic = p.state;
    p.onchange = () => { st.mic = p.state; if (st.view === 'home' || st.view === 'settings') render(); };
  } catch (e) {
    st.mic = 'prompt';
  }
}

// Chrome won't say whether on-device speech is ready to a page shown inside
// another extension (it answers "unavailable"), though the transcribing
// itself runs in our background page and works. So the normal panel saves
// its answer, and inside Demo Training we go by that; with none saved yet,
// no warning.
async function refreshSpeech() {
  const lang = st.settings.lang;
  const own = await chSpeechLocalStatus(lang);
  const { speechStatus } = await chrome.storage.local.get('speechStatus');
  if (!EMBED) {
    chrome.storage.local.set({ speechStatus: { ...(speechStatus || {}), [lang]: own } });
    st.speech = own;
  } else {
    st.speech = own === 'available' ? own : (speechStatus && speechStatus[lang]) || '';
  }
  if (st.view === 'home' || st.view === 'settings') render();
}

async function refreshSessions() {
  st.sessions = await chSessionList().catch(() => []);
}

const engineSnapshot = () => chrome.runtime.sendMessage({ target: 'engine', type: 'SNAPSHOT' })
  .then((r) => (r && r.session) || null, () => null);

function toEngine(msg) {
  return chrome.runtime.sendMessage({ target: 'engine', ...msg }).catch(() => null);
}

function setLive(session) {
  st.live = session;
  session.muted = session.muted || {};
  session.pauses = session.pauses || [];
  st.liveIndex = chCardIndex(session.playbook.cards);
  st.partial = { me: '', them: '' };
  st.find = '';
  st.earlier = false;
}

const openMicPage = () => chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel/mic.html') });

// ---------- home ----------

function viewHome() {
  return el('div', {},
    // Embedded, Demo Training's bar above already says "Call Helper".
    header(EMBED ? '' : 'Call Helper', { right: btn('⚙', () => openSettings(), { class: 'icon', title: 'Settings' }) }),
    st.live ? btn(`● Session running: ${st.live.title}. Open`, () => go('live'), { class: 'banner' }) : startCard(),
    playbooksCard(),
    sessionsCard());
}

function startCard() {
  const s = st.settings;
  const startBtn = btn('Start', () => startSession(), { class: 'primary wide', disabled: !st.start.consent });
  const tabOpts = [['', 'Only my microphone'],
    ...st.tabs.map((t) => [String(t.id), `${t.id === st.invokedTabId ? '★ ' : ''}${t.title}`])];
  const tourId = dtTourPicked();
  const nudge = st.start.demoNudge;
  const nudgeTour = st.dtPlayback && st.dtPlayback.tourId;
  return card(
    el('h2', {}, 'Start a session'),
    nudge && el('div', { class: 'nudge' },
      el('b', {}, `▶ Demo Training is playing “${nudge}”.`),
      ' Nothing is listening yet: check their audio below, then press Start.',
      nudgeTour && st.start.playbookId !== CH_DT_PREFIX + nudgeTour
        && btn('Use this tour', () => { st.start.playbookId = CH_DT_PREFIX + nudgeTour; render(); }, { class: 'link' })),
    field('Playbook', sel([['', 'No playbook (just listen)'], ...sortedPlaybooks().map((p) => [p.id, p.name]),
      ...(st.dtTours || []).map((t) => [CH_DT_PREFIX + t.id, `Demo Training · ${t.name} (${t.steps} steps)`])],
      st.start.playbookId, (v) => { st.start.playbookId = v; st.start.picked = true; st.start.confirmDemo = false; render(); }), dtHint()),
    field('Their audio', sel(tabOpts, st.start.tabId, (v) => { st.start.tabId = v; render(); }),
      `To hear the other side, go to the call tab (Meet, Zoom or Teams in Chrome, Riverside, StreamYard…) and click the Call Helper icon there${EMBED ? ' (this panel stays open)' : ''}. It gets a ★ here.`),
    audioWarning(tourId || nudge),
    st.mic !== 'granted' && el('div', { class: 'warn' }, 'The microphone isn\'t allowed yet. ',
      btn('Allow the microphone', openMicPage, { class: 'link' })),
    s.speechLocal && st.speech && st.speech !== 'available' && el('div', { class: 'warn' },
      `On-device transcription for ${s.lang}: ${st.speech || 'checking…'}. `, btn('Settings', () => openSettings(), { class: 'link' })),
    el('div', { class: 'line hint' }, `AI: ${chAiLabel(s.ai)}`, chAiReady(s.ai) ? '' : '. Cards and the record work without it. ',
      chAiReady(s.ai) ? null : btn('Connect', () => openSettings(), { class: 'link' })),
    el('label', { class: 'check' },
      el('input', { type: 'checkbox', checked: st.start.consent, onchange: (e) => { st.start.consent = e.target.checked; startBtn.disabled = !e.target.checked; } }),
      el('span', {}, 'Everyone in the conversation knows it is being transcribed')),
    st.start.confirmDemo ? demoConfirm(tourId) : startBtn,
    st.status && !st.live && el('div', { class: 'error' }, st.status));
}

// Their audio, checked before Start rather than failing after it.
function audioWarning(demo) {
  const t = st.start.tabId ? Number(st.start.tabId) : null;
  if (t && t !== st.invokedTabId) {
    return el('div', { class: 'warn' }, 'That tab isn\'t ★ yet: Chrome only lets Call Helper hear a tab after you click its icon there (or press a Call Helper shortcut on it). Do that, then Start.');
  }
  if (!t && demo) {
    return el('div', { class: 'warn' }, 'Their audio isn\'t set, so only you will be heard. On the call tab, click the Call Helper icon in the toolbar; the tab gets a ★ here.');
  }
  return null;
}

// The Demo Training tour picked as the playbook, or ''.
const dtTourPicked = () => (st.start.playbookId.startsWith(CH_DT_PREFIX) ? st.start.playbookId.slice(CH_DT_PREFIX.length) : '');

// Start with a tour that isn't playing yet: play it too? Always asked, so
// the demo opens the way the person wants (a new tab, the call untouched).
function demoConfirm(tourId) {
  const t = (st.dtTours || []).find((x) => x.id === tourId);
  return el('div', { class: 'confirm-box' },
    el('p', {}, `Play “${t ? t.name : 'the tour'}” in Demo Training too? It opens in a new tab, so your call tab stays where it is, and the two stay in step.`),
    el('div', { class: 'row' },
      btn('Start both', () => startSession({ demo: true }), { class: 'primary', disabled: !st.start.consent }),
      btn('Only listen', () => startSession({ demo: false }), { disabled: !st.start.consent }),
      btn('Cancel', () => { st.start.confirmDemo = false; render(); }, { class: 'link' })));
}

// Under the playbook picker: what a Demo Training tour does here.
function dtHint() {
  if (!st.start.playbookId.startsWith(CH_DT_PREFIX)) return null;
  const pb = st.dtPlayback;
  const playing = pb && CH_DT_PREFIX + pb.tourId === st.start.playbookId;
  return `Each step is a section here, and its text a card. Press Next in Demo Training and Call Helper follows.${
    playing ? ` It's on step ${pb.stepIndex + 1} of ${pb.totalSteps} now.` : ''}`;
}

// The tour playing in Demo Training, else the one open there, is the likely
// plan for this call. Followed until the person picks a playbook here.
function dtPreselect() {
  if (st.live || st.start.picked) return;
  const want = (st.dtPlayback && st.dtPlayback.tourId) || (st.dtOpen && st.dtOpen.tourId) || '';
  if (want && (st.dtTours || []).some((t) => t.id === want)) st.start.playbookId = CH_DT_PREFIX + want;
}

async function refreshDt() {
  const state = await chDtFreshState();
  st.dtTours = state ? state.tours || [] : null;
  st.dtOpen = chDtOpenOf(state);
  st.dtPlayback = chDtPlaybackOf(state);
  if (st.start.playbookId.startsWith(CH_DT_PREFIX) && !(st.dtTours || []).some((t) => CH_DT_PREFIX + t.id === st.start.playbookId)) st.start.playbookId = '';
  dtPreselect();
}

// opts.demo: also play the picked tour in Demo Training (asked first, see
// demoConfirm); undefined means not asked yet.
async function startSession(opts = {}) {
  st.status = '';
  const tourId = dtTourPicked();
  const playingIt = !!tourId && !!st.dtPlayback && st.dtPlayback.tourId === tourId;
  if (tourId && !playingIt && opts.demo === undefined && (await chDtCan('playTour'))) {
    st.start.confirmDemo = true;
    render();
    return;
  }
  st.start.confirmDemo = false;
  const res = await chrome.runtime.sendMessage({
    target: 'background', type: 'SESSION_START',
    playbookId: st.start.playbookId, tabId: st.start.tabId ? Number(st.start.tabId) : null,
  }).catch((e) => ({ ok: false, error: e.message }));
  if (!res || !res.ok) {
    st.status = (res && res.error) || 'Couldn\'t start.';
    render();
    return;
  }
  st.start.consent = false;
  st.start.demoNudge = '';
  if (!st.live) {
    const snap = await engineSnapshot();
    if (snap) { setLive(snap); go('live'); }
  }
  if (opts.demo && tourId) {
    const r = await chDtPlayTour(tourId);
    if (!r || !r.ok) { st.status = `Listening, but Demo Training didn't start the tour${r && r.error ? `: ${r.error}` : ''}. Press Play there.`; render(); }
  }
}

function playbooksCard() {
  let tpl = '0';
  return card(
    el('h2', {}, 'Playbooks'),
    el('p', { class: 'hint' }, 'What you prepare: the goal, the parts, what to cover, and cards with what you know. Optional: a session works without one.'),
    sortedPlaybooks().map((pb) => el('div', { class: 'row item' },
      el('div', { class: 'grow' }, el('div', { class: 'name' }, pb.name || 'Untitled'),
        el('div', { class: 'meta' }, `${CH_KINDS[pb.kind] || ''} · ${pb.cards.length} cards · ${pb.mustCover.length} to cover`)),
      btn('Edit', () => { st.edit = JSON.parse(JSON.stringify(pb)); go('edit'); }),
      btn('Copy', async () => {
        const c = JSON.parse(JSON.stringify(pb));
        c.id = chUid('p');
        c.name = `${pb.name} (copy)`;
        await chPlaybookSave(c);
      }),
      confirmBtn(`del-${pb.id}`, '✕', 'Delete?', () => chPlaybookDelete(pb.id), { class: 'icon', title: 'Delete' }))),
    el('div', { class: 'row' },
      sel([...CH_TEMPLATES.map((t, i) => [String(i), t.name]), ['blank', 'Blank']], tpl, (v) => { tpl = v; }, { class: 'grow' }),
      btn('New playbook', async () => {
        const pb = chFromTemplate(tpl === 'blank' ? null : CH_TEMPLATES[Number(tpl)]);
        await chPlaybookSave(pb);
        st.edit = pb;
        go('edit');
      }, { class: 'primary' })));
}

function sessionsCard() {
  if (!st.sessions.length) return null;
  return card(el('h2', {}, 'Past sessions'),
    st.sessions.slice(0, 30).map((s) => el('div', { class: 'row item' },
      el('div', { class: 'grow' }, el('div', { class: 'name' }, s.title),
        el('div', { class: 'meta' }, `${s.endedAt ? fmtClock(s.endedAt - s.startedAt) : 'ended unexpectedly'} · ${s.turns} turns`)),
      btn('Open', () => openRecord(s.id)))));
}

// ---------- playbook editor ----------

let editTimer = null;
function saveEdit() {
  clearTimeout(editTimer);
  editTimer = setTimeout(() => chPlaybookSave(st.edit), 400);
}

// Blank lines separate cards; a short first line becomes the title.
function splitIntoCards(text) {
  return String(text || '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).map((block) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    let title;
    let body;
    if (lines.length > 1 && lines[0].length <= 60) {
      title = lines[0].replace(/^#+\s*/, '').replace(/:\s*$/, '');
      body = lines.slice(1).join(' ');
    } else {
      body = lines.join(' ');
      title = chClipWords(body, 6);
    }
    return { id: chUid('c'), title, body, keywords: '' };
  });
}

function viewEdit() {
  const pb = st.edit;
  const set = (k) => (v) => { pb[k] = v; saveEdit(); };
  const remove = (list, i) => () => { list.splice(i, 1); saveEdit(); render(); };
  let pasted = '';
  return el('div', {},
    header('Playbook', { back: async () => { clearTimeout(editTimer); await chPlaybookSave(pb); go('home'); } }),
    card(
      field('Name', inp(pb.name, set('name'))),
      field('Kind', sel(Object.entries(CH_KINDS), pb.kind, set('kind'))),
      field('Goal', inp(pb.goal, set('goal'), { placeholder: 'One line: what a good outcome looks like' }))),
    card(
      el('h2', {}, 'Agenda'),
      el('p', { class: 'hint' }, 'The parts of the conversation, in order, with minutes. Alt+Shift+N moves to the next part during a session.'),
      pb.agenda.map((a, i) => el('div', { class: 'row' },
        inp(a.title, (v) => { a.title = v; saveEdit(); }, { class: 'grow', placeholder: 'Part' }),
        el('input', { type: 'number', min: '0', class: 'mins', title: 'Minutes', value: String(a.minutes || ''),
          oninput: (e) => { a.minutes = Number(e.target.value) || 0; saveEdit(); } }),
        btn('✕', remove(pb.agenda, i), { class: 'icon', title: 'Remove' }))),
      btn('+ Add a part', () => { pb.agenda.push({ id: chUid('a'), title: '', minutes: 5 }); saveEdit(); render(); }, { class: 'link' })),
    card(
      el('h2', {}, 'Must cover'),
      el('p', { class: 'hint' }, 'What you mean to ask, show or say. It ticks itself when you say it, or tick it yourself.'),
      pb.mustCover.map((m, i) => el('div', { class: 'block' },
        el('div', { class: 'row' },
          inp(m.text, (v) => { m.text = v; saveEdit(); }, { class: 'grow', placeholder: 'e.g. Ask how they got started' }),
          btn('✕', remove(pb.mustCover, i), { class: 'icon', title: 'Remove' })),
        el('div', { class: 'row' },
          sel([['high', 'Important'], ['normal', 'Nice to have']], m.priority, (v) => { m.priority = v; saveEdit(); }),
          sel([['', 'Any part'], ...pb.agenda.map((a) => [a.id, a.title || 'Untitled part'])], m.chapterId, (v) => { m.chapterId = v; saveEdit(); }, { class: 'grow' })),
        inp(m.keywords, (v) => { m.keywords = v; saveEdit(); }, { class: 'small', placeholder: 'Words that count as covered, comma-separated (optional)' }))),
      btn('+ Add an item', () => {
        pb.mustCover.push({ id: chUid('m'), text: '', priority: 'high', chapterId: '', keywords: '' });
        saveEdit();
        render();
      }, { class: 'link' })),
    card(
      el('h2', {}, 'Cards'),
      el('p', { class: 'hint' }, 'What you know: facts, answers, stories, a guest\'s bio. One topic per card, a few sentences each: small AI models do best with small cards.'),
      pb.cards.map((c, i) => el('div', { class: 'block' },
        el('div', { class: 'row' },
          inp(c.title, (v) => { c.title = v; saveEdit(); }, { class: 'grow', placeholder: 'Title' }),
          btn('✕', remove(pb.cards, i), { class: 'icon', title: 'Remove' })),
        area(c.body, (v) => { c.body = v; saveEdit(); }, { rows: '3', placeholder: 'What to know or say' }),
        inp(c.keywords, (v) => { c.keywords = v; saveEdit(); }, { class: 'small', placeholder: 'Other words people might use for this (optional)' }))),
      btn('+ Add a card', () => { pb.cards.push({ id: chUid('c'), title: '', body: '', keywords: '' }); saveEdit(); render(); }, { class: 'link' }),
      el('details', {},
        el('summary', {}, 'Paste notes and split them into cards'),
        area('', (v) => { pasted = v; }, { rows: '6', placeholder: 'Notes, a bio, an FAQ… Blank lines separate cards; a short first line becomes the title.' }),
        btn('Make cards', () => {
          const made = splitIntoCards(pasted);
          if (!made.length) return;
          pb.cards.push(...made);
          saveEdit();
          render();
        }, { class: 'primary' }))));
}

// ---------- live session ----------

function viewLive() {
  const s = st.live;
  const q = inp('', () => {}, { class: 'grow', placeholder: 'Type a question, or just press Ask for what they said' });
  const askNow = () => { toEngine({ type: 'ASK', question: q.value.trim() }); q.value = ''; };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') askNow(); });
  const find = inp(st.find, (v) => { st.find = v; renderFind(); }, { placeholder: 'Find a card…' });
  return el('div', {},
    el('header', { class: 'top live-top' },
      el('div', { class: 'live-head' },
        el('span', { class: 'rec' }, '●'), el('span', { id: 'live-timer' }, fmtClock(Date.now() - s.startedAt)),
        el('div', { class: 'chapter', id: 'live-chapter' }),
        confirmBtn('stop', 'Stop', 'Stop and save?', stopSession)),
      // Always in view: one click to any part of the page, and the mic.
      el('nav', { class: 'jump' },
        s.sources.me && el('span', { id: 'live-mute' }),
        jumpBtn('Help', 'live-sug'),
        s.playbook.mustCover.some((i) => i.text.trim()) && jumpBtn('Checklist', 'live-cover', 'nav-cover'),
        s.playbook.cards.length > 0 && jumpBtn('Cards', 'live-find'),
        jumpBtn('Transcript', 'live-transcript')),
      el('div', { id: 'live-muted' })),
    el('div', { class: 'status', id: 'live-status' }, st.status),
    card(
      el('div', { class: 'meters' },
        s.sources.me && ['You', el('div', { class: 'meter' }, el('div', { class: 'bar', id: 'lv-me' }))],
        s.sources.them && ['Them', el('div', { class: 'meter' }, el('div', { class: 'bar', id: 'lv-them' }))]),
      s.sources.them && el('div', { class: 'share', id: 'live-share' }),
      el('div', { class: 'row' }, q, btn('Ask', askNow, { class: 'primary', title: 'With the box empty: help with what they just said (Alt+Shift+A)' })),
      s.sources.them && chAiReady(st.settings.ai) && check('Answer their questions automatically', st.settings.autoAsk, (on) => {
        st.settings.autoAsk = on;
        saveSettings();
        toEngine({ type: 'AUTO_ASK', on });
      })),
    el('div', { id: 'live-sug' }),
    s.playbook.mustCover.some((i) => i.text.trim()) && el('div', { id: 'live-cover' }),
    s.playbook.cards.length > 0 && el('section', { class: 'card', id: 'live-find' }, find, el('div', { id: 'find-results' })),
    el('section', { class: 'card', id: 'live-transcript' },
      el('div', { class: 'row' }, el('h2', { class: 'grow' }, 'Transcript'),
        btn(markLabel(s), () => toEngine({ type: 'MARK' }), { id: 'mark-btn', title: 'Mark this moment to find it later (Alt+Shift+M)' })),
      el('div', { class: 'turns', id: 'live-turns' }),
      el('div', { id: 'live-partial' })));
}

function renderLiveParts() {
  renderChapter();
  renderSug();
  renderCover();
  renderFind();
  renderTurns();
  renderPartial();
  renderShare();
  renderMute();
}

function stopSession() {
  return chrome.runtime.sendMessage({ target: 'background', type: 'SESSION_STOP' }).catch(() => null);
}

const currentChapter = (s) => s.chapters[s.chapters.length - 1] || null;

function renderChapter() {
  const box = $('#live-chapter');
  if (!box) return;
  const s = st.live;
  const agenda = s.playbook.agenda;
  if (!agenda.length) { box.replaceChildren(); return; }
  const cur = currentChapter(s);
  const i = Math.max(0, agenda.findIndex((a) => cur && a.id === cur.id));
  box.replaceChildren(
    btn('‹', () => toEngine({ type: 'CHAPTER', delta: -1 }), { class: 'icon', title: 'Previous part' }),
    el('span', { title: agenda[i].title }, `${i + 1}/${agenda.length} ${agenda[i].title}`),
    btn('›', () => toEngine({ type: 'CHAPTER', delta: 1 }), { class: 'icon', title: 'Next part (Alt+Shift+N)' }));
}

function renderStatus() {
  const box = $('#live-status');
  if (box) box.textContent = st.status;
}

function updateLevel({ who, db, speaking }) {
  const bar = $(`#lv-${who}`);
  if (!bar) return;
  bar.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
  bar.classList.toggle('talking', !!speaking);
}

function talkShare(turns, from) {
  let me = 0;
  let them = 0;
  turns.forEach((t) => {
    if (from !== undefined && t.end < from) return;
    if (t.who === 'me') me += t.end - t.start; else them += t.end - t.start;
  });
  return me + them ? Math.round((me * 100) / (me + them)) : null;
}

function renderShare() {
  const box = $('#live-share');
  if (!box) return;
  const s = st.live;
  const all = talkShare(s.turns);
  const elapsed = Date.now() - s.startedAt;
  const recent = elapsed > 300000 ? talkShare(s.turns, elapsed - 300000) : null;
  box.textContent = all === null ? 'Nobody has spoken yet.'
    : `Talking: you ${all}%, them ${100 - all}%${recent !== null ? ` · last 5 min: you ${recent}%` : ''}`;
}

// The answer's "text" while the JSON is still streaming in.
function streamingText(p) {
  if (!p) return '';
  if (!/^\s*[{`]/.test(p)) return p;
  const m = /"text"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(p);
  if (!m) return '';
  try { return JSON.parse(`"${m[1].replace(/\\+$/, '')}"`); } catch (e) { return m[1]; }
}

const TRIGGER = { question: 'They asked', hotkey: 'You asked for help', typed: 'You typed' };
const KIND = { answer: 'Say', show: 'Show', ask: 'Ask them' };

function cardEl(c, used) {
  const box = el('div', { class: `kcard${used ? ' used' : ''}` }, el('div', { class: 't' }, c.title || 'Untitled'), el('div', { class: 'b' }, c.body));
  box.addEventListener('click', () => box.classList.toggle('open'));
  return box;
}

function renderSug() {
  const box = $('#live-sug');
  if (!box) return;
  const s = st.live;
  const sug = s.suggestions[s.suggestions.length - 1];
  if (!sug) {
    box.replaceChildren(card(el('div', { class: 'hint' },
      'When they ask something, the matching cards show here. Press Alt+Shift+A (or Ask) for the AI\'s help.')));
    return;
  }
  const cardsById = new Map(s.playbook.cards.map((c) => [c.id, c]));
  const ids = [...new Set([sug.ai && sug.ai.cardId, ...sug.cards].filter(Boolean))];
  const ai = (() => {
    switch (sug.state) {
      case 'queued': return el('div', { class: 'ai-state' }, 'Waiting for the AI…');
      case 'thinking': {
        const t = streamingText(sug.partial);
        return t ? el('div', { class: 'ai-text' }, t) : el('div', { class: 'ai-state' }, 'Thinking…');
      }
      case 'done': return el('div', {},
        el('div', { class: 'ai-text' }, el('span', { class: 'badge' }, KIND[sug.ai.kind] || 'Say'), sug.ai.text),
        el('div', { class: 'hint' }, `${(sug.ms / 1000).toFixed(1)}s`));
      case 'error': return el('div', { class: 'error' }, sug.error);
      case 'no-ai': return el('div', { class: 'ai-state' }, 'No AI connected: the matching cards are below.');
      case 'cards': return el('div', { class: 'ai-state' }, 'Press Alt+Shift+A for the AI\'s help with this.');
      case 'replaced': return el('div', { class: 'ai-state' }, 'Replaced by a newer question.');
      default: return null;
    }
  })();
  const earlier = s.suggestions.slice(0, -1).reverse().slice(0, 8);
  const earlierList = earlier.length > 0 && el('details', { class: 'earlier', open: st.earlier, ontoggle: (e) => { st.earlier = e.target.open; } },
    el('summary', {}, `Earlier (${s.suggestions.length - 1})`),
    el('ul', {}, earlier.map((g) => el('li', { class: g.answered ? 'answered' : '' }, g.answered ? '✓ ' : '', el('i', {}, chClipWords(g.question, 14)), g.ai ? ` → ${g.ai.text}` : ''))));
  // Answered (heard, or ticked): one line, so the next question stands out.
  if (sug.answered && st.unfold !== sug.id) {
    box.replaceChildren(el('section', { class: 'card sug folded' },
      el('div', { class: 'row' },
        el('span', { class: 'grow' }, '✓ Answered: ', el('i', {}, `“${chClipWords(sug.question, 12)}”`)),
        btn('Show', () => { st.unfold = sug.id; renderSug(); }, { class: 'link' })),
      earlierList));
    return;
  }
  box.replaceChildren(el('section', { class: 'card sug' },
    el('div', { class: 'row' },
      el('div', { class: 'who grow' }, TRIGGER[sug.trigger] || ''),
      btn(sug.answered ? 'Fold' : '✓ Answered', () => {
        if (sug.answered) { st.unfold = null; renderSug(); return; }
        toEngine({ type: 'ANSWERED', id: sug.id });
      }, { class: 'link', title: 'Fold it away; the next question shows here' })),
    el('div', { class: 'q' }, `“${chClipWords(sug.question, 40)}”`),
    ai,
    ids.map((id) => cardsById.get(id)).filter(Boolean).map((c) => cardEl(c, sug.ai && sug.ai.cardId === c.id)),
    !ids.length && s.playbook.cards.length > 0 && el('div', { class: 'hint' }, 'No card matched.'),
    earlierList));
}

function coverOrder(s) {
  const cur = currentChapter(s);
  const rank = (i) => (s.covered[i.id] ? 100 : 0)
    + (!i.chapterId ? 10 : cur && i.chapterId === cur.id ? 0 : 20)
    + (i.priority === 'high' ? 0 : 5);
  return s.playbook.mustCover.filter((i) => i.text.trim()).sort((a, b) => rank(a) - rank(b));
}

function renderCover() {
  const box = $('#live-cover');
  if (!box) return;
  const s = st.live;
  const items = coverOrder(s);
  const next = items.find((i) => !s.covered[i.id]);
  const done = items.filter((i) => s.covered[i.id]).length;
  const nav = $('#nav-cover');
  if (nav) nav.textContent = `Checklist ${done}/${items.length}`;
  const row = (i) => {
    const c = s.covered[i.id];
    return el('li', {}, el('label', {},
      el('input', { type: 'checkbox', checked: !!c, onchange: (e) => toEngine({ type: 'COVER', itemId: i.id, on: e.target.checked }) }),
      el('span', { class: c ? 'done' : i.priority === 'high' ? 'hi' : '' }, i.text,
        c && c.how === 'heard' ? el('span', { class: 'hint' }, ` · heard at ${fmtClock(c.at)}`) : null)));
  };
  // Covered items (heard or ticked) fold away under one line.
  const open = items.filter((i) => !s.covered[i.id]);
  const covered = items.filter((i) => s.covered[i.id]);
  box.replaceChildren(card(
    el('div', { class: 'row' }, el('h2', { class: 'grow' }, 'To cover'), el('span', { class: 'hint' }, `${done} of ${items.length}`)),
    next ? el('div', { class: 'next' }, 'Next: ', el('b', {}, next.text)) : el('div', { class: 'next' }, 'All covered.'),
    el('div', { class: 'cover' }, el('ul', {}, open.map(row)),
      covered.length > 0 && el('details', { open: st.coveredOpen, ontoggle: (e) => { st.coveredOpen = e.target.open; } },
        el('summary', {}, `Covered (${covered.length})`), el('ul', {}, covered.map(row))))));
}

function renderFind() {
  const box = $('#find-results');
  if (!box) return;
  const s = st.live;
  const q = st.find.trim();
  if (!q) { box.replaceChildren(); return; }
  const byId = new Map(s.playbook.cards.map((c) => [c.id, c]));
  const hits = st.liveIndex.search(q, 3);
  box.replaceChildren(...(hits.length ? hits.map((h) => cardEl(byId.get(h.id), false)) : [el('div', { class: 'hint' }, 'Nothing matches.')]));
}

// Turns and marked moments in time order.
// Turns, marked moments and mic pauses in time order.
function withMarks(turns, marks, pauses) {
  const out = turns.map((t) => ({ at: t.start, turn: t }));
  const shown = (at) => !turns.length || at >= turns[0].start;
  (marks || []).filter((m) => shown(m.at)).forEach((m) => out.push({ at: m.at, mark: m }));
  (pauses || []).filter((p) => shown(p.from)).forEach((p) => out.push({ at: p.from, pause: p }));
  return out.sort((a, b) => a.at - b.at);
}

const pauseText = (p) => `${p.who === 'them' ? 'Their audio' : 'Your mic'} paused${p.to !== null && p.to !== undefined ? ` until ${fmtClock(p.to)}` : ''}`;
const pauseRow = (p) => el('div', { class: 'markrow pause' }, el('span', { class: 't' }, fmtClock(p.from)), `🔇 ${pauseText(p)}`);

// Pausing your mic only stops Call Helper listening; the call app still
// hears you, so say that every time.
function muteMe() { toEngine({ type: 'MUTE', who: 'me' }); }

// A button in the bar that scrolls to one part of the page.
function jumpBtn(label, target, id) {
  return btn(label, () => {
    const t = document.getElementById(target);
    if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, { class: 'chip', id });
}

function renderMute() {
  const box = $('#live-mute');
  if (!box || !st.live) return;
  const off = !!st.live.muted.me;
  box.replaceChildren(btn(off ? '🔇' : '🎙', muteMe, {
    class: off ? 'chip primary' : 'chip',
    title: off ? 'Call Helper isn\'t listening to you. Resume (Alt+Shift+P)' : 'Pause my mic, here only: the call still hears you (Alt+Shift+P)',
  }));
  const warn = $('#live-muted');
  if (warn) {
    warn.replaceChildren(off ? el('div', { class: 'warn row' },
      el('span', { class: 'grow' }, 'Not listening to you. The call still hears you.'),
      btn('Resume', muteMe, { class: 'chip primary', title: 'Alt+Shift+P' })) : '');
  }
  const lv = $('#lv-me');
  if (lv) lv.parentElement.classList.toggle('off', !!st.live.muted.me);
}

const markRow = (m) => el('div', { class: 'markrow' }, el('span', { class: 't' }, fmtClock(m.at)), '★ Marked');

const markLabel = (s) => (s.marks.length ? `★ Mark moment (${s.marks.length})` : '★ Mark moment');

// After a mark: the button turns orange and says when, for 1.5 s, and the
// mark shows up in the transcript. Same for the Alt+Shift+M hotkey.
function renderMarks(flash) {
  const b = $('#mark-btn');
  if (b && st.live) {
    b.textContent = flash ? `★ Marked at ${fmtClock(st.live.marks[st.live.marks.length - 1].at)}` : markLabel(st.live);
    b.classList.toggle('flash', !!flash);
    if (flash) {
      clearTimeout(renderMarks.timer);
      renderMarks.timer = setTimeout(() => renderMarks(false), 1500);
    }
  }
  renderTurns();
}

function renderTurns() {
  const box = $('#live-turns');
  if (!box) return;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.replaceChildren(...withMarks(st.live.turns.slice(-60), st.live.marks, st.live.pauses).map(({ turn: t, mark, pause }) => (pause ? pauseRow(pause) : mark ? markRow(mark)
    : el('div', { class: `turn ${t.who}${t.provisional ? ' prov' : ''}` },
      el('span', { class: 't' }, fmtClock(t.start)),
      el('span', { class: 'w' }, t.who === 'me' ? 'You' : 'Them'),
      el('span', { class: 'x' }, t.text || el('i', { class: 'hint' }, `(${((t.end - t.start) / 1000).toFixed(1)}s, no words)`))))));
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

function renderPartial() {
  const box = $('#live-partial');
  if (!box) return;
  box.replaceChildren(...['me', 'them'].filter((w) => st.partial[w]).map((w) =>
    el('div', { class: 'partial' }, `${w === 'me' ? 'You' : 'Them'}: ${st.partial[w]}`)));
}

// ---------- compact: inside Demo Training, strip closed ----------

// One glance while presenting: the clock and the part you're in, the latest
// help, and what's still to cover. No typing here (Ask is the hotkey's ask);
// opening the strip gives the whole panel. Redrawn whole on each event,
// which is cheap at this size.
function viewCompact() {
  const s = st.live;
  if (!s) {
    const pb = st.dtPlayback;
    const tour = pb && (st.dtTours || []).find((t) => t.id === pb.tourId);
    const callTab = st.tabs.find((t) => t.id === st.invokedTabId);
    return el('div', { class: 'compact' },
      el('div', { class: 'row' },
        el('span', { class: 'grow' }, el('b', {}, 'Not listening.')),
        btn('Start a session…', askForRoom, { class: 'primary' })),
      st.start.demoNudge && el('div', { class: 'warn' }, `▶ The demo is playing but nothing is listening. Open this to start.`),
      el('div', { class: 'hint clamp' }, callTab ? `★ Their audio: ${callTab.title}`
        : 'Their audio: not set. On the call tab, click the Call Helper icon.'),
      el('div', { class: 'hint clamp' }, st.status || (tour
        ? `Ready to follow “${tour.name}”: each step becomes a part, and its notes what to look up.`
        : 'Listens to the call, finds answers in what you prepared, and keeps track of what you still mean to cover.')));
  }
  const agenda = s.playbook.agenda;
  const cur = currentChapter(s);
  const part = agenda.find((a) => cur && a.id === cur.id) || agenda[0] || null;
  const sug = s.suggestions[s.suggestions.length - 1];
  let help = el('span', { class: 'hint' }, 'Their questions and the AI\'s help show here.');
  if (sug && sug.answered) {
    help = el('span', { class: 'hint' }, `✓ Answered “${chClipWords(sug.question, 8)}”. The next question shows here.`);
  } else if (sug) {
    const said = streamingText(sug.partial);
    const byId = new Map(s.playbook.cards.map((c) => [c.id, c]));
    const best = sug.cards.map((id) => byId.get(id)).find(Boolean);
    if (sug.state === 'done' && sug.ai) help = [el('span', { class: 'badge' }, KIND[sug.ai.kind] || 'Say'), sug.ai.text];
    else if (sug.state === 'thinking' && said) help = said;
    else if (sug.state === 'error') help = el('span', { class: 'error' }, sug.error);
    else {
      help = [el('i', {}, `“${chClipWords(sug.question, 14)}”`),
        sug.state === 'queued' || sug.state === 'thinking' ? el('span', { class: 'hint' }, ' · thinking…')
          : best ? el('span', { class: 'hint' }, ` · card: ${best.title}`) : null];
    }
  }
  const items = coverOrder(s);
  const next = items.find((i) => !s.covered[i.id]);
  const done = items.filter((i) => s.covered[i.id]).length;
  return el('div', { class: 'compact' },
    el('div', { class: 'row' },
      el('span', { class: 'rec' }, '●'), el('span', { id: 'live-timer' }, fmtClock(Date.now() - s.startedAt)),
      el('span', { class: 'grow part', title: part ? part.title : '' }, part ? part.title : ''),
      btn('Ask', () => toEngine({ type: 'ASK', question: '' }), { class: 'primary', title: 'Help with what was just said (Alt+Shift+A)' }),
      btn(s.marks.length ? `★ ${s.marks.length}` : '★', () => toEngine({ type: 'MARK' }), { title: 'Mark this moment (Alt+Shift+M)' }),
      s.sources.me && btn(s.muted && s.muted.me ? '🔇' : '🎙', muteMe, { class: s.muted && s.muted.me ? 'primary' : '', title: s.muted && s.muted.me ? 'Your mic is paused here (the call still hears you). Resume (Alt+Shift+P)' : 'Pause my mic, here only (Alt+Shift+P)' })),
    s.muted && s.muted.me && el('div', { class: 'warn' }, '🔇 Not listening to you. The call still hears you.'),
    st.status && el('div', { class: 'status' }, st.status),
    el('div', { class: 'clamp' }, help),
    items.length > 0 && el('div', { class: 'hint clamp' },
      next ? ['Next: ', el('b', {}, next.text), ` · ${done} of ${items.length}`] : `All ${items.length} covered.`));
}

// ---------- record ----------

async function openRecord(id) {
  st.record = await chSessionGet(id);
  if (st.record) go('record');
}

function recordMarkdown(s) {
  const L = [`# ${s.title}`, '',
    `${new Date(s.startedAt).toLocaleString()} · ${s.endedAt ? fmtClock(s.endedAt - s.startedAt) : 'ended unexpectedly'} · ${CH_KINDS[s.playbook.kind] || 'Session'}`];
  if (s.playbook.goal) L.push('', `**Goal:** ${s.playbook.goal}`);
  const items = s.playbook.mustCover.filter((i) => i.text.trim());
  if (items.length) {
    L.push('', '## Coverage');
    items.forEach((i) => {
      const c = s.covered[i.id];
      L.push(`- [${c ? 'x' : ' '}] ${i.text}${c ? ` (${c.how} at ${fmtClock(c.at)})` : ''}`);
    });
  }
  const qs = s.turns.filter((t) => t.who === 'them' && chLooksLikeQuestion(t.text));
  if (qs.length) { L.push('', '## Questions they asked'); qs.forEach((t) => L.push(`- ${fmtClock(t.start)} · ${t.text}`)); }
  const help = s.suggestions.filter((g) => g.ai);
  if (help.length) { L.push('', '## Help from the AI'); help.forEach((g) => L.push(`- ${fmtClock(g.at)} · **${g.question}** → ${g.ai.text}`)); }
  if (s.marks.length) { L.push('', '## Marked moments'); s.marks.forEach((m) => L.push(`- ${fmtClock(m.at)}${m.note ? ` · ${m.note}` : ''}`)); }
  L.push('', '## Transcript');
  let chapter = null;
  withMarks(s.turns, s.marks, s.pauses).forEach(({ turn: t, mark, pause }) => {
    if (pause) { L.push('', `**🔇 ${pauseText(pause)}** (${fmtClock(pause.from)})`); return; }
    if (mark) { L.push('', `**★ Marked at ${fmtClock(mark.at)}**`); return; }
    if (t.chapterId !== chapter) {
      chapter = t.chapterId;
      const a = s.playbook.agenda.find((x) => x.id === chapter);
      if (a) L.push('', `### ${a.title}`);
    }
    L.push('', `**${fmtClock(t.start)} ${t.who === 'me' ? 'Me' : 'Them'}:** ${t.text || '_(no words transcribed)_'}`);
  });
  return `${L.join('\n')}\n`;
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function viewRecord() {
  const s = st.record;
  const base = (s.title || 'session').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'session';
  const items = s.playbook.mustCover.filter((i) => i.text.trim());
  const qs = s.turns.filter((t) => t.who === 'them' && chLooksLikeQuestion(t.text));
  const help = s.suggestions.filter((g) => g.ai);
  let chapter = null;
  const transcript = [];
  withMarks(s.turns, s.marks, s.pauses).forEach(({ turn: t, mark, pause }) => {
    if (pause) { transcript.push(pauseRow(pause)); return; }
    if (mark) { transcript.push(markRow(mark)); return; }
    if (t.chapterId !== chapter) {
      chapter = t.chapterId;
      const a = s.playbook.agenda.find((x) => x.id === chapter);
      if (a) transcript.push(el('div', { class: 'chap' }, a.title));
    }
    transcript.push(el('div', { class: `turn ${t.who}` }, el('span', { class: 't' }, fmtClock(t.start)),
      el('span', { class: 'w' }, t.who === 'me' ? 'You' : 'Them'), el('span', { class: 'x' }, t.text || el('i', { class: 'hint' }, '(no words)'))));
  });
  return el('div', { class: 'record' },
    header('Session record', { back: () => go('home') }),
    card(
      el('div', { class: 'name' }, el('b', {}, s.title)),
      el('div', { class: 'meta' }, `${s.endedAt ? fmtClock(s.endedAt - s.startedAt) : 'ended unexpectedly'} · ${s.turns.length} turns · ${CH_KINDS[s.playbook.kind] || ''}`),
      el('div', { class: 'row' },
        btn('Export Markdown', () => download(`${base}.md`, recordMarkdown(s), 'text/markdown')),
        btn('Export JSON', () => download(`${base}.json`, JSON.stringify(s, null, 2), 'application/json')),
        el('span', { class: 'grow' }),
        confirmBtn('del-record', 'Delete', 'Delete for good?', async () => {
          await chSessionDelete(s.id);
          await refreshSessions();
          go('home');
        }))),
    items.length > 0 && card(el('h2', {}, 'Coverage'), el('ul', {}, items.map((i) => {
      const c = s.covered[i.id];
      return el('li', {}, `${c ? '✓' : '✗'} ${i.text}`, c ? el('span', { class: 'hint' }, ` · ${c.how} at ${fmtClock(c.at)}`) : '');
    }))),
    qs.length > 0 && card(el('h2', {}, 'Questions they asked'), el('ul', {}, qs.map((t) => el('li', {}, el('span', { class: 'hint' }, `${fmtClock(t.start)} `), t.text)))),
    help.length > 0 && card(el('h2', {}, 'Help from the AI'), el('ul', {}, help.map((g) => el('li', {}, el('i', {}, g.question), ` → ${g.ai.text}`)))),
    s.marks.length > 0 && card(el('h2', {}, 'Marked moments'), el('ul', {}, s.marks.map((m) => el('li', {}, fmtClock(m.at))))),
    card(el('h2', {}, 'Transcript'), transcript.length ? transcript : el('div', { class: 'hint' }, 'Nothing was said.')));
}

// ---------- settings ----------

function openSettings() {
  st.aiWork = JSON.parse(JSON.stringify(st.settings.ai));
  st.aiModels = [];
  st.aiStatus = '';
 
  go('settings');
}

async function saveSettings() {
  await chSettingsSave(st.settings);
}

// Ask Chrome for this one address. Must be the first thing a click does.
async function askPermission(w) {
  let pattern;
  try { pattern = chAiOriginPattern(w); } catch (e) {
    st.aiStatus = 'That address isn\'t a valid URL.';
    render();
    return false;
  }
  try {
    if (await chrome.permissions.request({ origins: [pattern] })) return true;
    st.aiStatus = 'Chrome needs your permission to reach that address.';
  } catch (e) {
    st.aiStatus = e.message;
  }
  render();
  return false;
}

async function loadModels() {
  const w = st.aiWork;
  if (!w.provider || !(await askPermission(w))) return;
  st.aiStatus = 'Connecting…';
  render();
  try {
    await chAiOriginRule(w);
    st.aiModels = await chAiListModels(w);
    st.aiStatus = st.aiModels.length ? `Connected: ${st.aiModels.length} models. Pick one, then press Save and test.` : 'Connected, but no models are installed there.';
    if (!w[w.provider].model && st.aiModels.length) w[w.provider].model = st.aiModels[0].id;
  } catch (e) {
    st.aiStatus = e.message;
  }
  render();
}

async function saveAi() {
  const w = st.aiWork;
  if (w.provider && !(await askPermission(w))) return;
  st.settings.ai = JSON.parse(JSON.stringify(w));
  await chAiOriginRule(st.settings.ai);
  await saveSettings();
  st.aiStatus = chAiReady(w) ? 'Saved. Testing…' : 'Saved.';
  render();
  if (!chAiReady(w)) return;
  const t = performance.now();
  try {
    await chAiComplete(w, { system: 'Reply with JSON only.', user: 'Reply with {"ok": true}', maxTokens: 20 });
    st.aiStatus = `Works: answered in ${((performance.now() - t) / 1000).toFixed(1)}s${w.provider === 'local' ? ' (the first answer includes loading the model)' : ''}.`;
  } catch (e) {
    st.aiStatus = e.message;
  }
  render();
}

function aiFields(w) {
  const p = w.provider;
  if (!p) return [];
  const c = w[p];
  const out = [];
  if (p === 'local') {
    out.push(field('Server URL', inp(c.url, (v) => { c.url = v.trim(); }, { placeholder: 'http://localhost:11434/v1' }),
      'Any OpenAI-compatible server: Ollama, LM Studio, OpenRouter, a company gateway. The same address as in Demo Training.'),
    field('API key (optional)', inp(c.key, (v) => { c.key = v.trim(); }, { type: 'password' })));
  } else {
    out.push(field('API key', inp(c.key, (v) => { c.key = v.trim(); }, { type: 'password', placeholder: CH_AI_PROVIDERS[p].keyHint }),
      el('a', { href: CH_AI_PROVIDERS[p].keyUrl, target: '_blank', rel: 'noopener' }, 'Get a key ↗')));
    if (p === 'anthropic') out.push(field('Workspace ID (only if your key needs one)', inp(c.workspaceId, (v) => { c.workspaceId = v.trim(); })));
  }
  // A real dropdown once the list is loaded (a datalist hides every model
  // that doesn't match what's already typed); a text box until then.
  let picker;
  if (st.aiModels.length) {
    const opts = st.aiModels.map((m) => [m.id, m.label]);
    if (c.model && !st.aiModels.some((m) => m.id === c.model)) opts.unshift([c.model, `${c.model} (not on this server)`]);
    picker = sel(opts, c.model, (v) => { c.model = v; }, { class: 'grow' });
  } else {
    picker = inp(c.model, (v) => { c.model = v.trim(); }, { class: 'grow', placeholder: 'Load the list, or type a model id' });
  }
  out.push(field('Model', el('div', { class: 'row' }, picker, btn('Load models', loadModels)), null));
  return out;
}

function ollamaHelp() {
  const id = chrome.runtime.id;
  return el('details', {},
    el('summary', {}, 'Ollama on another computer, or a "refused" error'),
    el('p', { class: 'hint' }, 'If Demo Training already reaches your Ollama, use the same Server URL here. If Ollama refuses this extension, its OLLAMA_ORIGINS needs chrome-extension://* (covers both extensions) or this ID: ' + id + '.'),
    el('p', { class: 'hint' }, 'On the computer that runs Ollama, let it listen on the network and accept this extension, then restart Ollama.'),
    el('p', {}, el('b', {}, 'Mac'), ' (then quit Ollama from the menu bar and open it again):'),
    el('pre', {}, `launchctl setenv OLLAMA_HOST "0.0.0.0:11434"\nlaunchctl setenv OLLAMA_ORIGINS "chrome-extension://*"`),
    el('p', {}, el('b', {}, 'Windows'), ' (then quit Ollama from the tray and start it again):'),
    el('pre', {}, `setx OLLAMA_HOST "0.0.0.0:11434"\nsetx OLLAMA_ORIGINS "chrome-extension://*"`),
    el('p', {}, el('b', {}, 'Linux:'), ' sudo systemctl edit ollama.service, add these lines, then sudo systemctl daemon-reload && sudo systemctl restart ollama'),
    el('pre', {}, `[Service]\nEnvironment="OLLAMA_HOST=0.0.0.0:11434"\nEnvironment="OLLAMA_ORIGINS=chrome-extension://*"`),
    el('p', { class: 'hint' }, 'Listening on 0.0.0.0 lets anyone on that network use the model, with no password. Do it on a network you trust; Tailscale is a safer way to reach it.'));
}

function viewSettings() {
  const s = st.settings;
  const w = st.aiWork;
  const setS = (k) => async (v) => { s[k] = v; await saveSettings(); };
  return el('div', {},
    header('Settings', { back: () => go('home') }),
    card(
      el('h2', {}, 'AI'),
      el('p', { class: 'hint' }, 'Your own model or key. Requests go straight from this browser to it, only when a question is asked.'),
      field('Provider', sel([['', 'None (cards and the record only)'], ...Object.entries(CH_AI_PROVIDERS).map(([k, v]) => [k, v.label])],
        w.provider, (v) => { w.provider = v; st.aiModels = []; st.aiStatus = ''; render(); })),
      aiFields(w),
      w.provider === 'local' && ollamaHelp(),
      field('Model size', sel(Object.entries(CH_MODEL_SIZES).map(([k, v]) => [k, v.label]), s.modelSize, setS('modelSize')),
        'How much to send per question. Smaller is faster and keeps small models on track.'),
      el('div', { class: 'row' }, btn('Save and test', saveAi, { class: 'primary' })),
      st.aiStatus && el('div', { class: 'hint' }, st.aiStatus)),
    card(
      el('h2', {}, 'Transcription'),
      field('Language', sel(LANGS, s.lang, async (v) => { s.lang = v; await saveSettings(); refreshSpeech(); })),
      check('On this computer only (nothing is sent to Google)', s.speechLocal, async (v) => { s.speechLocal = v; await saveSettings(); render(); }),
      s.speechLocal && el('div', { class: 'row hint' }, `On-device ${s.lang}: ${st.speech || 'checking…'}`,
        st.speech === 'downloadable' && btn('Download it (about 60 MB, once)', async () => {
          st.speech = 'downloading';
          render();
          try { await chSpeechInstall(s.lang); } catch (e) { st.speech = e.message; }
          refreshSpeech();
        })),
      !s.speechLocal && el('div', { class: 'warn' }, 'Chrome will send the audio to Google to transcribe it.'),
      check('Transcribe the call audio too, not only me', s.transcribeThem, setS('transcribeThem'))),
    card(
      el('h2', {}, 'Listening'),
      field('Pause that ends a turn', el('div', { class: 'row' },
        el('input', { type: 'range', min: '400', max: '2000', step: '100', value: String(s.hangMs), class: 'grow',
          oninput: (e) => { e.target.nextSibling.textContent = `${e.target.value} ms`; },
          onchange: (e) => { s.hangMs = Number(e.target.value); saveSettings(); } }),
        el('span', {}, `${s.hangMs} ms`)), 'Shorter reacts faster; longer cuts fewer sentences in half.'),
      check('Ask the AI as soon as they finish a question (otherwise: matching cards at once, the AI when you press Ask)',
        s.autoAsk, setS('autoAsk')),
      el('div', { class: 'line' }, `Microphone: ${st.mic === 'granted' ? 'allowed' : 'not allowed yet'} `,
        st.mic !== 'granted' && btn('Allow the microphone', openMicPage, { class: 'link' }))),
    card(
      el('h2', {}, 'Shortcuts'),
      st.commands.map((c) => el('div', { class: 'row' }, el('span', { class: 'grow' }, c.description), el('b', {}, c.shortcut || 'not set'))),
      btn('Change shortcuts', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }), { class: 'link' })),
    card(
      el('h2', {}, 'Developer'),
      btn('Open the Phase 0 lab', () => chrome.tabs.create({ url: chrome.runtime.getURL('lab/lab.html') }), { class: 'link' })));
}

// ---------- events ----------

function upsert(list, item) {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = item; else list.push(item);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.target !== 'panel') return undefined;
  const s = st.live;
  switch (msg.type) {
    case 'session': setLive(msg.session); go('live'); break;
    case 'ended':
      st.live = null;
      st.status = '';
      refreshSessions().then(() => openRecord(msg.id));
      break;
    case 'status': st.status = msg.text; if (st.view === 'live') renderStatus(); else if (st.view === 'home') render(); break;
    case 'level': if (st.view === 'live') updateLevel(msg); break;
    case 'partial': st.partial[msg.who] = msg.text; renderPartial(); break;
    case 'turn': if (s) { upsert(s.turns, msg.turn); renderTurns(); renderShare(); } break;
    case 'covered': if (s) { s.covered = msg.covered; renderCover(); } break;
    case 'suggestion': if (s) { upsert(s.suggestions, msg.suggestion); renderSug(); } break;
    case 'chapters': if (s) { s.chapters = msg.chapters; renderChapter(); renderCover(); } break;
    case 'muted': if (s) { s.muted = msg.muted || {}; s.pauses = msg.pauses || []; renderMute(); renderTurns(); } break;
    case 'marks': if (s) { const added = msg.marks.length > s.marks.length; s.marks = msg.marks; renderMarks(added); } break;
    default: break;
  }
  // The compact view has no parts to patch; draw it again (not for the
  // audio levels and half-heard words, which come many times a second).
  if (compact() && msg.type !== 'level' && msg.type !== 'partial') render();
  return undefined;
});

const calm = () => !document.activeElement || document.activeElement === document.body;

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'session' && changes.invokedTabId) {
    st.invokedTabId = changes.invokedTabId.newValue;
    await refreshTabs();
    if (st.invokedTabId && st.tabs.some((t) => t.id === st.invokedTabId)) st.start.tabId = String(st.invokedTabId);
    if (!st.live) askForRoom();
    if (st.view === 'home') render();
  }
  // Demo Training's snapshot: tours made or renamed there show up here.
  if (area === 'session' && changes.dtState && changes.dtState.newValue) {
    st.dtTours = changes.dtState.newValue.tours || [];
    st.dtOpen = chDtOpenOf(changes.dtState.newValue);
    dtPreselect();
    if (st.view === 'home' && !st.live && calm()) render();
  }
  if (area === 'session' && changes.dtPlayback) {
    const was = changes.dtPlayback.oldValue || null;
    st.dtPlayback = changes.dtPlayback.newValue || null;
    // Play pressed in Demo Training with nothing listening: make room and
    // ask for their audio, so the call isn't missed.
    if (st.dtPlayback && !st.live && (!was || was.tourId !== st.dtPlayback.tourId)) {
      st.start.demoNudge = st.dtPlayback.tourName || 'the tour';
      askForRoom();
    }
    if (!st.dtPlayback) st.start.demoNudge = '';
    if (st.dtPlayback && !(st.dtTours || []).some((t) => t.id === st.dtPlayback.tourId)) st.dtTours = await chDtTours();
    dtPreselect();
    if (st.view === 'home' && calm()) render();
  }
  if (area === 'local' && changes.playbooks) {
    st.playbooks = changes.playbooks.newValue || {};
    if (st.view === 'home') render();
  }
});

// New tours made in Demo Training while this panel was open.
window.addEventListener('focus', async () => { if (st.view === 'home' && !st.live) { await refreshDt(); if (calm()) render(); } });

const retab = async () => { await refreshTabs(); if (st.view === 'home' && calm()) render(); };
chrome.tabs.onUpdated.addListener((id, info) => { if (info.title || info.url) retab(); });
chrome.tabs.onRemoved.addListener(retab);

setInterval(() => {
  if (st.view !== 'live' || !st.live) return;
  const t = $('#live-timer');
  if (t) t.textContent = fmtClock(Date.now() - st.live.startedAt);
  renderShare();
}, 1000);

(async function boot() {
  st.settings = await chSettings();
  st.playbooks = await chPlaybooks();
  await refreshSessions();
  st.invokedTabId = (await chrome.storage.session.get('invokedTabId')).invokedTabId || null;
  await refreshTabs();
  if (st.invokedTabId && st.tabs.some((t) => t.id === st.invokedTabId)) st.start.tabId = String(st.invokedTabId);
  await refreshMic();
  await refreshDt();
  st.commands = await chrome.commands.getAll();
  const snap = await engineSnapshot();
  if (snap) { setLive(snap); st.view = 'live'; }
  render();
  refreshSpeech();
}());
