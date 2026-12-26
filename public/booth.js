// The click is generated locally. All backing audio comes from a decoded loop.
function click(frame, bpm) {
  const n = Math.floor((frame * bpm) / (60 * sampleRate));
  const u = frame / sampleRate - (n * 60) / bpm;
  return (
    0.22 * Math.sin(2 * Math.PI * (n ? 880 : 1320) * u) * Math.exp(-u * 36)
  );
}
const pcmRate = 24000;
// Single-turn transport for rooms with participants on the previous client.
class Booth extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = -1;

    this.monitor = 1;
    this.port.onmessage = ({ data }) => {
      if (Number.isFinite(data?.monitor))
        this.monitor = Math.max(0, Math.min(1, data.monitor));
      if (data?.config) {
        this.bpm = data.bpm;
        this.samples = data.samples;
        return;
      }
      if (data !== "go" || !this.samples?.length) return;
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
      const countIn = frame < this.introFrames;
      const finished = this.frame === this.totalFrames;
      const backing = countIn
        ? click(frame, this.bpm)
        : this.samples[frame - this.introFrames] || 0;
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
      this.pushVoice(voice);
    }
    return true;
  }

  flushPacket() {
    this.port.postMessage(this.packet);
  }

  pushVoice(voice) {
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
        this.flushPacket();
        this.pos = 0;
      }
    }
  }
}
registerProcessor("talk", Talk);

// A single sample clock owns all four turns. Never seek, wait for a server
// acknowledgment or restart a source at an MC change. Only the mic is sent.
class Sequence extends Talk {
  constructor() {
    super();
    this.role = -1; // Local playback and judges have no sending role.
    this.silentPeers = 0;
    this.turn = -1;
    this.port.onmessage = ({ data }) => {
      if (data.silentPeers != null) this.silentPeers = data.silentPeers;
      if (!data.config || !data.samples?.length || this.edges) return;
      this.bpm = data.bpm;
      this.samples = data.samples;
      this.role = data.role ?? -1;
      this.origin = Math.round(data.start * sampleRate);
      this.edges = Array.from({ length: data.turns + 1 }, (_, i) =>
        Math.ceil(((4 + i * 32) * 60 * sampleRate) / this.bpm),
      );
    };
  }

  flushPacket() {
    this.port.postMessage({ turn: this.turn, pcm: this.packet });
  }

  finishTurn() {
    // Pad only the last voice packet. No padding is ever played in the beat.
    if (this.phase && this.pos < this.packet.length)
      this.packet[this.pos++] = Math.round((this.sum / this.phase) * 32767);
    if (this.pos) {
      this.packet.fill(0, this.pos);
      this.flushPacket();
    }
    this.mute();
  }

  process(inputs, outputs) {
    if (!this.edges) return true;
    const out = outputs[0][0];
    const input = inputs[0]?.[0];
    const first = currentFrame - this.origin;
    for (let i = 0; i < out.length; i++) {
      const frame = first + i;
      if (frame < 0) continue;
      while (frame >= this.edges[this.turn + 1]) {
        this.finishTurn();
        this.turn++;
        if (this.turn === this.edges.length - 1) {
          this.port.postMessage("done");
          return false;
        }
        this.nextWarm = false;
        this.left = this.edges[this.turn];
        this.length = this.edges[this.turn + 1] - this.left;
        this.port.postMessage({ turn: this.turn });
      }
      // Warm up the input but never copy those samples into an outgoing packet.
      const next = this.turn + 1;
      if (
        !this.nextWarm &&
        next < this.edges.length - 1 &&
        this.role === next % 2 &&
        this.edges[next] - frame <= sampleRate * 0.12
      ) {
        this.nextWarm = true;
        this.port.postMessage({ warm: next });
      }
      if (this.turn < 0) {
        out[i] = click(frame, this.bpm);
        continue;
      }
      const mc = this.turn % 2;
      const offset = frame - this.left;
      if (!(this.silentPeers & (1 << mc))) {
        // Decode/padding can differ by a few frames. Span the whole loop
        // rather than inserting silence or clipping a scratch at its tail.
        const x = (offset * this.samples.length) / this.length;
        const a = Math.floor(x);
        const b = (a + 1) % this.samples.length;
        out[i] =
          this.samples[a] + (this.samples[b] - this.samples[a]) * (x - a);
      }
      if (this.role === mc)
        this.pushVoice(0.62 * Math.tanh((input?.[i] || 0) * 3));
    }
    return true;
  }
}
registerProcessor("sequence", Sequence);
