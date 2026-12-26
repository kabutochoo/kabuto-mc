import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium, webkit } from "playwright";
const library =
  process.env.TEST_LIBRARY === "1" ? await import("./rtc-library.mjs") : null;
const server = spawn(process.execPath, ["tests/worker-harness.mjs"], {
  env: library?.env ?? { ...process.env, PORT: "18988" },
});
const [start] = await once(server.stdout, "data");
const url = library
  ? start.toString().trim().split(" ").at(-1)
  : "http://127.0.0.1:18988";
const pages = [];
const errors = [];
async function open(kind, client = browser) {
  const p = await client.newPage({ viewport: { width: 390, height: 844 } });
  pages.push(p);
  p.setDefaultTimeout(20000);
  p.on("console", (e) => {
    if (e.type() === "error") console.error(e.text().slice(0, 180));
  });
  p.on("pageerror", (e) => errors.push(e.message));
  if (library) await p.addInitScript(library.installProbe);
  await p.addInitScript(() => {
    window.rx = { chat: 0, turn: 0 };
    const make = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const d = make.apply(this, args);
      d.addEventListener("message", (e) => {
        const frame = new Int16Array(e.data);
        window.rx[frame[1] ? "turn" : "chat"]++;
        window.measurePacket?.(frame);
      });
      return d;
    };
    window.addEventListener(
      "click",
      () => {
        window.mediaCtx = new AudioContext();
        window.mediaCtx.resume();
      },
      { once: true, capture: true },
    );
    MediaDevices.prototype.getUserMedia = async () => {
      window.openedMic = true;
      const ctx = window.mediaCtx;
      const tone = ctx.createOscillator(),
        sink = ctx.createMediaStreamDestination();
      tone.connect(sink);
      tone.start();
      await ctx.resume();
      window.mic = sink.stream.getAudioTracks()[0];
      return sink.stream;
    };
  });
  await p.goto(url + (kind ? "?" + kind : ""));
  if (kind) await p.click("#accept");
  return p;
}
const browser = await chromium.launch({
  args: [
    "--disable-audio-output",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-features=AudioServiceOutOfProcess",
  ],
});
let safari;
try {
  if (library) await library.seed(url);
  if (process.env.MIXED) safari = await webkit.launch();
  const j = await open("judge");
  await j.getByText("審査する試合を探しています").waitFor();
  let a = await open("match", safari || browser);
  await a.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("対戦相手を探して"),
  );
  let b = await open("match");
  for (const p of [a, b]) {
    await p.waitForFunction(() => window.rx.chat >= 6);
    assert.match(await p.innerText("#micStatus"), /2人で通話中/);
  }
  if ((await a.innerText("#role")).includes("後攻")) [a, b] = [b, a];
  assert.equal(await j.evaluate(() => !!window.openedMic), false);
  await a.click("#mute");
  await b.waitForTimeout(350);
  const rx = await b.evaluate(() => window.rx.chat);
  await b.waitForTimeout(500);
  assert.equal(await b.evaluate(() => window.rx.chat), rx);
  await a.click("#mute");
  await b.waitForFunction((n) => window.rx.chat > n, rx);
  assert.equal(await j.evaluate(() => window.rx.chat), 0);
  console.log(
    "Two MCs, bidirectional voice, mute, unmute, no judge voice or chat",
  );
  await a.click("#audition");
  await a.getByText("停止", { exact: true }).waitFor();
  await a.click("#audition");
  await a.click("#ready");
  await b.click("#ready");
  for (let i = 0; i < 4; i++) {
    const listener = [b, a][i % 2];
    await listener
      .getByText("相手の番", { exact: true })
      .waitFor({ timeout: 38000 });
    await listener.waitForFunction(
      (n) => window.rx.turn >= n,
      Math.floor(i / 2) * (library?.turnPackets ?? 450) + 55,
    );
    if (i === 0 && process.env.CAPTURE)
      await listener.screenshot({ path: "tools/ui8/on-stage.png" });
    console.log(
      "Turn",
      i + 1,
      await listener.evaluate(() => window.rx),
      await j.evaluate(() => window.rx),
    );
  }
  await j.click("#first", { timeout: 39000 });
  await a.getByText("あなたの勝利！").waitFor();
  await b.getByText("相手の勝利").waitFor();
  await j.getByText("先攻の勝利").waitFor();
  const after = await b.evaluate(() => window.rx.chat);
  await b.waitForFunction((n) => window.rx.chat > n + 5, after);
  for (const p of [a, b, j]) {
    const info = await p.evaluate(() => ({
      rx: window.rx,
      records: JSON.parse(localStorage.getItem("gokusen")).history.length,
    }));
    assert.equal(info.records, 1);
    if (library)
      await library.verify(
        p,
        p === j ? [0, 1, 2, 3] : p === a ? [1, 3] : [0, 2],
      );
    else assert.ok(info.rx.turn > (p === j ? 1730 : 860));
    if (p === j) assert.equal(info.rx.chat, 0);
    console.log(info);
  }
  await a.click("#ready");
  await b.click("#ready");
  await a.getByText("あなたの番", { exact: true }).waitFor();
  await a.click("#exit");
  await a.click("#stay");
  await a.click("#exit");
  await a.click("#giveup");
  await b.getByText(/相手が棄権しました/).waitFor();
  assert.equal(await b.evaluate(() => mic.readyState), "ended");
  assert.deepEqual(errors, []);
  console.log(
    "PASS: vote, return to chat, rematch, exit confirmation, forfeit, mic release",
  );
} catch (e) {
  for (const p of pages)
    console.log(
      await p
        .locator("body")
        .innerText({ timeout: 1000 })
        .catch(() => ""),
      await p.evaluate(() => window.rx).catch(() => null),
    );
  console.error(errors);
  throw e;
} finally {
  await browser.close();
  await safari?.close();
  server.kill();
}
