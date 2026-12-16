// Call Helper — service worker.
//
// Opens the side panel from the toolbar icon, remembering which tab the icon
// was clicked on (capturing a tab's audio without Chrome's picker only works
// on such a tab). Runs the hidden background page (offscreen document) where
// a session listens, because a service worker can't hold audio. Passes
// hotkeys to the session. The Phase 0 lab uses the same background page.

importScripts('shared/ai.js', 'shared/store.js', 'shared/text.js', 'shared/bridge.js', 'shared/demotraining.js');

// Keep the "no Origin header to the local AI" rule (see chAiOriginRule) in
// step with the saved settings; session rules are gone after a restart.
chSettings().then((s) => chAiOriginRule(s.ai));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) chSettings().then((s) => chAiOriginRule(s.ai));
});

// ---------- Demo Training (see shared/bridge.js) ----------

// Demo Training moved to another step: move the session to that section.
// The engine ignores step ids that aren't in its playbook, so a session on
// another plan (or none) is unaffected.
async function followDemoTraining(playback) {
  await chrome.storage.session.set({ dtPlayback: playback });
  if (playback && playback.stepId && (await sessionRunning())) {
    chrome.runtime.sendMessage({ target: 'engine', type: 'CHAPTER', id: playback.stepId }).catch(() => {});
  }
}

// Checklist lines ("[ ]" in a step's notes) are must-cover items here, with
// ids from bridgeCheckId. Both ways: a box ticked in Demo Training covers the
// item, and an item covered here (heard, or ticked) ticks the box there.
// `dtCovered` is what the engine last said, so each side only hears changes.
let dtCovered = null;

async function syncChecksFromDemoTraining(state) {
  const p = state && state.playing;
  if (!p || !(await offscreenOpen())) return;
  // Only a session started from this very tour: never tick items into a
  // session on another plan.
  const r = await chrome.runtime.sendMessage({ target: 'engine', type: 'SNAPSHOT' }).catch(() => null);
  const src = r && r.session && r.session.playbook && r.session.playbook.source;
  if (!src || src.tourId !== p.tourId) return;
  const covered = dtCovered || r.session.covered || {};
  Object.entries(p.checks || {}).forEach(([stepId, list]) => {
    list.forEach((on, n) => {
      const id = bridgeCheckId(stepId, n);
      if (!!covered[id] === !!on) return;
      chrome.runtime.sendMessage({ target: 'engine', type: 'COVER', itemId: id, on: !!on }).catch(() => {});
    });
  });
}

function syncChecksToDemoTraining(covered) {
  const before = dtCovered || {};
  dtCovered = covered || {};
  const ids = new Set([...Object.keys(before), ...Object.keys(dtCovered)]);
  ids.forEach((id) => {
    const at = bridgeParseCheckId(id);
    if (!at || !!before[id] === !!dtCovered[id]) return;
    chDtAction('tickCheck', { stepId: at.stepId, n: at.n, on: !!dtCovered[id] });
  });
}

async function onDemoTrainingState(state) {
  if (!state || typeof state !== 'object') return;
  await chrome.storage.session.set({ dtState: state });
  await followDemoTraining(chDtPlaybackOf(state));
  syncChecksFromDemoTraining(state);
}

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (!BRIDGE.demoTrainingIds.includes(sender.id) || !msg) return undefined;
  switch (msg.type) {
    case 'STATE':
      onDemoTrainingState(msg.state);
      sendResponse({ ok: true });
      break;
    // Demo Training checking we're here. `embed` is the page it may show at
    // the bottom of its own side panel (see web_accessible_resources): this
    // same panel, run by this extension, so nothing is rebuilt over there.
    case 'PING':
      sendResponse({ ok: true, app: 'call-helper', version: chrome.runtime.getManifest().version, protocol: BRIDGE.protocol, embed: BRIDGE.embedPath });
      break;
    default:
      sendResponse({ ok: false, error: `Unknown request ${msg.type}` });
  }
  return undefined;
});

// The engine's coverage changes, on their way to the panel.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.target === 'panel' && msg.type === 'covered') syncChecksToDemoTraining(msg.covered);
  if (msg && msg.target === 'panel' && msg.type === 'ended') dtCovered = null;
  return undefined;
});

const OFFSCREEN_URL = 'offscreen/offscreen.html';
const OWN_PAGES = chrome.runtime.getURL('');

chrome.action.onClicked.addListener((tab) => {
  // Must be called straight from the click, before anything is awaited.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  if (!(tab.url || '').startsWith(OWN_PAGES) && /^https?:/.test(tab.url || '')) {
    chrome.storage.session.set({ invokedTabId: tab.id });
    chrome.runtime.sendMessage({ target: 'lab', kind: 'invoked', tabId: tab.id }).catch(() => {});
  }
});

async function offscreenOpen() {
  const found = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return found.length > 0;
}

async function offscreenEnsure() {
  if (await offscreenOpen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Listen to the microphone and the call tab during a session.',
  });
}

async function offscreenClose() {
  if (await offscreenOpen()) await chrome.offscreen.closeDocument();
}

async function sessionRunning() {
  if (!(await offscreenOpen())) return false;
  const r = await chrome.runtime.sendMessage({ target: 'engine', type: 'SNAPSHOT' }).catch(() => null);
  return !!(r && r.session);
}

// Fails unless the icon was clicked on that tab: Chrome's rule for capturing
// a tab without showing the picker.
async function streamIdFor(tabId) {
  try {
    return await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (e) {
    throw new Error(`Can't listen to that tab yet: go to it, click the Call Helper icon there, and start again. (${e.message})`);
  }
}

async function handle(msg) {
  switch (msg.type) {
    case 'SESSION_START': {
      const settings = await chSettings();
      let playbook;
      if (String(msg.playbookId || '').startsWith(CH_DT_PREFIX)) {
        const tour = await chDtTour(msg.playbookId.slice(CH_DT_PREFIX.length));
        if (!tour) return { ok: false, error: 'Demo Training didn\'t send that tour. Is it still installed and enabled?' };
        playbook = chPlaybookFromTour(tour);
      } else {
        playbook = msg.playbookId ? (await chPlaybooks())[msg.playbookId] : chBlankPlaybook();
      }
      if (!playbook) return { ok: false, error: 'That playbook no longer exists.' };
      await offscreenEnsure();
      const streamId = msg.tabId ? await streamIdFor(msg.tabId) : null;
      const res = await chrome.runtime.sendMessage({ target: 'engine', type: 'START', settings, playbook, streamId });
      if (!res || !res.ok) await offscreenClose();
      // A tour that's already playing: start on the step it's showing.
      else if (playbook.source) {
        dtCovered = {};
        const state = await chDtState();
        await followDemoTraining(chDtPlaybackOf(state));
        syncChecksFromDemoTraining(state);
      }
      return res || { ok: false, error: 'The background page did not answer.' };
    }
    case 'SESSION_STOP': {
      const res = await chrome.runtime.sendMessage({ target: 'engine', type: 'STOP' }).catch(() => null);
      await offscreenClose();
      return res || { ok: true };
    }
    // Phase 0 lab.
    case 'OFF_START': {
      if (await sessionRunning()) return { ok: false, error: 'A session is running; stop it first.' };
      await offscreenEnsure();
      const streamId = msg.tabId ? await chrome.tabCapture.getMediaStreamId({ targetTabId: msg.tabId }) : null;
      const res = await chrome.runtime.sendMessage({
        target: 'offscreen', type: 'START', streamId,
        lang: msg.lang, local: msg.local, hangMs: msg.hangMs, transcribe: msg.transcribe,
      });
      return res || { ok: true };
    }
    case 'OFF_STOP':
      if (await sessionRunning()) return { ok: false, error: 'A session is running; stop it from the side panel.' };
      await offscreenClose();
      return { ok: true };
    default:
      return { ok: false, error: `unknown message ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'background') return undefined;
  handle(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: e.message || String(e) }));
  return true;
});

const COMMANDS = {
  ask: { type: 'ASK' },
  'next-chapter': { type: 'CHAPTER', delta: 1 },
  mark: { type: 'MARK' },
};

chrome.commands.onCommand.addListener(async (command) => {
  if (!COMMANDS[command] || !(await offscreenOpen())) return;
  chrome.runtime.sendMessage({ target: 'engine', ...COMMANDS[command] }).catch(() => {});
});
