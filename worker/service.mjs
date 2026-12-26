import { infoPage } from "./info.mjs";

const out = (data, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
const track = { id: "midnight", title: "MIDNIGHT", bpm: 96 };
const trackId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxUpload = 16 * 1024 * 1024;
const maxIdle = 30000;
const expired = (room, time) =>
  Number.isFinite(room.until) && room.until < time;
function activeRoom(room, users, time) {
  return (
    (room.index === 4 || !expired(room, time)) &&
    room.ids.slice(0, 2).every((key) => {
      const user = users[key];
      return user && !user.closed && time - user.seen <= maxIdle;
    })
  );
}
function presence({ users, rooms }, time) {
  const live = new Set(
    Object.keys(users).filter(
      (k) => !users[k].closed && time - users[k].seen <= maxIdle,
    ),
  );
  let battles = 0;
  for (const room of Object.values(rooms)) {
    // Mirror session expiry without writing to D1 from a public status request.
    if (!activeRoom(room, users, time)) {
      for (const k of room.ids) live.delete(k);
    } else if (room.index >= 0 && room.index < 4) battles++;
  }
  return { online: true, players: live.size, battles };
}
async function hash(text) {
  const raw = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(raw), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
const publicTrack = ({ id, title, bpm }) => ({ id, title, bpm });
function enabledTracks(state) {
  return Object.values(state.tracks ?? {})
    .filter((song) => song.enabled)
    .map(publicTrack);
}
async function readArena(db) {
  const row = await db.prepare("SELECT body FROM arena WHERE id=1").first();
  return row ? JSON.parse(row.body) : { users: {}, rooms: {}, blocks: {} };
}
async function readLimited(req, limit) {
  const length = Number(req.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length < 0 || length > limit)
    return null;
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const data = new Uint8Array(length || limit);
  let used = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return data.subarray(0, used);
    if (used + value.length > data.byteLength) {
      await reader.cancel();
      return null;
    }
    data.set(value, used);
    used += value.length;
  }
}
function audioType(bytes) {
  if (bytes.byteLength < 12) return null;
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  if (header.startsWith("RIFF") && header.slice(8) === "WAVE")
    return "audio/wav";
  if (
    header.slice(4, 8) === "ftyp" &&
    /^(M4A |isom|iso2|mp4[12])$/.test(header.slice(8))
  )
    return "audio/mp4";
  // MP3 files start with an ID3 tag or an MPEG Layer III frame.
  if (
    header.startsWith("ID3") ||
    (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2 && (bytes[1] & 0x18) !== 8)
  )
    return "audio/mpeg";
  return null;
}
async function publish(req, env, action) {
  const key = /^Bearer ([!-~]{20,128})$/i.exec(
    req.headers.get("authorization") ?? "",
  );
  const expected = env.BEAT_KEY_SHA256;
  if (
    !key ||
    typeof expected !== "string" ||
    !/^[a-f0-9]{64}$/i.test(expected) ||
    (await hash(key[1])) !== expected.toLowerCase()
  ) {
    return out({}, 403);
  }
  if (action === "list" || action === "reports") {
    const state = await readArena(env.DB);
    if (action === "list") return out(Object.values(state.tracks ?? {}));
    return out(
      Object.values(state.blocks)
        .sort((a, b) => b.at - a.at)
        .slice(0, 100),
    );
  }
  if (action === "toggle") {
    const bytes = await readLimited(req, 2048);
    if (!bytes) return out({}, 413);
    let change;
    try {
      change = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return out({}, 400);
    }
    const { id, enabled } = change ?? {};
    if (
      typeof id !== "string" ||
      !trackId.test(id) ||
      typeof enabled !== "boolean"
    )
      return out({}, 400);
    return update(env.DB, (state) => {
      const item = state.tracks?.[id];
      if (!item) return out({}, 404);
      item.enabled = enabled;
      return { ok: true };
    });
  }
  if (action !== "upload") return out({}, 400);
  let meta;
  try {
    meta = JSON.parse(decodeURIComponent(req.headers.get("x-track") ?? ""));
  } catch {
    return out({}, 400);
  }
  const { id, title, bpm } = meta ?? {};
  if (
    typeof id !== "string" ||
    !trackId.test(id) ||
    typeof title !== "string" ||
    !title.trim() ||
    [...title].length > 40 ||
    /[\p{Control}\p{Bidi_Control}]/u.test(title) ||
    !Number.isInteger(bpm) ||
    bpm < 60 ||
    bpm > 200
  )
    return out({}, 400);
  if ((await readArena(env.DB)).tracks?.[id]) return out({}, 409);
  const bytes = await readLimited(req, maxUpload);
  if (!bytes) return out({}, 413);
  const contentType = audioType(bytes);
  if (!contentType) return out({}, 415);
  const path = "beats/" + id + ".m4a";
  const saved = await env.BUCKET.put(path, bytes, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType },
  });
  if (!saved) return out({}, 409);
  const response = await update(env.DB, (state) => {
    state.tracks ??= {};
    if (state.tracks[id]) return out({}, 409);
    state.tracks[id] = { id, title: title.trim(), bpm, enabled: true };
    return { ok: true };
  });
  // A failed compare-and-swap never committed the row. Allow an upload retry.
  if (response.status === 503) await env.BUCKET.delete(path);
  return response;
}
async function beatFile(env, id) {
  const state = await readArena(env.DB);
  const now = Date.now();
  const visible =
    state.tracks?.[id]?.enabled ||
    Object.values(state.rooms).some(
      (room) => room.track.id === id && activeRoom(room, state.users, now),
    );
  if (!visible) return out({}, 404);
  const item = await env.BUCKET.get("beats/" + id + ".m4a");
  if (!item) return out({}, 404);
  return new Response(item.body, {
    headers: {
      "Content-Type": item.httpMetadata?.contentType ?? "audio/mp4",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
async function admission(command) {
  const match = /^(find|judge) ([a-f0-9]{32})$/.exec(command);
  if (match) return { role: match[1], tag: await hash(match[2]) };
  const invite = /^(create|join) ([a-f0-9]{32}) ([a-f0-9]{32})$/.exec(command);
  if (invite)
    return { role: invite[1], room: invite[2], tag: await hash(invite[3]) };
  return null;
}
function transact(state, me, cmds, ack, time, entry, seq) {
  const { users, rooms, blocks } = state;
  // A keepalive cancellation can overtake the initial POST. Retain a bounded
  // receipt without device data so delayed requests cannot recreate the call.
  const retired = (state.retired ??= {});
  for (const [key, receipt] of Object.entries(retired))
    if (receipt.until < time) delete retired[key];
  function retire(key, result) {
    const keys = Object.keys(retired);
    if (keys.length >= 128) delete retired[keys[0]];
    retired[key] = { result, until: time + maxIdle };
    return result;
  }
  function emit(key, event) {
    const p = users[key];
    if (!p) return;
    p.log.push([
      ++p.last,
      typeof event === "string" ? event : JSON.stringify(event),
    ]);
    if (p.log.length > 20) p.log.shift();
  }
  function all(room, type, extra = {}) {
    room.ids.forEach((key, id) =>
      emit(key, { type, id, judged: room.ids.length === 3, ...extra }),
    );
  }
  function lobby(r) {
    all(r, "room", {
      count: Math.min(2, r.ids.length),
      ready: r.ids.slice(0, 2).map((k) => !!users[k].ready),
      track: r.track,
    });
  }
  function finish(r, winner = null) {
    r.index = -1;
    r.finished = true;
    delete r.until;
    r.ids.forEach((k) => (users[k].ready = false));
    all(r, "over", { winner });
  }
  function drop(key, code = 4002, receipt = { code: 4002 }) {
    const p = users[key],
      r = rooms[p?.room];
    if (r && r.ids[2] === key) {
      r.ids.pop();
      if (r.index === 4) finish(r);
      else all(r, "judgeLeft");
    } else if (r) {
      delete rooms[p.room];
      for (const k of r.ids)
        if (k !== key && users[k]) {
          users[k].room = null;
          users[k].closed =
            code === 4100 && k === r.ids[2] ? 4101 + r.ids.indexOf(key) : code;
        }
    }
    delete users[key];
    return retire(key, receipt);
  }
  function step(r) {
    ++r.index;
    r.start = time;
    if (r.index === 4) {
      if (r.ids.length === 2) return finish(r);
      r.until = time + 45000;
      all(r, "vote");
    } else {
      r.until = time + 75000;
      all(r, "turn", { index: r.index, at: time + 1800 });
    }
  }
  function pair(a, b) {
    return [a, b].sort().join(":");
  }
  function free(a, b) {
    return (
      users[a].tag !== users[b].tag && !blocks[pair(users[a].tag, users[b].tag)]
    );
  }
  function assign(ids, roomId, auto) {
    // Pick once for the entire room, including its rematches and late judges.
    const pool = enabledTracks(state);
    const r = (rooms[roomId] = {
      ids,
      auto,
      track: pool.length
        ? pool[Math.floor(Math.random() * pool.length)]
        : track,
      index: -1,
    });
    // Only an unclaimed invitation expires. Paired MCs may talk until either leaves.
    if (ids.length === 1) r.until = time + 180000;
    ids.forEach((k) => (users[k].room = roomId));
    lobby(r);
  }
  for (const [k, p] of Object.entries(users))
    if (time - p.seen > maxIdle) drop(k);
  for (const r of Object.values(rooms))
    if (expired(r, time)) {
      if (r.index === 4) finish(r);
      else drop(r.ids[0], 4004, { code: 4004 });
    }
  if (retired[me]) return retired[me].result;
  let p = users[me];
  if (p?.closed) {
    delete users[me];
    return retire(me, { code: p.closed });
  }
  if (!p) {
    if (cmds[0] === "bye" || cmds[0] === "forfeit")
      return retire(me, { code: 4002 });
    if (!entry) return { code: 4002 };
    const { role, room: k, tag } = entry;
    const active = Object.values(users).filter((x) => !x.closed);
    if (active.length >= 64) return { code: 4010 };
    if (active.some((x) => x.tag === tag)) return { code: 4003 };
    if (
      (role === "join" &&
        (rooms[k]?.ids.length !== 1 ||
          rooms[k].auto ||
          blocks[pair(tag, users[rooms[k].ids[0]].tag)])) ||
      (role === "create" && rooms[k])
    )
      return { code: 4001 };
    p = users[me] = {
      role,
      tag,
      last: 0,
      rtcCount: 0,
      log: [],
      seq: 0,
      seen: time,
    };
    if (role === "create") assign([me], k, false);
    else if (role === "join") {
      p.room = k;
      rooms[k].ids.push(me);
      delete rooms[k].until;
      lobby(rooms[k]);
    } else {
      emit(me, { type: "waiting" });
      if (role === "find") {
        const candidates = Object.keys(users).filter(
          (x) =>
            users[x].role === "find" &&
            !users[x].closed &&
            !users[x].room &&
            free(me, x),
        );
        if (candidates.length) {
          const other =
            candidates[Math.floor(Math.random() * candidates.length)];
          assign(
            Math.random() < 0.5 ? [me, other] : [other, me],
            crypto.randomUUID(),
            true,
          );
        }
      }
      for (const [rid, r] of Object.entries(rooms)) {
        if (!r.auto || r.ids.length !== 2 || r.index !== -1 || r.finished)
          continue;
        const j = Object.keys(users).find(
          (x) =>
            users[x].role === "judge" &&
            !users[x].closed &&
            !users[x].room &&
            r.ids.every((y) => free(x, y)),
        );
        if (j) {
          users[j].room = rid;
          r.ids.push(j);
          lobby(r);
        }
      }
    }
  }
  if (time - p.seen > 5000) p.seen = time;
  p.log = p.log.filter(([n]) => n > ack);
  if (cmds.length && seq > p.seq) {
    p.seq = seq;
    for (const msg of cmds) {
      if (msg === "forfeit") {
        const battle = rooms[p.room];
        return drop(
          me,
          battle &&
            battle.index >= 0 &&
            battle.index < 4 &&
            battle.ids.indexOf(me) < 2
            ? 4100
            : 4002,
        );
      }
      if (msg === "bye") return drop(me);
      const r = rooms[p.room];
      if (msg === "report" || msg.startsWith("report ")) {
        const match = /^report (abuse|other|block|sexual)(?: ([01]))?$/.exec(
          msg,
        );
        const i = r?.ids.indexOf(me);
        let slot = -1;
        if (r && match) {
          if (i === 2) {
            // An explicit selection stays valid after a turn, vote or rematch.
            if (match[2] !== undefined) slot = Number(match[2]);
            else if (r.index >= 0 && r.index < 4) slot = r.index % 2;
          } else if ((i === 0 || i === 1) && match[2] === undefined) {
            slot = 1 - i;
          }
        }
        const target = r?.ids[slot];
        if (!target || !users[target] || target === me) {
          emit(me, { type: "failed" });
          continue;
        }
        const to = users[target].tag;
        blocks[pair(p.tag, to)] = {
          at: time,
          from: p.tag,
          to,
          reason: match[1],
        };
        return drop(me, 4002, { blocked: true });
      }
      if (!r) continue;
      const i = r.ids.indexOf(me);
      if (/^rtc [012] /.test(msg)) {
        const dest = Number(msg[4]);
        if (!p.rtcSince || time - p.rtcSince >= 60000) {
          p.rtcSince = time;
          p.rtcCount = 0;
        }
        if (
          i !== dest &&
          r.ids[dest] &&
          msg.length <= 6000 &&
          ++p.rtcCount <= 10
        )
          emit(r.ids[dest], "rtc " + i + msg.slice(5));
      } else if (
        msg === "ready" &&
        i < 2 &&
        r.index < 0 &&
        r.ids.length >= 2 &&
        !p.ready
      ) {
        p.ready = true;
        lobby(r);
        if (r.ids.slice(0, 2).every((k) => users[k].ready)) step(r);
      } else if (
        msg === "done" &&
        r.index >= 0 &&
        r.index < 4 &&
        i === r.index % 2 &&
        time - r.start > 2160000 / r.track.bpm - 1500
      )
        step(r);
      else if (i === 2 && r.index === 4 && /^vote [01]$/.test(msg))
        finish(r, +msg[5]);
    }
  }
  return { events: p.log, active: !!p.room, now: time };
}
async function update(db, func) {
  for (let retry = 0; retry < 10; retry++) {
    const row = await db
      .prepare("SELECT rev,body FROM arena WHERE id=1")
      .first();
    const state = row
      ? JSON.parse(row.body)
      : { users: {}, rooms: {}, blocks: {} };
    const result = func(state);
    if (result instanceof Response) return result;
    const body = JSON.stringify(state);
    if (body === row?.body) return out(result);
    const saved = await (
      row
        ? db
            .prepare("UPDATE arena SET body=?,rev=rev+1 WHERE id=1 AND rev=?")
            .bind(body, row.rev)
        : db.prepare("INSERT OR IGNORE INTO arena VALUES (1,1,?)").bind(body)
    ).run();
    if (saved.meta.changes) return out(result);
  }
  return out({ retry: true }, 503);
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url),
      path = url.pathname;
    if (path === "/privacy" || path === "/support") return infoPage(path);
    if (path === "/" || path === "/booth.js")
      return new Response(path === "/" ? HTML : WORKLET, {
        headers: {
          "Content-Type":
            path === "/" ? "text/html; charset=utf-8" : "text/javascript",
          "Cache-Control": "no-store",
          "Permissions-Policy": "microphone=(self)",
          "Referrer-Policy": "no-referrer",
        },
      });
    if (path === "/publish" && req.method === "POST")
      return publish(req, env, url.searchParams.get("action"));
    if (path === "/tracks" && req.method === "GET")
      return out([track, ...enabledTracks(await readArena(env.DB))]);
    if (
      req.method === "GET" &&
      path.startsWith("/beats/") &&
      path.endsWith(".m4a")
    ) {
      const id = path.slice(7, -4);
      if (trackId.test(id)) return beatFile(env, id);
    }
    if (path === "/health" && req.method === "GET") {
      const state = await readArena(env.DB);
      return out(presence(state, Date.now()));
    }
    if (path !== "/session" || req.method !== "POST") return out({}, 404);
    if (!req.headers.get("content-type")?.startsWith("application/json"))
      return out({}, 400);
    const raw = await req.text();
    if (raw.length > 32000) return out({}, 413);
    let batch;
    try {
      batch = JSON.parse(raw);
    } catch {
      return out({}, 400);
    }
    const { sid, cmds, ack, seq } = batch ?? {};
    if (
      typeof sid !== "string" ||
      !/^[a-f0-9]{32}$/.test(sid) ||
      !Array.isArray(cmds) ||
      cmds.length > 12 ||
      !cmds.every((x) => typeof x === "string") ||
      !Number.isSafeInteger(ack) ||
      ack < 0 ||
      !Number.isSafeInteger(seq) ||
      seq < 1
    )
      return out({}, 400);
    const entry = seq === 1 ? await admission(cmds[0]) : null;
    if (seq === 1 && !entry)
      return out({ code: /^(create|join) /.test(cmds[0]) ? 4001 : 4002 });
    return update(env.DB, (s) =>
      transact(s, sid, cmds, ack, Date.now(), entry, seq),
    );
  },
};
