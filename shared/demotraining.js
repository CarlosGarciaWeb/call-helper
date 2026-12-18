// Call Helper — the Demo Training connection.
//
// Demo Training (a separate extension) builds guided tours: steps on real
// pages, each with what to say. When it's installed in this Chrome, Call
// Helper can use a tour as its plan for a call: every step becomes a section,
// its text becomes a card, and when the presenter presses Next there, Call
// Helper moves to the same section. Without Demo Training nothing here runs
// and Call Helper works on its own playbooks.
//
// Messages go straight between the two extensions (chrome.runtime
// sendMessage with an extension ID); nothing leaves the browser.
//
// How the two talk, and both extensions' IDs, are in shared/bridge.js (the
// same file in both extensions; load it before this one). Demo Training sends
// a snapshot (BRIDGE STATE) whenever its tours, the playing step or the
// checklist ticks change; this side keeps the latest in session storage as
// `dtState` and can ask for it (GET_STATE) or for one tour (GET_TOUR).
//
// Embedding: Demo Training may show this extension's own side panel page
// (BRIDGE.embedPath) in a strip at the bottom of its side panel, so you see
// both while presenting; Chrome shows only one side panel at a time. The page
// runs as Call Helper, with its own storage and engine; Demo Training only
// gives it room. The manifest lets only Demo Training's IDs frame it. The page
// asks for more room with window.postMessage({type: 'ch-expand'}) to its parent.

// Playbook ids for tours look like "dt:<tourId>" so they never clash with
// the user's own playbooks.
const CH_DT_PREFIX = 'dt:';

// The panel page, when Demo Training is showing it inside its own panel.
function chDtEmbedded() {
  if (typeof location === 'undefined' || new URLSearchParams(location.search).get('embed') !== 'dt') return false;
  const parent = location.ancestorOrigins && location.ancestorOrigins[0];
  return !!parent && BRIDGE.demoTrainingIds.some((id) => parent === `chrome-extension://${id}`);
}

// Ask Demo Training; null when it isn't installed or doesn't answer.
async function chDt(msg, timeoutMs = 2000) {
  for (const id of BRIDGE.demoTrainingIds) {
    try {
      const res = await Promise.race([
        chrome.runtime.sendMessage(id, msg),
        new Promise((resolve) => { setTimeout(() => resolve(null), timeoutMs); }),
      ]);
      if (res && res.ok) return res;
    } catch (e) { /* not installed, or no listener */ }
  }
  return null;
}

// The latest snapshot: fresh from Demo Training, else the last one it sent.
async function chDtState() {
  const res = await chDt({ type: 'GET_STATE' });
  if (res && res.state) return res.state;
  return (await chrome.storage.session.get('dtState')).dtState || null;
}

// A fresh snapshot, or null when Demo Training doesn't answer (not
// installed, switched off): unlike chDtState, never an old one.
async function chDtFreshState() {
  const res = await chDt({ type: 'GET_STATE' });
  return res && res.state ? res.state : null;
}

// The tour open in Demo Training's panel (snapshot field `open`, newer
// Demo Training only): {tourId, tourName}, or null.
function chDtOpenOf(state) {
  return state && state.open && typeof state.open.tourId === 'string' ? state.open : null;
}

// Play a tour in Demo Training, in a new tab. Only after the person agreed;
// null when this Demo Training can't (older version).
async function chDtPlayTour(tourId) {
  return chDtAction('playTour', { tourId, stepIndex: 0 });
}

// This page inside Demo Training's panel: tell the background which window,
// so a click on the toolbar icon marks the call tab without swapping
// Demo Training's panel for this one. Reconnects if the background restarts.
function chDtEmbedConnect() {
  const port = chrome.runtime.connect({ name: 'ch-embed' });
  chrome.windows.getCurrent().then((w) => port.postMessage({ windowId: w.id }), () => {});
  port.onDisconnect.addListener(() => { setTimeout(chDtEmbedConnect, 1000); });
}

async function chDtTours() {
  const res = await chDt({ type: 'GET_STATE' });
  return res && res.state ? res.state.tours || [] : null;
}

async function chDtTour(tourId) {
  const res = await chDt({ type: 'GET_TOUR', tourId });
  return res ? res.tour : null;
}

// The step Demo Training is showing: {tourId, tourName, stepIndex, stepId,
// totalSteps}, or null.
function chDtPlaybackOf(state) {
  const p = state && state.playing;
  return p ? { tourId: p.tourId, tourName: p.tourName, stepIndex: p.stepIndex, stepId: p.stepId, totalSteps: p.totalSteps } : null;
}

async function chDtPlayback() {
  return chDtPlaybackOf(await chDtState());
}

// Actions (BRIDGE.actions) are only asked for if this Demo Training says it
// does them: an older or newer one just doesn't get asked.
let chDtActionsSeen = { at: 0, list: [] };
async function chDtCan(name) {
  if (Date.now() - chDtActionsSeen.at > 30000) {
    const res = await chDt({ type: 'PING', protocol: BRIDGE.protocol });
    chDtActionsSeen = { at: Date.now(), list: (res && Array.isArray(res.actions)) ? res.actions : [] };
  }
  return chDtActionsSeen.list.includes(name);
}

async function chDtAction(name, args) {
  if (!(await chDtCan(name))) return null;
  return chDt({ type: 'ACTION', name, args });
}

// Tour titles are often the text of the picked element, run together
// ("Sessions160 sessions1d7d30d90d"). Then the first line of what to say
// names the step better ("This is the Sessions view page." → "Sessions view page").
function chDtStepTitle(step, i) {
  const t = String(step.title || '').trim();
  if (t && t.length <= 48 && !/[a-z][A-Z]|[A-Za-z]\d{2,}/.test(t)) return t;
  const first = String(step.body || step.notes || '').split('\n').map((l) => l.trim())
    .find((l) => l && !/^[A-Z][A-Z ()—-]+:/.test(l)) || '';
  const sentence = first.replace(/^["“]/, '').split(/(?<=[.!?])\s|\s[—–-]\s/)[0]
    .replace(/^(over here is|here is|here's|this is|these are|this|the)\s+(the\s+|a\s+|an\s+)?/i, '')
    .replace(/[.!?:,]+$/, '');
  const words = sentence.split(/\s+/).filter(Boolean);
  if (!words.length) return `Step ${i + 1}`;
  const short = words.slice(0, 6).join(' ');
  return short.charAt(0).toUpperCase() + short.slice(1) + (words.length > 6 ? '…' : '');
}

// Lines the tour author flagged ("DO NOT RUSH", "SAY THIS EARLY", "MUST
// COVER"…) become reminders, ticked when it's heard. The rest of a step is
// context, not a checklist: 17 reminders for 17 steps would be noise.
const CH_DT_FLAG = /\b(DO NOT RUSH|DON'T RUSH|SAY THIS EARLY|MUST (COVER|SAY|ASK)|KEY (POINT|PRODUCT CAPABILITY)|DON'T SKIP|DO NOT SKIP)\b/;

function chDtFlagged(step) {
  const text = [step.body, step.notes].filter(Boolean).join('\n');
  const m = CH_DT_FLAG.exec(text);
  if (!m) return null;
  const after = text.slice(m.index);
  const quote = /["“]([^"”]{12,})["”]/.exec(after);
  const line = quote ? quote[1] : after.split('\n').slice(1).find((l) => l.trim()) || '';
  const sentence = line.split(/(?<=[.!?])\s/)[0].trim();
  return sentence ? chClipWords(sentence, 16) : null;
}

function chPlaybookFromTour(tour) {
  const steps = tour.steps || [];
  const ctx = tour.aiContext || {};
  const agenda = steps.map((st, i) => ({ id: st.id, title: chDtStepTitle(st, i), minutes: 0 }));
  const cards = steps.map((st, i) => ({
    id: `dtc-${st.id}`,
    title: agenda[i].title,
    body: [st.body, st.notes].map((x) => String(x || '').trim()).filter(Boolean).join('\n\n'),
    keywords: '',
    chapterId: st.id,
  })).filter((c) => c.body);
  const mustCover = [];
  steps.forEach((st) => {
    const text = chDtFlagged(st);
    if (text) mustCover.push({ id: `dtm-${st.id}`, text, priority: 'high', chapterId: st.id, keywords: '' });
    // "[ ]" lines in the notes are what the presenter means to say or ask:
    // each is an item here, kept in step with the box in Demo Training.
    bridgeChecklist(st.notes).forEach((l) => {
      if (l.text) mustCover.push({ id: bridgeCheckId(st.id, l.n), text: l.text, priority: 'high', chapterId: st.id, keywords: '' });
    });
  });
  return {
    id: CH_DT_PREFIX + tour.id,
    name: tour.name || 'Demo Training tour',
    kind: 'demo',
    goal: [ctx.goal, ctx.audience && `Audience: ${ctx.audience}`].filter(Boolean).join(' '),
    agenda,
    mustCover,
    cards,
    source: { app: 'demo-training', tourId: tour.id },
    updatedAt: Date.now(),
  };
}
