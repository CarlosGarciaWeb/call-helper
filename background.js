// Call Helper — service worker.
//
// Phase 0: opens the lab, remembers which tab the icon was clicked on (tab
// capture without Chrome's picker only works on such a tab), and runs the
// hidden background page (offscreen document) where the real extension will
// listen during a session, because a service worker can't hold audio.

const LAB_URL = chrome.runtime.getURL('lab/lab.html');
const OFFSCREEN_URL = 'offscreen/offscreen.html';

chrome.action.onClicked.addListener(async (tab) => {
  const onLab = (tab.url || '').startsWith(LAB_URL);
  if (!onLab) await chrome.storage.session.set({ invokedTabId: tab.id });
  const tabs = await chrome.tabs.query({});
  const lab = tabs.find((t) => (t.url || '').startsWith(LAB_URL));
  if (lab) {
    await chrome.tabs.update(lab.id, { active: true });
    await chrome.windows.update(lab.windowId, { focused: true });
    if (!onLab) chrome.runtime.sendMessage({ target: 'lab', kind: 'invoked', tabId: tab.id }).catch(() => {});
  } else {
    await chrome.tabs.create({ url: LAB_URL, index: tab.index + 1 });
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'background') return undefined;
  (async () => {
    try {
      if (msg.type === 'OFF_START') {
        await offscreenEnsure();
        let streamId = null;
        if (msg.tabId) {
          // Fails unless the icon was clicked on that tab: Chrome's rule for
          // capturing a tab without showing the picker.
          streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: msg.tabId });
        }
        const res = await chrome.runtime.sendMessage({
          target: 'offscreen', type: 'START', streamId,
          lang: msg.lang, local: msg.local, hangMs: msg.hangMs, transcribe: msg.transcribe,
        });
        sendResponse(res || { ok: true });
      } else if (msg.type === 'OFF_STOP') {
        if (await offscreenOpen()) await chrome.offscreen.closeDocument();
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, error: `unknown message ${msg.type}` });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e.message || String(e) });
    }
  })();
  return true;
});
