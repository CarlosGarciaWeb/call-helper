// Call Helper — Phase 0 lab: audio and speech.
//
// A test bench, not the product. It checks what the real extension depends on
// before anything is built on top of it (PLAN.md, Phase 0). Everything stays
// in this browser. The report holds settings, timings and errors, never what
// anyone said: transcripts appear on screen only.

const $ = (sel) => document.querySelector(sel);
const T0 = performance.now();
const secs = (ms) => (ms / 1000).toFixed(1);
const stamp = (t = performance.now()) => `${secs(t - T0)}s`;
const wordCount = (s) => (String(s || '').trim() ? String(s).trim().split(/\s+/).length : 0);
const LABEL = { me: 'Me', them: 'Them' };

const reportLines = [];
function report(area, msg) {
  reportLines.push(`[${stamp().padStart(7)}] ${area}: ${msg}`);
  const box = $('#report');
  box.value = reportLines.join('\n');
  box.scrollTop = box.scrollHeight;
}

async function saveLab(patch) {
  const { lab: saved } = await chrome.storage.local.get('lab');
  await chrome.storage.local.set({ lab: Object.assign({}, saved, patch) });
}

const lab = {
  ctx: null,
  hangMs: 900,
  watch: { me: null, them: null }, // chWatchStream() results on this page
  text: { me: null, them: null }, // ChTranscriber on this page
};

// ---------- meters and turns ----------

function meter(prefix) {
  const bar = $(`#${prefix}-bar`);
  const thr = $(`#${prefix}-thr`);
  const state = $(`#${prefix}-state`);
  const pct = (db) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  return {
    level(db, speaking, threshold) {
      bar.style.width = `${pct(db)}%`;
      bar.classList.toggle('talking', speaking);
      thr.style.left = `${pct(20 * Math.log10(threshold))}%`;
    },
    state(s) { state.textContent = s; },
    reset() {
      bar.style.width = '0';
      bar.classList.remove('talking');
      state.textContent = 'off';
    },
  };
}

const meters = { me: meter('me'), them: meter('them'), offme: meter('off-me'), offthem: meter('off-them') };

function turnEnded(who, seg, where) {
  if (where === 'page') {
    const li = document.createElement('li');
    li.textContent = `at ${stamp(seg.start)}, ${secs(seg.ms)}s long`;
    $(`#${who}-segs`).prepend(li);
  }
  const li = document.createElement('li');
  li.className = who;
  const name = document.createElement('b');
  name.textContent = LABEL[who];
  const act = document.createElement('span');
  act.className = 'act';
  act.textContent = who === 'them' ? 'would ask the AI now' : 'would check whether to suggest a question';
  li.append(name, ` spoke ${secs(seg.ms)}s${where === 'background' ? ' (background)' : ''}, then paused → `, act);
  $('#turns').prepend(li);
  report(`turn:${who}${where === 'background' ? ':bg' : ''}`, `${secs(seg.ms)}s`);
}

// ---------- sources on this page ----------

async function watchOnPage(who, stream, passthrough) {
  lab.ctx = await chAudioContext(lab.ctx);
  if (lab.ctx.state !== 'running') report(who, `audio context is ${lab.ctx.state}`);
  const m = meters[who];
  lab.watch[who] = chWatchStream(lab.ctx, stream, {
    passthrough,
    hangMs: lab.hangMs,
    onLevel: m.level,
    onStart: () => m.state('talking…'),
    onEnd: (seg) => { m.state('quiet'); turnEnded(who, seg, 'page'); },
    onBlip: () => m.state('quiet'),
    onEnded: () => { report(who, 'the audio track ended (sharing stopped?)'); stopSource(who); },
  });
  m.state('quiet');
  $(`#${who}-stop`).disabled = false;
  if ($(`#${who}-transcribe`).checked) startTranscriber(who);
}

function stopSource(who) {
  stopTranscriber(who);
  if (lab.watch[who]) {
    lab.watch[who].stop();
    lab.watch[who] = null;
  }
  meters[who].reset();
  $(`#${who}-stop`).disabled = true;
}

async function listMics() {
  const sel = $('#me-device');
  const keep = sel.value;
  const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  sel.innerHTML = '<option value="">Default</option>';
  mics.forEach((d) => {
    if (d.deviceId === 'default' || !d.deviceId) return;
    const o = document.createElement('option');
    o.value = d.deviceId;
    o.textContent = d.label || 'Microphone';
    sel.append(o);
  });
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
}

$('#me-start').addEventListener('click', async () => {
  stopSource('me');
  try {
    const deviceId = $('#me-device').value;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: true,
        noiseSuppression: true,
        // Never adjust the mic volume: the call app (Meet, Zoom, Teams) does
        // that, and two programs moving it would fight.
        autoGainControl: false,
      },
    });
    await watchOnPage('me', stream, false);
    report('me', `mic on (${deviceId ? 'chosen mic' : 'default mic'})`);
    await listMics();
  } catch (e) {
    report('me', `mic failed: ${e.name}: ${e.message}`);
  }
});
$('#me-stop').addEventListener('click', () => { stopSource('me'); report('me', 'stopped'); });

// A: Chrome's own "share a tab" picker — the way meeting apps do it.
$('#them-share').addEventListener('click', async () => {
  stopSource('them');
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
      systemAudio: 'include',
      surfaceSwitching: 'include',
    });
    const video = stream.getVideoTracks()[0];
    const surface = (video && video.getSettings().displaySurface) || 'unknown';
    const audio = stream.getAudioTracks();
    if (!audio.length) {
      stream.getTracks().forEach((t) => t.stop());
      report('them', `A: shared a ${surface} but no audio came with it (pick a tab, keep "Also share tab audio" on)`);
      return;
    }
    if ($('#them-dropvideo').checked && video) video.stop();
    await watchOnPage('them', new MediaStream(audio), false);
    report('them', `A: picker works, shared a ${surface} with audio${$('#them-dropvideo').checked ? ', video dropped' : ''}`);
  } catch (e) {
    report('them', `A: share failed: ${e.name}: ${e.message}`);
  }
});

// B: no picker. Needs the icon clicked on the target tab first.
$('#them-capture').addEventListener('click', async () => {
  stopSource('them');
  const targetTabId = Number($('#them-tab').value);
  if (!targetTabId) { report('them', 'B: no tab chosen'); return; }
  try {
    const self = await chrome.tabs.getCurrent();
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId, consumerTabId: self.id });
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    });
    await watchOnPage('them', stream, true);
    report('them', 'B: tab captured without the picker, played back so you still hear it');
  } catch (e) {
    report('them', `B: capture failed: ${e.message || e}`);
  }
});
$('#them-stop').addEventListener('click', () => { stopSource('them'); report('them', 'stopped'); });

async function listTabs(preferId) {
  const sel = $('#them-tab');
  const self = await chrome.tabs.getCurrent();
  const { invokedTabId } = await chrome.storage.session.get('invokedTabId');
  const want = preferId || Number(sel.value) || invokedTabId || null;
  const tabs = (await chrome.tabs.query({})).filter((t) => t.id !== self.id && /^https?:/.test(t.url || ''));
  sel.innerHTML = '';
  tabs.forEach((t) => {
    let host = '';
    try { host = new URL(t.url).host; } catch (e) { /* keep blank */ }
    const o = document.createElement('option');
    o.value = String(t.id);
    o.textContent = `${t.id === invokedTabId ? '★ ' : ''}${(t.title || host).slice(0, 60)} · ${host}`;
    sel.append(o);
  });
  if (want && tabs.some((t) => t.id === want)) sel.value = String(want);
}
$('#them-refresh').addEventListener('click', () => listTabs());

// ---------- speech ----------

function startTranscriber(who) {
  stopTranscriber(who);
  if (!ChSR) { report(`speech:${who}`, 'no Web Speech API here'); return; }
  let track = null;
  if (who === 'them') {
    if (!lab.watch.them) return;
    track = lab.watch.them.stream.getAudioTracks()[0];
  }
  const lang = $('#sp-lang').value;
  const local = $('#sp-local').checked;
  const box = $(`#${who}-text`);
  const partial = $(`#${who}-partial`);
  const t = new ChTranscriber({
    lang,
    local,
    track,
    onPartial: (s) => { partial.textContent = s; },
    onFinal: (s) => {
      const p = document.createElement('p');
      p.textContent = s;
      box.append(p);
      box.scrollTop = box.scrollHeight;
      partial.textContent = '';
      report(`speech:${who}`, `line done, ${wordCount(s)} words`);
    },
    onError: (m) => report(`speech:${who}`, `error: ${m}`),
  });
  lab.text[who] = t;
  t.start();
  report(`speech:${who}`, `started, ${lang}, ${local ? 'this computer only' : 'Google allowed'}, ${track ? 'fed the call-audio track' : 'default mic'}`);
}

function stopTranscriber(who) {
  if (!lab.text[who]) return;
  lab.text[who].stop();
  lab.text[who] = null;
}

['me', 'them'].forEach((who) => {
  $(`#${who}-transcribe`).addEventListener('change', (e) => {
    if (e.target.checked && lab.watch[who]) startTranscriber(who);
    else stopTranscriber(who);
  });
});

async function refreshSpeechStatus() {
  const lang = $('#sp-lang').value;
  const status = await chSpeechLocalStatus(lang);
  $('#sp-status').textContent = status;
  $('#sp-install').hidden = status !== 'downloadable';
  report('speech', `on-device ${lang}: ${status}`);
}

$('#sp-lang').addEventListener('change', async () => {
  await saveLab({ lang: $('#sp-lang').value });
  await refreshSpeechStatus();
});
$('#sp-local').addEventListener('change', () => report('speech', `this computer only: ${$('#sp-local').checked}`));
$('#sp-install').addEventListener('click', async () => {
  const lang = $('#sp-lang').value;
  $('#sp-status').textContent = 'downloading…';
  const t = performance.now();
  try {
    const ok = await chSpeechInstall(lang);
    report('speech', `download of ${lang} ${ok === false ? 'refused' : 'finished'} in ${secs(performance.now() - t)}s`);
  } catch (e) {
    report('speech', `download failed: ${e.message}`);
  }
  await refreshSpeechStatus();
});

$('#hang').addEventListener('input', (e) => {
  lab.hangMs = Number(e.target.value);
  $('#hang-val').textContent = `${lab.hangMs} ms`;
  Object.values(lab.watch).forEach((w) => { if (w) w.vad.hangMs = lab.hangMs; });
});
$('#hang').addEventListener('change', () => report('vad', `pause that ends a turn: ${lab.hangMs} ms`));

// ---------- the hidden background page ----------

$('#off-start').addEventListener('click', async () => {
  const tabId = $('#off-tab').checked ? Number($('#them-tab').value) || null : null;
  const transcribe = $('#off-transcribe').checked;
  ['me', 'them'].forEach((w) => { $(`#off-${w}-text`).textContent = ''; });
  const res = await chrome.runtime.sendMessage({
    target: 'background', type: 'OFF_START', tabId, transcribe,
    lang: $('#sp-lang').value, local: $('#sp-local').checked, hangMs: lab.hangMs,
  });
  if (res && res.ok) report('background', `started (${tabId ? 'mic + call tab' : 'mic only'}${transcribe ? ', transcribing' : ''})`);
  else report('background', `could not start: ${res ? res.error : 'no answer'}`);
});

$('#off-stop').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ target: 'background', type: 'OFF_STOP' });
  meters.offme.reset();
  meters.offthem.reset();
  report('background', 'stopped');
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.target !== 'lab') return undefined;
  if (msg.kind === 'invoked') {
    listTabs(msg.tabId);
    report('them', 'icon clicked on a tab; it is now chosen in 2B');
    return undefined;
  }
  const m = meters[`off${msg.who}`];
  switch (msg.kind) {
    case 'level': if (m) m.level(msg.db, msg.speaking, msg.threshold); break;
    case 'start': if (m) m.state('talking…'); break;
    case 'blip': if (m) m.state('quiet'); break;
    case 'end':
      if (m) m.state('quiet');
      turnEnded(msg.who, msg.seg, 'background');
      break;
    case 'partial': $(`#off-${msg.who}-partial`).textContent = msg.text; break;
    case 'final': {
      const p = document.createElement('p');
      p.textContent = msg.text;
      $(`#off-${msg.who}-text`).append(p);
      $(`#off-${msg.who}-partial`).textContent = '';
      report(`speech:${msg.who}:bg`, `line done, ${wordCount(msg.text)} words`);
      break;
    }
    default: report(`background${msg.who ? `:${msg.who}` : ''}`, msg.text);
  }
  return undefined;
});

// ---------- report ----------

$('#copy-report').addEventListener('click', async () => {
  await navigator.clipboard.writeText(`Call Helper Phase 0 report\n${$('#env').textContent}\n\n${reportLines.join('\n')}`);
  $('#copied').textContent = 'Copied.';
  setTimeout(() => { $('#copied').textContent = ''; }, 2000);
});

async function showEnv() {
  const chrome_ = (navigator.userAgent.match(/Chrome\/([\d.]+)/) || [])[1] || '?';
  let brave = false;
  try { brave = !!(navigator.brave && await navigator.brave.isBrave()); } catch (e) { /* not Brave */ }
  const os = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform;
  const speech = !ChSR ? 'none' : self.SpeechRecognition ? 'SpeechRecognition' : 'webkitSpeechRecognition only';
  const line = `${brave ? 'Brave' : 'Chrome'} ${chrome_} on ${os} · Web Speech: ${speech}`;
  $('#env').textContent = line;
  report('env', line);
}

document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('.ext-id').forEach((el) => { el.textContent = chrome.runtime.id; });
  await showEnv();
  const { lab: saved = {} } = await chrome.storage.local.get('lab');
  if (saved.lang) $('#sp-lang').value = saved.lang;
  await refreshSpeechStatus();
  await listTabs();
  try { await listMics(); } catch (e) { /* labels appear after the mic is allowed */ }
  olInit(saved);
});
