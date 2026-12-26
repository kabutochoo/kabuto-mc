import { webkit } from "playwright";
import assert from "node:assert/strict";
const url = process.env.URL || "http://127.0.0.1:18968";
const browser = await webkit.launch();
try {
  const p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  p.setDefaultTimeout(12000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.addInitScript(() => {
    window.events = [];
    window.ReactNativeWebView = { postMessage: (v) => window.events.push(v) };
  });
  for (const mode of ["beats", "solo", "local"]) {
    await p.goto(url + "/?" + mode + "&volume=80");
    if (mode === "beats") await p.getByText("ランダムで練習").click();
    await p.waitForFunction(
      () =>
        document.querySelector(".practice progress")?.value > 0 ||
        document.querySelector(".practice button.primary"),
    );
    if (await p.locator(".practice button.primary").isVisible())
      await p.click(".practice button.primary");
    await p.waitForFunction(
      () => document.querySelector(".practice progress")?.value > 0,
    );
    assert.match(
      await p.innerText(".practice h2"),
      mode === "local" ? /MC 01/ : /ひとり練習/,
    );
    await p.getByRole("button", { name: "終了", exact: true }).click();
    await p.waitForFunction(() => window.events.includes("exit"));
    assert.deepEqual(await p.evaluate(() => window.events), ["loaded", "exit"]);
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: WebKit practice from native bridge, including autoplay restrictions and exit",
  );
} finally {
  await browser.close();
}
