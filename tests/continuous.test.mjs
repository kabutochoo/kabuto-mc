import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { battlePosition } from "../record.mjs";

const source = readFileSync(
  new URL("../public/booth.js", import.meta.url),
  "utf8",
);
const moduleFactory = new Function(
  "sampleRate",
  "registerProcessor",
  "AudioWorkletProcessor",
  "let currentFrame=0;\n" + source + "\nreturn frame => {currentFrame=frame};",
);
class Processor {
  constructor() {
    this.port = {};
  }
}
for (const bpm of [60, 96, 127, 156, 200]) {
  test("Only the opening downbeat counts in at " + bpm + " BPM", () => {
    const at = (beats) => battlePosition((beats * 60) / bpm, bpm);
    assert.deepEqual(
      [0, 1, 2, 3].map((n) => at(n).count),
      [4, 3, 2, 1],
    );
    for (let i = 0; i < 128; i++) {
      const pos = at(i + 4);
      assert.equal(pos.turn, Math.floor(i / 32));
      assert.equal(pos.count, 0);
      assert.equal(pos.bar, Math.floor((i % 32) / 4) + 1);
      assert.equal(pos.beat, (i % 4) + 1);
    }
    assert.deepEqual(at(132), {
      turn: 3,
      count: 0,
      bar: 8,
      beat: 4,
      progress: 1,
    });
  });
}

test("Beat boundaries stay aligned at every supported integer BPM", () => {
  for (let bpm = 60; bpm <= 200; bpm++) {
    for (const turns of [1, 4]) {
      const end = 4 + 32 * turns;
      for (let n = 0; n < end; n++) {
        const { turn, count, bar, beat, progress } = battlePosition(
          (n * 60) / bpm,
          bpm,
          turns,
        );
        assert.equal(count, Math.max(0, 4 - n));
        assert.equal(turn, Math.max(0, Math.floor((n - 4) / 32)));
        assert.equal(bar, n < 4 ? 0 : 1 + (Math.floor((n - 4) / 4) % 8));
        assert.equal(beat, 1 + (n % 4));
        assert.ok(progress >= 0 && progress <= 1);
      }
      const finish = (end * 60) / bpm;
      // A time in seconds can round just below the mathematical endpoint at
      // e.g. 163 BPM. Only the visual fraction has a floating-point tolerance.
      const last = battlePosition(finish, bpm, turns);
      assert.equal(last.turn, turns - 1);
      assert.equal(last.bar, 8);
      assert.equal(last.beat, 4);
      assert.equal(last.count, 0);
      assert.ok(Math.abs(last.progress - 1) <= 8 * Number.EPSILON);
      assert.equal(battlePosition(finish + 1 / 48000, bpm, turns).progress, 1);
    }
  }
});

// A non-zero marker on EVERY frame makes a gap at any of the three seams
// detectable. Feed the same mic throughout, including during the opponent.
for (const [rate, bpm, role, turns] of [
  ...[88, 154, 156, 163].flatMap((bpm) =>
    [44100, 48000].flatMap((rate) => [
      [rate, bpm, 0, 4],
      [rate, bpm, 1, 4],
    ]),
  ),
  [48000, 120, 0, 4],
  [44100, 127, 1, 4],
  [16000, 200, 2, 4],
  [8000, 60, -1, 4],
  [24000, 96, -1, 1],
]) {
  test(`Contiguous audio and exact mic windows: ${rate} Hz / ${bpm} BPM / role ${role}`, () => {
    const classes = {};
    const clock = moduleFactory(
      rate,
      (name, type) => (classes[name] = type),
      Processor,
    );
    const node = new classes.sequence();
    const frameAt = (beat) => Math.ceil((beat * 60 * rate) / bpm);
    const edge = (n) => frameAt(4 + 32 * n);
    const origin = 311;
    const samples = new Float32Array(
      frameAt(32) - (bpm === 127 ? 137 : 0),
    ).fill(0.25);
    const packets = [0, 0, 0, 0],
      voice = [0, 0, 0, 0],
      transitions = [];
    let done = 0;
    node.port.postMessage = (data) => {
      if (data === "done") {
        done++;
        return;
      }
      if (data.warm != null) return;
      if (!data.pcm) {
        transitions.push(data.turn);
        return;
      }
      assert.equal(data.turn % 2, role);
      assert.equal(data.pcm.length, 1200);
      packets[data.turn]++;
      for (const sample of data.pcm) {
        if (sample) voice[data.turn]++;
      }
    };
    node.port.onmessage({
      data: { config: true, start: origin / rate, role, turns, bpm, samples },
    });
    const input = [[new Float32Array(128).fill(0.1)]];
    const output = new Float32Array(128);
    const click = [false, false, false, false];
    for (let frame = 0; frame < origin + edge(turns); frame += 128) {
      clock(frame);
      output.fill(0);
      node.process(input, [[output]]);
      for (let j = 0; j < 128; j++) {
        const k = frame + j - origin;
        if (k < 0 || k >= edge(turns)) assert.equal(output[j], 0);
        else if (k < edge(0)) {
          if (Math.abs(output[j]) > 0.1)
            click[Math.floor((k * bpm) / (60 * rate))] = true;
        } else if (output[j] !== 0.25)
          assert.fail("backing dropout or extra click at frame " + k);
      }
    }
    if (!done) {
      clock(origin + edge(turns));
      node.process(input, [[output]]);
    }
    assert.deepEqual(click, [true, true, true, true]);
    assert.equal(done, 1);
    assert.deepEqual(
      transitions,
      Array.from({ length: turns }, (_, i) => i),
    );
    for (let i = 0; i < turns; i++) {
      const frames =
        i % 2 === role
          ? Math.ceil(((edge(i + 1) - edge(i)) * 24000) / rate)
          : 0;
      assert.equal(
        voice[i],
        frames,
        "every captured sample is in the active MC's own eight bars",
      );
      assert.equal(packets[i], Math.ceil(frames / 1200));
    }
  });
}
