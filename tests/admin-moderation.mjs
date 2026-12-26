// node tests/admin-moderation.mjs — isolated WebKit UI + real Worker, no deployment or persistent data.
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { mock } from "node:test";
import { webkit } from "playwright";
import worker from "../worker/service.mjs";
import { createWorkerEnv } from "./worker-harness.mjs";

const origin = "http://127.0.0.1";
const password = randomBytes(24).toString("hex");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const token = () => randomUUID().replaceAll("-", "");
process.env.BEAT_KEY_SHA256 = hash(password);
const env = createWorkerEnv();
const { outputFiles } = await build({
  entryPoints: ["beat-admin.js"],
  bundle: true,
  write: false,
  outdir: "dist",
  format: "iife",
  globalName: "adminPage",
  target: "safari16.4",
});
const asset = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text;
const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${readFileSync("style.css", "utf8")}${asset(".css")}</style><body><script>${asset(".js")};adminPage.openAdmin()</script></body></html>`;
async function post(path, payload) {
  const response = await worker.fetch(
    new Request(origin + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + password,
      },
      body: JSON.stringify(payload),
    }),
    env,
  );
  assert.equal(response.status, 200);
  return response.json();
}
function session(sid, seq, command) {
  return post("/session", {
    sid,
    seq,
    cmds: [command],
    ack: 0,
    consent: "v2-adult",
  });
}
async function report(target, reason) {
  const sid = token();
  await session(sid, 1, "find " + token());
  await session(token(), 1, "find " + target);
  const result = await session(sid, 2, "report " + reason);
  assert.equal(result.blocked, true);
  return result.receipt;
}
const target = token();
const targetMC = "MC-" + hash(target).slice(0, 10).toUpperCase();
// Create an expired suspension and an overdue, still-unreviewed report.
const oldTarget = token();
const oldMC = "MC-" + hash(oldTarget).slice(0, 10).toUpperCase();
const now = Date.now();
let time = now - 31 * 86400000;
const clock = mock.method(Date, "now", () => time);
let id, oldId;
try {
  oldId = await report(oldTarget, "sexual");
  await post("/publish?action=moderate", {
    id: oldId,
    action: "suspend",
    version: 1,
  });
  time = now - 49 * 3600000;
  id = await report(target, "abuse");
} finally {
  clock.mock.restore();
}
const receipt = id.slice(0, 8).toUpperCase();
await report(target, "other");
assert.equal(await report(token(), "block"), undefined);
const browser = await webkit.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  page.setDefaultTimeout(5500);
  const errors = [],
    changes = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Intercept every request. Send admin requests to the in-memory Worker only.
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/")
      return route.fulfill({ contentType: "text/html", body: html });
    if (url.pathname !== "/publish" || req.method() !== "POST")
      return route.abort();
    const body = req.postData();
    if (url.searchParams.get("action") === "moderate")
      changes.push(JSON.parse(body));
    const res = await worker.fetch(
      new Request(req.url(), {
        method: req.method(),
        headers: await req.allHeaders(),
        body,
      }),
      env,
    );
    await route.fulfill({ status: res.status, json: await res.json() });
  });
  await page.goto(origin + "/?admin");
  await page.fill(".ad-login input[type=password]", password);
  await page.click(".ad-login button");
  await page.click("[data-tab=reports]");
  const rows = page.locator(".ad-case");
  const search = page.locator(".ad-reports input");
  const filter = page.locator(".ad-reports select");
  const decide = async (label, cancel = false) => {
    await rows.getByText(label, { exact: true }).click();
    const prompt = page.locator(".ad-confirm[open]");
    assert.ok((await prompt.innerText()).includes(targetMC));
    assert.ok((await prompt.innerText()).includes(receipt));
    await prompt
      .getByText(cancel ? "キャンセル" : label, { exact: true })
      .click();
    await prompt.waitFor({ state: "detached" });
  };
  await rows.first().waitFor();
  assert.equal(await rows.count(), 3);
  await rows.getByText(/確認目安/).waitFor();
  await filter.selectOption("late");
  assert.equal(await rows.count(), 1);
  assert.ok((await rows.innerText()).includes(receipt));
  assert.ok((await rows.innerText()).includes("48時間経過"));
  assert.equal(
    await page.locator(".ad-reports a").getAttribute("href"),
    "/support",
  );
  await filter.selectOption("block");
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.locator("button").count(), 0);
  await filter.selectOption("all");
  await search.fill(targetMC.toLowerCase());
  assert.equal(await rows.count(), 2);
  await search.fill(receipt.toLowerCase());
  assert.equal(await rows.count(), 1);
  await decide("利用を停止", true);
  assert.deepEqual(changes, []);
  // Another administrator resolves this case. Our stale suspension must not be applied.
  await post("/publish?action=moderate", { id, action: "resolve", version: 1 });
  await decide("利用を停止");
  await page.getByText(/別の操作で更新/).waitFor();
  assert.deepEqual(changes, [{ id, action: "suspend", version: 1 }]);
  await decide("未対応に戻す");
  await rows.locator(".ad-new").waitFor();
  await decide("対応済みにする");
  await rows.locator(".ad-done").waitFor();
  await rows.getByText(/削除予定/).waitFor();
  await decide("利用を停止");
  await rows.getByText("停止を解除").waitFor();
  assert.equal((await session(token(), 1, "find " + target)).code, 4005);
  await filter.selectOption("suspended");
  await search.fill(targetMC);
  assert.equal(await rows.count(), 2);
  await search.fill(receipt);
  await decide("停止を解除");
  await page.getByText("該当する記録はありません。").waitFor();
  assert.equal((await session(token(), 1, "find " + target)).code, undefined);
  await filter.selectOption("resolved");
  await rows.locator("summary").click();
  await rows.getByText(/停止解除/).waitFor();
  assert.deepEqual(
    changes.map((c) => c.action),
    ["suspend", "reopen", "resolve", "suspend", "restore"],
  );
  assert(
    await page
      .locator(".ad-body")
      .evaluate((el) => el.scrollWidth === el.clientWidth),
  );
  // The deleted report cannot be recovered or reopened. The ban is still reversible.
  await filter.selectOption("suspended");
  await search.fill(oldMC);
  const remaining = await rows.innerText();
  assert.ok(!remaining.includes(oldId.slice(0, 8).toUpperCase()));
  assert.ok(!remaining.includes("性的な発言"));
  assert.equal(await rows.locator("button").count(), 1);
  assert.equal((await session(token(), 1, "find " + oldTarget)).code, 4005);
  await rows.getByText("停止を解除").click();
  const prompt = page.locator(".ad-confirm[open]");
  assert.ok((await prompt.innerText()).includes(oldMC));
  await prompt.getByText("停止を解除", { exact: true }).click();
  await page.getByText("該当する記録はありません。").waitFor();
  assert.equal(
    (await session(token(), 1, "find " + oldTarget)).code,
    undefined,
  );
  await page.click(".ad-logout");
  assert.equal(await page.locator("dialog").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: receipt + MC lookup, read-only blocks, confirmation, conflict, review history, suspension, 48h deadline, enforcement after report deletion, restoration and logout",
  );
} finally {
  await browser.close();
  env.close();
}
