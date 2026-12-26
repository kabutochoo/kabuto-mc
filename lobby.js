import { tracks } from "./beats.js";
import { vinyl, album } from "./art.mjs";
function mountLobby({
  cover,
  find,
  judge,
  enter,
  check,
  openProfile,
  openHelp,
  openSettings,
  openHistory,
  practice,
  profile,
  preview,
}) {
  const paths = {
    gear: "M10 2h4l.6 2.2 2 .9 2-1.1L21 6.5l-1 2 .9 2 2 .6v3l-2 .6-.9 2 1 2-2.4 2.4-2-1.1-2 .8L14 23h-4l-.6-2.2-2-.8-2 1-2.4-2.4 1-2-.9-2-2-.6v-3l2-.6.9-2-1-2L5.4 4l2 1.1 2-.9z M16 12.5a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
    profile: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21a8 6 0 0 1 16 0",
    help: "M2 4.5q5-2 10 1 5-3 10-1v15q-5-2-10 1-5-3-10-1z M12 5.5v15",
    more: "m9 5 7 7-7 7",
    history: "M3 10a9 9 0 1 1 1 7 M3 4v6h6 M12 7v6l3 2",
    mic: "M8 6a4 4 0 1 1 8 0v5a4 4 0 1 1-8 0z M4.5 10v1a7.5 7.5 0 0 0 15 0v-1 M12 18.5V22 M9 22h6 M8 7h2 M14 7h2",
    judge:
      "M12 3v18M7 21h10M4 6h16 M5 6l-3.5 9h7z M19 6l-3.5 9h7z M1.5 15q3.5 5 7 0 M15.5 15q3.5 5 7 0",
    lock: "M6 10V8a6 6 0 1 1 12 0v2 M6 10h12q3 0 3 3v6q0 3-3 3H6q-3 0-3-3v-6q0-3 3-3 M12 15v2",
    local:
      "M10 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M1 20a5.5 5.5 0 0 1 11 0 M21 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M12 20a5.5 5.5 0 0 1 11 0",
  };
  function icon(name) {
    return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
  }

  const ui = (name) => cover.querySelector(".lb-" + name);
  cover.innerHTML = `
<div class="lb-brand"><div><h1>カブト <span>MC</span> バトル</h1><div class="lb-meta"><span class="lb-net" role="status">接続中</span><span class="lb-count" hidden></span></div></div>
<div class="lb-tools"><button class="lb-profile" aria-label="マイページ">${icon("profile")}</button><button class="lb-settings" aria-label="設定">${icon("gear")}</button></div></div>
<section class="lb-hero"><div class="lb-disc" aria-hidden="true">${vinyl}</div>
<div><strong>オンライン対戦</strong><p>1対1　·　8小節 × 2本</p></div></section>
<div class="lb-choices"></div>
<div class="lb-music"><button class="lb-play" aria-label="ビートを試聴"></button><progress max="1" value="0" hidden></progress></div>
<div class="lb-bottom"><button class="lb-history">${icon("history")}戦歴</button><button class="lb-help">${icon("help")}遊び方</button></div>`;
  find.textContent = "対戦相手を探す";
  ui("hero").append(find);
  function row(el, name, title, sub) {
    el.innerHTML = `${icon(name)}<span>${title}<small>${sub}</small></span>${icon("more")}`;
    ui("choices").append(el);
  }
  const solo = document.createElement("button"),
    local = document.createElement("button");
  row(enter, "lock", "友達と対戦", "招待リンクでつながる");
  row(judge, "judge", "審査員として参加", "2人のラップを聴いて投票");
  row(solo, "mic", "ひとりで練習", "マイクなしで8小節");
  row(local, "local", "1台で対戦", "2人で交互にラップ");
  check.innerHTML = `<span class="lb-art">${album}</span><span class="lb-song"><b>ビート一覧</b><small>読み込み中…</small></span>`;
  ui("music").prepend(check);
  const button = ui("play"),
    meter = cover.querySelector("progress");
  let song;
  button.disabled = true;
  function selectTrack(next) {
    if (!meter.hidden) return;
    song = next;
    ui("song b").textContent = song?.title ?? "ビート一覧";
    ui("song small").textContent = song
      ? song.bpm + " BPM · ビートを試聴"
      : "タップして再読み込み";
    button.disabled = !song;
  }
  function draw(p) {
    button.classList.toggle("on", p !== null);
    button.setAttribute(
      "aria-label",
      p === null ? "ビートを試聴" : "試聴を停止",
    );
    meter.hidden = p === null;
    meter.value = p ?? 0;
  }
  button.onclick = () => preview(draw, song);
  ui("profile").onclick = openProfile;
  ui("settings").onclick = openSettings;
  ui("help").onclick = openHelp;
  ui("history").onclick = openHistory;
  solo.onclick = () => practice(1);
  local.onclick = () => practice(4);
  function update(p) {
    ui("profile").setAttribute("aria-label", "マイページ　" + p.name);
  }
  update(profile);

  const net = ui("net"),
    count = ui("count");
  function connection(status) {
    const online = status?.online === true;
    net.dataset.state = online ? "up" : "down";
    net.textContent = online ? "オンライン" : "未接続";
    count.hidden = !(
      online &&
      Number.isInteger(status.players) &&
      Number.isInteger(status.battles)
    );
    if (!count.hidden)
      count.textContent = `${status.players}人が参加中　·　${status.battles}組が対戦中`;
  }

  let timer, request;
  function pause() {
    clearTimeout(timer);
    request?.abort();
    request = null;
  }
  async function poll() {
    pause();
    if (document.hidden || cover.hidden || !cover.isConnected) return;
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), 7000);
    try {
      const opts = { cache: "no-store", signal: controller.signal };
      const [status, songs] = await Promise.all([
        fetch("/health", opts)
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => null),
        tracks(controller.signal).catch(() => []),
      ]);
      if (controller === request) {
        connection(status);
        selectTrack(songs[0]);
      }
    } catch {
      if (controller === request) connection(null);
    } finally {
      clearTimeout(timeout);
      if (request === controller) timer = setTimeout(poll, 20000);
    }
  }
  document.addEventListener("visibilitychange", poll);
  poll();
  return {
    update,
    destroy() {
      pause();
      document.removeEventListener("visibilitychange", poll);
    },
  };
}

export { mountLobby };
