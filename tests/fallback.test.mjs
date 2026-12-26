import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { builtin, originalId, smoothHatenkoTail } from "../fallback.mjs";

test("Only the original upload has a three-millisecond fade. No double processing or timing change", () => {
  for (const rate of [44100, 48000]) {
    const loop = new Float32Array(Math.round((rate * 1920) / builtin.bpm)).fill(
      0.25,
    );
    const tail = Math.round(0.003 * rate);
    smoothHatenkoTail(builtin, loop, rate);
    smoothHatenkoTail({ ...builtin, id: "different" }, loop, rate);
    assert.ok(loop.every((v) => v === 0.25));
    smoothHatenkoTail({ ...builtin, id: originalId }, loop, rate);
    assert.equal(loop.length, Math.round((rate * 1920) / builtin.bpm));
    assert.ok(loop.subarray(0, loop.length - tail).every((v) => v === 0.25));
    assert.equal(loop.at(-tail), 0.25);
    assert.equal(loop.at(-1), 0);
    for (let i = 1; i < tail; i++) assert.ok(loop.at(-i) < loop.at(-i - 1));
  }
});

test("The fallback is a single 156 BPM loop without pre-roll and ends at zero", () => {
  const source = readFileSync(
    new URL("../assets/hatenko.wav", import.meta.url),
  );
  assert.equal(source.toString("ascii", 0, 4), "RIFF");
  assert.equal(source.readUInt32LE(24), 48000);
  assert.equal(source.readUInt16LE(22), 1);
  assert.equal(source.readUInt16LE(34), 16);
  assert.equal(source.toString("ascii", 36, 40), "data");
  assert.equal(builtin.bpm, 156);
  assert.equal(
    source.readUInt32LE(40),
    Math.round((48000 * 1920) / builtin.bpm) * 2,
  );
  assert.equal(source.readInt16LE(source.length - 2), 0);
  assert.ok(Math.abs(source.readInt16LE(44)) <= 1);
});

test("A published loop excludes any built-in or older placeholder, including when both have the same title", async () => {
  const {
    outputFiles: [result],
  } = await build({
    entryPoints: ["beats.js"],
    format: "esm",
    bundle: true,
    write: false,
  });
  const { selectableTracks } = await import(
    "data:text/javascript;base64," +
      Buffer.from(result.contents).toString("base64")
  );
  const upload = { ...builtin, id: originalId };
  const legacy = { id: "previous", title: "Old fallback", bpm: 96 };
  assert.deepEqual(selectableTracks([]), [builtin]);
  assert.deepEqual(selectableTracks([legacy, builtin]), [builtin]);
  assert.deepEqual(selectableTracks([legacy, upload]), [upload]);
  assert.deepEqual(selectableTracks([builtin, upload]), [upload]);
});
