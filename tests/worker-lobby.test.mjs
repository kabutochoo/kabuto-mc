// The service runs directly against a fresh in-memory database with no network.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import worker from "../worker/service.mjs";
import { createWorkerEnv } from "./worker-harness.mjs";

const token = () => randomUUID().replaceAll("-", "");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const base = "http://127.0.0.1";

function setup(t) {
  const env = createWorkerEnv();
  t.after(() => env.close());
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  async function health(players, battles) {
    const res = await worker.fetch(new Request(base + "/health"), env);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { online: true, players, battles });
  }
  async function post(sid, seq, cmds, ack = 0) {
    const req = new Request(base + "/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sid, cmds, ack, seq }),
    });
    const res = await worker.fetch(req, env);
    assert.equal(res.status, 200);
    return res.json();
  }
  function player(key = token()) {
    const sid = token();
    let seq = 0;
    let ack = 0;
    const request = async (...cmds) => {
      const reply = await post(sid, ++seq, cmds, ack);
      if (reply.events?.length) ack = reply.events.at(-1)[0];
      return reply;
    };
    const send = async (...cmds) => {
      const { events = [], blocked, code } = await request(...cmds);
      assert.equal(code, undefined);
      return blocked
        ? "blocked"
        : events.length
          ? JSON.parse(events.at(-1)[1]).type
          : null;
    };
    return { sid, key, send, request };
  }
  const read = async () =>
    JSON.parse(
      (await env.DB.prepare("SELECT body FROM arena WHERE id=1").first()).body,
    );
  const elapse = (ms) => (now += ms);
  async function linger(peers, seconds) {
    for (let n = 0; n < seconds; n += 10) {
      elapse(10000);
      for (const peer of peers) await peer.send();
    }
  }
  async function checkReport(from, to, reason) {
    const keys = Object.values((await read()).blocks);
    assert.equal(keys.length, 1);
    assert.equal(keys[0].reason, reason);
    assert.equal(keys[0].from, digest(from.key));
    assert.equal(keys[0].to, digest(to.key));
  }
  return { env, health, post, player, read, elapse, linger, checkReport };
}

async function lobby(t) {
  const context = setup(t);
  const { health, player, read, elapse } = context;
  await health(0, 0);
  const judge = player();
  assert.equal(await judge.send("judge " + judge.key), "waiting");
  assert.equal(await judge.send("report block 0"), "failed");
  await health(1, 0);
  const mc = [player(), player()];
  await mc[0].send("find " + mc[0].key);
  await health(2, 0);
  await mc[1].send("find " + mc[1].key);
  await health(3, 0);
  const room = Object.values((await read()).rooms)[0];
  if (room.ids[0] !== mc[0].sid) mc.reverse();
  async function start() {
    await mc[0].send("ready");
    assert.equal(await mc[1].send("ready"), "turn");
    await health(3, 1);
  }
  async function advance(i) {
    elapse(22500);
    for (const p of [...mc, judge]) await p.send();
    assert.equal(await mc[i % 2].send("done"), i === 3 ? "vote" : "turn");
  }
  return {
    ...context,
    judge,
    mc,
    start,
    advance,
  };
}

for (const phase of ["lobby", "turn", "vote", "over"]) {
  test("Worker judge targets the selected MC during " + phase, async (t) => {
    const { judge, mc, health, start, advance, checkReport } = await lobby(t);
    assert.equal(await judge.send("report other"), "failed");
    assert.equal(await judge.send("report block 2"), "failed");
    assert.equal(await mc[0].send("report abuse 1"), "failed");
    if (phase !== "lobby") {
      await start();
      await advance(0);
      if (phase !== "turn") {
        for (let i = 1; i < 4; i++) await advance(i);
        await health(3, 0);
        if (phase === "over") assert.equal(await judge.send("vote 1"), "over");
        assert.equal(await judge.send("report abuse"), "failed");
      }
    }
    // A report opened in turn 0 still identifies MC 0 when MC 1 starts.
    const slot = phase === "turn" ? 0 : 1;
    assert.equal(await judge.send("report abuse " + slot), "blocked");
    await checkReport(judge, mc[slot], "abuse");
    await health(2, phase === "turn" ? 1 : 0);
  });
}

test("Worker accepts a legacy judge report on the current speaker", async (t) => {
  const { judge, mc, start, checkReport } = await lobby(t);
  await start();
  assert.equal(await judge.send("report block"), "blocked");
  await checkReport(judge, mc[0], "block");
});

test("Worker MC report closes the room and excludes closed sessions", async (t) => {
  const { mc, health, checkReport } = await lobby(t);
  assert.equal(await mc[1].send("report other"), "blocked");
  await checkReport(mc[1], mc[0], "other");
  await health(0, 0);
});

test("Worker excludes stale sessions before the next session write", async (t) => {
  const { start, health, elapse } = await lobby(t);
  await start();
  elapse(31000);
  await health(0, 0);
});

test("MCs keep talking before and after a judged battle, then rematch without the judge", async (t) => {
  const { judge, mc, start, advance, health, linger, read } = await lobby(t);
  await linger([...mc, judge], 240);
  await health(3, 0);
  await start();
  for (let i = 0; i < 4; i++) await advance(i);
  assert.equal(await judge.send("vote 1"), "over");
  assert.equal((await judge.request("bye")).code, 4002);
  for (const peer of mc) {
    const { events } = await peer.request();
    const states = events.map(([, value]) => JSON.parse(value));
    assert.equal(states.find((e) => e.type === "over").winner, 1);
    assert.equal(states.at(-1).type, "judgeLeft");
  }
  await linger(mc, 240);
  await health(2, 0);
  const room = Object.values((await read()).rooms)[0];
  assert.deepEqual(
    room.ids,
    mc.map((peer) => peer.sid),
  );
  await mc[0].send("ready");
  assert.equal(await mc[1].send("ready"), "turn");
  await health(2, 1);
});

test("Judge withdrawal during voting returns both MCs to a lasting call", async (t) => {
  const { judge, mc, start, advance, health, linger } = await lobby(t);
  await start();
  for (let i = 0; i < 4; i++) await advance(i);
  await judge.request("bye");
  for (const peer of mc) assert.equal(await peer.send(), "over");
  await linger(mc, 120);
  await health(2, 0);
});

test("Invitations bind each MC's own device and respect blocks in both modes", async (t) => {
  const { player, health, read, checkReport, linger } = setup(t);
  const room = token();
  const host = player(),
    guest = player();
  assert.equal((await player().request("create " + room)).code, 4001);
  assert.equal(await host.send("create " + room + " " + host.key), "room");
  assert.equal((await player().request("join " + room)).code, 4001);
  assert.equal(
    (await player().request("join " + room + " " + host.key)).code,
    4003,
  );
  assert.equal(await guest.send("join " + room + " " + guest.key), "room");
  await linger([host, guest], 240);
  await health(2, 0);
  const state = JSON.stringify(await read());
  assert(!state.includes(host.key) && !state.includes(guest.key));
  assert.equal(await guest.send("report abuse"), "blocked");
  await checkReport(guest, host, "abuse");
  await health(0, 0);
  const nextRoom = token();
  const invite = player();
  await invite.send("create " + nextRoom + " " + guest.key);
  assert.equal(
    (await player().request("join " + nextRoom + " " + host.key)).code,
    4001,
  );
  assert.equal(await player().send("join " + nextRoom + " " + token()), "room");
  await invite.request("bye");
  assert.equal(await player().send("find " + guest.key), "waiting");
  assert.equal(await player().send("find " + host.key), "waiting");
  await health(2, 0);
  assert.equal(Object.keys((await read()).rooms).length, 0);
});

test("Unclaimed invitations time out, and the host can immediately queue again", async (t) => {
  const { player, elapse, linger, health } = setup(t);
  const host = player();
  await host.send("create " + token() + " " + host.key);
  await linger([host], 180);
  elapse(1000);
  await health(0, 0);
  assert.equal((await host.request()).code, 4004);
  assert.equal(await player().send("find " + host.key), "waiting");
});

test("A disconnected MC ends the pair and releases the remaining MC", async (t) => {
  const { mc, health, elapse, player } = await lobby(t);
  elapse(15000);
  await mc[0].send();
  elapse(16000);
  await health(0, 0);
  assert.equal((await mc[0].request()).code, 4002);
  assert.equal(await player().send("find " + mc[0].key), "waiting");
});

test("Cancelling before registration prevents a delayed request from re-queuing the MC", async (t) => {
  const { post, health, player } = setup(t);
  const { sid, key } = player();
  assert.equal((await post(sid, 2, ["bye"])).code, 4002);
  assert.equal((await post(sid, 1, ["find " + key])).code, 4002);
  await health(0, 0);
  assert.equal(await player().send("find " + key), "waiting");
  await health(1, 0);
});

const builtin = { id: "midnight", title: "MIDNIGHT", bpm: 96 };
const metadata = (bpm = 120) => ({
  id: randomUUID(),
  title: "夜の交差点",
  bpm,
});
// These fixtures exercise server-side container identification. The uploader
// separately decodes the complete file to verify duration before sending it.
const wav = Buffer.from("RIFF....WAVEfmt ");
const mp3 = Buffer.from("ID3.........");
const m4a = Buffer.from("....ftypM4A ....");
function publishing(t) {
  const context = setup(t);
  const { env } = context;
  const password = "mc!" + token();
  env.BEAT_KEY_SHA256 = digest(password);
  const get = (path) => worker.fetch(new Request(base + path), env);
  const tracks = async () => (await get("/tracks")).json();
  const file = (id) => get("/beats/" + id + ".m4a");
  const admin = (action, body, meta, secret = password) => {
    const headers = { authorization: "Bearer " + secret };
    if (meta) headers["x-track"] = encodeURIComponent(JSON.stringify(meta));
    return worker.fetch(
      new Request(base + "/publish?action=" + action, {
        method: "POST",
        headers,
        body,
      }),
      env,
    );
  };
  const upload = (meta, bytes = m4a) => admin("upload", bytes, meta);
  const toggle = (id, enabled) =>
    admin("toggle", JSON.stringify({ id, enabled }));
  return { ...context, admin, tracks, file, upload, toggle };
}

test("Publishing and reports require a configured administrator password", async (t) => {
  const { env, admin, tracks } = publishing(t);
  assert.deepEqual(await tracks(), [builtin]);
  for (const action of ["list", "reports", "toggle", "upload"]) {
    assert.equal((await admin(action, undefined, null, token())).status, 403);
  }
  delete env.BEAT_KEY_SHA256;
  assert.equal((await admin("list")).status, 403);
  for (const secret of [
    "a".repeat(19),
    "b".repeat(129),
    "a".repeat(19) + " é",
  ]) {
    env.BEAT_KEY_SHA256 = digest(secret);
    assert.equal((await admin("list", undefined, null, secret)).status, 403);
  }
  for (const secret of ["!".repeat(20), "~".repeat(128)]) {
    env.BEAT_KEY_SHA256 = digest(secret);
    assert.deepEqual(
      await (await admin("list", undefined, null, secret)).json(),
      [],
    );
  }
});

test("Reject invalid metadata, unsupported containers and oversized bodies", async (t) => {
  const { upload, toggle, tracks } = publishing(t);
  for (const item of [
    { id: "not-a-uuid" },
    { id: "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF" },
    { title: " " },
    { title: "a".repeat(41) },
    { bpm: 59 },
    { bpm: 121.5 },
    { bpm: 201 },
  ]) {
    assert.equal((await upload({ ...metadata(), ...item })).status, 400);
  }
  assert.equal(
    (await upload(metadata(), Buffer.from("<html>test</html>"))).status,
    415,
  );
  assert.equal(
    (await upload(metadata(), Buffer.alloc(16 * 1024 * 1024 + 1))).status,
    413,
  );
  assert.equal((await toggle(randomUUID(), "true")).status, 400);
  assert.equal((await toggle(randomUUID(), true)).status, 404);
  assert.deepEqual(await tracks(), [builtin]);
});

test("R2 serves WAV, MP3 and M4A bytes with their detected types through the common URL", async (t) => {
  const { upload, admin, tracks, file } = publishing(t);
  const entries = [];
  for (const [bytes, type] of [
    [wav, "audio/wav"],
    [mp3, "audio/mpeg"],
    [Buffer.from([255, 251, 144, 100, ...Array(12).fill(0)]), "audio/mpeg"],
    [m4a, "audio/mp4"],
  ]) {
    const meta = metadata();
    entries.push(meta);
    assert.deepEqual(
      await (await upload({ ...meta, enabled: false }, bytes)).json(),
      { ok: true },
    );
    const response = await file(meta.id);
    assert.equal(response.headers.get("content-type"), type);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  }
  assert.deepEqual(await tracks(), [builtin, ...entries]);
  assert.deepEqual(
    await (await admin("list")).json(),
    entries.map((meta) => ({ ...meta, enabled: true })),
  );
});

test("A 16 MiB WAV is accepted and track IDs cannot be overwritten concurrently", async (t) => {
  const { upload, file } = publishing(t);
  const bytes = Buffer.alloc(16 * 1024 * 1024);
  wav.copy(bytes);
  assert.equal((await upload(metadata(), bytes)).status, 200);
  const meta = metadata();
  const responses = await Promise.all([upload(meta, wav), upload(meta, mp3)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await upload(meta, m4a)).status, 409);
  assert.deepEqual(
    Buffer.from(await (await file(meta.id)).arrayBuffer()),
    responses[0].ok ? wav : mp3,
  );
});

test("A private room retains its track across moderation and rematches; new rooms exclude it", async (t) => {
  const { upload, toggle, admin, tracks, file, player, read, elapse } =
    publishing(t);
  const meta = metadata(200);
  await upload(meta);
  const room = token();
  const a = player(),
    b = player();
  const first = await a.request("create " + room + " " + a.key);
  assert.deepEqual(JSON.parse(first.events.at(-1)[1]).track, meta);
  assert.deepEqual(await (await toggle(meta.id, false)).json(), { ok: true });
  const second = await b.request("join " + room + " " + b.key);
  assert.deepEqual(JSON.parse(second.events.at(-1)[1]).track, meta);
  assert.deepEqual(await tracks(), [builtin]);
  assert.deepEqual(await (await admin("list")).json(), [
    { ...meta, enabled: false },
  ]);
  assert.equal((await file(meta.id)).status, 200);
  const other = player();
  const next = await other.request("create " + token() + " " + other.key);
  assert.deepEqual(JSON.parse(next.events.at(-1)[1]).track, builtin);
  await a.send("ready");
  await b.send("ready");
  for (let i = 0; i < 4; i++) {
    elapse(10800);
    assert.equal(await [a, b][i % 2].send("done"), i === 3 ? "over" : "turn");
  }
  await a.send("ready");
  assert.equal(await b.send("ready"), "turn");
  assert.deepEqual((await read()).rooms[room].track, meta);
  assert.equal((await file(meta.id)).status, 200);
  await a.request("bye");
  assert.equal((await file(meta.id)).status, 404);
  await toggle(meta.id, true);
  assert.deepEqual(await tracks(), [builtin, meta]);
});

test("Online matches select only published uploads and respect the slower track clock", async (t) => {
  const { upload, player, read, linger, elapse, file } = publishing(t);
  const meta = metadata(60);
  await upload(meta);
  const first = player(),
    second = player();
  await first.send("find " + first.key);
  await second.send("find " + second.key);
  const room = Object.values((await read()).rooms)[0];
  const mc = room.ids[0] === first.sid ? [first, second] : [second, first];
  assert.deepEqual(room.track, meta);
  await first.send("ready");
  await second.send("ready");
  await linger(mc, 30);
  assert.equal(await mc[0].send("done"), null);
  elapse(6000);
  assert.equal(await mc[0].send("done"), "turn");
  assert.equal((await file(randomUUID())).status, 404);
});

test("Administrator report feed contains the latest 100 records, sorted newest first", async (t) => {
  const { admin, env } = publishing(t);
  const blocks = Array.from({ length: 104 }, (_, i) => ({
    at: i + 1,
    reason: "block",
  }));
  await env.DB.prepare("INSERT INTO arena VALUES(1,1,?)")
    .bind(JSON.stringify({ blocks }))
    .run();
  const feed = await (await admin("reports")).json();
  assert.deepEqual(feed, blocks.reverse().slice(0, 100));
});

test("Random selection spans published tracks, skips disabled tracks and expires stale room access", async (t) => {
  const { player, upload, toggle, elapse, file, read } = publishing(t);
  const [a, b, c] = [metadata(80), metadata(100), metadata(160)];
  for (const song of [a, b, c]) await upload(song);
  await toggle(b.id, false);
  let pick = 0;
  t.mock.method(Math, "random", () => pick);
  async function invite() {
    const host = player();
    const room = token();
    await host.send("create " + room + " " + host.key);
    return (await read()).rooms[room].track;
  }
  assert.deepEqual(await invite(), a);
  pick = 0.99;
  assert.deepEqual(await invite(), c);
  await toggle(c.id, false);
  assert.deepEqual(await invite(), a);
  assert.equal((await file(c.id)).status, 200);
  elapse(31000);
  assert.equal((await file(c.id)).status, 404);
});
