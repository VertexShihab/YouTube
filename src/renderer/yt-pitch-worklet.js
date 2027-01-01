// Pitch shifter AudioWorklet (NewPipe pitch control, WebView path).
//
// WSOLA granular pitch shift: every HOP output samples a Hann-windowed
// grain of GRAIN samples is overlap-added; the grain's content is
// resampled by the pitch factor (so its pitch moves) while grain
// starts advance by HOP input samples (so tempo does not). Pitch
// 1.0 is a straight passthrough with no added latency. This is not
// ExoPlayer's Sonic processor — quality is voice-grade granular,
// with the slight chorus that implies; it exists so pitch is real
// and independent of playback speed instead of a preservesPitch
// fake.
//
// Loaded as its own file (script-src 'self') via
// ctx.audioWorklet.addModule("yt-pitch-worklet.js").

const GRAIN = 2048;
const HOP = 512;
const RING = 32768;
const MASK = RING - 1;
const OLA_LEN = GRAIN * 2;

class YtPitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "pitch", defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: "k-rate" }];
  }

  constructor() {
    super();
    this.ring = [new Float32Array(RING), new Float32Array(RING)];
    this.writePos = 0; // absolute input sample count
    this.readPos = -1; // absolute nominal grain start; -1 = unprimed
    this.ola = [new Float32Array(OLA_LEN), new Float32Array(OLA_LEN)];
    this.outPos = 0; // absolute output sample count (pitched timeline)
    this.nextGrainAt = 0; // outPos at which the next grain starts
    this.window = new Float32Array(GRAIN);
    for (let i = 0; i < GRAIN; i++) {
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / GRAIN);
    }
    this.lastPitch = 1;
    this.prevGrain = null; // mono resampled previous grain (WSOLA)
  }

  sample(ch, absPos) {
    // Linear interpolation over the ring; positions outside the
    // retained history read as silence.
    if (absPos < this.writePos - RING + GRAIN || absPos >= this.writePos) return 0;
    const i = Math.floor(absPos);
    const frac = absPos - i;
    const a = this.ring[ch][i & MASK];
    const b = this.ring[ch][(i + 1) & MASK];
    return a + (b - a) * frac;
  }

  addGrain(channels, pitch) {
    // WSOLA alignment: search a small offset around the nominal
    // grain start whose resampled head best continues the previous
    // grain's tail. Without it, overlapping grains phase-cancel
    // (measured: pitch-down RMS collapsed to 0.1, peak smeared).
    let offset = 0;
    if (this.prevGrain) {
      let best = -Infinity;
      const cmpLen = 512;
      for (let cand = -256; cand <= 256; cand += 2) {
        let corr = 0;
        for (let i = 0; i < cmpLen; i += 4) {
          corr += this.sample(0, this.readPos + cand + i * pitch) *
            this.prevGrain[HOP + i];
        }
        if (corr > best) { best = corr; offset = cand; }
      }
    }
    const start = this.readPos + offset;
    // Grain content spans GRAIN*pitch input samples squeezed or
    // stretched into GRAIN output samples starting at nextGrainAt.
    const mono = new Float32Array(GRAIN);
    for (let ch = 0; ch < channels; ch++) {
      const ola = this.ola[ch];
      for (let i = 0; i < GRAIN; i++) {
        const s = this.sample(ch, start + i * pitch);
        if (ch === 0) mono[i] = s;
        ola[(this.nextGrainAt + i) % OLA_LEN] += s * this.window[i] * 0.5;
      }
    }
    this.prevGrain = mono;
    this.readPos += HOP;
    this.nextGrainAt += HOP;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || !output.length) return true;
    const pitch = parameters.pitch[0] || 1;
    const frames = output[0].length;
    const inCh = input && input.length ? input.length : 0;

    // Always record input history so engaging pitch mid-stream has
    // grains to work from.
    for (let i = 0; i < frames; i++) {
      for (let ch = 0; ch < 2; ch++) {
        const src = inCh ? input[Math.min(ch, inCh - 1)] : null;
        this.ring[ch][(this.writePos + i) & MASK] = src ? src[i] : 0;
      }
    }
    this.writePos += frames;

    if (pitch === 1) {
      this.lastPitch = 1;
      this.readPos = -1;
      for (let ch = 0; ch < output.length; ch++) {
        const src = inCh ? input[Math.min(ch, inCh - 1)] : null;
        if (src) output[ch].set(src);
        else output[ch].fill(0);
      }
      return true;
    }

    if (this.readPos < 0 || this.lastPitch === 1) {
      // Prime: grains start far enough behind the write head that a
      // full grain (GRAIN*pitch input samples) is already recorded.
      // That distance is the added latency (~43-85 ms); it only
      // exists while pitch is engaged.
      this.readPos = this.writePos - Math.ceil(GRAIN * pitch) - HOP;
      for (const buf of this.ola) buf.fill(0);
      this.outPos = 0;
      this.nextGrainAt = 0;
      this.prevGrain = null;
    }
    this.lastPitch = pitch;

    const channels = Math.min(2, output.length);
    // Fill grains up to the end of this block.
    while (this.nextGrainAt < this.outPos + frames) {
      if (this.readPos + GRAIN * pitch >= this.writePos ||
          this.readPos < this.writePos - RING + GRAIN) {
        this.readPos = this.writePos - Math.ceil(GRAIN * pitch) - HOP;
      }
      this.addGrain(channels, pitch);
    }
    for (let i = 0; i < frames; i++) {
      const idx = (this.outPos + i) % OLA_LEN;
      for (let ch = 0; ch < output.length; ch++) {
        const buf = this.ola[Math.min(ch, 1)];
        output[ch][i] = buf[idx];
        if (ch === Math.min(ch, 1)) buf[idx] = 0;
      }
    }
    this.outPos += frames;
    return true;
  }
}

registerProcessor("yt-pitch", YtPitchProcessor);
