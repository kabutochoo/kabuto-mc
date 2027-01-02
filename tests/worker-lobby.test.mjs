// The service runs directly against a fresh in-memory database with no network.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { builtin } from "../fallback.mjs";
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
  async function post(
    sid,
    seq,
    cmds,
    ack = 0,
    options = { consent: "v2-adult" },
  ) {
    const req = new Request(base + "/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sid, cmds, ack, seq, ...options }),
    });
    const res = await worker.fetch(req, env);
    assert.equal(res.status, 200);
    return res.json();
  }
  function player(key = token(), consent = "v2-adult", flow) {
    const sid = token();
    let seq = 0;
    let ack = 0;
    const request = async (...cmds) => {
      const reply = await post(
        sid,
        ++seq,
        cmds,
        ack,
        seq === 1 ? { consent, flow } : {},
      );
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

async function lobby(t, flows = []) {
  const context = setup(t);
  const { health, player, read, elapse } = context;
  await health(0, 0);
  const judge = player(token(), undefined, flows[2]);
  assert.equal(await judge.send("judge " + judge.key), "waiting");
  assert.equal(await judge.send("report block 0"), "failed");
  await health(1, 0);
  const mc = [0, 1].map((i) => player(token(), undefined, flows[i]));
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
    elapse(Math.ceil((36 * 60000) / room.track.bpm));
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

test("MatchLink advertises continuous audio at admission and favors recent low-latency clock samples", async (t) => {
  // The web module is ES syntax in a CommonJS project.
  const code = readFileSync(new URL("../worker/link.js", import.meta.url));
  const { MatchLink } = await import(
    "data:text/javascript;base64," + code.toString("base64")
  );
  const link = new MatchLink("v2-adult");
  link.onopen = () => {};
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({});
  });
  await link.request({ seq: 1 });
  await link.request({ seq: 2 });
  assert.equal(bodies[0].flow, 1);
  assert.equal(bodies[0].ice, 1);
  assert.equal(bodies[1].ice, undefined);
  assert.equal(bodies[1].flow, undefined);
  link.syncClock(0, 20, 110);
  link.syncClock(1000, 1800, 1100);
  assert.equal(link.offset, 100);
  for (let i = 0; i < 7; i++) link.syncClock(2000, 2030, 2118);
  assert.equal(link.offset, 103);
});

test("A single start schedules four uninterrupted turns, then voting and a fresh rematch", async (t) => {
  const { mc, judge, read, elapse, health } = await lobby(t, [1, 1, 1]);
  const room = async () => Object.values((await read()).rooms)[0];
  const begin = async () => {
    await mc[0].request("ready");
    const at = Date.now() + 2000;
    for (const p of [mc[1], mc[0], judge]) {
      const reply = p === mc[1] ? await p.request("ready") : await p.request();
      const turns = reply.events
        .map(([, data]) => JSON.parse(data))
        .filter((e) => e.type === "turn");
      assert.deepEqual(turns, [
        {
          type: "turn",
          id: p === judge ? 2 : mc.indexOf(p),
          judged: true,
          flow: 1,
          index: 0,
          at,
        },
      ]);
    }
    return at;
  };
  const at = await begin();
  assert.deepEqual((await room()).track, builtin);
  // Round the full boundary once, never the individual turns. At 156 BPM
  // each successive turn is a fraction of a millisecond off the clock.
  const boundary = (turns) =>
    at + Math.ceil(((4 + 32 * turns) * 60000) / builtin.bpm);
  for (let i = 0; i < 4; i++) {
    elapse(boundary(i + 1) - Date.now() - 1);
    for (const p of mc) assert.equal(await p.send("done"), null);
    assert.equal(await judge.send("vote 0"), null);
    assert.equal((await room()).index, i);
    elapse(1);
    assert.equal(await mc[0].send(), null);
    assert.equal((await room()).index, Math.min(i + 1, 3));
  }
  assert.equal(Date.now(), boundary(4));
  elapse(599);
  assert.equal(await judge.send("vote 0"), null);
  await health(3, 1);
  elapse(1);
  await health(3, 0);
  assert.equal(await judge.send(), "vote");
  for (const p of mc) assert.equal(await p.send(), "vote");
  assert.equal(await judge.send("vote 1"), "over");
  assert.equal((await room()).flowAt, undefined);
  assert.equal(await begin(), boundary(4) + 600 + 2000);
  await mc[1].request("forfeit");
  assert.equal((await mc[0].request()).code, 4100);
  assert.equal((await judge.request()).code, 4102);
  await health(0, 0);
});

test("A judge's block during a continuous turn follows the active MC; the two MCs finish uninterrupted", async (t) => {
  const { mc, judge, start, elapse, linger, checkReport, health } = await lobby(
    t,
    [1, 1, 1],
  );
  await start();
  const downbeat = Date.now() + 2000;
  elapse(2000 + Math.ceil((36 * 60000) / builtin.bpm));
  assert.equal(await judge.send("report block"), "blocked");
  await checkReport(judge, mc[1], "block");
  for (const p of mc) assert.equal(await p.send(), "judgeLeft");
  const end = downbeat + Math.ceil((132 * 60000) / builtin.bpm);
  while (Date.now() + 10000 <= end) await linger(mc, 10);
  elapse(end - Date.now());
  await health(2, 1);
  elapse(600);
  for (const p of mc) assert.equal(await p.send(), "over");
  await health(2, 0);
  assert.equal(await mc[0].send("report abuse"), "blocked");
  await health(0, 0);
});

for (const flows of [
  [1, 1, undefined],
  [1, undefined, 1],
  [1, "1", 1],
]) {
  test(
    "Mixed clients keep per-turn synchronization: " + JSON.stringify(flows),
    async (t) => {
      const { mc, judge, elapse } = await lobby(t, flows);
      await mc[0].send("ready");
      await mc[1].send("ready");
      const turns = async () => {
        const { events } = await judge.request();
        return JSON.parse(events.at(-1)[1]);
      };
      for (let i = 0; i < 4; i++) {
        const event = await turns();
        assert.equal(event.type, "turn");
        assert.equal(event.index, i);
        assert.equal(event.flow, undefined);
        elapse(Math.ceil((36 * 60000) / builtin.bpm));
        await mc[i % 2].send("done");
        await mc[1 - (i % 2)].send();
      }
      assert.equal((await turns()).type, "vote");
    },
  );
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

test("MCs remain paired before and after a judged battle, then rematch without the judge", async (t) => {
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

test("Judge withdrawal during voting keeps both MCs in the room", async (t) => {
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

test("Reconnecting revokes readiness until both MCs are connected again", async (t) => {
  const { mc, judge, health } = await lobby(t, [1, 1, 1]);
  await mc[0].send("ready");
  assert.equal(await mc[0].send("unready"), "room");
  const waiting = await mc[1].request("ready");
  assert.deepEqual(JSON.parse(waiting.events.at(-1)[1]).ready, [false, true]);
  await judge.send("unready");
  await health(3, 0);
  assert.equal(await mc[0].send("ready"), "turn");
  assert.equal(await mc[0].send("unready"), null);
  await health(3, 1);
});

test("Large SDP and a burst of ICE candidates preserve the other MC's room and offer", async (t) => {
  const { player, post } = setup(t);
  const host = player(),
    guest = player(),
    room = token();
  const options = { consent: "v2-adult", ice: 1 };
  await post(host.sid, 1, ["create " + room + " " + host.key], 0, options);
  await post(guest.sid, 1, ["join " + room + " " + guest.key], 0, options);
  const offer = JSON.stringify({
    type: "offer",
    generation: 0,
    sdp: "x".repeat(7300),
  });
  await post(host.sid, 2, ["rtc 1 " + offer]);
  for (let seq = 3; seq < 6; seq++)
    await post(
      host.sid,
      seq,
      Array(10).fill('rtc 1 {"type":"ice","generation":0,"candidates":[]}'),
    );
  const { events } = await post(guest.sid, 2, []);
  assert.equal(events.length, 20);
  assert.deepEqual(JSON.parse(events[0][1]).ice, [true, true]);
  assert.equal(events[1][1], "rtc 0 " + offer);
  assert.equal(events.at(-1)[0], 32);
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
  const reports = async () => (await admin("reports")).json();
  const moderate = ({ id, version }, action) =>
    admin("moderate", JSON.stringify({ id, action, version }));
  return { ...context, admin, tracks, file, upload, toggle, reports, moderate };
}

test("Publishing and reports require a configured administrator password", async (t) => {
  const { env, admin, tracks } = publishing(t);
  assert.deepEqual(await tracks(), [builtin]);
  for (const action of ["list", "reports", "moderate", "toggle", "upload"]) {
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
    { id: builtin.id },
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

test("The bundled fallback has a reserved ID and only appears when no uploads are published", async (t) => {
  // The production Worker obtains FALLBACK_WAV from the build's preamble.
  // This standalone harness needs no build artifact or private beat file.
  const stub = Buffer.concat([wav, Buffer.from([0x00, 0xff, 0x80, 0x7f])]);
  globalThis.FALLBACK_WAV = stub.toString("base64");
  t.after(() => delete globalThis.FALLBACK_WAV);
  const { tracks, file, admin, upload, toggle } = publishing(t);
  assert.equal(builtin.title, "kabuto808-破天荒");
  assert.equal(builtin.bpm, 156);
  assert.deepEqual(await tracks(), [builtin]);
  assert.deepEqual(await (await admin("list")).json(), []);
  const response = await file(builtin.id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "audio/wav");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), stub);
  assert.equal((await toggle(builtin.id, false)).status, 404);
  const song = metadata(96);
  await upload(song);
  assert.deepEqual(await tracks(), [song]);
  // Rooms started before the upload still play the original fallback.
  assert.deepEqual(
    Buffer.from(await (await file(builtin.id)).arrayBuffer()),
    stub,
  );
  await toggle(song.id, false);
  assert.deepEqual(await tracks(), [builtin]);
  await toggle(song.id, true);
  assert.deepEqual(await tracks(), [song]);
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
  assert.deepEqual(await tracks(), entries);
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

for (const bpm of [60, 96, 127, 200]) {
  test(
    "Continuous private battle follows the uploaded tempo at " + bpm + " BPM",
    async (t) => {
      const { player, elapse, read, upload, health } = publishing(t);
      const song = metadata(bpm);
      await upload(song);
      const key = token();
      const host = player(token(), "v2-minor-guardian", 1);
      const guest = player(token(), "v2-minor-guardian", 1);
      await host.send("create " + key + " " + host.key);
      await guest.send("join " + key + " " + guest.key);
      await host.send("ready");
      await guest.send("ready");
      const { events } = await host.request();
      const start = JSON.parse(events.at(-1)[1]);
      assert.equal(start.flow, 1);
      const end = start.at + Math.ceil((132 * 60000) / bpm) + 600;
      while (Date.now() < end - 1) {
        elapse(Math.min(end - 1 - Date.now(), 10000));
        for (const p of [host, guest]) assert.equal(await p.send(), null);
        const room = (await read()).rooms[key];
        assert.deepEqual(room.track, song);
        assert.equal(room.flowAt, start.at);
        await health(2, 1);
      }
      elapse(1);
      for (const p of [host, guest]) assert.equal(await p.send(), "over");
      await health(2, 0);
    },
  );
}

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
  assert.deepEqual(await tracks(), [meta]);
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
    at: Date.now() - 104 + i,
    from: digest(token()),
    to: digest(token()),
    reason: "block",
  }));
  await env.DB.prepare("INSERT INTO arena VALUES(1,1,?)")
    .bind(JSON.stringify({ blocks }))
    .run();
  const feed = await (await admin("reports")).json();
  assert.deepEqual(
    feed.map((r) => r.at),
    blocks
      .reverse()
      .slice(0, 100)
      .map((r) => r.at),
  );
  assert(feed.every((r) => r.status === "resolved" && !r.receipt));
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

test("All online roles need valid consent on admission only", async (t) => {
  const { post, health } = setup(t);
  const device = token(),
    room = token();
  for (const command of [
    "find " + device,
    "judge " + device,
    "create " + room + " " + device,
    "join " + room + " " + device,
  ]) {
    for (const options of [{}, { consent: true }, { consent: "v1" }]) {
      assert.deepEqual(await post(token(), 1, [command], 0, options), {
        code: 4006,
      });
    }
  }
  await health(0, 0);
  const sid = token();
  const wait = await post(sid, 1, ["find " + device]);
  assert.equal(JSON.parse(wait.events[0][1]).type, "waiting");
  assert.deepEqual((await post(sid, 2, [], 1, {})).events, []);
});

async function reportDevice(player, key, reason = "abuse") {
  const reporter = player();
  const target = player(key);
  const room = token();
  await reporter.send("create " + room + " " + reporter.key);
  await target.send("join " + room + " " + target.key);
  const result = await reporter.request("report " + reason);
  assert.equal(result.blocked, true);
  assert.deepEqual(await target.request(), { code: 4002 });
  return { result, reporter, target };
}

test("Only the reporter receives a UUID, and only authorized staff can see shortened device references", async (t) => {
  const { player, post, reports, admin, moderate } = publishing(t);
  const { result, reporter, target } = await reportDevice(player);
  const [report] = await reports();
  assert.deepEqual(result, { blocked: true, receipt: report.id });
  assert.match(report.id, /^[a-f0-9-]{36}$/);
  assert.equal(report.receipt, report.id);
  assert.equal(report.status, "open");
  assert.equal(report.suspended, false);
  assert.equal(report.version, 1);
  assert.deepEqual(report.history, []);
  assert.equal(report.reviewedAt, null);
  assert.equal(report.from, digest(reporter.key).slice(0, 10).toUpperCase());
  assert.equal(report.to, digest(target.key).slice(0, 10).toUpperCase());
  for (const p of [reporter, target]) {
    for (const secret of [p.key, p.sid, digest(p.key)])
      assert(!JSON.stringify(report).includes(secret));
  }
  // A retry after a lost response recovers the same receipt.
  assert.deepEqual(await post(reporter.sid, 2, ["report abuse"]), result);
  assert.equal((await reports()).length, 1);
  const body = { id: report.id, version: 1, action: "suspend" };
  assert.equal(
    (await admin("moderate", JSON.stringify(body), null, token())).status,
    403,
  );
  assert.equal(
    (await admin("moderate", JSON.stringify({ ...body, to: report.from })))
      .status,
    400,
  );
  assert.equal((await moderate({ id: report.id }, "suspend")).status, 400);
  assert.equal(
    (await moderate({ ...report, id: randomUUID() }, "suspend")).status,
    404,
  );
  assert.deepEqual((await reports())[0], report);
});

test("Block-only requests never generate a receipt or permit a moderation action", async (t) => {
  const { player, reports, moderate } = publishing(t);
  const { result } = await reportDevice(player, token(), "block");
  assert.deepEqual(result, { blocked: true });
  const [block] = await reports();
  assert.equal(block.receipt, null);
  assert.equal(block.status, "resolved");
  for (const action of ["resolve", "reopen", "suspend", "restore"])
    assert.equal((await moderate(block, action)).status, 403);
});

test("Suspension ends the active battle, prevents all re-entry and preserves individual blocks after restoration", async (t) => {
  const { player, reports, moderate, health, elapse } = publishing(t);
  const key = token();
  const { reporter } = await reportDevice(player, key);
  const [report] = await reports();
  const a = player(key),
    b = player(),
    j = player();
  await j.send("judge " + j.key);
  await a.send("find " + a.key);
  await b.send("find " + b.key);
  await a.send("ready");
  await b.send("ready");
  await health(3, 1);
  assert.deepEqual(await (await moderate(report, "suspend")).json(), {
    ok: true,
  });
  await health(0, 0);
  assert.deepEqual(await a.request(), { code: 4005 });
  assert.deepEqual(await b.request(), { code: 4002 });
  assert.deepEqual(await j.request(), { code: 4002 });
  elapse(60000);
  for (const command of [
    "find " + key,
    "judge " + key,
    "create " + token() + " " + key,
    "join " + token() + " " + key,
  ]) {
    assert.deepEqual(await player().request(command), { code: 4005 });
  }
  const [suspended] = await reports();
  assert.equal(suspended.suspended, true);
  assert.equal(suspended.status, "resolved");
  assert.equal(suspended.version, 2);
  assert.equal((await moderate(report, "restore")).status, 409);
  assert.equal((await moderate(suspended, "restore")).status, 200);
  const [restored] = await reports();
  assert.equal(restored.suspended, false);
  assert.deepEqual(
    restored.history.map((e) => e.action),
    ["suspend", "restore"],
  );
  assert.equal(await player().send("find " + key), "waiting");
  assert.equal(await player().send("find " + reporter.key), "waiting");
  assert.equal(await player().send("find " + token()), "room");
});

test("Suspending a judge or a queued device does not close other users' sessions", async (t) => {
  const { player, reports, moderate, health } = publishing(t);
  const key = token();
  await reportDevice(player, key);
  const current = async () => (await reports())[0];
  const waiting = player(key);
  await waiting.send("find " + key);
  await moderate(await current(), "suspend");
  assert.equal((await waiting.request()).code, 4005);
  await moderate(await current(), "restore");
  const judge = player(key),
    a = player(),
    b = player();
  await judge.send("judge " + key);
  await a.send("find " + a.key);
  await b.send("find " + b.key);
  await a.send("ready");
  await b.send("ready");
  await moderate(await current(), "suspend");
  assert.equal((await judge.request()).code, 4005);
  assert.equal(await a.send(), "judgeLeft");
  assert.equal(await b.send(), "judgeLeft");
  await health(2, 1);
});

test("Concurrent reviews reject obsolete versions and suspension status follows the device", async (t) => {
  const { player, reports, moderate } = publishing(t);
  const key = token();
  await reportDevice(player, key);
  await reportDevice(player, key, "other");
  const [a, b] = await reports();
  const statuses = await Promise.all([
    moderate(a, "resolve"),
    moderate(a, "resolve"),
  ]);
  assert.deepEqual(statuses.map((r) => r.status).sort(), [200, 409]);
  const get = async (id) => (await reports()).find((r) => r.id === id);
  const resolved = await get(a.id);
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.reviewedAt, Date.now());
  await moderate(resolved, "reopen");
  const reopened = await get(a.id);
  assert.equal(reopened.reviewedAt, null);
  assert.deepEqual(
    reopened.history.map((e) => e.action),
    ["resolve", "reopen"],
  );
  await moderate(reopened, "suspend");
  assert.equal((await get(b.id)).suspended, true);
  assert.equal((await moderate(b, "restore")).status, 409);
  await moderate(await get(b.id), "restore");
  assert.equal((await get(a.id)).suspended, false);
  assert.equal((await get(a.id)).history.at(-1).action, "restore");
  assert.equal((await get(b.id)).history.at(-1).action, "restore");
});

test("Legacy open cases and suspended devices remain visible past the latest 100 reports", async (t) => {
  const { env, reports, moderate } = publishing(t);
  const blocks = Object.fromEntries(
    Array.from({ length: 103 }, (_, i) => {
      const from = digest(token()),
        to = digest(token());
      return [
        [from, to].sort().join(":"),
        {
          at: Date.now() - 103 + i,
          from,
          to,
          reason: i < 2 ? "abuse" : "block",
        },
      ];
    }),
  );
  await env.DB.prepare("INSERT INTO arena VALUES(1,1,?)")
    .bind(JSON.stringify({ users: {}, rooms: {}, blocks }))
    .run();
  const list = await reports();
  assert.equal(list.length, 102);
  assert.deepEqual(await reports(), list);
  const oldest = list.at(-1);
  await moderate(oldest, "suspend");
  const active = (await reports()).at(-1);
  assert.equal(active.id, oldest.id);
  assert.equal(active.suspended, true);
  await moderate(active, "restore");
  assert.equal((await reports()).length, 101);
});

const minorConsent = "v2-minor-guardian";
test("Adult and guardian-consented queues and judges never mix or disclose the group", async (t) => {
  const { player, read } = setup(t);
  const minor = () => player(token(), minorConsent);
  const a = player(),
    b = player(),
    j = player();
  const x = minor(),
    y = minor(),
    k = minor();
  await j.send("judge " + j.key);
  await k.send("judge " + k.key);
  assert.equal(await a.send("find " + a.key), "waiting");
  assert.equal(await x.send("find " + x.key), "waiting");
  assert.equal(await y.send("find " + y.key), "room");
  assert.equal(await b.send("find " + b.key), "room");
  const state = await read();
  assert.equal(Object.keys(state.rooms).length, 2);
  for (const [first, second, judge] of [
    [a, b, j],
    [x, y, k],
  ]) {
    const r = state.rooms[state.users[first.sid].room];
    assert.equal(r.ids[2], judge.sid);
    assert(r.ids.includes(second.sid));
    await first.send("ready");
    await second.send("ready");
    const events = await judge.request();
    assert.doesNotMatch(
      JSON.stringify(events),
      /adult|minor|cohort|consent|groupSeal/,
    );
    for (const p of [first, second, judge]) {
      assert(!JSON.stringify(events).includes(p.key));
      assert(!JSON.stringify(events).includes(digest(p.key)));
    }
  }
});

test("Invitation rooms enforce the host's group in both directions", async (t) => {
  const { player } = setup(t);
  for (const [first, second] of [
    ["v2-adult", minorConsent],
    [minorConsent, "v2-adult"],
  ]) {
    const room = token(),
      host = player(token(), first),
      guest = player(token(), first);
    await host.send("create " + room + " " + host.key);
    const other = player(token(), second);
    assert.deepEqual(await other.request("join " + room + " " + other.key), {
      code: 4001,
    });
    const result = await guest.request("join " + room + " " + guest.key);
    assert.equal(JSON.parse(result.events[0][1]).count, 2);
    assert.doesNotMatch(JSON.stringify(result), /cohort|consent|minor|adult/);
  }
});

test("No new participants attach to an unclassified legacy room or waiting session", async (t) => {
  const { env, player, read } = setup(t);
  const a = player(),
    b = player(),
    waiting = player(),
    host = player(),
    room = token();
  for (const p of [a, b, waiting]) await p.send("find " + p.key);
  await host.send("create " + room + " " + host.key);
  const state = await read();
  for (const obj of [
    ...Object.values(state.users),
    ...Object.values(state.rooms),
  ])
    delete obj.cohort;
  await env.DB.prepare("UPDATE arena SET body=? WHERE id=1")
    .bind(JSON.stringify(state))
    .run();
  assert.equal(await player().send("find " + token()), "waiting");
  assert.equal(await player().send("judge " + token()), "waiting");
  assert.equal(
    (await player().request("join " + room + " " + token())).code,
    4001,
  );
});

test("A session cannot change its group, and the exit guard expires after 30 seconds", async (t) => {
  const { player, post, read, elapse } = setup(t);
  const a = player();
  await a.send("find " + a.key);
  const switchGroup = () =>
    player(a.key, minorConsent).request("find " + a.key);
  assert.equal(
    (await post(a.sid, 1, ["find " + a.key], 0, { consent: minorConsent }))
      .code,
    4006,
  );
  assert.equal((await switchGroup()).code, 4003);
  await a.request("bye");
  assert.equal((await switchGroup()).code, 4006);
  const stored = JSON.stringify(await read());
  assert.doesNotMatch(stored, /adult|minor|cohort/);
  assert(!stored.includes(digest(a.key)));
  elapse(29999);
  assert.equal((await switchGroup()).code, 4006);
  elapse(1);
  assert.equal(JSON.parse((await switchGroup()).events[0][1]).type, "waiting");
});

test("A 48-hour review target never auto-resolves cases; 30 days after resolution only the block remains", async (t) => {
  const { player, reports, moderate, read, elapse } = publishing(t);
  const day = 86400000;
  const { result, reporter, target } = await reportDevice(player);
  const [open] = await reports();
  assert.equal(open.dueAt, open.at + 2 * day);
  elapse(40 * day);
  assert.deepEqual((await reports())[0], open);
  await moderate(open, "resolve");
  elapse(30 * day - 1);
  assert.equal((await reports())[0].dueAt, null);
  elapse(1);
  await player().send("judge " + token());
  const state = await read();
  assert(!JSON.stringify(state).includes(result.receipt));
  assert.deepEqual(Object.values(state.blocks), [true]);
  assert.deepEqual(await reports(), []);
  assert.equal(await player().send("find " + reporter.key), "waiting");
  assert.equal(await player().send("find " + target.key), "waiting");
});

test("Suspension survives deletion of resolved data and remains reversible without the old report", async (t) => {
  const { player, reports, moderate, read, elapse } = publishing(t);
  const { target, result } = await reportDevice(player);
  const [open] = await reports();
  await moderate(open, "suspend");
  elapse(30 * 86400000);
  const [ban] = await reports();
  assert.equal(ban.reason, "suspension");
  assert.equal(ban.from, null);
  assert.equal(ban.receipt, null);
  assert.equal(ban.suspended, true);
  assert.notEqual(ban.id, result.receipt);
  assert(!JSON.stringify(await read()).includes(result.receipt));
  assert.equal((await player().request("find " + target.key)).code, 4005);
  assert.equal((await moderate(ban, "reopen")).status, 403);
  assert.equal((await moderate(ban, "restore")).status, 200);
  assert.deepEqual(await reports(), []);
  assert.equal(await player().send("find " + target.key), "waiting");
});
