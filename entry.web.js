import "./style.css";
import {
  access,
  conductNotice,
  requireAccess,
  identity,
  deviceToken,
  showAccess,
  canTalk,
  verifyAccess,
} from "./access";
import { builtin, tracks, checkTrack } from "./beats.js";
import { openAdmin } from "./beat-admin.js";
import "./lobby.css";
import "./panels.css";
import { mountLobby } from "./lobby";
import { MatchLink } from "./worker/link";
import { BattleAudio } from "./session-audio";
import { showPanel } from "./panels";
import {
  readProfile,
  withRecord,
  statsOf,
  invitation,
  battlePosition,
} from "./record.mjs";
import { BoothPlayer } from "./player";

const $ = (id) => document.getElementById(id);
const show = (id, on) => ($(id).hidden = !on);
const set = (id, value) => ($(id).textContent = value);
const native = window.ReactNativeWebView;
const params = new URLSearchParams(location.search);
const invite = location.hash.slice(1);
const random = () => crypto.randomUUID().replaceAll("-", "");
const roomKey = random();
let profile = readProfile(null),
  track = builtin,
  loaded = false;
try {
  profile = readProfile(localStorage.getItem("gokusen"));
} catch {}
if (native && params.has("volume"))
  profile.volume = Math.min(
    100,
    Math.max(0, Number(params.get("volume")) || 0),
  );
let lobby,
  connection,
  audio,
  judge = false,
  mode,
  closed = false,
  paired = false,
  judged = false,
  phase = "home",
  role = -1,
  turn = -1,
  ready = false,
  reporting = false,
  lock,
  requesting = false,
  permissionError = false;
const savedProfile = (p) => {
  profile = p;
  try {
    localStorage.setItem("gokusen", JSON.stringify(p));
  } catch {}
  lobby?.update(p, statsOf(p));
  audio?.setVolume(p.volume / 100);
};
function record(result, beat = track.title) {
  savedProfile(withRecord(profile, result, beat));
  native?.postMessage(JSON.stringify({ event: "completed", result, beat }));
}
document.title = "カブトMCバトル";
document.documentElement.lang = "ja";
$("root").innerHTML = `
<section id="cover"></section>
<button hidden id="find"></button><button hidden id="judge"></button><button hidden id="enter"></button><button hidden id="check"></button>
<main hidden id="arena">
 <header class="roomHead"><strong>カブト<span>MC</span>バトル</strong><button id="exit">退出する</button></header>
 <section id="battle">
 <div id="fighters" hidden><div id="mc0"><small>先攻</small><strong>MC 01</strong></div><b>VS</b><div id="mc1"><small>後攻</small><strong>MC 02</strong></div></div>
 <div id="jury"></div>
 <div id="stage">
 <div id="role"></div><h2 id="status" aria-live="polite"></h2>
 <div id="radar" hidden><i></i><i></i><b>MC</b></div>
 <div id="clock" hidden><b id="bar"></b><div id="label"></div><div id="segments">${"<i></i>".repeat(8)}</div></div>
 <p id="hint"></p>
 </div>
 </section>
 <div id="actions">
 <div id="track" hidden><div><strong></strong><small></small></div><button id="audition" hidden>試聴</button></div>
 <div id="listen" hidden><button id="peer0" hidden></button><button id="peer1" hidden></button></div>
 <div id="voice" hidden><span id="micStatus" role="status"></span><button id="mute">ミュート</button></div>
 <button class="primary" id="mic" hidden>マイクを許可して通話</button>
 <button class="primary" id="retryVoice" hidden>音声を再接続</button>
 <button class="primary" id="share" hidden>招待リンクを共有</button>
 <button class="primary" hidden id="ready">準備完了</button>
 <div id="vote" hidden><button id="first">先攻に投票</button><button id="second">後攻に投票</button></div>
 <button id="next" hidden>次の相手を探す</button>
 <button hidden id="safety">通報・ブロック</button>
 <p id="note"></p>
 </div>
</main>
<dialog class="modal" id="rules" aria-labelledby="mode"><h2 id="mode" tabindex="-1" autofocus></h2><p id="policy"></p>
${conductNotice}
<p>個人情報は話さないでください。音声は暗号化し、必要に応じてCloudflareの中継を使います。運営は録音しません。相手にIPアドレスが伝わる場合があります。</p>
<p>イヤホン推奨。不快なときは「消音」、違反には「通報・ブロック」を使えます。</p><p id="number"></p>
<button class="primary" id="accept"></button><button data-close>戻る</button></dialog>
<dialog class="modal" id="leave"><h2>試合を続けますか？</h2><p id="leaveNotice"></p><button id="stay" data-close>試合に戻る</button><button id="giveup">棄権して退出</button></dialog>
<dialog class="modal" id="report"><h2>通報・ブロック</h2><p>この相手と再びマッチしないようにして退出します。</p>
<label id="target" hidden>対象のMC<select id="who"><option value="0">先攻 MC 01</option><option value="1">後攻 MC 02</option></select></label>
<button data-reason="abuse">脅迫・差別・嫌がらせ</button><button data-reason="sexual">性的な発言</button><button data-reason="other">その他の違反</button><button data-reason="block">ブロックのみ</button><button data-close>戻る</button></dialog>`;
const player = new BoothPlayer({ record, volume: () => profile.volume / 100 });
function practice(n) {
  const list = tracks().then(
    (songs) => songs[Math.floor(Math.random() * songs.length)],
  );
  player.practice(n, list);
}
function panel(page) {
  player.stop();
  showPanel(page, {
    profile,
    update: savedProfile,
    join,
    preview: (cb, song) => player.preview(cb, song),
    practice,
  });
}
for (const btn of document.querySelectorAll("[data-close]"))
  btn.onclick = () => btn.closest("dialog").close();
for (const id of ["find", "judge", "enter", "check"]) show(id, true);
lobby = mountLobby({
  cover: $("cover"),
  find: $("find"),
  judge: $("judge"),
  enter: $("enter"),
  check: $("check"),
  openProfile: () => panel("profile"),
  openHelp: () => panel("help"),
  openSettings: () => panel("settings"),
  openHistory: () => panel("history"),
  openStats: () => panel("stats"),
  practice,
  profile,
  stats: statsOf(profile),
  preview: (cb, song) => player.preview(cb, song),
});
$("find").onclick = () => rules("find");
$("judge").onclick = () => rules("judge");
$("check").onclick = () => panel("beats");
$("enter").onclick = () => panel("invite");
function join(value) {
  if (!value.trim()) return rules("create");
  const url = invitation(value, location.origin);
  if (!url)
    return alert("このアプリで作成した招待リンクを貼り付けてください。");
  location.assign(location.origin + "/?invite#" + url.split("#")[1]);
}
function rules(kind) {
  requireAccess(kind, () => openRules(kind));
}
function privateChat() {
  return canTalk(mode);
}
function openRules(kind) {
  mode = kind;
  identity()
    .then(({ number }) => set("number", "あなたのMC番号　" + number))
    .catch(() => set("number", "端末への保存を許可してください。"));
  judge = mode === "judge";
  player.stop();
  set(
    "mode",
    {
      judge: "審査員として参加",
      find: "オンライン対戦",
      join: "招待を受ける",
      create: "友達と対戦",
    }[mode],
  );
  const audience = mode === "find" ? "対戦相手と参加中の審査員" : "対戦相手";
  set(
    "policy",
    judge
      ? "試合中のラップだけを聴き、終了後45秒以内に投票します。マイクは使わず、あなたの声は送信しません。"
      : `最初の4拍に続けて、8小節ずつ交互に2本。送信する権利のあるラップを、自分の番だけ${audience}へリアルタイムで送ることに同意します。` +
          (privateChat()
            ? "マイク許可後は試合の前後も相手とだけ通話します。"
            : "試合前後の通話はありません。"),
  );
  set(
    "accept",
    {
      judge: "同意して試合を探す",
      find: "同意して相手を探す",
      join: "同意して入室",
      create: "同意してルームを作る",
    }[mode],
  );
  $("rules").showModal();
  $("rules").scrollTop = 0;
}
$("rules").onclose = () => {
  if (phase !== "home") return;
  if (native) native.postMessage("exit");
  else if (invite || location.search) history.replaceState(null, "", "/");
};
function goHome(forfeit = false) {
  if (forfeit && !judge) connection?.forfeit();
  finish("退出しました");
  if (native) native.postMessage("exit");
  else location.replace("/?home");
}
window.returnToLobby = () => {
  if (phase === "home") native?.postMessage("exit");
  else $("exit").click();
};
$("exit").onclick = () => {
  if (phase !== "turn") return goHome();
  set(
    "leaveNotice",
    judge ? "審査員なしで試合が続きます。" : "棄権すると相手の勝利になります。",
  );
  set("giveup", judge ? "審査を辞退" : "棄権して退出");
  $("leave").showModal();
};
$("giveup").onclick = () => goHome(true);
$("next").onclick = () => {
  finish("退出しました");
  const url = new URL(location.href);
  url.hash = "";
  url.search = judge ? "judge" : "match";
  if (native) url.searchParams.set("volume", profile.volume);
  location.replace(url.toString());
};
$("share").onclick = async () => {
  const url = location.origin + "/#" + roomKey;
  if (native) return native.postMessage(url);
  try {
    if (navigator.share)
      return await navigator.share({ title: "カブトMCバトル", url });
    await navigator.clipboard.writeText(url);
    set("share", "招待リンクをコピーしました");
  } catch (e) {
    if (e.name !== "AbortError")
      prompt("リンクをコピーして友達に送ってください", url);
  }
};
$("safety").onclick = () => {
  show("target", judge);
  $("who").value = String(Math.max(0, turn) % 2);
  $("report").showModal();
};
for (const btn of document.querySelectorAll("[data-reason]"))
  btn.onclick = () => {
    $("report").close();
    reporting = true;
    audio.close();
    player.stop();
    connection.send(
      "report " + btn.dataset.reason + (judge ? " " + $("who").value : ""),
    );
    set("status", "ブロック処理中…");
    show("actions", false);
  };
$("accept").onclick = async () => {
  if (phase !== "home") return;
  if (!verifyAccess(mode)) {
    $("rules").close();
    return;
  }
  phase = "waiting";
  $("rules").close();
  lobby.destroy();
  show("cover", false);
  show("arena", true);
  window.scrollTo(0, 0);
  set("status", "接続中…");
  set("exit", "キャンセル");
  let token;
  try {
    token = deviceToken();
  } catch {
    return finish("保存機能を有効にしてください");
  }
  if (closed) return;
  audio = new BattleAudio({
    relayServers: () => connection.relayServers(),
    allowChat: privateChat(),
    volume: profile.volume / 100,
    signal: (to, desc) =>
      connection?.send("rtc " + to + " " + JSON.stringify(desc)),
    done: () => {
      if (!closed && phase === "turn" && role === turn % 2)
        connection.send("done");
    },
    error: (text) => {
      if (!reporting) finish(text);
    },
    changed: refreshMic,
  });
  try {
    await audio.unlock();
  } catch {
    return finish("音声を開始できません。Safariで開き直してください");
  }
  if (closed) return;
  requestWake();
  connection = new MatchLink(access());
  connection.onopen = () =>
    connection.send(
      mode +
        " " +
        (mode === "create"
          ? roomKey + " "
          : mode === "join"
            ? invite + " "
            : "") +
        token,
    );
  connection.onmessage = ({ data }) => {
    if (closed) return;
    if (data.startsWith("rtc ")) {
      if (!reporting) {
        let message;
        try {
          message = JSON.parse(data.slice(6));
        } catch {
          return;
        }
        audio.receive(+data[4], message);
      }
      return;
    }
    onEvent(JSON.parse(data));
  };
  connection.onclose = ({ code }) => {
    if (code === 4100) record("win");
    const why = {
      4100: "相手が棄権しました。あなたの勝利です",
      4101: "先攻の棄権で後攻の勝利です",
      4102: "後攻の棄権で先攻の勝利です",
      4001: "招待リンクの期限か参加区分を確認してください。満室の可能性もあります",
      4003: "この端末はすでに対戦中です",
      4004: "待機時間が終了しました",
      4005: "オンライン利用は停止中です",
      4006: "参加条件を確認してください",
      4010: "満員です。しばらくしてからお試しください",
    };
    finish(
      why[code] ||
        (paired ? "相手が退出、または通信が切れました" : "通信が終了しました"),
    );
    if (code === 4005 || code === 4006) {
      show("next", false);
      set(
        "hint",
        "設定から利用区分とMC番号を確認できます。お問い合わせはサポートへ。",
      );
    }
  };
};
function finish(reason) {
  if (closed) return;
  closed = true;
  phase = "end";
  paired = false;
  player.stop();
  connection?.close();
  audio?.close();
  lock?.release();
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
  for (const id of [
    "cover",
    "share",
    "ready",
    "fighters",
    "clock",
    "radar",
    "safety",
    "vote",
    "track",
    "voice",
    "listen",
    "mic",
    "retryVoice",
  ])
    show(id, false);
  show("actions", true);
  show("arena", true);
  show("next", mode === "find" || judge);
  set("exit", "ホームへ戻る");
  set("status", reason);
  set("hint", "");
  set("jury", "");
  set("note", "");
  set("role", "");
}
async function requestWake() {
  try {
    const current = await navigator.wakeLock?.request("screen");
    if (closed) current?.release();
    else lock = current;
  } catch {}
}
window.addEventListener("storage", ({ key }) => {
  if (closed || !["mcAccess", "mcBracket", "mcId", null].includes(key)) return;
  if (phase === "home") {
    if ($("rules").open && !verifyAccess()) $("rules").close();
  } else if (key === "mcId" || !verifyAccess()) {
    finish("参加の同意または端末情報が変更されました");
    show("next", false);
  }
});
window.addEventListener("pagehide", () => {
  player.stop();
  if (connection) finish("終了しました");
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    player.stop();
    if (phase === "waiting" || phase === "joining")
      finish("待機を終了しました");
  } else if (!closed && connection) requestWake();
  refreshMic();
});
async function requestMic() {
  if (closed || judge || requesting || !paired || audio.hasMic) return;
  requesting = true;
  permissionError = false;
  refreshMic();
  try {
    await audio.microphone();
  } catch (e) {
    console.error("microphone", e.name, e.message);
    permissionError = true;
  } finally {
    requesting = false;
    refreshMic();
  }
}
$("mic").onclick = requestMic;
$("retryVoice").onclick = () => {
  if (closed || !paired || judge || !audio.retryable) return;
  audio.retry();
};
function refreshPeers() {
  show(
    "listen",
    paired &&
      !closed &&
      phase !== "vote" &&
      (phase === "turn" || privateChat()),
  );
  for (let id = 0; id < 2; id++) {
    const key = "peer" + id;
    show(key, id !== role);
    const off = audio.isPeerMuted(id);
    set(
      key,
      (judge ? (id === 0 ? "先攻" : "後攻") : "相手") +
        (off ? "の消音を解除" : "を消音"),
    );
    $(key).setAttribute("aria-pressed", String(off));
  }
}
for (let id = 0; id < 2; id++)
  $("peer" + id).onclick = () => {
    if (closed || !paired || id === role) return;
    audio.setPeerMuted(id, !audio.isPeerMuted(id));
    refreshPeers();
  };
$("mute").onclick = () => {
  audio.setMuted(!audio.muted);
  refreshMic();
};
function refreshMic() {
  if (closed || !paired || judge || reporting || !audio) return;
  const talk = phase === "room" || phase === "over";
  if (talk && ready && !audio.connected) {
    ready = false;
    connection.send("unready");
  }
  const retry = talk && audio.retryable && audio.hasMic;
  show("retryVoice", retry);
  show("ready", talk && !retry && !ready);
  set("mic", privateChat() ? "マイクを許可して通話" : "対戦用マイクを許可");
  show("mic", talk && !requesting && !audio.hasMic);
  show("voice", phase !== "vote");
  show("mute", audio.hasMic);
  set("mute", audio.muted ? "ミュート解除" : "ミュート");
  $("mute").setAttribute("aria-pressed", String(audio.muted));
  const counting = audio.elapsed < 240 / track.bpm;
  const performing =
    phase === "turn" && role === turn % 2 && !counting && !audio.finished;
  function micStatus() {
    if (requesting) return "マイクを確認中…";
    if (!audio.hasMic) return "マイク未接続";
    if (retry) return "音声が未接続です";
    if (!audio.connected)
      return audio.reconnecting ? "音声を再接続中…" : "音声を接続中…";
    if (audio.muted || document.hidden) return "ミュート中";
    if (talk && privateChat())
      return audio.talking ? "2人で通話中" : "通話を準備中…";
    if (performing) return "マイクON";
    if (counting && role === turn % 2 && phase === "turn")
      return "合図のあとマイクON";
    return "マイクOFF";
  }
  const msg = micStatus();
  if ($("micStatus").textContent !== msg) set("micStatus", msg);
  $("voice").classList.toggle(
    "sending",
    !audio.muted &&
      !document.hidden &&
      audio.connected &&
      (audio.talking || performing),
  );
  $("ready").disabled = ready || !loaded || !audio.hasMic || !audio.connected;
  let note = "";
  if (!loaded) note = "ビートを読み込み中…";
  else if (permissionError)
    note = "マイクへのアクセスを許可して再試行してください。";
  else if (retry)
    note =
      "同じ部屋でつなぎ直せます。繰り返す場合はWi-Fiとモバイル通信を切り替えてください。";
  else if (talk && audio.hasMic && !audio.connected)
    note = "音声がつながるまで、画面を開いたままお待ちください。";
  else if (phase === "turn") note = "自分の8小節だけ声が届きます。";
  else if (talk)
    note = privateChat()
      ? "試合前後の通話は2人だけに聞こえます。"
      : "自分の8小節以外は声が届きません。";
  if ($("note").textContent !== note) set("note", note);
}
$("ready").onclick = () => {
  if (!audio.hasMic || !audio.connected || !loaded || ready) return;
  player.stop();
  ready = true;
  $("ready").disabled = true;
  connection.send("ready");
};
$("audition").onclick = () =>
  player.preview((p) => set("audition", p === null ? "試聴" : "停止"), track);
for (const [n, id] of ["first", "second"].entries())
  $(id).onclick = () => {
    if (judge && phase === "vote") {
      connection.send("vote " + n);
      show("vote", false);
      set("hint", "投票を送信中…");
    }
  };
function jury() {
  set(
    "jury",
    judged
      ? "審査員 1名"
      : mode === "find"
        ? "審査員なし · フリーバトル"
        : "プライベート",
  );
}
function onEvent(m) {
  if (m.type === "blocked" || m.type === "failed") {
    finish(m.type === "blocked" ? "ブロックしました" : "保存できませんでした");
    if (m.receipt)
      set(
        "hint",
        "通報を受け付けました。受付番号 " +
          String(m.receipt).slice(0, 8).toUpperCase() +
          " をお控えください。原則48時間以内に運営が確認します。",
      );
    return;
  }
  if (reporting) return;
  if (m.type === "waiting") {
    show("radar", true);
    set(
      "status",
      judge ? "審査する試合を探しています" : "対戦相手を探しています",
    );
    set(
      "hint",
      judge
        ? "試合開始前の2人に合流します。"
        : "同じ年齢区分のMCが参加すると対戦が決まります。",
    );
    return;
  }
  role = m.id;
  judged = m.judged;
  if (m.type === "judgeLeft") {
    audio.room(role, false);
    jury();
    return;
  }
  const prev = phase;
  phase = m.type;
  show("radar", false);
  if (phase === "room" && m.count === 1) {
    phase = "inviting";
    set("status", "友達を招待");
    show("share", true);
    set(
      "hint",
      "リンクを送って、友達が入室するのを待ちましょう。招待の有効時間は3分です。",
    );
    return;
  }
  const firstPair = !paired;
  paired = true;
  if (firstPair) {
    audio.room(role, judged, m.ice);
    if (closed) return;
    try {
      track = checkTrack(m.track);
    } catch {
      return finish("ビート情報を取得できませんでした");
    }
    $("track").querySelector("strong").textContent = track.title;
    $("track").querySelector("small").textContent =
      track.bpm + " BPM　·　8小節 × 2本";
    audio
      .prepare(track)
      .then(() => {
        loaded = true;
        refreshMic();
      })
      .catch(() => {
        if (!closed)
          finish("ビートを読み込めませんでした。再度お試しください。");
      });
  } else if (phase === "room") audio.room(role, judged, m.ice);
  set("role", judge ? "審査員" : role ? "MC 02　/　後攻" : "MC 01　/　先攻");
  set(
    "exit",
    phase === "turn" ? (judge ? "審査を辞退" : "棄権の確認") : "退出する",
  );
  for (let i = 0; i < 2; i++) {
    $("mc" + i).querySelector("strong").textContent =
      i === role ? (native ? "あなた" : profile.name) : "MC 0" + (i + 1);
    $("mc" + i).classList.toggle(
      "active",
      phase === "turn" && m.index % 2 === i,
    );
  }
  jury();
  refreshPeers();
  show("share", false);
  show("fighters", true);
  show("safety", true);
  show("track", true);
  show("audition", phase === "room" && !judge && !m.ready?.[role]);
  show("clock", phase === "turn");
  show("next", phase === "over" && (mode === "find" || judge));
  show("vote", false);
  show(
    "ready",
    !judge && (phase === "over" || (phase === "room" && !m.ready?.[role])),
  );
  if (phase !== "turn") $("leave").close();
  if (phase !== "room") player.stop();
  if (phase === "room") {
    ready = !!m.ready[role];
    if (firstPair) {
      audio.mode(!judge && privateChat() ? "chat" : "silent");
      if (!judge) requestMic();
    }
    set(
      "status",
      judge
        ? "試合開始を待っています"
        : ready
          ? "相手の準備待ち"
          : "対戦相手が見つかりました",
    );
    set(
      "hint",
      judge
        ? "試合中のラップだけが聞こえます。"
        : m.ready[1 - role]
          ? "相手の準備ができました。"
          : "2人とも準備完了で試合が始まります。",
    );
    set("ready", "準備完了");
  } else if (phase === "turn") {
    ready = false;
    const delay = m.at - Date.now() - connection.offset;
    audio.mode(
      "turn",
      m.index,
      m.flow === 1 ? delay : Math.max(200, Math.min(2200, delay)),
      m.flow === 1,
    );
    renderTurn(m.index);
    tick();
  } else if (phase === "vote") {
    const minHeard = Math.floor((audio.flow ? 19200 : 21600) / track.bpm);
    audio.mode("silent");
    set("status", judge ? "勝者を選んでください" : "審査員が判定中…");
    const ok = audio.heard.every((n) => n >= minHeard);
    show("vote", judge && ok);
    set(
      "hint",
      judge && !ok
        ? "音声の受信が不足したため投票できません。"
        : "投票は45秒以内。時間切れの場合は判定なしです。",
    );
  } else if (phase === "over") {
    ready = false;
    audio.mode(!judge && privateChat() ? "chat" : "silent");
    set("status", "バトル終了");
    set(
      "hint",
      m.winner == null
        ? "判定なし　/　フリーバトル"
        : judge
          ? m.winner
            ? "後攻の勝利"
            : "先攻の勝利"
          : m.winner === role
            ? "あなたの勝利！"
            : "相手の勝利",
    );
    set("ready", "再戦する");
    set("next", judge ? "次の試合を審査する" : "次の相手を探す");
    if (prev !== "over")
      record(
        judge
          ? "judge"
          : m.winner == null
            ? "free"
            : m.winner === role
              ? "win"
              : "loss",
      );
  }
  refreshMic();
}
function renderTurn(index) {
  turn = index;
  for (let i = 0; i < 2; i++) {
    $("mc" + i).classList.toggle("active", turn % 2 === i);
  }
  set(
    "status",
    judge
      ? turn % 2
        ? "後攻　MC 02"
        : "先攻　MC 01"
      : role === turn % 2
        ? "あなたの番"
        : "相手の番",
  );
  set("hint", "ROUND " + (1 + Math.floor(turn / 2)) + " / 2");
}
function tick() {
  if (phase !== "turn" || !audio || closed || reporting) return;
  if (audio.flow && (audio.ctx.currentTime < audio.start || audio.finished)) {
    set("bar", "–");
    set("label", audio.finished ? "終了" : "まもなく開始");
    for (const el of $("segments").children) el.classList.remove("on");
    refreshMic();
    return;
  }
  const {
    turn: index,
    count,
    bar,
    beat,
  } = battlePosition(audio.elapsed, track.bpm, audio.flow ? 4 : 1);
  if (audio.flow && turn !== index) renderTurn(index);
  set("bar", count || bar);
  set("label", count ? "COUNT IN" : "小節 / 8　·　" + beat + "拍目");
  [...$("segments").children].forEach((el, i) =>
    el.classList.toggle("on", bar > i),
  );
  refreshMic();
}
setInterval(tick, 80);
if (location.hash && !/^[0-9a-f]{32}$/.test(invite))
  finish("招待リンクが無効です");
else if (invite) rules("join");
else if (params.has("admin") && !native) openAdmin();
else if (params.has("access")) showAccess();
else if (params.has("match")) rules("find");
else if (params.has("judge")) rules("judge");
else if (params.has("invite")) rules("create");

if (native) {
  native.postMessage("loaded");
  if (params.has("solo") || params.has("local") || params.has("beats")) {
    const observer = new MutationObserver(() => {
      if (!document.querySelector("dialog[open]")) {
        observer.disconnect();
        native.postMessage("exit");
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    if (params.has("beats")) panel("beats");
    else practice(params.has("solo") ? 1 : 4);
  }
}
