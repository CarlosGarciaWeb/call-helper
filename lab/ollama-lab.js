// Call Helper — Phase 0 lab: can we reach the AI, and how fast is it?
//
// Ollama gets its own API (/api/chat) rather than the OpenAI-compatible /v1
// that Demo Training uses, because only the native one lets us set the
// context size (num_ctx), keep the model loaded between questions
// (keep_alive) and ask for a fixed JSON shape (format). Any other server gets
// the /v1 check only.

const OL = { base: '', ollama: false, busy: false };
const OL_JSON = { 'content-type': 'application/json' };
const OL_NUM_CTX = 4096; // the budget we'd plan a small local model around

function olHostKind(hostname) {
  if (/^(localhost|127\.|\[::1\])/.test(hostname)) return 'this computer';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(hostname)
    || /\.(local|lan|home|ts\.net)$/.test(hostname)) return 'another computer on your network';
  return 'an address on the internet';
}

async function olFetch(url, init = {}, timeoutMs = 120000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    const u = new URL(url);
    if (e.name === 'AbortError') throw new Error(`${u.origin} took longer than ${timeoutMs / 1000}s to answer`);
    throw new Error(`couldn't reach ${olHostKind(u.hostname)} (${e.message}). Is the AI running there? On another `
      + `computer: is it listening on the network (OLLAMA_HOST=0.0.0.0) and is port ${u.port || 80} open in its firewall?`);
  } finally {
    clearTimeout(timer);
  }
  if (resp.status === 403) {
    throw new Error(`the server refused this extension (403). On the computer running Ollama set `
      + `OLLAMA_ORIGINS=chrome-extension://${chrome.runtime.id} and restart Ollama`);
  }
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`${resp.status} ${text.slice(0, 200)}`);
  }
  return resp;
}

function olBusy(on) {
  OL.busy = on;
  ['#ai-connect', '#ai-quick', '#ai-call'].forEach((id) => { $(id).disabled = on; });
}

// ---------- connect and models ----------

async function olConnect() {
  let u;
  try { u = new URL($('#ai-url').value.trim()); } catch (e) { report('ai', 'that server address is not a valid URL'); return; }
  // Ask for this one address only, from the click itself (Chrome requires a
  // click for this prompt). localhost is already allowed by the manifest.
  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] });
  } catch (e) {
    report('ai', `permission request failed: ${e.message}`);
    return;
  }
  if (!granted) { report('ai', 'permission to reach that address was declined'); return; }
  OL.base = u.origin;
  await saveLab({ url: OL.base });
  olBusy(true);
  const t = performance.now();
  let models = [];
  try {
    try {
      const v = await (await olFetch(`${OL.base}/api/version`, {}, 8000)).json();
      OL.ollama = true;
      report('ai', `reached Ollama ${v.version} on ${olHostKind(u.hostname)} in ${Math.round(performance.now() - t)} ms`);
      const tags = await (await olFetch(`${OL.base}/api/tags`, {}, 8000)).json();
      models = (tags.models || []).map((m) => ({
        id: m.name,
        label: `${m.name}${m.details && m.details.parameter_size ? ` · ${m.details.parameter_size}` : ''}`,
      }));
    } catch (e) {
      if (/403|couldn't reach|took longer/.test(e.message)) throw e;
      const list = await (await olFetch(`${OL.base}/v1/models`, {}, 8000)).json();
      OL.ollama = false;
      report('ai', `reached an OpenAI-compatible server (not Ollama) on ${olHostKind(u.hostname)}`);
      models = (list.data || []).map((m) => ({ id: m.id, label: m.id }));
    }
  } catch (e) {
    report('ai', e.message);
    olBusy(false);
    return;
  }
  report('ai', `${models.length} models listed`);
  const sel = $('#ai-model');
  sel.innerHTML = '';
  models.forEach((m) => {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.label;
    sel.append(o);
  });
  const { lab: saved = {} } = await chrome.storage.local.get('lab');
  if (saved.model && models.some((m) => m.id === saved.model)) sel.value = saved.model;
  olBusy(false);
  if (models.length) await olModelInfo();
}

async function olModelInfo() {
  const model = $('#ai-model').value;
  if (!model) return;
  await saveLab({ model });
  if (!OL.ollama) { $('#ai-model-info').textContent = ''; return; }
  try {
    const data = await (await olFetch(`${OL.base}/api/show`, {
      method: 'POST', headers: OL_JSON, body: JSON.stringify({ model, name: model }),
    }, 8000)).json();
    const info = data.model_info || {};
    const key = Object.keys(info).find((k) => k.endsWith('.context_length'));
    const d = data.details || {};
    const thinks = (data.capabilities || []).includes('thinking');
    const line = `${d.parameter_size || '?'} parameters, ${d.quantization_level || '?'}, trained for ${key ? info[key] : '?'} tokens of context${thinks ? ', thinks before answering' : ''}`;
    $('#ai-model-info').textContent = line;
    report('ai', `model ${model}: ${line}`);
  } catch (e) {
    report('ai', `model details: ${e.message}`);
  }
}

// ---------- one streamed request, with timings ----------

async function olChat(messages, { format, numPredict }) {
  const model = $('#ai-model').value;
  const out = $('#ai-out');
  out.textContent = '';
  const t = performance.now();
  if (!OL.ollama) {
    // Not Ollama: one plain request, so only the total time is known.
    const data = await (await olFetch(`${OL.base}/v1/chat/completions`, {
      method: 'POST', headers: OL_JSON,
      body: JSON.stringify({ model, messages, max_tokens: numPredict, temperature: 0.2 }),
    })).json();
    const text = (data.choices && data.choices[0] && data.choices[0].message.content) || '';
    out.textContent = text;
    return { text, wall: performance.now() - t, first: null, final: null, thinking: 0 };
  }
  const resp = await olFetch(`${OL.base}/api/chat`, {
    method: 'POST', headers: OL_JSON,
    body: JSON.stringify({
      model, messages, stream: true, keep_alive: '30m', format,
      options: { num_ctx: OL_NUM_CTX, num_predict: numPredict, temperature: 0.2 },
    }),
  });
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  let thinking = 0;
  let first = null;
  let final = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const j = JSON.parse(line);
      if (j.error) throw new Error(j.error);
      const m = j.message || {};
      if (m.thinking) thinking += m.thinking.length;
      if (m.content) {
        if (first === null) first = performance.now() - t;
        text += m.content;
        out.textContent = text;
      }
      if (j.done) final = j;
    }
  }
  return { text, wall: performance.now() - t, first, final, thinking };
}

function olStats(r) {
  const parts = [];
  if (r.first !== null) parts.push(`first words after ${secs(r.first)}s`);
  parts.push(`done in ${secs(r.wall)}s`);
  const f = r.final;
  if (f) {
    const s = (ns) => (ns || 0) / 1e9;
    if (s(f.load_duration) > 0.5) parts.push(`of which ${s(f.load_duration).toFixed(1)}s loading the model`);
    if (f.prompt_eval_count && s(f.prompt_eval_duration) > 0) {
      parts.push(`read ${f.prompt_eval_count} prompt tokens at ${Math.round(f.prompt_eval_count / s(f.prompt_eval_duration))} tok/s`);
    } else if (f.prompt_eval_count === undefined || f.prompt_eval_count === 0) {
      parts.push('prompt already cached');
    }
    if (f.eval_count && s(f.eval_duration) > 0) {
      parts.push(`wrote ${f.eval_count} tokens at ${(f.eval_count / s(f.eval_duration)).toFixed(1)} tok/s`);
    }
  }
  if (r.thinking) parts.push(`thought for ~${Math.round(r.thinking / 4)} tokens first (slower for live use)`);
  return parts.join(' · ');
}

async function olRun(name, fn) {
  if (OL.busy) return;
  if (!OL.base || !$('#ai-model').value) { report('ai', 'connect and pick a model first'); return; }
  olBusy(true);
  try { await fn(); } catch (e) { report('ai', `${name}: ${e.message}`); }
  olBusy(false);
}

// ---------- the tests ----------

async function olQuick() {
  const r = await olChat([{ role: 'user', content: 'Reply with one word: ready' }], { numPredict: 10 });
  report('ai', `quick test (${$('#ai-model').value}): ${olStats(r)}`);
}

// A prompt shaped like a live call: instructions, a dozen small cards, the
// last few turns, and the question. The product is made up. The right card is
// C7, so this also checks that a small model can pick from cards and keep to
// the JSON shape, which is what the real extension will ask of it.
const OL_CARDS = [
  ['C1', 'Overview', 'Northwind Reports turns the data a team already has into dashboards and reports that update themselves. It is built for operations and finance teams of 10 to 500 people who spend hours each week rebuilding the same spreadsheets by hand.'],
  ['C2', 'Dashboards', 'Dashboards are built by dragging charts onto a grid. Each chart has filters for date range, region and team, and filters can be saved as views. A dashboard can be shared by link with anyone in the company, with view-only or edit rights.'],
  ['C3', 'Data sources', 'Connectors for PostgreSQL, MySQL, BigQuery, Snowflake, Google Sheets, HubSpot and Salesforce. Data refreshes every 15 minutes on the Team plan and every 5 minutes on Business. CSV files can be uploaded by hand for one-off analysis.'],
  ['C4', 'Permissions', 'Three roles: viewer, editor and admin. Admins can limit which rows a viewer sees, for example only their own region. Single sign-on with Google and Microsoft is included on every plan; SAML is on Business.'],
  ['C5', 'Pricing', 'Team plan: 25 dollars per editor per month, viewers free. Business plan: 45 dollars per editor per month, with SAML, row-level permissions and 5-minute refresh. Annual billing saves two months. A 14-day trial needs no card.'],
  ['C6', 'Security', 'SOC 2 Type II audited every year. Data is encrypted in transit and at rest. Customer data is stored in the US or the EU, chosen when the account is created. Northwind never stores the raw tables, only query results for the dashboards.'],
  ['C7', 'Exports and schedules', 'Any report or dashboard can be exported to Excel, CSV or PDF in one click. Schedules send it automatically by email or to a shared folder: daily, weekly on a chosen weekday, or monthly. Each schedule can have its own filters and recipients.'],
  ['C8', 'Alerts', 'Set a rule on any number, such as weekly revenue drops more than 10 percent, and Northwind posts an alert to email, Slack or Microsoft Teams. Alerts are checked after every data refresh.'],
  ['C9', 'Mobile', 'iOS and Android apps show every dashboard, read-only, with push notifications for alerts. Dashboards adjust to a phone screen without extra work.'],
  ['C10', 'Onboarding', 'Most teams connect their first source and build a first dashboard in the trial. Business customers get a named onboarding specialist and a 30-day plan; typical go-live is two to three weeks.'],
  ['C11', 'Integrations', 'Dashboards can be embedded in Notion, Confluence and internal tools. A REST API lists reports and triggers refreshes. Zapier and Make connectors are available.'],
  ['C12', 'Limits', 'Up to 10 million rows per query result. Up to 200 dashboards on Team, unlimited on Business. Historical data is kept as long as the source keeps it.'],
];

const OL_SYSTEM = `You help a presenter during a live call. Use the cards and the last turns of the conversation.
Reply with JSON only: {"kind": "answer" | "show" | "ask", "text": "...", "ref": "card id"}.
- answer: a reply the presenter can say right now, at most 40 words, using only facts from the cards.
- show: something to show on screen next, in at most 15 words.
- ask: a question the presenter should ask, in at most 20 words.
ref is the id of the card you used. Never invent facts that are not in the cards.`;

function olCallPrompt() {
  const cards = OL_CARDS.map(([id, title, body]) => `[${id}] ${title}: ${body}`).join('\n');
  return [
    'GOAL: Show that Northwind Reports removes the weekly manual reporting work for her finance team.',
    '',
    'CARDS',
    cards,
    '',
    'LAST TURNS',
    'Them: We mostly live in spreadsheets today. My team rebuilds the same weekly report every Monday.',
    'Me: Got it, so a dashboard here would replace that rebuild. Let me show you the filters.',
    'Them: Can we export these to Excel and have them sent out every week automatically?',
    '',
    'The other person just asked a question. Help the presenter answer it.',
  ].join('\n');
}

const OL_REPLY_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['answer', 'show', 'ask'] },
    text: { type: 'string' },
    ref: { type: 'string' },
  },
  required: ['kind', 'text', 'ref'],
};

function olParse(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch (e) { /* try the outermost object */ }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a !== -1 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* not JSON */ } }
  return null;
}

async function olCall() {
  const messages = [{ role: 'system', content: OL_SYSTEM }, { role: 'user', content: olCallPrompt() }];
  const r = await olChat(messages, { format: OL_REPLY_SCHEMA, numPredict: 160 });
  report('ai', `call-sized test (${$('#ai-model').value}): ${olStats(r)}`);
  const j = olParse(r.text);
  if (!j) { report('ai', 'call-sized test: the reply was not valid JSON'); return; }
  const right = String(j.ref || '').toUpperCase() === 'C7';
  report('ai', `call-sized test: valid JSON · kind=${j.kind} · card=${j.ref} (${right ? 'the right card' : 'expected C7'}) · ${wordCount(j.text)} words`);
  report('ai', `call-sized answer: ${j.text}`);
}

// ---------- wiring ----------

function olInit(saved) {
  if (saved.url) $('#ai-url').value = saved.url;
  $('#ai-connect').addEventListener('click', olConnect);
  $('#ai-model').addEventListener('change', olModelInfo);
  $('#ai-quick').addEventListener('click', () => olRun('quick test', olQuick));
  $('#ai-call').addEventListener('click', () => olRun('call-sized test', olCall));
}
