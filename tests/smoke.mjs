import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const url = process.env.URL || "http://127.0.0.1:18968";
const browser = await chromium.launch({
  args: [
    "--disable-audio-output",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
  ],
});
const safari = await webkit.launch();
const errors = [];
async function page(engine = browser, width = 390) {
  const p = await engine.newPage({
    viewport: { width, height: 844 },
    isMobile: true,
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(25000);
  await p.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      value: async (data) => (window.inviteURL = data.url),
    });
  });
  await p.goto(url);
  await p.locator("#find").waitFor();
  return p;
}
try {
  for (const w of [320, 390, 430]) {
    const p = await page(safari, w);
    await p.locator(".lb-net[data-state=up]").waitFor();
    assert.equal(
      await p.evaluate(() => document.documentElement.scrollWidth),
      w,
    );
    if (process.env.CAPTURE)
      await p.screenshot({
        path: "tools/ui8/apple-" + w + ".png",
        fullPage: true,
      });
    await p.click(".lb-play");
    await p.waitForFunction(
      () => document.querySelector(".lb-music progress").value > 0,
    );
    await p.click(".lb-play");
    await p.click("#check");
    await p.getByText("試聴する", { exact: true }).click();
    await p.waitForFunction(
      () => document.querySelector("dialog progress").value > 0,
    );
    await p.getByText("ランダムで練習").click();
    await p.waitForFunction(
      () => document.querySelector(".practice progress")?.value > 0,
    );
    await p.click(".practice button");
    assert.ok(await p.isVisible("#find"));
    await p.click(".lb-profile");
    await p.fill("dialog input", "MC 808");
    await p.getByText("保存する", { exact: true }).click();
    await p.reload();
    assert.equal(
      await p.locator(".lb-profile").getAttribute("aria-label"),
      "マイページ　MC 808",
    );
    await p.close();
  }
  console.log(
    "PASS: WebKit 320/390/430px, preview, solo practice, profile persistence",
  );
  async function confirmAdult(p) {
    await p.click("#ageAdult");
    await p.click("#confirmAge");
    await p.check("#termsCheck");
    await p.click("#agree");
    assert.match(await p.innerText("#policy"), /通話/);
    await p.click("#accept");
  }
  const a = await page(),
    b = await page();
  await a.click("#enter");
  await a.getByText("ルームを作る", { exact: true }).click();
  await confirmAdult(a);
  await a.click("#share");
  const invite = await a.evaluate(() => window.inviteURL);
  assert(invite?.startsWith(url + "/#"), "missing invite");
  await b.click("#enter");
  await b.fill("input", invite);
  await b.getByText("参加する", { exact: true }).click();
  await confirmAdult(b);
  for (const p of [a, b])
    await p.getByText("2人で通話中", { exact: true }).waitFor();
  console.log("PASS: invite, two-way pre-match call");
  if (url.startsWith("http://127.0.0.1")) {
    await a.click("#safety");
    await a.click("[data-reason=block]");
    await a.getByText("ブロックしました", { exact: true }).waitFor();
    await b.getByText(/相手が退出/).waitFor();
    console.log("PASS: private room blocking");
  } else {
    await a.click("#exit");
    await b.getByText(/相手が退出/).waitFor();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await safari.close();
}
