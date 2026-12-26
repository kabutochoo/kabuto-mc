// Run after npm run build. Every request is fulfilled by the local bundle.
// ACCESS_FULL=1 includes all four verses and the post-match room.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chromium, webkit } from "playwright";
import { spawn } from "node:child_process";
import { once } from "node:events";

const minor = "v2-minor-guardian";
const fullMatch = process.env.ACCESS_FULL === "1";
const consent = (page) => page.evaluate(() => localStorage.getItem("mcAccess"));

function installProbe() {
  Object.defineProperty(navigator, "share", {
    value: async ({ url }) => {
      window.inviteURL = url;
    },
  });
  window.probe = { sent: 0, received: 0, opened: 0, chat: 0 };
  window.verses = [0, 0, 0, 0];
  const make = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (...args) {
    const pipe = make.apply(this, args);
    pipe.addEventListener("open", () => window.probe.opened++);
    pipe.addEventListener("message", ({ data }) => {
      window.probe.received++;
      const index = new Int16Array(data)[1];
      if (index === 0) window.probe.chat++;
      else window.verses[index - 1]++;
    });
    const send = pipe.send.bind(pipe);
    pipe.send = (frame) => {
      window.probe.sent++;
      if (new Int16Array(frame)[1] === 0) window.probe.chat++;
      send(frame);
    };
    return pipe;
  };
  // Leave Web Audio processing active but suppress local speaker output.
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (target, ...args) {
    if (target === this.context.destination) {
      const sink = this.context.createGain();
      sink.gain.value = 0;
      connect.call(sink, target);
      connect.call(this, sink, ...args);
      return target;
    }
    return connect.call(this, target, ...args);
  };
  // Never use a physical microphone. Unlock a synthetic source on a real gesture.
  window.addEventListener(
    "click",
    () => {
      window.sourceContext = new AudioContext();
      window.sourceContext.resume();
    },
    { once: true, capture: true },
  );
  MediaDevices.prototype.getUserMedia = async () => {
    const ctx = window.sourceContext;
    const tone = ctx.createOscillator();
    const destination = ctx.createMediaStreamDestination();
    tone.connect(destination);
    tone.start();
    await ctx.resume();
    window.captureTrack = destination.stream.getAudioTracks()[0];
    return destination.stream;
  };
}

async function checkNotice(page, dialog) {
  const list = page.locator(dialog + " .conduct");
  await list.waitFor();
  const rules = await list.innerText();
  for (const word of ["乱暴", "下品", "酒", "たばこ", "薬物", "武器", "成人向け"]) {
    assert.ok(rules.includes(word), word);
  }
  assert.ok(await page.locator(dialog).evaluate(
    (el) => el.scrollWidth <= el.clientWidth + 1,
  ));
}

async function acceptGuardian(page) {
  await page.click("#guardian");
  await checkNotice(page, ".entry");
  assert.equal(await page.locator("#ageAdult").count(), 0);
  assert.equal(await page.isDisabled("#agree"), true);
  await page.check("#termsCheck");
  assert.equal(await page.isDisabled("#agree"), true);
  await page.uncheck("#termsCheck");
  await page.check("#parentCheck");
  assert.equal(await page.isDisabled("#agree"), true);
  await page.check("#termsCheck");
  await page.click("#agree");
  assert.equal(await consent(page), minor);
  await checkNotice(page, "#rules");
}

async function checkSilence(pages, afterMatch = false) {
  // Include at least ten 50 ms audio packet intervals on connected channels.
  const counts = () =>
    Promise.all(pages.map((p) => p.evaluate(() => window.probe)));
  const start = await counts();
  await pages[0].waitForTimeout(600);
  assert.deepEqual(await counts(), start);
  for (const [index, p] of pages.entries()) {
    const { opened, sent, received, chat } = start[index];
    assert.equal(opened, 1);
    assert.equal(chat, 0);
    if (afterMatch) {
      assert.ok(sent > 100 && received > 100);
      const verses = await p.evaluate(() => window.verses);
      assert.deepEqual(
        verses.map((n) => n > 100),
        index === 0 ? [false, true, false, true] : [true, false, true, false],
      );
    } else {
      assert.equal(sent + received, 0);
    }
    assert.equal(await p.innerText("#micStatus"), "マイクOFF");
    assert.deepEqual(
      await p.evaluate(() => [
        window.captureTrack.readyState,
        window.captureTrack.enabled,
      ]),
      ["live", false],
    );
  }
}

async function test(engine) {
  // Two WebKit contexts cannot reliably establish loopback ICE on this Mac.
  const partner = await chromium.launch({
    args: [
      "--disable-audio-output",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  let browser = partner;
  const secret = randomBytes(24).toString("hex");
  const server = spawn(process.execPath, ["tests/worker-harness.mjs"], {
    env: {
      ...process.env,
      PORT: "0",
      WORKER_ENTRY: "./dist/index.mjs",
      BEAT_KEY_SHA256: createHash("sha256").update(secret).digest("hex"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let origin;
  const errors = [];
  const admissions = [];
  const devices = [];
  async function device(url, width = 390, client = browser, existingContext) {
    const context =
      existingContext ??
      (await client.newContext({
        viewport: { width, height: 844 },
        isMobile: true,
        serviceWorkers: "block",
      }));
    const p = await context.newPage();
    devices.push(p);
    p.setDefaultTimeout(15000);
    p.on("pageerror", (err) => errors.push(err.message));
    await p.addInitScript(installProbe);
    await p.route("**/*", async (route) => {
      const request = route.request();
      const uri = new URL(request.url());
      if (uri.origin !== origin) {
        errors.push("Unexpected external request");
        return route.abort();
      }
      const body = request.postDataBuffer();
      if (uri.pathname === "/session") {
        const { seq, consent, cmds } = JSON.parse(body);
        if (seq === 1) admissions.push([cmds[0].split(" ")[0], consent]);
      }
      return route.continue();
    });
    await p.goto(url);
    return p;
  }
  try {
    const [start] = await once(server.stdout, "data", {
      signal: AbortSignal.timeout(5000),
    });
    origin = start.toString().trim().split(" ").at(-1);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    if (engine !== chromium) browser = await engine.launch();
    const host = await device(origin + "/?match", 320);
    await host.click("#ageAdult");
    await host.click("#chooseAgain");
    await host.click("#ageYoung");
    await host.click("#confirmAge");
    await host.click("#guardian");
    await host.click(".entry .cancel");
    assert.equal(await consent(host), null);
    await host.click("#judge");
    await acceptGuardian(host);
    assert.equal(await host.innerText("#mode"), "審査員として参加");
    await host.click("#rules [data-close]");
    await host.click(".lb-settings");
    await host.click("a[href='/?access']");
    await host.waitForFunction(() =>
      document.querySelector("#mcNumber")?.textContent.startsWith("MC-"),
    );
    const number = await host.innerText("#mcNumber");
    assert.match(number, /^MC-[A-F0-9]{10}$/);
    assert.deepEqual(admissions, []);
    const judge = await device(
      origin + "/?judge",
      320,
      browser,
      host.context(),
    );
    await checkNotice(judge, "#rules");
    await judge.click("#accept");
    await judge
      .getByText("審査する試合を探しています", { exact: true })
      .waitFor();
    assert.equal(await judge.evaluate(() => !!window.captureTrack), false);
    await host.bringToFront();
    host.once("dialog", (d) => d.dismiss());
    await host.click("#changeAccess");
    assert.equal(await consent(host), minor);
    host.once("dialog", (d) => d.accept());
    await host.click("#changeAccess");
    await host.waitForFunction(() => !localStorage.getItem("mcAccess"));
    await judge
      .getByText("参加の同意または端末情報が変更されました", { exact: true })
      .waitFor();
    assert.equal(await judge.isVisible("#next"), false);
    await judge.close();
    assert.equal(
      await host.evaluate(() => localStorage.getItem("mcBracket")),
      "minor",
    );
    await host.click(".entry .cancel");
    // Creating a room after dismissing someone else's invite must use a fresh key.
    const cancelled = "#0123456789abcdef0123456789abcdef";
    await host.goto(origin + "/?invite" + cancelled);
    await host.click(".entry .cancel");
    await host.click("#enter");
    await host.getByText("ルームを作る", { exact: true }).click();
    assert.equal(await host.locator("#ageAdult").count(), 0);
    await acceptGuardian(host);
    await host.getByText(new RegExp(number)).waitFor();
    assert.match(await host.innerText("#policy"), /試合前後の通話はありません/);
    assert.deepEqual(admissions, [["judge", minor]]);
    assert.equal(await host.evaluate(() => !!window.captureTrack), false);
    await host.click("#accept");
    await host.click("#share");
    const invite = await host.evaluate(() => window.inviteURL);
    assert.equal(new URL(invite).origin, origin);
    assert.match(new URL(invite).hash, /^#[a-f0-9]{32}$/);
    assert.notEqual(new URL(invite).hash, cancelled);

    const adult = await device(invite);
    await adult.click("#ageAdult");
    await adult.click("#confirmAge");
    assert.equal(await adult.locator("#parentCheck").count(), 0);
    await checkNotice(adult, ".entry");
    await adult.check("#termsCheck");
    await adult.click("#agree");
    await checkNotice(adult, "#rules");
    await adult.click("#accept");
    await adult.getByText(/招待リンクの期限か参加区分/).waitFor();
    for (const p of [adult, host]) {
      assert.equal(await p.evaluate(() => !!window.captureTrack), false);
      assert.equal(await p.isVisible("#ready"), false);
    }
    await adult.close();
    const guest = await device(invite, 390, partner);
    await guest.click("#ageYoung");
    await guest.click("#confirmAge");
    await acceptGuardian(guest);
    const identifier = /MC-[A-F0-9]{10}/;
    await guest.locator("#number").filter({ hasText: identifier }).waitFor();
    const guestNumber = (await guest.innerText("#number")).match(identifier)[0];
    assert.notEqual(guestNumber, number);
    assert.match(
      await guest.innerText("#policy"),
      /試合前後の通話はありません/,
    );
    await guest.click("#accept");
    for (const p of [host, guest]) await p.locator("#ready:enabled").waitFor();
    assert.deepEqual(admissions, [
      ["judge", minor],
      ["create", minor],
      ["join", "v2-adult"],
      ["join", minor],
    ]);
    await guest.click("#mute");
    await guest.click("#mute");
    await host.click("#ready");
    await guest
      .getByText("相手の準備ができました。", { exact: true })
      .waitFor();
    await checkSilence([host, guest]);
    if (fullMatch) {
      await guest.click("#ready");
      for (const p of [host, guest])
        await p
          .getByText("バトル終了", { exact: true })
          .waitFor({ timeout: 135000 });
      await checkSilence([host, guest], true);
    }
    // Exercise receipt rendering in each browser, and both invite roles.
    const [reporter, reported] =
      engine === webkit ? [host, guest] : [guest, host];
    await reporter.click("#safety");
    await reporter.click("[data-reason=abuse]");
    await reporter.getByText("ブロックしました", { exact: true }).waitFor();
    await reported.getByText(/相手が退出/).waitFor();
    const feed = await fetch(origin + "/publish?action=reports", {
      method: "POST",
      headers: { authorization: "Bearer " + secret },
    });
    assert.equal(feed.status, 200);
    const reports = await feed.json();
    assert.equal(reports.length, 1);
    const [report] = reports;
    assert.equal(report.reason, "abuse");
    assert.equal(report.status, "open");
    assert.equal("MC-" + report.to, reported === host ? number : guestNumber);
    assert.equal("MC-" + report.from, reporter === host ? number : guestNumber);
    const receipt = report.id.slice(0, 8).toUpperCase();
    assert.match(receipt, /^[A-F0-9]{8}$/);
    const message = await reporter.innerText("#hint");
    assert.ok(message.includes("受付番号 " + receipt));
    assert.ok(message.includes("48時間"));
    assert(!(await reported.innerText("body")).includes(receipt));
    for (const p of [host, guest])
      assert.equal(
        await p.evaluate(() => window.captureTrack.readyState),
        "ended",
      );
    assert.deepEqual(errors, []);
    console.log(
      "PASS",
      engine.name() + "+chromium",
      "consent, cross-tab withdrawal, fresh invite key, age isolation, silence, receipt and mic release" +
        (fullMatch ? " (including all verses and post-match)" : ""),
    );
  } catch (error) {
    for (const p of devices)
      if (!p.isClosed())
        console.error(
          engine.name(),
          await p.evaluate(() => [
            document.querySelector("dialog[open] h2")?.textContent,
            document.getElementById("status")?.textContent,
            document.getElementById("micStatus")?.textContent,
            window.probe,
          ]),
        );
    console.error(errors, admissions);
    throw error;
  } finally {
    try {
      await Promise.all([...new Set([browser, partner])].map((b) => b.close()));
    } finally {
      server.kill();
    }
  }
}
if (fullMatch) {
  const results = await Promise.allSettled([test(chromium), test(webkit)]);
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
} else {
  for (const engine of [chromium, webkit]) await test(engine);
}
