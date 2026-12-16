// Call Helper — speech to text with Chrome's built-in Web Speech API.
//
// By default Chrome sends the audio to Google. Its on-device mode
// (`processLocally`, Chrome 139+) downloads a language pack once and then
// keeps the audio on this computer; with `local` set we use only that, and
// refuse to start rather than fall back to Google.
//
// Unknown until tested (Phase 0): whether `start(track)` really transcribes
// the call tab's audio. A Chrome that doesn't support it may ignore the track
// and listen to the default microphone instead, without any error.

const ChSR = self.SpeechRecognition || self.webkitSpeechRecognition || null;

async function chSpeechLocalStatus(lang) {
  if (!ChSR) return 'no Web Speech API in this browser';
  try {
    if (typeof ChSR.available === 'function') return await ChSR.available({ langs: [lang], processLocally: true });
    if (typeof ChSR.availableOnDevice === 'function') return await ChSR.availableOnDevice(lang);
  } catch (e) {
    return `check failed: ${e.message}`;
  }
  return 'no on-device mode in this Chrome';
}

async function chSpeechInstall(lang) {
  if (ChSR && typeof ChSR.install === 'function') return ChSR.install({ langs: [lang], processLocally: true });
  if (ChSR && typeof ChSR.installOnDevice === 'function') return ChSR.installOnDevice(lang);
  throw new Error('this Chrome has no way to download speech languages');
}

// Errors after which retrying is pointless.
const CH_SPEECH_FATAL = ['not-allowed', 'service-not-allowed', 'language-not-supported', 'network', 'audio-capture'];

class ChTranscriber {
  constructor({ lang, local, track, onPartial, onFinal, onError }) {
    Object.assign(this, { lang, local, track: track || null, onPartial, onFinal, onError });
    this.running = false;
    this.rec = null;
  }

  start() {
    this.running = true;
    this.begin();
  }

  begin() {
    // If Chrome won't run two transcriptions at once (mic and call), the two
    // would stop each other forever; give up on this one instead.
    const t = Date.now();
    this.begins = (this.begins || []).filter((b) => t - b < 15000);
    this.begins.push(t);
    if (this.begins.length > 6) {
      this.running = false;
      this.onError('kept stopping, maybe because another transcription is running at the same time; stopped');
      return;
    }
    const r = new ChSR();
    r.lang = this.lang;
    r.continuous = true;
    r.interimResults = true;
    if (this.local) {
      if (!('processLocally' in r)) {
        this.running = false;
        this.onError('this Chrome has no on-device mode, so it was not started (nothing sent to Google)');
        return;
      }
      r.processLocally = true;
    }
    r.onresult = (e) => {
      let partial = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) this.onFinal(res[0].transcript.trim());
        else partial += res[0].transcript;
      }
      this.onPartial(partial.trim());
    };
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      this.onError(e.error + (e.message ? `: ${e.message}` : ''));
      if (CH_SPEECH_FATAL.includes(e.error)) this.running = false;
    };
    // Chrome ends continuous recognition now and then; carry on.
    r.onend = () => { if (this.running) setTimeout(() => { if (this.running) this.begin(); }, 250); };
    this.rec = r;
    try {
      if (this.track) r.start(this.track); else r.start();
    } catch (e) {
      this.running = false;
      this.onError(`start failed: ${e.message}`);
    }
  }

  stop() {
    this.running = false;
    try { if (this.rec) this.rec.stop(); } catch (e) { /* already stopped */ }
  }
}
