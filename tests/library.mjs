// End-to-end admin test using a temporary, local-only password and object bucket.
import { webkit } from "playwright";
import { randomBytes, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { builtin } from "../fallback.mjs";
const password = randomBytes(24).toString("hex");
const server = spawn(process.execPath, ["tests/worker-harness.mjs"], {
  env: {
    ...process.env,
    PORT: "0",
    BEAT_KEY_SHA256: createHash("sha256").update(password).digest("hex"),
  },
});
const [startup] = await once(server.stdout, "data");
const url = startup.toString().trim().split(" ").at(-1);
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
const b = await webkit.launch();
const p = await b.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
});
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
p.setDefaultTimeout(8500);
try {
  await p.goto(url + "/?admin");
  const tracks = async () => await (await fetch(url + "/tracks")).json();
  assert.deepEqual(await tracks(), [builtin]);
  const fallback = await p.evaluate(async (id) => {
    const res = await fetch("/beats/" + id + ".m4a");
    const ctx = new OfflineAudioContext(1, 1, 48000);
    const decoded = await ctx.decodeAudioData(await res.arrayBuffer());
    return {
      type: res.headers.get("content-type"),
      duration: decoded.duration,
      channels: decoded.numberOfChannels,
      audible: decoded
        .getChannelData(0)
        .some((value) => Math.abs(value) > 0.01),
    };
  }, builtin.id);
  assert.equal(fallback.type, "audio/wav");
  assert.equal(fallback.channels, 1);
  assert.ok(fallback.audible);
  assert.ok(Math.abs(fallback.duration - 1920 / builtin.bpm) < 0.001);
  await p.fill("input[type=password]", password);
  await p.click(".ad-login button");
  await p.click("[data-tab=upload]");
  await p.fill("[name=title]", "本番前テスト <8 bars>");
  await p.fill("[name=bpm]", "120");
  const rate = 44100,
    frames = rate * 20;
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
      Math.round(1600 * Math.sin((n * 2 * Math.PI * 350) / rate)),
      44 + 2 * n,
    );
  await p
    .locator("[name=audio]")
    .setInputFiles({ name: "test.wav", mimeType: "audio/wav", buffer: wave });
  await p.getByText(/登録できません/).waitFor();
  await p.fill("[name=bpm]", "96");
  await p.click(".ad-preview");
  await p.check("[name=rights]");
  await p.click(".ad-upload .ad-primary");
  await p.locator(".ad-toggle").waitFor();
  assert.equal(
    await p.locator(".ad-list article strong").innerText(),
    "本番前テスト <8 bars>",
  );
  const list = await tracks();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, "本番前テスト <8 bars>");
  assert.notEqual(list[0].id, builtin.id);
  const path = url + "/beats/" + list[0].id + ".m4a";
  assert.ok(wave.equals(Buffer.from(await (await fetch(path)).arrayBuffer())));
  const listener = await b.newPage();
  listener.setDefaultTimeout(7000);
  await listener.goto(url);
  await listener.getByText("ひとりで練習", { exact: false }).click();
  await listener.waitForFunction(
    () => document.querySelector(".practice progress")?.value > 0,
  );
  assert.match(await listener.innerText(".practice small"), /本番前テスト/);
  await listener.close();
  await p.click(".ad-toggle");
  await p.getByText("再公開", { exact: true }).waitFor();
  assert.deepEqual(await tracks(), [builtin]);
  assert.equal((await fetch(path)).status, 404);
  await p.click(".ad-toggle");
  await p.getByText("公開停止", { exact: true }).waitFor();
  assert.deepEqual(await tracks(), list);
  await p.click(".ad-logout");
  assert.equal(await p.locator(".admin").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: WebKit fallback WAV decode, administrator login, BPM validation, byte-identical WAV, random practice, fallback after unpublish and republish",
  );
} catch (e) {
  console.error(errors, await p.innerText("body"));
  throw e;
} finally {
  await b.close();
  server.kill();
}
