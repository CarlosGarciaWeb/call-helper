// Call Helper — loudness on the audio thread.
//
// Reports the loudness (RMS) of its input every ~20 ms. It runs on the audio
// thread on purpose: during a call this extension's pages are out of view, and
// Chrome slows timers in hidden pages to once a second, which would make
// "they stopped talking" arrive a second late.

class ChLevel extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sum = 0;
    this.n = 0;
    this.every = Math.round(sampleRate * 0.02);
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) this.sum += ch[i] * ch[i];
      this.n += ch.length;
    } else {
      this.n += 128; // no input this block: count it as silence
    }
    if (this.n >= this.every) {
      this.port.postMessage(Math.sqrt(this.sum / this.n));
      this.sum = 0;
      this.n = 0;
    }
    return true;
  }
}

registerProcessor('ch-level', ChLevel);
