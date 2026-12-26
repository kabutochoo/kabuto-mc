import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
const loadWorklet = new Function(
  "registerProcessor",
  "AudioWorkletProcessor",
  "sampleRate",
  readFileSync(new URL("../public/booth.js", import.meta.url), "utf8"),
);
class TestProcessor {
  constructor() {
    this.port = {};
  }
}
function render(Processor, rate, bpm, voice, adjustMonitor = false) {
  const p = new Processor();
  const post = (data) => p.port.onmessage({ data });
  const samples =
    bpm === 96
      ? undefined
      : new Float32Array(Math.ceil((rate * 1920) / bpm)).fill(0.15);
  const frames = Math.ceil((rate * 2160) / bpm);
  const pcm = new Int16Array(Math.ceil(43200 / bpm) * 1200);
  let written = 0,
    done = false;
  p.port.postMessage = (data) => {
    assert(!done, "unexpected event after done");
    if (data === "done") {
      done = true;
      return;
    }
    assert(data instanceof Int16Array);
    assert.equal(data.length, 1200);
    pcm.set(data, written);
    written += data.length;
  };
  post({ config: true, bpm, samples });
  post("go");
  const input = [[new Float32Array(128).fill(voice)]];
  const output = [[new Float32Array(128)]];
  let gain = 1;
  for (let frame = 0; frame < frames; frame += 128) {
    assert(!done, "turn ended early");
    if (adjustMonitor) {
      // Change the local output mid-turn while the remote mix keeps playing.
      const next = frame < frames / 3 ? 1 : frame < (2 * frames) / 3 ? 0 : 0.5;
      if (next !== gain) {
        gain = next;
        post({ monitor: gain });
      }
    }
    p.process(input, output);
    if (adjustMonitor && frame >= Math.ceil((rate * 240) / bpm))
      assert.equal(output[0][0][0], samples[0] * gain);
  }
  assert(done);
  assert.equal(written, pcm.length);
  return pcm;
}
for (const rate of [8000, 16000, 24000, 44100, 48000]) {
  const processors = {};
  loadWorklet((name, p) => (processors[name] = p), TestProcessor, rate);
  test(`Booth at ${rate} Hz: count-in, last packet and local monitor`, () => {
    const Processor = processors.booth;
    for (const bpm of [60, 96, 127, 180, 200]) {
      const quiet = render(Processor, rate, bpm, 0);
      const voiced = render(Processor, rate, bpm, 0.1);
      const intro = Math.ceil((240 * 24000) / bpm);
      const end = Math.ceil((2160 * 24000) / bpm);
      assert(
        quiet.subarray(0, intro).every((v, i) => v === voiced[i]),
        "voice leaked into count-in",
      );
      assert(voiced[intro + 10] > quiet[intro + 10], "missing first bar");
      assert(voiced[end - 1] > quiet[end - 1], "missing last sample");
      assert(
        voiced.subarray(end).every((v) => v === 0),
        "nonzero padding",
      );
      if (bpm === 127) {
        const adjusted = render(Processor, rate, bpm, 0.1, true);
        assert(
          adjusted.every((v, i) => v === voiced[i]),
          "monitor changed the remote mix",
        );
      }
    }
  });
  test(`Talk at ${rate} Hz: 50 ms PCM, silent monitor, mute and resume`, () => {
    const talk = new processors.talk();
    const packets = [];
    const post = (data) => talk.port.onmessage({ data });
    const packetFrames = rate / 20;
    talk.port.postMessage = (pcm) => {
      assert(pcm instanceof Int16Array);
      assert.equal(pcm.length, 1200);
      packets.push(pcm.slice()); // Match the worklet port's structured clone.
    };
    function feed(frames, value) {
      for (let i = 0; i < frames; i += 128) {
        const n = Math.min(128, frames - i);
        const input = value == null ? [] : [new Float32Array(n).fill(value)];
        const output = [
          new Float32Array(n).fill(1),
          new Float32Array(n).fill(1),
        ];
        assert.equal(talk.process([input], [output]), true);
        for (const channel of output)
          assert(channel.every((sample) => sample === 0));
      }
    }
    feed(packetFrames, 0.2);
    post("true");
    feed(packetFrames, 0.5);
    assert.equal(packets.length, 0, "must start muted and ignore non-booleans");
    post(true);
    feed(packetFrames - 1, 0.5);
    assert.equal(packets.length, 0);
    post(true);
    feed(1, 0.5);
    assert.equal(packets.length, 1, "repeated true must not reset the buffer");
    assert(packets[0].every((sample) => sample === 16384));
    feed(packetFrames - 1, 1);
    post(false);
    feed(rate, 1);
    assert.equal(packets.length, 1, "no packets when muted");

    post(true);
    feed(packetFrames - 1, -0.25);
    assert.equal(packets.length, 1, "partial packet must be discarded on mute");
    feed(1, -0.25);
    assert.equal(packets.length, 2);
    assert(
      packets[1].every((sample) => sample === -8192),
      "stale audio after unmute",
    );
    feed(rate, 1.5);
    assert.equal(packets.length, 22, "20 packets per second");
    assert(
      packets.slice(2).every((pcm) => pcm.every((x) => x === 32767)),
      "clip without wrapping",
    );
    feed(packetFrames, null);
    assert.equal(packets.length, 23);
    assert(
      packets[22].every((x) => x === 0),
      "missing input becomes silence",
    );
    feed(1, 1);
    feed(packetFrames - 1, 0);
    const pulse = packets[23];
    for (let i = 0; i < pulse.length; i++) {
      const overlap = Math.max(0, Math.min(1, 24000 / rate - i));
      assert.equal(pulse[i], Math.round(overlap * 32767));
    }
  });
}
