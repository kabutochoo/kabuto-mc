// 96 BPM, four count-in beats followed by eight bars
const tau = 2 * Math.PI,
  beat = 0.625;
function music(t) {
  const n = Math.floor(t / beat),
    u = t - n * beat;
  if (n < 4)
    return 0.22 * Math.sin(tau * (n ? 880 : 1320) * u) * Math.exp(-u * 36);
  const bar = Math.floor((n - 4) / 4),
    i = n % 4;
  // Keep the percussion identical for audition, battle and replay.
  let seed = Math.imul(Math.floor(t * 48000) + 1, 0x9e3779b1);
  seed = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  const noise = (seed ^ (seed >>> 16)) / 2147483648;
  const hat = u % (beat / (bar % 2 && i === 3 ? 4 : 2));
  let x = noise * 0.09 * Math.exp(-hat * 90);
  if (i % 2)
    x += (noise * 0.17 + 0.08 * Math.sin(1200 * u)) * Math.exp(-u * 18);
  const k =
    i === 0 || i === 2
      ? u
      : i === 1
        ? u - beat * 0.75
        : bar % 2
          ? u - beat * 0.5
          : -1;
  if (k >= 0)
    x +=
      0.36 *
      Math.sin(tau * (48 * k + 2.8 * (1 - Math.exp(-34 * k)))) *
      Math.exp(-k * 13);
  const root = [55, 43.654, 49, 41.203][bar % 4];
  const v = t % 2.5;
  x +=
    0.16 *
    Math.tanh(1.6 * Math.sin(tau * root * v)) *
    Math.exp(-v * 0.68) *
    Math.min(1, v * 80, (2.5 - v) * 40);
  const f = root * [8, 12, 9.514, 12][i];
  x +=
    0.073 *
    (Math.sin(tau * f * u) + 0.5 * Math.sin(tau * f * 1.499 * u)) *
    Math.exp(-u * 7) *
    Math.min(1, u * 150);
  return x;
}
const pcmRate = 24000;
class Booth extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = -1;
    this.bpm = 96;
    this.monitor = 1;
    this.port.onmessage = ({ data }) => {
      if (Number.isFinite(data?.monitor))
        this.monitor = Math.max(0, Math.min(1, data.monitor));
      if (data?.config) {
        this.bpm = data.bpm;
        this.samples = data.samples;
        return;
      }
      if (data !== "go") return;
      this.frame = 0;
      // Four count-in beats and 32 performance beats, on both clocks.
      this.introFrames = Math.ceil((240 * sampleRate) / this.bpm);
      this.totalFrames = Math.ceil((2160 * sampleRate) / this.bpm);
      this.introPcm = Math.ceil((240 * pcmRate) / this.bpm);
      this.totalPcm = Math.ceil((2160 * pcmRate) / this.bpm);
      this.sent = 0;
      this.pos = 0;
      this.packet = new Int16Array(1200);
      this.phase = 0;
      this.sum = 0;
      this.count = 0;
    };
  }
  process(inputs, outputs) {
    const mic = inputs[0][0],
      out = outputs[0][0];
    for (let j = 0; j < out.length; j++) {
      const voice = mic?.[j] || 0;
      if (this.frame < 0) continue;
      const frame = this.frame++;
      const t = frame / sampleRate;
      const countIn = frame < this.introFrames;
      const finished = this.frame === this.totalFrames;
      const backing = this.samples
        ? countIn
          ? music((t * this.bpm) / 96)
          : this.samples[frame - this.introFrames] || 0
        : music(t);
      out[j] = backing * this.monitor;
      this.sum +=
        backing +
        (!countIn && this.sent >= this.introPcm
          ? 0.62 * Math.tanh(voice * 3)
          : 0);
      this.count++;
      this.phase += pcmRate;
      if (this.phase >= sampleRate || finished) {
        const sample = Math.round(
          Math.max(-1, Math.min(1, this.sum / this.count)) * 32767,
        );
        this.sum = this.count = 0;
        // A low-rate input frame can cover multiple 24 kHz samples.
        while (
          this.sent < this.totalPcm &&
          (this.phase >= sampleRate || finished)
        ) {
          this.phase -= sampleRate;
          this.packet[this.pos++] = sample;
          this.sent++;
          if (this.pos === this.packet.length) {
            this.port.postMessage(this.packet);
            this.pos = 0;
          }
        }
      }
      if (finished) {
        // Preserve the last syllable while keeping 50 ms packets on the wire.
        if (this.pos) {
          this.packet.fill(0, this.pos);
          this.port.postMessage(this.packet);
        }
        this.frame = -1;
        this.port.postMessage("done");
      }
    }
    return true;
  }
}
registerProcessor("booth", Booth);

// Pre/post-battle chat sends mic audio only. Never play it back locally.
class Talk extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new Int16Array(1200);
    this.mute();
    this.port.onmessage = ({ data }) => {
      if (data === true) this.enabled = true;
      else if (data === false) this.mute();
    };
  }
  mute() {
    this.enabled = false;
    this.pos = 0;
    this.phase = 0;
    this.sum = 0;
    this.packet.fill(0);
  }
  process(inputs, outputs) {
    for (const output of outputs) {
      for (const channel of output) channel.fill(0);
    }
    if (!this.enabled) return true;

    const mic = inputs[0]?.[0];
    const frames = mic?.length ?? outputs[0]?.[0]?.length ?? 0;
    for (let i = 0; i < frames; i++) {
      const voice = mic?.[i] || 0;
      // Weight by time overlap. Integer phase avoids drift at 44.1 kHz.
      let remaining = pcmRate;
      while (remaining > 0) {
        const width = Math.min(remaining, sampleRate - this.phase);
        this.sum += voice * width;
        remaining -= width;
        this.phase += width;
        if (this.phase < sampleRate) continue;
        const sample = Math.max(-1, Math.min(1, this.sum / sampleRate));
        this.packet[this.pos++] = Math.round(sample * 32767);
        this.phase = this.sum = 0;
        if (this.pos === this.packet.length) {
          this.port.postMessage(this.packet);
          this.pos = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("talk", Talk);
