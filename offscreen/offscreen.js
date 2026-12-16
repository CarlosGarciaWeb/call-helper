// Call Helper — the hidden background page (offscreen document).
//
// Where the real extension will listen during a session: it keeps running
// when the side panel or the lab is closed. Phase 0 checks that the mic, the
// call tab's audio and speech-to-text all work from here, and reports to the
// lab with runtime messages.

let ctx = null;

function send(who, kind, data = {}) {
  chrome.runtime.sendMessage({ target: 'lab', who, kind, ...data }).catch(() => { /* lab closed */ });
}

function watch(who, stream, passthrough, o) {
  let n = 0;
  chWatchStream(ctx, stream, {
    passthrough,
    hangMs: o.hangMs,
    // 10 level updates a second is plenty for a meter, and spares messaging.
    onLevel: (db, speaking, threshold) => { if (++n % 5 === 0) send(who, 'level', { db, speaking, threshold }); },
    onStart: () => send(who, 'start'),
    onEnd: (seg) => send(who, 'end', { seg }),
    onBlip: () => send(who, 'blip'),
    onEnded: () => send(who, 'info', { text: 'the audio track ended' }),
  });
}

function transcribe(who, track, o) {
  const t = new ChTranscriber({
    lang: o.lang,
    local: o.local,
    track,
    onPartial: (text) => send(who, 'partial', { text }),
    onFinal: (text) => send(who, 'final', { text }),
    onError: (m) => send(who, 'info', { text: `speech error: ${m}` }),
  });
  t.start();
  send(who, 'info', { text: `speech started${track ? ', fed the call-audio track' : ', default mic'}` });
}

async function start(o) {
  ctx = await chAudioContext(ctx);
  send('', 'info', { text: `audio context is ${ctx.state}` });
  try {
    const mic = await navigator.mediaDevices.getUserMedia({
      // autoGainControl off: the call app owns the mic volume (see lab.js).
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    });
    watch('me', mic, false, o);
    send('me', 'info', { text: 'mic on in the background page' });
    if (o.transcribe) transcribe('me', null, o);
  } catch (e) {
    send('me', 'info', { text: `mic failed in the background page: ${e.name}: ${e.message}` });
  }
  if (!o.streamId) return;
  try {
    const tab = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: o.streamId } },
    });
    watch('them', tab, true, o);
    send('them', 'info', { text: 'call tab captured in the background page, played back so you still hear it' });
    if (o.transcribe) transcribe('them', tab.getAudioTracks()[0], o);
  } catch (e) {
    send('them', 'info', { text: `tab capture failed in the background page: ${e.name}: ${e.message}` });
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return undefined;
  if (msg.type === 'START') {
    start(msg).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  return undefined;
});
