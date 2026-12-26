// Run with --write after replacing the eight-bar source. Without --write this
// verifies the shipped ALAC files against the same sample clock as the web app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { builtin } from "../fallback.mjs";

const asset = (name) =>
  fileURLToPath(new URL("../assets/" + name, import.meta.url));
const rate = 48000;
const atBeat = (beat) => Math.ceil((beat * 60 * rate) / builtin.bpm);
const pcm = ["-f", "s16le", "-ar", String(rate), "-ac", "1"];
const ffmpeg = (args, input) =>
  execFileSync("ffmpeg", ["-v", "error", ...args], {
    input,
    maxBuffer: 16 * 1024 * 1024,
  });
const decode = (file) => ffmpeg(["-i", file, ...pcm, "pipe:1"]);
const source = decode(asset("hatenko.wav"));
const frames = source.length / 2;
assert.equal(frames, Math.round((32 * 60 * rate) / builtin.bpm));

function render(turns) {
  const out = Buffer.alloc(atBeat(4 + 32 * turns) * 2);
  for (let i = 0; i < atBeat(4); i++) {
    const beat = Math.floor((i * builtin.bpm) / (60 * rate));
    const t = i / rate - (beat * 60) / builtin.bpm;
    const click =
      0.22 *
      Math.sin(2 * Math.PI * (beat ? 880 : 1320) * t) *
      Math.exp(-36 * t);
    out.writeInt16LE(Math.round(32767 * click), i * 2);
  }
  for (let turn = 0; turn < turns; turn++) {
    const start = atBeat(4 + 32 * turn);
    const length = atBeat(4 + 32 * (turn + 1)) - start;
    if (frames === length) {
      source.copy(out, start * 2);
      continue;
    }
    // A fractional frame per loop can accumulate. Match the Web Audio
    // worklet's interpolation only on turns that need the extra sample.
    for (let i = 0; i < length; i++) {
      const x = (i * frames) / length;
      const a = Math.floor(x);
      const left = source.readInt16LE(a * 2);
      const right = source.readInt16LE(((a + 1) % frames) * 2);
      out.writeInt16LE(
        Math.round(left + (right - left) * (x - a)),
        (start + i) * 2,
      );
    }
  }
  return out;
}

for (const turns of [1, 4]) {
  const destination = asset(turns === 1 ? "hatenko.m4a" : "hatenko-battle.m4a");
  const expected = render(turns);
  if (process.argv.includes("--write")) {
    ffmpeg(
      [
        ...pcm,
        "-i",
        "pipe:0",
        "-c:a",
        "alac",
        "-movie_timescale",
        String(rate),
        "-movflags",
        "+faststart",
        "-y",
        destination,
      ],
      expected,
    );
  }
  const actual = decode(destination);
  assert.equal(actual.length, expected.length);
  assert.ok(
    actual.equals(expected),
    "Unexpected count-in, gap or audio change",
  );
  console.log(
    builtin.title,
    builtin.bpm,
    "BPM",
    turns,
    "turns",
    actual.length / 2,
    "frames, PCM verified",
  );
}
