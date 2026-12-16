// Call Helper — audio: how loud a stream is, and where its turns start and end.
//
// One stream per speaker: the microphone is "me", the call tab is "them". So
// telling the speakers apart needs no model; each stream only has to be cut
// into turns. A turn ends after `hangMs` of quiet — that moment is when the
// extension may act (ask the AI, suggest a question).

const CH_WORKLET_URL = chrome.runtime.getURL('shared/level-worklet.js');
const CH_MIN_SPEECH_RMS = 0.01; // about -40 dBFS; quieter than this is never speech

async function chAudioContext(existing) {
  const ctx = existing || new AudioContext();
  if (!ctx.chWorklet) {
    await ctx.audioWorklet.addModule(CH_WORKLET_URL);
    ctx.chWorklet = true;
  }
  if (ctx.state !== 'running') {
    // resume() can wait forever when there's no audio output; don't let it
    // block a session from starting (the caller reports ctx.state).
    try { await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1500))]); } catch (e) { /* see above */ }
  }
  return ctx;
}

// Voice activity from loudness alone. The noise floor follows quiet quickly
// and noise slowly, so a fan or hum raises the bar over ~20 s but a word
// doesn't. Good enough to find turns; a model (Silero VAD) only if this isn't.
function chVad(opts = {}) {
  return {
    hangMs: opts.hangMs || 900,
    attackMs: opts.attackMs || 120,
    minSpeechMs: opts.minSpeechMs || 300,
    floor: 0.003,
    speaking: false,
    aboveSince: null,
    belowSince: null,
    startedAt: 0,
    push(rms, now) {
      if (!this.speaking) this.floor += (rms - this.floor) * (rms < this.floor ? 0.1 : 0.001);
      const threshold = Math.max(CH_MIN_SPEECH_RMS, this.floor * 3);
      const loud = rms > threshold;
      if (!this.speaking) {
        if (!loud) {
          this.aboveSince = null;
        } else {
          if (this.aboveSince === null) this.aboveSince = now;
          if (now - this.aboveSince >= this.attackMs) {
            this.speaking = true;
            this.startedAt = this.aboveSince;
            this.belowSince = null;
            if (opts.onStart) opts.onStart(this.startedAt);
          }
        }
      } else if (loud) {
        this.belowSince = null;
      } else {
        if (this.belowSince === null) this.belowSince = now;
        if (now - this.belowSince >= this.hangMs) {
          this.speaking = false;
          this.aboveSince = null;
          const seg = { start: this.startedAt, end: this.belowSince, ms: this.belowSince - this.startedAt };
          if (seg.ms >= this.minSpeechMs) { if (opts.onEnd) opts.onEnd(seg); } else if (opts.onBlip) opts.onBlip(seg);
        }
      }
      if (opts.onLevel) opts.onLevel(rms > 0 ? 20 * Math.log10(rms) : -100, this.speaking, threshold);
    },
  };
}

// Watch a stream: loudness and turns, and optionally play it out loud.
// Chrome's tab capture mutes the tab for the user; `passthrough` plays it
// back so they still hear the call.
function chWatchStream(ctx, stream, opts = {}) {
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'ch-level', { numberOfOutputs: 1 });
  const sink = ctx.createGain();
  sink.gain.value = 0; // keeps the worklet pulled by the graph, silently
  src.connect(node);
  node.connect(sink);
  sink.connect(ctx.destination);
  if (opts.passthrough) src.connect(ctx.destination);
  const vad = chVad(opts);
  node.port.onmessage = (e) => vad.push(e.data, performance.now());
  const track = stream.getAudioTracks()[0];
  const onEnded = () => { if (opts.onEnded) opts.onEnded(); };
  if (track) track.addEventListener('ended', onEnded);
  return {
    stream,
    vad,
    stop() {
      node.port.onmessage = null;
      if (track) track.removeEventListener('ended', onEnded);
      try { src.disconnect(); node.disconnect(); sink.disconnect(); } catch (e) { /* already gone */ }
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}
