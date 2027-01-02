import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium, webkit } from "playwright";
import { builtin } from "../fallback.mjs";
import { env, seed, installProbe, verify } from "./rtc-library.mjs";
// macOS: TEST_WEBKIT=1 node tests/integration.mjs
// Add STUN_DELAY_MS=3600 for late candidates or STUN_FAIL_FIRST=1 for a retry.
const allWebKit = process.env.TEST_WEBKIT === "1";
if (allWebKit && process.env.MIXED)
  throw new Error("Choose TEST_WEBKIT=1 or MIXED=1, not both");
const stunFault = process.env.STUN_DELAY_MS || process.env.STUN_FAIL_FIRST;
if (stunFault && !allWebKit)
  throw new Error("STUN fault tests require TEST_WEBKIT=1");
// The default tempo exercises fractional sample and 50 ms packet boundaries.
// The spectrum test uses 120 BPM for full packets of both reference tones.
const meter = process.env.TEST_LIBRARY === "1";
const useFallback = process.env.TEST_FALLBACK === "1";
if (useFallback && meter)
  throw Error("Choose either the library meter or fallback.");
const bpm = meter ? 120 : builtin.bpm;
const turnMs = (32 * 60000) / bpm;
const turnPackets = Math.ceil(turnMs / 50);
const server = spawn(process.execPath, ["tests/worker-harness.mjs"], { env });
const [start] = await once(server.stdout, "data");
const url = start.toString().trim().split(" ").at(-1);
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
  if (stun) await stun.install(p, kind);
  if (meter) await p.addInitScript(installProbe);
  await p.addInitScript(() => {
    localStorage.setItem("mcAccess", "v2-adult");
    window.rx = { chat: 0, turn: 0, packets: [0, 0, 0, 0], last: 0 };
    window.timeline = { count: [], turns: [] };
    // Observe the clock as rendered. Waiting only for the incoming mic would
    // miss a repeated count-in or a turn switch delayed by server polling.
    window.addEventListener("DOMContentLoaded", () => {
      const clock = document.querySelector("#clock");
      const { count, turns } = window.timeline;
      new MutationObserver(() => {
        if (clock.hidden) return;
        const bar = Number(document.querySelector("#bar").textContent);
        const label = document.querySelector("#label").textContent;
        if (label === "COUNT IN") {
          if (count.at(-1) !== bar) count.push(bar);
          return;
        }
        if (!label.includes("小節")) return;
        const mc = document.querySelector("#fighters .active")?.id;
        if (!mc) return;
        const now = performance.now();
        if (turns.at(-1)?.mc !== mc) turns.push({ mc, start: now, bars: [] });
        const turn = turns.at(-1);
        if (turn.bars.at(-1) !== bar) turn.bars.push(bar);
        window.measureOutput?.(turns.length - 1, now - turn.start);
      }).observe(clock, { childList: true, subtree: true });
    });
    const make = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const d = make.apply(this, args);
      d.addEventListener("message", (e) => {
        const frame = new Int16Array(e.data);
        window.rx[frame[1] ? "turn" : "chat"]++;
        if (frame[0] === 1 && frame[1]) {
          window.rx.packets[frame[1] - 1]++;
          window.rx.last = performance.now();
        }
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
async function toggleMute(page, selector) {
  const button = page.locator(selector);
  await button.click();
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  await button.click();
  assert.equal(await button.getAttribute("aria-pressed"), "false");
}
async function assertNoChat() {
  // Observe ten 50 ms packet intervals, including any queued after a transition.
  await pages[0].waitForTimeout(500);
  for (const p of pages) {
    assert.equal(await p.evaluate(() => window.rx.chat), 0);
    assert.equal(await p.evaluate(() => !!window.mic?.enabled), false);
  }
}
let browser, safari, stun;
try {
  if (allWebKit) {
    const { loopbackStun } = await import("./rtc-webkit.mjs");
    stun = await loopbackStun(url);
    browser = await webkit.launch();
  } else {
    browser = await chromium.launch({
      args: [
        "--disable-audio-output",
        "--autoplay-policy=no-user-gesture-required",
        "--disable-features=AudioServiceOutOfProcess",
      ],
    });
  }
  const track = useFallback ? builtin : await seed(url, bpm);
  if (process.env.MIXED) safari = await webkit.launch();
  const j = await open("judge");
  await j.getByText("審査する試合を探しています").waitFor();
  let a = await open("match", safari || browser);
  await a.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("対戦相手を探して"),
  );
  let b = await open("match");
  for (const p of [a, b]) {
    await p
      .locator("#ready:enabled")
      .waitFor({ timeout: stunFault ? 45000 : 20000 });
    assert.equal(await p.evaluate(() => window.mic.readyState), "live");
  }
  if ((await a.innerText("#role")).includes("後攻")) [a, b] = [b, a];
  assert.equal(await j.evaluate(() => !!window.openedMic), false);
  if (stun) await stun.verify(a, b);
  await toggleMute(a, "#mute");
  await assertNoChat();
  console.log("Both MCs ready, no public lobby chat, judge has no microphone");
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
    await listener.waitForFunction((turn) => window.rx.packets[turn] >= 55, i);
    const speaker = [a, b][i % 2];
    assert.equal(await speaker.evaluate(() => window.mic.enabled), true);
    assert.equal(await listener.evaluate(() => window.mic.enabled), false);
    if (i === 0 && process.env.CAPTURE)
      await listener.screenshot({ path: "tools/ui8/on-stage.png" });
    if (i < 2) {
      const peer = "#peer" + i;
      for (const p of [listener, j]) {
        if (await p.locator(peer).isVisible()) await toggleMute(p, peer);
      }
    }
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
  await assertNoChat();
  for (const p of [a, b, j]) {
    const info = await p.evaluate(() => ({
      rx: window.rx,
      timeline: window.timeline,
      records: JSON.parse(localStorage.getItem("gokusen")).history.length,
    }));
    assert.equal(info.records, 1);
    const received = p === j ? [0, 1, 2, 3] : p === a ? [1, 3] : [0, 2];
    const { count, turns } = info.timeline;
    assert.deepEqual(count, [4, 3, 2, 1], "exactly one opening count-in");
    assert.deepEqual(
      turns.map((t) => t.mc),
      ["mc0", "mc1", "mc0", "mc1"],
    );
    for (const [i, turn] of turns.entries()) {
      assert.deepEqual(turn.bars, [1, 2, 3, 4, 5, 6, 7, 8]);
      assert.ok(
        Math.abs(turn.start - turns[0].start - i * turnMs) < 650,
        "handoff drift on turn " + (i + 1),
      );
      const packets = info.rx.packets[i];
      if (received.includes(i))
        assert.ok(
          packets >= turnPackets * 0.96 && packets <= turnPackets,
          "expected only 32 beats of mic packets per turn, got " + packets,
        );
      else assert.equal(packets, 0, "no loopback to the performing MC");
    }
    if (p === j)
      assert.ok(
        Math.abs(info.rx.last - turns[0].start - 4 * turnMs) < 800,
        "judge must receive all four verses in 32 continuous bars",
      );
    await verify(p, received, track, meter);
    assert.equal(info.rx.chat, 0);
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
    "PASS: public battle, one count-in, four continuous eight-bar turns, turn-only audio, no pre/post chat, vote, rematch, forfeit, mic release",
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
  try {
    await browser?.close();
    await safari?.close();
  } finally {
    stun?.close();
    server.kill();
  }
}
