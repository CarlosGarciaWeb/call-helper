// Call Helper — where things live.
//
// Playbooks and settings: chrome.storage.local (small; every page hears
// changes). Sessions: IndexedDB, because a long call's transcript grows.
// Everything stays in this browser.

const CH_KINDS = {
  demo: 'Product demo',
  discovery: 'Discovery call',
  'interview-hiring': 'Interview (hiring)',
  'interview-candidate': 'Interview (candidate)',
  'podcast-host': 'Podcast interview (host)',
  'podcast-guest': 'Podcast interview (guest)',
  presentation: 'Presentation',
  other: 'Other',
};

// A session started without a playbook: it still records, transcribes and
// answers (from general knowledge); there's just nothing to cover.
function chBlankPlaybook() {
  return { id: '', name: 'Quick session', kind: 'other', goal: '', agenda: [], mustCover: [], cards: [] };
}

const chUid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// Starting points. Cards stay empty: they're what the person knows.
const CH_TEMPLATES = [
  {
    kind: 'demo', name: 'Product demo',
    agenda: [['Intro and agenda', 3], ['Discovery', 10], ['Demo', 20], ['Questions and next steps', 7]],
    mustCover: [['Ask who will use it day to day', 'high'], ['Ask how they do it today', 'high'],
      ['Ask about timeline and who decides', 'high'], ['Agree on a next step', 'high']],
  },
  {
    kind: 'discovery', name: 'Discovery call',
    agenda: [['Rapport', 3], ['Current situation', 10], ['Pain and impact', 10], ['Next steps', 5]],
    mustCover: [['Ask about their current process', 'high'], ['Ask what the biggest pain is', 'high'],
      ['Ask what the problem costs them', 'normal'], ['Ask who decides and when', 'high'], ['Book the next meeting', 'high']],
  },
  {
    kind: 'interview-hiring', name: 'Interview (hiring)',
    agenda: [['Intro', 5], ['Background', 10], ['Technical problem', 25], ['Their questions', 10], ['Close', 5]],
    mustCover: [['Ask about a project they are proud of', 'high'], ['Ask about a failure they owned', 'high'],
      ['Explain next steps and timeline', 'high']],
  },
  {
    kind: 'interview-candidate', name: 'Interview (candidate)',
    agenda: [['Intro', 5], ['My background', 10], ['Their questions', 25], ['My questions', 10]],
    mustCover: [['Ask what success looks like in 90 days', 'high'], ['Ask about the team structure', 'normal'],
      ['Ask about next steps', 'high']],
  },
  {
    kind: 'podcast-host', name: 'Podcast interview (host)',
    agenda: [['Welcome and guest intro', 3], ['Their story', 12], ['Main topic', 25], ['Rapid fire', 5], ['Where to find them', 2]],
    mustCover: [['Ask how they got started', 'high'], ['Ask for a story about a hard moment', 'high'],
      ['Ask what they would tell their younger self', 'normal'], ['Ask where listeners can find them', 'high']],
  },
  {
    kind: 'podcast-guest', name: 'Podcast interview (guest)',
    agenda: [['Intro', 3], ['My story', 12], ['Main topic', 25], ['Wrap-up', 5]],
    mustCover: [['Tell the origin story', 'high'], ['Share one concrete example with numbers', 'normal'],
      ['Mention where people can find me', 'high']],
  },
  {
    kind: 'presentation', name: 'Presentation',
    agenda: [['Opening', 3], ['Main points', 20], ['Questions', 10]],
    mustCover: [['State the main takeaway early', 'high'], ['Leave time for questions', 'normal']],
  },
];

function chFromTemplate(tpl) {
  const agenda = (tpl ? tpl.agenda : []).map(([title, minutes]) => ({ id: chUid('a'), title, minutes }));
  return {
    id: chUid('p'),
    name: tpl ? tpl.name : 'New playbook',
    kind: tpl ? tpl.kind : 'other',
    goal: '',
    agenda,
    mustCover: (tpl ? tpl.mustCover : []).map(([text, priority]) => ({ id: chUid('m'), text, priority, chapterId: '', keywords: '' })),
    cards: [],
    updatedAt: Date.now(),
  };
}

async function chPlaybooks() {
  const { playbooks } = await chrome.storage.local.get('playbooks');
  return playbooks || {};
}

async function chPlaybookSave(pb) {
  pb.updatedAt = Date.now();
  const all = await chPlaybooks();
  all[pb.id] = pb;
  await chrome.storage.local.set({ playbooks: all });
}

async function chPlaybookDelete(id) {
  const all = await chPlaybooks();
  delete all[id];
  await chrome.storage.local.set({ playbooks: all });
}

// ---------- settings ----------

function chSettingsBlank() {
  return {
    lang: 'en-US',
    speechLocal: true, // on-device transcription only; never Google unless turned off
    transcribeThem: true,
    hangMs: 900,
    autoAsk: false, // hotkey only until question detection proves itself
    modelSize: 'small',
    ai: chAiBlank(),
  };
}

async function chSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const blank = chSettingsBlank();
  if (!settings || typeof settings !== 'object') return blank;
  const out = Object.assign({}, blank, settings);
  out.ai = Object.assign(chAiBlank(), settings.ai || {});
  Object.keys(CH_AI_PROVIDERS).forEach((p) => { out.ai[p] = Object.assign({}, chAiBlank()[p], (settings.ai || {})[p] || {}); });
  // Early builds had a separate Ollama option; it's the local URL now.
  if (out.ai.provider === 'ollama') {
    const o = (settings.ai || {}).ollama || {};
    out.ai.provider = 'local';
    if (o.url) out.ai.local.url = `${o.url.replace(/\/+$/, '').replace(/\/v1$/, '')}/v1`;
    if (o.model) out.ai.local.model = o.model;
  }
  delete out.ai.ollama;
  return out;
}

async function chSettingsSave(s) {
  await chrome.storage.local.set({ settings: s });
}

// ---------- sessions (IndexedDB) ----------

let chDbOpen = null;
function chDb() {
  if (!chDbOpen) {
    chDbOpen = new Promise((resolve, reject) => {
      const req = indexedDB.open('callhelper', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('sessions', { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return chDbOpen;
}

async function chDbDo(mode, fn) {
  const db = await chDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', mode);
    const req = fn(tx.objectStore('sessions'));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}

const chSessionPut = (s) => chDbDo('readwrite', (st) => { st.put(s); });
const chSessionGet = (id) => chDbDo('readonly', (st) => st.get(id));
const chSessionDelete = (id) => chDbDo('readwrite', (st) => { st.delete(id); });

async function chSessionList() {
  const all = (await chDbDo('readonly', (st) => st.getAll())) || [];
  return all.map((s) => ({
    id: s.id, title: s.title, startedAt: s.startedAt, endedAt: s.endedAt,
    kind: s.playbook && s.playbook.kind, turns: s.turns.length,
  })).sort((a, b) => b.startedAt - a.startedAt);
}
