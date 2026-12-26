// TEST_LIBRARY=1 node tests/integration.mjs
// Only the spawned loopback Worker has this one-use test credential.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const key = randomBytes(24).toString("hex");
export const env = {
  PORT: "0",
  WORKER_ENTRY: "./dist/index.mjs",
  BEAT_KEY_SHA256: createHash("sha256").update(key).digest("hex"),
};
const track = { id: randomUUID(), title: "RTC TEST 300 Hz", bpm: 120 };
export const turnPackets = (36 * 60 * 20) / track.bpm;

function testWave() {
  // Mono 16-bit PCM. Only a steady test tone, no count-in.
  const rate = 24000;
  const frames = (rate * 32 * 60) / track.bpm;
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

export async function seed(origin) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(origin + "/publish?action=upload", {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: "Bearer " + key,
      "x-track": encodeURIComponent(JSON.stringify(track)),
      "content-type": "audio/wav",
    },
    body: testWave(),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  const listing = await fetch(origin + "/tracks", { redirect: "error" });
  assert.deepEqual(
    (await listing.json()).find((song) => song.id === track.id),
    track,
  );
  console.log("Local-only test track registered: 120 BPM, 16 seconds, 300 Hz");
}

// Match each 50 ms packet against the uploaded tone and the simulated mic.
// Both frequencies span whole cycles, so the two signals are distinguishable.
export function installProbe() {
  window.tones = Array.from({ length: 4 }, () => ({
    packets: 0,
    beat: 0,
    mic: 0,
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
    turn.packets++;
    if (backing(frame) > 0.06) turn.beat++;
    if (voice(frame) > 0.15) turn.mic++;
  };
}

export async function verify(page, turns) {
  const info = await page.evaluate(() => ({
    title: document.querySelector("#track strong").textContent,
    bpm: document.querySelector("#track small").textContent,
    beat: JSON.parse(localStorage.getItem("gokusen")).history[0].beat,
    tones: window.tones,
  }));
  console.log("Received test signals by turn", info.tones);
  assert.equal(info.title, track.title);
  assert.ok(info.bpm.includes(track.bpm + " BPM"));
  assert.equal(info.beat, track.title);
  for (const [i, counts] of info.tones.entries()) {
    if (!turns.includes(i)) {
      assert.equal(counts.packets, 0, "no loopback to the performing MC");
      continue;
    }
    // 40 packets of count-in, then 320 containing both signals.
    assert.ok(
      counts.packets >= turnPackets * 0.96 && counts.packets <= turnPackets,
    );
    assert.ok(counts.beat >= 300, "missing uploaded beat on turn " + (i + 1));
    assert.ok(counts.mic >= 300, "missing microphone on turn " + (i + 1));
  }
}
