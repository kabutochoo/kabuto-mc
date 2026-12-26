// Spawn tests/worker-harness.mjs with { env }, then await seed(origin).
// Only the spawned loopback Worker has this one-use test credential.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const key = randomBytes(24).toString("hex");
export const env = {
  PORT: "0",
  WORKER_ENTRY: "./dist/index.mjs",
  BEAT_KEY_SHA256: createHash("sha256").update(key).digest("hex"),
};

function testWave(bpm) {
  // Mono 16-bit PCM. Only a steady test tone, no count-in.
  const rate = 24000;
  const frames = Math.round((rate * 32 * 60) / bpm);
  const wave = Buffer.alloc(44 + frames * 2);
  wave.write("RIFF");
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(rate, 24);
  wave.writeUInt32LE(rate * 2, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write("data", 36);
  wave.writeUInt32LE(frames * 2, 40);
  for (let n = 0; n < frames; n++)
    wave.writeInt16LE(
      Math.round(4096 * Math.sin((2 * Math.PI * 300 * n) / rate)),
      44 + 2 * n,
    );
  return wave;
}

export async function seed(origin, bpm = 120, password = key) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(Number.isInteger(bpm) && bpm >= 60 && bpm <= 200);
  const track = { id: randomUUID(), title: "RTC TEST 300 Hz", bpm };
  const response = await fetch(origin + "/publish?action=upload", {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: "Bearer " + password,
      "x-track": encodeURIComponent(JSON.stringify(track)),
      "content-type": "audio/wav",
    },
    body: testWave(bpm),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  const listing = await fetch(origin + "/tracks", { redirect: "error" });
  assert.deepEqual(
    (await listing.json()).find((song) => song.id === track.id),
    track,
  );
  console.log(`Local-only test track registered: ${bpm} BPM, 8 bars, 300 Hz`);
  return track;
}

// Match each 50 ms packet against the uploaded tone and the simulated mic.
// Both frequencies span whole cycles, so the two signals are distinguishable.
export function installProbe() {
  window.tones = Array.from({ length: 4 }, () => ({
    leakedBeat: 0,
    mic: 0,
    checks: 0,
    rendered: 0,
    firstBar: false,
  }));
  function meter(hz) {
    const sine = new Float32Array(1200);
    const cosine = new Float32Array(1200);
    for (let i = 0; i < sine.length; i++) {
      const angle = (2 * Math.PI * hz * i) / 24000;
      sine[i] = Math.sin(angle);
      cosine[i] = Math.cos(angle);
    }
    return (frame) => {
      let x = 0,
        y = 0;
      for (let i = 0; i < sine.length; i++) {
        x += frame[i + 2] * sine[i];
        y += frame[i + 2] * cosine[i];
      }
      return (2 * Math.hypot(x, y)) / (32768 * sine.length);
    };
  }
  const backing = meter(300);
  const voice = meter(440);
  window.measurePacket = (frame) => {
    const turn = window.tones[frame[1] - 1];
    if (frame[0] !== 1 || !turn) return;
    if (backing(frame) > 0.06) turn.leakedBeat++;
    if (voice(frame) > 0.15) turn.mic++;
  };

  // Probe the real speaker mix on all three clients. Keep the original path
  // intact and measure the uploaded 300 Hz tone separately from the 440 Hz mic.
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...args) {
    if (
      this instanceof GainNode &&
      to === this.context.destination &&
      !window.measureOutput
    ) {
      const analyser = this.context.createAnalyser();
      analyser.smoothingTimeConstant = 0;
      analyser.fftSize = 2048;
      connect.call(this, analyser);
      const spectrum = new Float32Array(analyser.frequencyBinCount);
      const bin = Math.round(
        (300 * analyser.fftSize) / this.context.sampleRate,
      );
      window.measureOutput = (index, elapsed) => {
        const turn = window.tones[index];
        if (!turn || elapsed < 100) return;
        analyser.getFloatFrequencyData(spectrum);
        turn.checks++;
        if (spectrum[bin] > -40) {
          turn.rendered++;
          if (elapsed < 1000) turn.firstBar = true;
        }
      };
    }
    return connect.call(this, to, ...args);
  };
}

export async function verify(page, turns, track, meter) {
  const info = await page.evaluate(() => ({
    title: document.querySelector("#track strong").textContent,
    bpm: document.querySelector("#track small").textContent,
    beat: JSON.parse(localStorage.getItem("gokusen")).history[0].beat,
    tones: window.tones,
  }));
  assert.equal(info.title, track.title);
  assert.ok(info.bpm.includes(track.bpm + " BPM"));
  assert.equal(info.beat, track.title);
  if (!meter) return;
  console.log("Received test signals by turn", info.tones);
  for (const [i, counts] of info.tones.entries()) {
    assert.equal(
      counts.leakedBeat,
      0,
      "backing must stay off the voice channel",
    );
    if (turns.includes(i))
      assert.ok(
        counts.mic >= (32 * 60 * 20 * 0.9375) / track.bpm,
        "missing microphone on turn " + (i + 1),
      );
    assert.ok(counts.firstBar, "missing backing at handoff on turn " + (i + 1));
    // Brief peer-mute toggles during the first two turns also mute the beat.
    assert.ok(
      counts.checks >= 20 && counts.rendered >= counts.checks * 0.9,
      "missing local backing on turn " + (i + 1),
    );
  }
}
