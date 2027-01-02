// Local: npm run build && TEST_TURN_BIN=/absolute/path/to/turn-local node tests/relay-call.mjs
// Live: TEST_LIVE_RELAY=1 node tests/relay-call.mjs (one private invitation).
// Add TEST_WEBKIT=1 to either. Never enter matchmaking or use a real mic.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { isAbsolute } from "node:path";
import { chromium, webkit } from "playwright";

const live = process.env.TEST_LIVE_RELAY === "1";
const full = process.env.TEST_FULL_BATTLE === "1";
const tlsOnly = process.env.TEST_TURN_TLS === "1";
if (tlsOnly && !live) throw Error("TURN over TLS requires TEST_LIVE_RELAY=1");
const reconnect = process.env.TEST_RECONNECT === "1";
if (live && reconnect) throw Error("Reconnect simulation is local only");
const binary = process.env.TEST_TURN_BIN;
if (live === !!binary || (binary && !isAbsolute(binary))) {
  throw Error(
    "Choose either TEST_TURN_BIN (absolute path) or TEST_LIVE_RELAY=1",
  );
}
const engine = process.env.TEST_WEBKIT === "1" ? webkit : chromium;
const children = [];
const pages = [];
let browser, origin, localIce, localUrl;
let step = "startup";
let errors = 0;

async function launchProgram(program, args, env) {
  const child = spawn(program, args, {
    env,
    stdio: ["ignore", "pipe", "ignore"],
  });
  children.push(child);
  const [data] = await once(child.stdout, "data", {
    signal: AbortSignal.timeout(8000),
  });
  return data.toString().trim();
}

function install({ origin, localUrl, reconnect, tlsOnly }) {
  if (location.origin !== origin) return;
  localStorage.setItem("mcAccess", "v2-adult");
  const probe = (window.probe = {
    chat: 0,
    verses: [0, 0, 0, 0],
    exited: false,
  });
  // The native bridge captures the invitation in memory and prevents a
  // navigation on forfeit, so the original mic track can be checked on exit.
  window.ReactNativeWebView = {
    postMessage(message) {
      if (message.startsWith(origin + "/#")) probe.invite = message;
      if (message === "exit") probe.exited = true;
    },
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (target, ...args) {
    if (target !== this.context.destination)
      return connect.call(this, target, ...args);
    const sink = this.context.createGain();
    sink.gain.value = 0;
    connect.call(sink, target);
    connect.call(this, sink, ...args);
    return target;
  };
  let ctx;
  window.addEventListener(
    "click",
    () => {
      ctx = new AudioContext();
      ctx.resume();
    },
    { once: true, capture: true },
  );
  MediaDevices.prototype.getUserMedia = async () => {
    const tone = ctx.createOscillator();
    const sink = ctx.createMediaStreamDestination();
    tone.connect(sink);
    tone.start();
    await ctx.resume();
    probe.mic = sink.stream.getAudioTracks()[0];
    return sink.stream;
  };

  // Remove the normal STUN entries even on live. Do not inject a new ICE
  // server here: success must depend on the app consuming its /ice response.
  function relayOnly({ iceServers = [] } = {}) {
    const servers = iceServers.filter(
      ({ urls, username, credential }) =>
        username &&
        credential &&
        [urls].flat().length > 0 &&
        [urls]
          .flat()
          .every((url) =>
            localUrl
              ? url === localUrl
              : /^turns?:turn\.cloudflare\.com:(3478|5349|443|80)\?transport=(udp|tcp)$/.test(
                  url,
                ),
          ),
    );
    const use = tlsOnly
      ? servers
          .map((server) => ({
            ...server,
            urls: [server.urls]
              .flat()
              .filter(
                (url) => url === "turns:turn.cloudflare.com:443?transport=tcp",
              ),
          }))
          .filter((server) => server.urls.length)
      : servers;
    if (!use.length) throw Error("No authorized TURN route");
    return { iceServers: use, iceTransportPolicy: "relay" };
  }
  let attempts = 0;
  window.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(config) {
      attempts++;
      // Simulate a network change, then a failed automatic reconnection.
      super(
        reconnect && attempts === 2
          ? { iceServers: [], iceTransportPolicy: "relay" }
          : relayOnly(config),
      );
      probe.peer = this;
    }
    setConfiguration(config) {
      super.setConfiguration(relayOnly(config));
    }
    createDataChannel(...args) {
      const pipe = super.createDataChannel(...args);
      pipe.addEventListener("message", ({ data }) => {
        if (!(data instanceof ArrayBuffer) || data.byteLength !== 2404) return;
        const frame = new Int16Array(data);
        // A muted or empty frame does not prove the microphone path works.
        if (!frame.subarray(2).some((n) => Math.abs(n) > 100)) return;
        if (frame[0] === 0 && frame[1] === 0) probe.chat++;
        if (frame[0] === 1 && frame[1] >= 1 && frame[1] <= 4)
          probe.verses[frame[1] - 1]++;
      });
      return pipe;
    }
  };
}

async function device(url, role) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    serviceWorkers: "block",
  });
  pages.push(page);
  page.setDefaultTimeout(25000);
  page.on("pageerror", () => errors++);
  await page.addInitScript(install, { origin, localUrl, reconnect, tlsOnly });
  let sid;
  await page.route("**/*", async (route) => {
    const req = route.request();
    const path = new URL(req.url());
    if (path.origin !== origin) return route.abort();
    if (req.method() === "GET") {
      if (
        ["/", "/booth.js", "/health", "/tracks"].includes(path.pathname) ||
        /^\/beats\/[0-9a-f-]{36}\.m4a$/.test(path.pathname)
      )
        return route.continue();
      return route.abort();
    }
    if (
      req.method() !== "POST" ||
      !["/session", "/ice"].includes(path.pathname)
    )
      return route.abort();
    const body = req.postDataJSON();
    if (path.pathname === "/session") {
      if (body.seq === 1 && body.cmds[0]?.startsWith(role + " "))
        sid = body.sid;
      if (
        !sid ||
        sid !== body.sid ||
        body.cmds.some((cmd) => /^(find|judge) /.test(cmd))
      )
        return route.abort();
    } else {
      if (!sid || body.sid !== sid) return route.abort();
      if (!live) return route.fulfill({ json: localIce });
    }
    return route.continue();
  });
  const ice = page
    .waitForResponse((res) => res.url() === origin + "/ice", {
      timeout: 45000,
    })
    .then(async (res) => {
      if (!res.ok()) return false;
      const { iceServers } = await res.json();
      return iceServers.some(
        ({ username, credential, urls }) =>
          username &&
          credential &&
          [urls]
            .flat()
            .some((u) =>
              live ? /^turns?:turn\.cloudflare\.com:/.test(u) : u === localUrl,
            ),
      );
    })
    .catch(() => false);
  await page.goto(url);
  await page.click("#accept");
  return { page, ice };
}

try {
  if (live) {
    origin = "https://kabuto-mc.kabuto-masaya.chatgpt.site";
  } else {
    // The helper binds and relays only on 127.0.0.1. Its first line is a
    // single ICE configuration with new credentials on each invocation.
    localIce = JSON.parse(await launchProgram(binary, [], {}));
    localUrl = localIce.iceServers[0].urls;
    const match = /^turn:127\.0\.0\.1:(\d{1,5})\?transport=udp$/.exec(localUrl);
    assert.ok(match && +match[1] > 0 && +match[1] <= 65535);
    const output = await launchProgram(
      process.execPath,
      ["tests/worker-harness.mjs"],
      { PORT: "0" },
    );
    origin = output.split(" ").at(-1);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  }
  browser = await engine.launch();
  step = "create invitation";
  const host = await device(origin + "/?invite", "create");
  await host.page.click("#share");
  const invite = await host.page.evaluate(() => window.probe.invite);
  assert.ok(
    invite?.startsWith(origin + "/#") &&
      /^[a-f0-9]{32}$/.test(invite.slice(origin.length + 2)),
  );
  step = "join invitation";
  const guest = await device(invite, "join");
  step = "TURN credentials for both MCs";
  assert.ok((await Promise.all([host.ice, guest.ice])).every(Boolean));
  step = "ready and two-way voice";
  await Promise.all(
    pages.map(async (p) => {
      await p.locator("#ready:enabled").waitFor();
      await p.waitForFunction(() => window.probe.chat >= 12);
      await p.waitForFunction(async () => {
        const { peer, mic } = window.probe;
        if (mic.readyState !== "live") return false;
        const stats = await peer.getStats();
        return [...stats.values()].some(
          (s) =>
            s.type === "candidate-pair" &&
            s.nominated &&
            s.state === "succeeded" &&
            stats.get(s.localCandidateId)?.candidateType === "relay",
        );
      });
    }),
  );
  console.log(
    "PASS",
    engine.name(),
    tlsOnly ? "Cloudflare TCP/TLS 443" : live ? "Cloudflare" : "local",
    "TURN on both MCs, ready, bidirectional private audio",
  );
  if (reconnect) {
    step = "ready withdrawal and manual retry after a connection loss";
    await host.page.click("#ready");
    await guest.page.getByText("相手の準備ができました。").waitFor();
    for (const p of pages) await p.evaluate(() => window.probe.peer.close());
    await guest.page.locator("#retryVoice:visible").waitFor({ timeout: 32000 });
    for (const p of pages) {
      assert.equal(await p.isEnabled("#ready"), false);
      await p.evaluate(() => {
        window.probe.chat = 0;
      });
    }
    await guest.page.click("#retryVoice");
    for (const p of pages) {
      await p.locator("#ready:enabled").waitFor();
      await p.waitForFunction(() => window.probe.chat >= 12);
      assert.equal(await p.isVisible("#retryVoice"), false);
    }
    console.log(
      "PASS lost connection, withdrew ready, reconnected from guest in same room",
    );
  }
  step = "first verse";
  await host.page.click("#ready");
  await guest.page.click("#ready");
  await host.page.getByText("あなたの番", { exact: true }).waitFor();
  await guest.page.getByText("相手の番", { exact: true }).waitFor();
  await guest.page.waitForFunction(() => window.probe.verses[0] >= 12);
  if (full) {
    step = "four turns, battle result and rematch";
    await Promise.all(
      pages.map((p) =>
        p.getByText("バトル終了", { exact: true }).waitFor({ timeout: 145000 }),
      ),
    );
    for (const [i, p] of pages.entries()) {
      const { verses, bpm } = await p.evaluate(() => ({
        verses: window.probe.verses,
        bpm: parseInt(document.querySelector("#track small").textContent, 10),
      }));
      const expected = Math.ceil(38400 / bpm);
      for (const [turn, n] of verses.entries()) {
        if (turn % 2 === i) assert.equal(n, 0);
        else assert.ok(n >= expected * 0.9 && n <= expected);
      }
      await p.locator("#ready:enabled").waitFor();
      console.log(
        "PASS MC",
        i + 1,
        "received audible packets",
        verses,
        "of",
        expected,
        "per remote verse",
      );
    }
    await host.page.click("#ready");
    await guest.page.click("#ready");
    await host.page.getByText("あなたの番", { exact: true }).waitFor();
    await guest.page.getByText("相手の番", { exact: true }).waitFor();
    console.log("PASS finished all four turns and started a rematch");
  }
  step = "forfeit and microphone release";
  await host.page.click("#exit");
  await host.page.click("#giveup");
  await host.page.waitForFunction(() => window.probe.exited);
  await guest.page.getByText(/相手が棄権しました/).waitFor();
  for (const p of pages) {
    await p.waitForFunction(
      () =>
        window.probe.mic.readyState === "ended" &&
        window.probe.peer.connectionState === "closed",
    );
  }
  assert.equal(errors, 0);
  console.log("PASS first verse received, room closed, both mics released");
} catch (error) {
  // Playwright exceptions can include the invite URL or response data.
  console.error(
    "Relay test failed during",
    step,
    "on",
    engine.name(),
    error.name,
  );
  for (const p of pages)
    console.error(
      await p
        .evaluate(async () => {
          const { peer, chat, verses, mic } = window.probe;
          const stats = await peer?.getStats();
          return {
            state: peer?.connectionState,
            ice: peer?.iceConnectionState,
            chat,
            verses,
            mic: mic?.readyState,
            readyDisabled: document.getElementById("ready")?.disabled,
            status: document.getElementById("status")?.textContent,
            pairs: [...(stats?.values() ?? [])]
              .filter(
                (s) => s.type === "candidate-pair" && s.state === "succeeded",
              )
              .map((s) => [
                !!s.nominated,
                stats.get(s.localCandidateId)?.candidateType,
                stats.get(s.remoteCandidateId)?.candidateType,
              ]),
          };
        })
        .catch(() => "No stats"),
    );
  process.exitCode = 1;
} finally {
  await Promise.all(
    pages.map((p) =>
      (async () => {
        const exit = p
          .waitForResponse(
            (res) =>
              res.url() === origin + "/session" &&
              res.request().postDataJSON()?.cmds?.includes("bye"),
            { timeout: 2200 },
          )
          .catch(() => {});
        const ended = await p
          .evaluate(() => {
            window.dispatchEvent(new Event("pagehide"));
            return window.probe?.mic?.readyState;
          })
          .catch(() => null);
        if (ended && process.exitCode) await exit;
      })(),
    ),
  );
  try {
    await browser?.close();
  } finally {
    for (const child of children) child.kill();
  }
}
