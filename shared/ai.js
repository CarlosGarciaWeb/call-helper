// Call Helper — the AI connection.
//
// Adapted from Demo Training's sidepanel/ai.js (same author): plain fetch from
// this browser straight to the provider the user chose, with their own key or
// their own server. No SDK, no build step, nothing in between.
//
// The providers, the local URL (an OpenAI-compatible server such as Ollama at
// http://localhost:11434/v1) and the setup match Demo Training's, so one
// Ollama setup serves both. What's added: every request can be cancelled,
// because a newer question replaces an older one, and a warm-up loads the
// model when a session starts.

const CH_AI_PROVIDERS = {
  local: { label: 'Local / custom URL', keyHint: 'optional' },
  anthropic: { label: 'Anthropic (Claude)', keyHint: 'sk-ant-…', keyUrl: 'https://platform.claude.com/settings/keys' },
  openai: { label: 'OpenAI', keyHint: 'sk-…', keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { label: 'Google Gemini', keyHint: 'AIza…', keyUrl: 'https://aistudio.google.com/apikey' },
};

// How much context to send per question. Small local models get small
// prompts: they're faster and they lose track less.
const CH_MODEL_SIZES = {
  small: { label: 'Small local model (up to ~8B)', budget: 1200 },
  medium: { label: 'Medium local model (~8–30B)', budget: 2500 },
  large: { label: 'Large or cloud model', budget: 6000 },
};

const CH_AI_TIMEOUT_MS = 60000;
const CH_JSON = { 'content-type': 'application/json' };

class ChAiError extends Error {}

function chAiBlank() {
  return {
    provider: '',
    local: { url: 'http://localhost:11434/v1', key: '', model: '' },
    anthropic: { key: '', model: 'claude-haiku-5-5', workspaceId: '' },
    openai: { key: '', model: '' },
    gemini: { key: '', model: '' },
  };
}

function chAiReady(ai) {
  if (!ai || !CH_AI_PROVIDERS[ai.provider]) return false;
  const c = ai[ai.provider];
  if (ai.provider === 'local') return !!(c.url && c.model);
  return !!(c.key && c.model);
}

function chAiLabel(ai) {
  if (!chAiReady(ai)) return 'not connected';
  return `${CH_AI_PROVIDERS[ai.provider].label.replace(/ \(.*\)$/, '')} · ${ai[ai.provider].model}`;
}

// The one address this provider needs, as a permission pattern.
function chAiOriginPattern(ai, provider = ai.provider) {
  const fixed = {
    anthropic: 'https://api.anthropic.com/*',
    openai: 'https://api.openai.com/*',
    gemini: 'https://generativelanguage.googleapis.com/*',
  };
  if (fixed[provider]) return fixed[provider];
  const u = new URL(String(ai[provider].url).trim());
  return `${u.protocol}//${u.hostname}/*`;
}

function chHostKind(hostname) {
  if (/^(localhost|127\.|\[::1\])/.test(hostname)) return 'this computer';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(hostname)
    || /\.(local|lan|home|ts\.net)$/.test(hostname)) return 'the computer on your network';
  return 'the server';
}

function chLocalBase(url) {
  const u = new URL(String(url).trim());
  return u.origin + (u.pathname.replace(/\/+$/, '') || '/v1');
}

// Ollama refuses requests whose Origin is a browser extension unless
// OLLAMA_ORIGINS allows it. Chrome adds that header to our POSTs, so drop it
// for our own requests to the local AI address: no server setup needed.
// Needs chrome.declarativeNetRequest (service worker and panel, not offscreen).
const CH_ORIGIN_RULE = 1;
async function chAiOriginRule(ai) {
  const dnr = typeof chrome !== 'undefined' && chrome.declarativeNetRequest;
  if (!dnr) return;
  let host = '';
  try { if (ai && ai.provider === 'local' && ai.local.url) host = new URL(chLocalBase(ai.local.url)).hostname; } catch (e) { /* bad URL */ }
  const addRules = host ? [{
    id: CH_ORIGIN_RULE,
    priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
    condition: { requestDomains: [host.replace(/^\[|\]$/g, '')], initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest', 'other'] },
  }] : [];
  try { await dnr.updateSessionRules({ removeRuleIds: [CH_ORIGIN_RULE], addRules }); } catch (e) { console.warn('origin rule', e); }
}

// ---------- transport ----------

async function chAiFetch(provider, url, init = {}, { signal, timeoutMs = CH_AI_TIMEOUT_MS } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  let resp;
  try {
    resp = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    if (signal && signal.aborted) throw e; // cancelled on purpose
    if (timeout.aborted) throw new ChAiError('The AI took too long to answer.');
    if (provider === 'local') {
      const u = new URL(url);
      throw new ChAiError(`Couldn't reach ${u.origin}. Is your local AI running?${chHostKind(u.hostname) === 'this computer' ? ''
        : ` On another computer it must listen on the network (for Ollama: OLLAMA_HOST=0.0.0.0) and port ${u.port || 80} must be open.`}`);
    }
    throw new ChAiError('Couldn\'t reach the AI provider. Check your connection.');
  }
  if (!resp.ok) {
    const raw = await resp.text().catch(() => '');
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { /* not JSON */ }
    const err = new ChAiError(chAiErrorMessage(provider, resp.status, data, raw));
    err.status = resp.status;
    throw err;
  }
  return resp;
}

async function chAiJson(provider, url, init, opts) {
  const raw = await (await chAiFetch(provider, url, init, opts)).text();
  try { return JSON.parse(raw); } catch (e) { throw new ChAiError('The AI answered with something that isn\'t JSON.'); }
}

function chAiErrorMessage(provider, status, data, raw) {
  const detail = (data && (data.error?.message || data.message || data.error)) || '';
  const msg = typeof detail === 'string' ? detail : JSON.stringify(detail);
  if (provider === 'anthropic' && /workspace/i.test(msg)) return `Anthropic needs a workspace for this key: add its Workspace ID. (${msg})`;
  if (status === 401 || status === 403) {
    if (provider === 'local') {
      return 'Your local AI refused the request. If it\'s Ollama, allow the extension: set OLLAMA_ORIGINS=chrome-extension://* '
        + 'and restart it. For LM Studio, turn on CORS in its server settings.';
    }
    return `The API key was rejected${msg ? `: ${msg}` : '.'}`;
  }
  if (status === 404) return `Model or endpoint not found${msg ? `: ${msg}` : '.'} Pick the model again in Settings.`;
  if (status === 429) return `Rate limited or out of credit${msg ? `: ${msg}` : '.'}`;
  if (status >= 500) return `The AI had a problem (${status})${msg ? `: ${msg}` : ''}. Try again in a moment.`;
  return msg || `The AI request failed (${status}). ${String(raw || '').slice(0, 200)}`;
}

// ---------- Anthropic ----------

const CH_ANTHROPIC_VERSION = '2026-10-21';

function chAnthropicHeaders(c) {
  const h = {
    'content-type': 'application/json',
    'x-api-key': c.key,
    'anthropic-version': CH_ANTHROPIC_VERSION,
    // Sent by Anthropic's own SDK in a browser; without it the API may refuse
    // a request from an extension page as a browser (CORS) request.
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  if (c.workspaceId) h['anthropic-workspace-id'] = c.workspaceId.trim();
  return h;
}

const chAnthropicCurrent = (m) => /^claude-(opus|sonnet|haiku|fable|mythos)-5/.test(m);
const chAnthropicStructured = (m) => chAnthropicCurrent(m) || /^claude-(opus-4-8|haiku-4-5)/.test(m);
const chAnthropicEffort = (m) => chAnthropicCurrent(m) || /^claude-(opus-4-[6-8]|sonnet-4-6)/.test(m);

async function chAnthropic(c, req) {
  const body = {
    model: c.model,
    max_tokens: req.maxTokens || 400,
    system: req.system,
    messages: [{ role: 'user', content: req.user }],
  };
  const oc = {};
  if (req.schema && chAnthropicStructured(c.model)) oc.format = { type: 'json_schema', schema: req.schema };
  if (chAnthropicEffort(c.model)) oc.effort = 'low'; // live: speed over depth
  if (Object.keys(oc).length) body.output_config = oc;
  const data = await chAiJson('anthropic', 'https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: chAnthropicHeaders(c), body: JSON.stringify(body),
  }, { signal: req.signal });
  if (data.stop_reason === 'refusal') throw new ChAiError('The AI declined to answer this.');
  return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

// ---------- OpenAI and OpenAI-compatible ----------

async function chOpenAiChat(provider, base, key, model, req) {
  const body = { model, messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }] };
  if (provider === 'openai') {
    body.response_format = { type: 'json_object' };
    body.max_completion_tokens = Math.max(1000, req.maxTokens || 0); // reasoning models spend some first
  } else {
    body.max_tokens = req.maxTokens || 400;
    body.temperature = 0.2;
    // Thinking models (qwen3, gemma4, deepseek-r1...) would otherwise spend
    // the whole budget reasoning and leave the answer empty. Ollama turns
    // thinking off for 'none'; servers that refuse the field get a retry.
    body.reasoning_effort = 'none';
  }
  const headers = { ...CH_JSON };
  if (key) headers.authorization = `Bearer ${key}`;
  const send = () => chAiJson(provider, `${base}/chat/completions`, {
    method: 'POST', headers, body: JSON.stringify(body),
  }, { signal: req.signal });
  let data;
  try { data = await send(); } catch (e) {
    if (provider !== 'local' || e.status !== 400) throw e;
    delete body.reasoning_effort;
    data = await send();
  }
  const msg = data.choices && data.choices[0] && data.choices[0].message;
  if (msg && msg.refusal) throw new ChAiError(`The AI declined: ${msg.refusal}`);
  const text = (msg && msg.content) || '';
  if (!text.trim() && msg && (msg.reasoning || msg.reasoning_content)) {
    throw new ChAiError('The model only "thought" and ran out of room before answering. Pick a non-thinking model, or one that can turn thinking off.');
  }
  return text;
}

const CH_NOT_CHAT = /embed|tts|whisper|dall-e|davinci|babbage|moderation|image|audio|realtime|transcribe|search|computer-use/i;

async function chOpenAiModels(provider, base, key) {
  const headers = {};
  if (key) headers.authorization = `Bearer ${key}`;
  const data = await chAiJson(provider, `${base}/models`, { headers }, { timeoutMs: 10000 });
  return (data.data || []).filter((m) => provider !== 'openai' || !CH_NOT_CHAT.test(m.id))
    .map((m) => ({ id: m.id, label: m.id })).sort((a, b) => a.id.localeCompare(b.id));
}

// ---------- Google Gemini ----------

async function chGemini(c, req) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(c.model)}:generateContent`;
  const data = await chAiJson('gemini', url, {
    method: 'POST',
    headers: { ...CH_JSON, 'x-goog-api-key': c.key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
  }, { signal: req.signal });
  if (data.promptFeedback && data.promptFeedback.blockReason) throw new ChAiError(`Gemini declined: ${data.promptFeedback.blockReason}`);
  const cand = data.candidates && data.candidates[0];
  return ((cand && cand.content && cand.content.parts) || []).map((p) => p.text || '').join('');
}

// ---------- one entry point per job ----------

async function chAiListModels(ai, provider = ai.provider) {
  const c = ai[provider];
  if (provider === 'local') return chOpenAiModels('local', chLocalBase(c.url), c.key);
  if (provider === 'openai') return chOpenAiModels('openai', 'https://api.openai.com/v1', c.key);
  if (provider === 'anthropic') {
    const data = await chAiJson('anthropic', 'https://api.anthropic.com/v1/models?limit=100', { headers: chAnthropicHeaders(c) }, { timeoutMs: 10000 });
    return (data.data || []).map((m) => ({ id: m.id, label: m.display_name || m.id }));
  }
  const data = await chAiJson('gemini', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', {
    headers: { 'x-goog-api-key': c.key },
  }, { timeoutMs: 10000 });
  return (data.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => ({ id: String(m.name || '').replace(/^models\//, ''), label: m.displayName || m.name }));
}

// req: { system, user, schema, maxTokens, onText, signal }. onText gets the
// whole answer once it's in (room to stream it later).
async function chAiComplete(ai, req) {
  const c = ai[ai.provider];
  let text;
  if (ai.provider === 'anthropic') text = await chAnthropic(c, req);
  else if (ai.provider === 'openai') text = await chOpenAiChat('openai', 'https://api.openai.com/v1', c.key, c.model, req);
  else if (ai.provider === 'gemini') text = await chGemini(c, req);
  else text = await chOpenAiChat('local', chLocalBase(c.url), c.key, c.model, req);
  if (req.onText) req.onText(text);
  return text;
}

// A local server loads the model on its first request, which can take many
// seconds; make that request when the session starts, not on the first
// question.
async function chAiWarm(ai) {
  if (ai.provider !== 'local') return;
  const c = ai.local;
  const headers = { ...CH_JSON };
  if (c.key) headers.authorization = `Bearer ${c.key}`;
  await chAiFetch('local', `${chLocalBase(c.url)}/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ model: c.model, messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1, reasoning_effort: 'none' }),
  }, { timeoutMs: 180000 });
}

// Models sometimes wrap JSON in a code fence or a sentence.
function chParseJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch (e) { /* try the outermost object */ }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a !== -1 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* not JSON */ } }
  return null;
}
