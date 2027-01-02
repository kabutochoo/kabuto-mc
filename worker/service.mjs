import { infoPage } from "./info.mjs";
import { generateIceServers, turnConfigured } from "./turn.mjs";
import { builtin } from "../fallback.mjs";

const out = (data, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxUpload = 16 * 1024 * 1024;
const maxIdle = 30000;
const iceWindow = 60000;
const iceLimit = 96;
// One count-in and four consecutive eight-bar turns. Allow the last voice
// packets to play out before switching to voting or invitation chat.
const introBeats = 4;
const turnBeats = 32;
const turnCount = 4;
const flowEnd = (room) =>
  room.flowAt +
  Math.ceil(((introBeats + turnBeats * turnCount) * 60000) / room.track.bpm) +
  600;
const reviewWindow = 48 * 60 * 60 * 1000;
const retention = 30 * 24 * 60 * 60 * 1000;
const expired = (room, time) =>
  Number.isFinite(room.until) && room.until < time;
function activeRoom(room, users, time) {
  return (
    (room.index === turnCount || !expired(room, time)) &&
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
    } else if (
      room.index >= 0 &&
      room.index < turnCount &&
      (room.flowAt == null || time < flowEnd(room))
    )
      battles++;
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
function newReportId(prefixes) {
  let id;
  do id = crypto.randomUUID();
  while (prefixes.has(id.slice(0, 8)));
  prefixes.add(id.slice(0, 8));
  return id;
}
function pruneHistory(state, now) {
  for (const [key, at] of Object.entries(state.iceRequests ?? {}))
    if (now - at >= iceWindow) delete state.iceRequests[key];
  for (const [key, receipt] of Object.entries(state.retired ?? {}))
    if (receipt.until <= now) delete state.retired[key];
  for (const [pair, report] of Object.entries(state.blocks)) {
    if (report === true) continue;
    const completed = report.reason === "block" ? report.at : report.reviewedAt;
    if (!Number.isFinite(completed) || now - completed < retention) continue;
    if (report.reason !== "block" && report.status !== "resolved") continue;
    const ban = state.suspensions?.[report.to];
    if (ban && ban.id === report.id) {
      // Keep the device restriction independently of the deleted receipt.
      state.suspensions[report.to] = {
        id: crypto.randomUUID(),
        at: ban.at,
        standalone: true,
      };
    }
    // Only the unordered pair remains. Never recreate a report from this flag.
    state.blocks[pair] = true;
  }
}
function moderationRecords(state) {
  const items = Object.values(state.blocks).filter((r) => r !== true);
  for (const [to, ban] of Object.entries(state.suspensions ?? {})) {
    if (ban.standalone)
      items.push({
        id: ban.id,
        at: ban.at,
        to,
        reason: "suspension",
        status: "resolved",
        version: 1,
      });
  }
  return items;
}
function reportPrefixes(state) {
  return new Set(moderationRecords(state).map((r) => r.id?.slice(0, 8)));
}
function reportList(state) {
  const prefixes = reportPrefixes(state);
  const reports = moderationRecords(state);
  // The first authenticated read also assigns stable IDs to older records.
  for (const r of reports) {
    r.id ??= newReportId(prefixes);
    r.status ??= r.reason === "block" ? "resolved" : "open";
    r.version ??= 1;
  }
  const short = (tag) => tag.slice(0, 10).toUpperCase();
  return reports
    .sort((a, b) => b.at - a.at)
    .filter(
      (r, index) =>
        index < 100 || r.status === "open" || state.suspensions?.[r.to],
    )
    .map((r) => ({
      id: r.id,
      receipt: r.reason === "block" || r.reason === "suspension" ? null : r.id,
      at: r.at,
      from: r.from ? short(r.from) : null,
      to: short(r.to),
      reason: r.reason,
      status: r.status,
      reviewedAt: r.reviewedAt ?? null,
      dueAt: r.status === "open" ? r.at + reviewWindow : null,
      suspended: !!state.suspensions?.[r.to],
      version: r.version,
      history: r.history ?? [],
    }));
}
function moderate(state, { id, action, version }) {
  const reports = moderationRecords(state);
  const report = reports.find((r) => r.id === id);
  if (!report) return out({}, 404);
  if (
    report.reason === "block" ||
    (report.reason === "suspension" && action !== "restore")
  )
    return out({}, 403);
  if (report.version !== version) return out({}, 409);
  const at = Date.now();
  const target = report.to;
  const affected = new Set([report]);
  if (action === "suspend" || action === "restore") {
    const suspensions = (state.suspensions ??= {});
    const current = suspensions[target];
    if (action === "suspend") {
      if (current) return out({}, 409);
      suspensions[target] = { id, at };
      report.status = "resolved";
      report.reviewedAt = at;
      const { drop } = lifecycle(state, at);
      for (const [sid, user] of Object.entries(state.users)) {
        if (user.tag === target) drop(sid, 4002, { code: 4005 });
      }
    } else {
      if (!current) return out({}, 409);
      delete suspensions[target];
      const source = reports.find((r) => r.id === current.id);
      if (source) affected.add(source);
    }
    // Invalidate stale admin views even when another report led to the action.
    for (const r of reports)
      if (r.to === target) r.version = (r.version ?? 1) + 1;
  } else {
    const status = action === "resolve" ? "resolved" : "open";
    if (report.status === status) return out({}, 409);
    report.status = status;
    report.reviewedAt = status === "resolved" ? at : null;
    report.version++;
  }
  for (const r of affected) (r.history ??= []).push({ at, action });
  return { ok: true };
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
  if (action === "reports") return update(env.DB, reportList);
  if (action === "list") {
    const state = await readArena(env.DB);
    return out(Object.values(state.tracks ?? {}));
  }
  if (action === "toggle" || action === "moderate") {
    const bytes = await readLimited(req, 2048);
    if (!bytes) return out({}, 413);
    let change;
    try {
      change = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return out({}, 400);
    }
    const { id, enabled } = change ?? {};
    if (action === "moderate") {
      if (
        typeof id !== "string" ||
        !uuid.test(id) ||
        !Number.isSafeInteger(change.version) ||
        change.version < 1 ||
        !["resolve", "reopen", "suspend", "restore"].includes(change.action) ||
        Object.keys(change).some(
          (k) => !["id", "version", "action"].includes(k),
        )
      )
        return out({}, 400);
      return update(env.DB, (state) => moderate(state, change));
    }
    if (
      typeof id !== "string" ||
      !uuid.test(id) ||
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
    !uuid.test(id) ||
    id === builtin.id ||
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
// Decode once on demand. A previously opened room may still need this beat
// after an administrator publishes the first track.
let fallbackBytes;
function fallbackAudio() {
  if (!fallbackBytes) {
    const binary = atob(FALLBACK_WAV);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    fallbackBytes = bytes;
  }
  return new Response(fallbackBytes, {
    headers: {
      "Content-Type": "audio/wav",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
async function beatFile(env, id) {
  if (id === builtin.id) return fallbackAudio();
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
function iceMember({ users, rooms, suspensions }, sid) {
  const user = users[sid];
  const room = rooms[user?.room];
  const now = Date.now();
  return (
    user &&
    !user.closed &&
    now - user.seen <= maxIdle &&
    !suspensions?.[user.tag] &&
    room?.ids.length >= 2 &&
    room.ids.includes(sid) &&
    activeRoom(room, users, now)
  );
}
async function ice(req, env, url) {
  const empty = (status = 200) => out({ iceServers: [] }, status);
  if (req.method !== "POST") return empty(405);
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== url.origin) return empty(403);
  if (
    url.search ||
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      "application/json"
  )
    return empty(400);
  const bytes = await readLimited(req, 256);
  if (!bytes) return empty(413);
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return empty(400);
  }
  const sid = body?.sid;
  if (
    typeof sid !== "string" ||
    !/^[a-f0-9]{32}$/.test(sid) ||
    Object.keys(body).length !== 1
  )
    return empty(400);

  if (!turnConfigured(env))
    return empty(iceMember(await readArena(env.DB), sid) ? 200 : 403);

  // Reserve before contacting Cloudflare. The D1 compare-and-swap may retry,
  // so its callback must never issue credentials. Keep only a short-lived
  // digest and timestamp across sessions, including failed upstream attempts.
  const key = await hash("ice/" + sid);
  const reservation = await update(env.DB, (state) => {
    if (!iceMember(state, sid)) return empty(403);
    const requests = (state.iceRequests ??= {});
    if (key in requests || Object.keys(requests).length >= iceLimit)
      return empty(429);
    requests[key] = Date.now();
    return { ok: true };
  });
  if (!reservation.ok) return empty(reservation.status);
  const iceServers = await generateIceServers(env);
  // The MC or judge may have left while the issuer was responding.
  if (iceServers.length && !iceMember(await readArena(env.DB), sid))
    return empty(403);
  return out({ iceServers });
}
async function admission(command, consent, flow, ice) {
  const match = /^(find|judge) ([a-f0-9]{32})$/.exec(command);
  const invite = /^(create|join) ([a-f0-9]{32}) ([a-f0-9]{32})$/.exec(command);
  if (!match && !invite) return null;
  const token = match ? match[2] : invite[3];
  const cohort = consent === "v2-adult" ? "adult" : "minor";
  const seal = (group) => hash("group-v2/" + group + "/" + token);
  const [tag, groupSeal, conflict] = await Promise.all([
    hash(token),
    seal(cohort),
    seal(cohort === "adult" ? "minor" : "adult"),
  ]);
  return {
    role: match ? match[1] : invite[1],
    room: invite?.[2],
    tag,
    cohort,
    flow: flow === 1 ? 1 : undefined,
    ice: ice === 1 ? 1 : undefined,
    groupSeal,
    conflict,
  };
}
function lifecycle(state, time) {
  const { users, rooms } = state;
  // A keepalive cancellation can overtake the initial POST. Retain a bounded
  // receipt so delayed requests cannot recreate the call. Only a short-lived
  // digest, never the tag or group label, guards against immediate group changes.
  const retired = (state.retired ??= {});
  function retire(key, result) {
    const keys = Object.keys(retired);
    if (keys.length >= 128) delete retired[keys[0]];
    const user = users[key];
    retired[key] = {
      result,
      until: time + maxIdle,
      groupSeal:
        user && time - user.seen < maxIdle * 2 ? user.groupSeal : undefined,
    };
    delete users[key];
    return result;
  }
  function emit(key, event) {
    const p = users[key];
    if (!p) return;
    p.log.push([
      ++p.last,
      typeof event === "string" ? event : JSON.stringify(event),
    ]);
    if (p.log.length > 20) {
      // A burst of candidates must not evict the unacknowledged room,
      // offer or start event. Keep the event numbers in delivery order.
      const candidate = p.log.findIndex(([, data]) =>
        /^rtc [012] \{"type":"ice"/.test(data),
      );
      p.log.splice(Math.max(0, candidate), 1);
    }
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
      ice: r.ids.map((k) => users[k].ice === 1),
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
  function endPerformance(r) {
    delete r.flowAt;
    if (r.ids.length === 2) return finish(r);
    r.index = turnCount;
    r.until = time + 45000;
    all(r, "vote");
  }
  function drop(key, code = 4002, receipt = { code: 4002 }) {
    const p = users[key],
      r = rooms[p?.room];
    if (r && r.ids[2] === key) {
      r.ids.pop();
      if (r.index === turnCount) finish(r);
      else all(r, "judgeLeft");
    } else if (r) {
      delete rooms[p.room];
      for (const k of r.ids)
        if (k !== key && users[k]) {
          retire(k, {
            code:
              code === 4100 && k === r.ids[2]
                ? 4101 + r.ids.indexOf(key)
                : code,
          });
        }
    }
    return retire(key, receipt);
  }
  return { retired, retire, emit, all, lobby, finish, endPerformance, drop };
}
function expireSessions(state, time) {
  const { drop, finish, endPerformance } = lifecycle(state, time);
  for (const [k, p] of Object.entries(state.users ?? {}))
    if (state.users[k] && time - p.seen > maxIdle) drop(k);
  for (const r of Object.values(state.rooms ?? {})) {
    if (r.flowAt != null) {
      if (time >= flowEnd(r)) {
        endPerformance(r);
        continue;
      }
      // Derive the active MC from the original start, even after a missed
      // poll. Clients switch on their audio clocks, never on these writes.
      const elapsed = (time - r.flowAt) * r.track.bpm - introBeats * 60000;
      const index = Math.floor(elapsed / (turnBeats * 60000));
      r.index = Math.min(turnCount - 1, Math.max(0, index));
    }
    if (expired(r, time)) {
      if (r.index === turnCount) finish(r);
      else drop(r.ids[0], 4004, { code: 4004 });
    }
  }
}
function transact(state, me, cmds, ack, time, entry, seq) {
  const { users, rooms, blocks } = state;
  const { retired, retire, emit, all, lobby, finish, endPerformance, drop } =
    lifecycle(state, time);
  function step(r) {
    ++r.index;
    if (r.index === 0 && r.ids.every((key) => users[key].flow === 1)) {
      r.flowAt = time + 2000;
      r.until = flowEnd(r) + maxIdle;
      return all(r, "turn", { index: 0, at: r.flowAt, flow: 1 });
    }
    // A room with even one older MC or judge uses the original protocol.
    r.start = time;
    if (r.index === turnCount) return endPerformance(r);
    r.until = time + 75000;
    all(r, "turn", { index: r.index, at: time + 1800 });
  }
  function pair(a, b) {
    return [a, b].sort().join(":");
  }
  function free(a, b) {
    return (
      !!users[a].cohort &&
      users[a].cohort === users[b].cohort &&
      users[a].tag !== users[b].tag &&
      !blocks[pair(users[a].tag, users[b].tag)]
    );
  }
  function assign(ids, roomId, auto) {
    // Pick once for the entire room, including its rematches and late judges.
    const pool = enabledTracks(state);
    const r = (rooms[roomId] = {
      ids,
      auto,
      cohort: users[ids[0]].cohort,
      track: pool.length
        ? pool[Math.floor(Math.random() * pool.length)]
        : builtin,
      index: -1,
    });
    // The invitation deadline no longer applies once the guest has joined.
    if (ids.length === 1) r.until = time + 180000;
    ids.forEach((k) => (users[k].room = roomId));
    lobby(r);
  }
  if (retired[me]) return retired[me].result;
  let p = users[me];
  if (p && entry && p.tag !== entry.tag) return { code: 4003 };
  if (p && entry && p.cohort !== entry.cohort) return { code: 4006 };
  if (p?.closed) {
    return retire(me, { code: p.closed });
  }
  if (!p) {
    if (cmds[0] === "bye" || cmds[0] === "forfeit")
      return retire(me, { code: 4002 });
    if (!entry) return { code: 4002 };
    const { role, room: k, tag, cohort } = entry;
    if (state.suspensions?.[tag]) return { code: 4005 };
    if (Object.values(retired).some((old) => old.groupSeal === entry.conflict))
      return { code: 4006 };
    const active = Object.values(users).filter((x) => !x.closed);
    if (active.length >= 64) return { code: 4010 };
    if (active.some((x) => x.tag === tag)) return { code: 4003 };
    if (
      (role === "join" &&
        (rooms[k]?.ids.length !== 1 ||
          rooms[k].auto ||
          rooms[k].cohort !== cohort ||
          users[rooms[k].ids[0]].cohort !== cohort ||
          blocks[pair(tag, users[rooms[k].ids[0]].tag)])) ||
      (role === "create" && rooms[k])
    )
      return { code: 4001 };
    p = users[me] = {
      role,
      tag,
      cohort,
      groupSeal: entry.groupSeal,
      flow: entry.flow,
      ice: entry.ice,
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
        if (
          !r.auto ||
          !r.cohort ||
          r.ids.length !== 2 ||
          r.index !== -1 ||
          r.finished
        )
          continue;
        const j = Object.keys(users).find(
          (x) =>
            users[x].role === "judge" &&
            users[x].cohort === r.cohort &&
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
            battle.index < turnCount &&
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
            else if (r.index >= 0 && r.index < turnCount) slot = r.index % 2;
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
        const id = newReportId(reportPrefixes(state));
        const onlyBlock = match[1] === "block";
        blocks[pair(p.tag, to)] = {
          id,
          at: time,
          from: p.tag,
          to,
          reason: match[1],
          status: onlyBlock ? "resolved" : "open",
          version: 1,
        };
        return drop(
          me,
          4002,
          onlyBlock ? { blocked: true } : { blocked: true, receipt: id },
        );
      }
      if (!r) continue;
      const i = r.ids.indexOf(me);
      if (/^rtc [012] /.test(msg)) {
        const dest = Number(msg[4]);
        if (!p.rtcSince || time - p.rtcSince >= 60000) {
          p.rtcSince = time;
          p.rtcCount = 0;
          p.rtcBytes = 0;
        }
        if (
          i !== dest &&
          r.ids[dest] &&
          msg.length <= 12000 &&
          p.rtcCount < 48 &&
          (p.rtcBytes ?? 0) + msg.length <= 48000
        ) {
          // Batched trickle ICE and retries need more small messages than
          // a single description. Bound the aggregate per participant too.
          p.rtcCount++;
          p.rtcBytes = (p.rtcBytes ?? 0) + msg.length;
          emit(r.ids[dest], "rtc " + i + msg.slice(5));
        }
      } else if (msg === "unready" && i < 2 && r.index < 0 && p.ready) {
        p.ready = false;
        lobby(r);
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
        r.flowAt == null &&
        r.index >= 0 &&
        r.index < turnCount &&
        i === r.index % 2 &&
        time - r.start > 2160000 / r.track.bpm - 1500
      )
        step(r);
      else if (i === 2 && r.index === turnCount && /^vote [01]$/.test(msg))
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
    const now = Date.now();
    pruneHistory(state, now);
    expireSessions(state, now);
    const result = func(state);
    const response = () => (result instanceof Response ? result : out(result));
    const body = JSON.stringify(state);
    if (body === row?.body) return response();
    const saved = await (
      row
        ? db
            .prepare("UPDATE arena SET body=?,rev=rev+1 WHERE id=1 AND rev=?")
            .bind(body, row.rev)
        : db.prepare("INSERT OR IGNORE INTO arena VALUES (1,1,?)").bind(body)
    ).run();
    if (saved.meta.changes) return response();
  }
  return out({ retry: true }, 503);
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url),
      path = url.pathname;
    if (["/privacy","/support","/terms"].includes(path)) return infoPage(path);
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
    if (path === "/ice")
      return ice(req, env, url).catch(() => out({ iceServers: [] }));
    if (path === "/tracks" && req.method === "GET") {
      const songs = enabledTracks(await readArena(env.DB));
      return out(songs.length ? songs : [builtin]);
    }
    if (
      req.method === "GET" &&
      path.startsWith("/beats/") &&
      path.endsWith(".m4a")
    ) {
      const id = path.slice(7, -4);
      if (uuid.test(id)) return beatFile(env, id);
    }
    if (path === "/health" && req.method === "GET") {
      const state = await readArena(env.DB);
      return out(presence(state, Date.now()));
    }
    if (path !== "/session" || req.method !== "POST") return out({}, 404);
    if (!req.headers.get("content-type")?.startsWith("application/json"))
      return out({}, 400);
    const raw = await readLimited(req, 32000);
    if (!raw) return out({}, 413);
    let batch;
    try {
      batch = JSON.parse(new TextDecoder().decode(raw));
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
    if (
      seq === 1 &&
      /^(find|judge|create|join)(?: |$)/.test(cmds[0]) &&
      !["v2-adult", "v2-minor-guardian"].includes(batch.consent)
    )
      return out({ code: 4006 });
    const entry =
      seq === 1
        ? await admission(cmds[0], batch.consent, batch.flow, batch.ice)
        : null;
    if (seq === 1 && !entry)
      return out({ code: /^(create|join) /.test(cmds[0]) ? 4001 : 4002 });
    return update(env.DB, (s) =>
      transact(s, sid, cmds, ack, Date.now(), entry, seq),
    );
  },
};
