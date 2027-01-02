import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../worker/service.mjs";
import { createWorkerEnv } from "./worker-harness.mjs";

const origin = "https://battle.test";
const token = () => crypto.randomUUID().replaceAll("-", "");
const relay = {
  urls: [
    "turn:turn.cloudflare.com:3478?transport=udp",
    "turn:turn.cloudflare.com:3478?transport=tcp",
    "turns:turn.cloudflare.com:5349?transport=tcp",
    "turn:turn.cloudflare.com:443?transport=udp",
    "turn:turn.cloudflare.com:80?transport=tcp",
    "turns:turn.cloudflare.com:443?transport=tcp",
  ],
  username: "test-user." + token(),
  credential: token() + token(),
};
const empty = { iceServers: [] };
const issued = { iceServers: [relay] };

function setup(t) {
  const env = createWorkerEnv();
  t.after(() => env.close());
  env.TURN_KEY_ID = token();
  env.TURN_KEY_API_TOKEN = "k1" + token() + token();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const advance = (ms) => (now += ms);
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json(issued, { status: 201 }),
  );
  const post = (path, body, options = {}) =>
    worker.fetch(
      new Request(origin + path, {
        method: "POST",
        headers: { origin, "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify(body),
        ...options,
      }),
      env,
    );
  function player() {
    const sid = token();
    let seq = 0;
    async function send(...cmds) {
      const reply = await post("/session", {
        sid,
        cmds,
        ack: 0,
        seq: ++seq,
        consent: "v2-adult",
        flow: 1,
        ice: 1,
      });
      assert.equal(reply.status, 200);
      return reply.json();
    }
    return { sid, send, ice: () => post("/ice", { sid }) };
  }
  async function match() {
    const a = player(),
      b = player();
    await a.send("find " + token());
    assert.equal((await b.send("find " + token())).active, true);
    return [a, b];
  }
  async function read() {
    return JSON.parse(
      (await env.DB.prepare("SELECT body FROM arena WHERE id=1").first()).body,
    );
  }
  return { env, advance, provider, post, player, match, read };
}

async function expect(pending, status, body = empty) {
  const response = await pending;
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await response.json(), body);
}

test("Only paired MCs and their judge receive sanitized, temporary TURN access", async (t) => {
  const { env, provider, player, match, read } = setup(t);
  const j = player();
  await j.send("judge " + token());
  await expect(j.ice(), 403);
  const [a, b] = await match();
  provider.mock.mockImplementation(() =>
    Response.json(
      {
        providerMetadata: env.TURN_KEY_API_TOKEN,
        iceServers: [
          { urls: ["stun:stun.cloudflare.com:3478"] },
          { urls: relay.urls, username: "missing-credential" },
          { ...relay, username: env.TURN_KEY_API_TOKEN },
          { ...relay, credential: env.TURN_KEY_ID },
          {
            ...relay,
            privateField: env.TURN_KEY_API_TOKEN,
            urls: [
              ...relay.urls,
              relay.urls[0],
              "turn:turn.cloudflare.com:53?transport=udp",
              "turns:turn.cloudflare.com.evil.test:443?transport=tcp",
              "turn:127.0.0.1:3478",
            ],
          },
        ],
      },
      { status: 201, headers: { "set-cookie": "issuer_private=test" } },
    ),
  );
  for (const peer of [a, b, j]) await expect(peer.ice(), 200, issued);
  assert.equal(provider.mock.callCount(), 3);
  for (const call of provider.mock.calls) {
    const [url, init] = call.arguments;
    assert.equal(
      url,
      "https://rtc.live.cloudflare.com/v1/turn/keys/" +
        env.TURN_KEY_ID +
        "/credentials/generate-ice-servers",
    );
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.deepEqual(init.headers, {
      Authorization: "Bearer " + env.TURN_KEY_API_TOKEN,
      "Content-Type": "application/json",
    });
    assert.deepEqual(JSON.parse(init.body), { ttl: 900 });
    assert.ok(init.signal instanceof AbortSignal);
  }
  const arena = JSON.stringify(await read());
  for (const value of [
    env.TURN_KEY_ID,
    env.TURN_KEY_API_TOKEN,
    relay.username,
    relay.credential,
  ]) {
    assert(!arena.includes(value));
    for (const p of [a, b, j])
      assert(!JSON.stringify(await p.send()).includes(value));
  }
});

test("ICE accepts only a small same-origin JSON POST with one valid SID", async (t) => {
  const { match, post, provider } = setup(t);
  const [{ sid }] = await match();
  const req = (options) => post("/ice", { sid }, options);
  await expect(req({ method: "GET", body: null }), 405);
  await expect(
    req({
      headers: {
        origin: "https://other.test",
        "content-type": "application/json",
      },
    }),
    403,
  );
  await expect(req({ headers: { "content-type": "application/jsonx" } }), 400);
  await expect(req({ body: "{" }), 400);
  await expect(req({ body: " ".repeat(257) }), 413);
  await expect(post("/ice?sid=" + sid, { sid }), 400);
  for (const body of [
    null,
    [],
    {},
    { sid: 1 },
    { sid: "x" },
    { sid: sid + " " },
    { sid, ttl: 86400 },
  ])
    await expect(post("/ice", body), 400);
  await expect(post("/ice", { sid: token() }), 403);
  assert.equal(provider.mock.callCount(), 0);
  await expect(req(), 200, issued);
});

test("An invitation needs a guest. Departure or idle expiry immediately revokes eligibility", async (t) => {
  const { player, match, advance, provider } = setup(t);
  const room = token(),
    host = player(),
    guest = player();
  await host.send("create " + room + " " + token());
  await expect(host.ice(), 403);
  await guest.send("join " + room + " " + token());
  await expect(guest.ice(), 200, issued);
  await guest.send("bye");
  for (const peer of [host, guest]) await expect(peer.ice(), 403);
  const [a, b] = await match();
  advance(20000);
  await a.send();
  advance(11000);
  for (const peer of [a, b]) await expect(peer.ice(), 403);
  assert.equal(provider.mock.callCount(), 1);
});

test("A suspension or a departure during issuance prevents credential delivery", async (t) => {
  const { env, match, provider, read } = setup(t);
  const [a, b] = await match();
  const state = await read();
  state.suspensions = { [state.users[a.sid].tag]: { at: Date.now() } };
  await env.DB.prepare("UPDATE arena SET body=? WHERE id=1")
    .bind(JSON.stringify(state))
    .run();
  await expect(a.ice(), 403);
  assert.equal(provider.mock.callCount(), 0);
  provider.mock.mockImplementation(async () => {
    await b.send("bye");
    return Response.json(issued);
  });
  await expect(b.ice(), 403);
  assert.equal(provider.mock.callCount(), 1);
});

test("No key, a partial key, or invalid configuration uses direct ICE without contacting the issuer", async (t) => {
  const { env, match, provider, read } = setup(t);
  const [a] = await match();
  const before = await read();
  for (const id of [undefined, "", "../../invalid"]) {
    env.TURN_KEY_ID = id;
    await expect(a.ice(), 200);
  }
  env.TURN_KEY_ID = token();
  delete env.TURN_KEY_API_TOKEN;
  await expect(a.ice(), 200);
  assert.equal(provider.mock.callCount(), 0);
  assert.deepEqual(await read(), before);
});

test("Issuer failures return no credentials and never expose the error", async (t) => {
  const { match, provider, env } = setup(t);
  for (const mock of [
    () => {
      throw Error(env.TURN_KEY_API_TOKEN);
    },
    () => Response.json(issued, { status: 500 }),
    () => Response.redirect("https://other.test", 307),
    () => new Response("malformed"),
    () => Response.json({ iceServers: relay }),
    () =>
      Response.json({
        iceServers: [null, {}, { ...relay, username: "bad\nname" }],
      }),
  ]) {
    const [a] = await match();
    provider.mock.mockImplementation(mock);
    await expect(a.ice(), 200);
    await expect(a.ice(), 429);
    await a.send("bye");
  }
  assert.equal(provider.mock.callCount(), 6);
});

test("A stalled issuer is aborted after 1.8 seconds", async (t) => {
  const { match, provider } = setup(t);
  const [a] = await match();
  const reached = Promise.withResolvers();
  provider.mock.mockImplementation(
    (_, { signal }) =>
      new Promise((resolve, reject) => {
        reached.resolve(signal);
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = a.ice();
  const signal = await reached.promise;
  t.mock.timers.tick(1799);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  await expect(pending, 200);
});

test("D1 reserves a single request per SID for 60 seconds even across concurrent attempts", async (t) => {
  const { match, provider, advance } = setup(t);
  const [a, b] = await match();
  const responses = await Promise.all([a.ice(), a.ice(), a.ice()]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 429, 429]);
  assert.equal(provider.mock.callCount(), 1);
  for (const step of [20000, 20000, 19999]) {
    advance(step);
    await a.send();
    await b.send();
  }
  await expect(a.ice(), 429);
  advance(1);
  await expect(a.ice(), 200, issued);
  assert.equal(provider.mock.callCount(), 2);
});

test("Global rolling limit survives room churn and expires after 60 seconds", async (t) => {
  const { match, provider, advance, read } = setup(t);
  for (let i = 0; i < 48; i++) {
    const [a, b] = await match();
    await expect(a.ice(), 200, issued);
    await expect(b.ice(), 200, issued);
    await a.send("bye");
  }
  const [c] = await match();
  await expect(c.ice(), 429);
  assert.equal(provider.mock.callCount(), 96);
  advance(60001);
  const [d] = await match();
  await expect(d.ice(), 200, issued);
  assert.equal(Object.keys((await read()).iceRequests).length, 1);
});
