import { tracks } from "./beats.js";
import { cleanName, labels, statsOf } from "./record.mjs";

export function showPanel(page, { profile, update, join, preview, practice }) {
  const titles = {
    profile: "マイページ",
    history: "戦歴",
    erase: "戦歴の削除",
    stats: "戦績",
    help: "遊び方",
    settings: "設定",
    invite: "プライベート対戦",
    beats: "ビート一覧",
  };
  function element(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(text, action, cls = "primary") {
    const b = element("button", cls, text);
    b.type = action ? "button" : "submit";
    if (action) b.onclick = action;
    return b;
  }
  function group(...children) {
    const list = element("div", "group");
    list.append(...children);
    return list;
  }
  function link(text, path) {
    const a = element("a", "route", text);
    a.href = path;
    return a;
  }
  const hint = (text) => element("p", "hint", text);
  const route = (text, next) =>
    button(
      text,
      () => {
        stack.push(page);
        render(next);
      },
      "route",
    );
  const sheet = element("dialog", "sheet");
  const body = element("div", "sheet-content");
  const title = element("h2");
  title.tabIndex = -1;
  title.autofocus = true;
  const top = element("div", "sheet-top");
  const back = button("戻る", () => render(stack.pop()), "back");
  const close = button("閉じる", dismiss, "close");
  const stack = [];
  let draft = profile.name;
  let disposed = false;
  top.append(back, title, close);
  sheet.append(top, body);

  function save(patch) {
    profile = { ...profile, ...patch };
    update(profile);
  }
  function dismiss() {
    if (disposed) return;
    disposed = true;
    if (sheet.open) sheet.close();
    sheet.remove();
    if (page === "beats") preview(null);
  }

  function showProfile() {
    const form = element("form");
    const label = element("label", "field", "MC名");
    const input = element("input");
    input.setAttribute("aria-label", "MC名");
    input.value = draft;
    input.autocomplete = "off";
    input.enterKeyHint = "done";
    input.spellcheck = false;
    const count = element("span", "counter");
    const submit = button("保存する");
    input.oninput = () => {
      draft = input.value;
      const n = [...draft.trim()].length;
      count.textContent = n + " / 12";
      submit.disabled = !n || n > 12;
      input.setAttribute("aria-invalid", String(submit.disabled));
      count.classList.toggle("danger", submit.disabled);
    };
    input.oninput();
    label.append(count, input);
    form.append(
      label,
      hint("この端末だけで使う名前です。相手には表示されません。"),
      submit,
    );
    form.onsubmit = (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      save({ name: cleanName(draft) });
      dismiss();
    };
    body.append(form, group(route("戦歴", "history"), route("戦績", "stats")));
  }

  function showHistory() {
    const records = profile.history.slice(0, 50);
    if (!records.length) {
      const empty = element("div", "empty", "まだ戦歴はありません");
      empty.append(hint("対戦や練習を終えると、ここに記録されます。"));
      body.append(empty);
      return;
    }
    const summary = element("div", "pair");
    summary.append(
      hint("この端末の直近" + records.length + "件"),
      button(
        "戦歴を削除",
        () => {
          stack.push(page);
          render("erase");
        },
        "danger",
      ),
    );
    const list = element("ol", "group");
    const date = new Intl.DateTimeFormat("ja-JP", {
      dateStyle: "short",
      timeStyle: "short",
    });
    for (const { at, result, beat } of records) {
      const row = element("li", "pair");
      const detail = element("div");
      const time = element("time", "hint", date.format(at));
      time.dateTime = new Date(at).toISOString();
      detail.append(element("bdi", null, beat), time);
      row.append(
        detail,
        element("span", result === "win" ? "gold" : "", labels[result]),
      );
      list.append(row);
    }
    body.append(summary, list);
  }

  function showStats() {
    const stats = statsOf(profile);
    function metric(name, value, unit, highlight = false) {
      const row = element("div", "pair", name);
      row.append(element("b", highlight ? "gold" : "", value + " " + unit));
      return row;
    }
    body.append(
      group(
        metric("オンライン対戦", stats.total, "戦"),
        metric("勝利", stats.wins, "勝", true),
        metric("敗北", stats.losses, "敗"),
        metric("判定なし", stats.free, "戦"),
      ),
      group(
        metric("審査員", stats.judged, "回"),
        metric("ひとり練習・1台対戦", stats.practice, "回"),
      ),
      hint("この端末に保存した直近50件の戦歴から集計します。"),
      group(route("戦歴を見る", "history")),
    );
  }

  function showHelp() {
    const steps = [
      [
        "対戦相手を探す",
        "「対戦相手を探す」で1対1の相手を探します。友達とは「友達と対戦」から招待します。",
      ],
      [
        "マイクを準備",
        "通常は自分の8小節だけ声が届きます。18歳以上同士の招待対戦では、試合前後も話せます。",
      ],
      [
        "8小節ずつ交代",
        "最初に4拍の合図。ビートを止めず、先攻と後攻が8小節ずつ交互に2本ラップします。",
      ],
      [
        "ラップと判定",
        "試合中は自分の番だけ、声が相手と審査員に届きます。審査員は試合後45秒以内に投票します。",
      ],
      [
        "年齢と安全",
        "18歳未満と18歳以上は別々に対戦・審査します。18歳未満のオンライン参加には保護者の同意が必要です。",
      ],
      [
        "迷惑行為への対応",
        "個人情報は話さず、「消音」で相手の音を止めて「通報・ブロック」を使ってください。",
      ],
    ];
    body.append(
      group(
        ...steps.map(([heading, text]) => {
          const item = element("div", "step", heading);
          item.append(hint(text));
          return item;
        }),
      ),
    );
  }

  function showSettings() {
    const label = element("label", "field", "ビートと相手の音量");
    const slider = element("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.value = profile.volume;
    const volume = element("span", "counter", profile.volume + "%");
    slider.setAttribute("aria-label", "ビートと相手の音量");
    slider.oninput = () => {
      volume.textContent = slider.value + "%";
      save({ volume: slider.valueAsNumber });
    };
    label.append(volume, slider);
    body.append(
      group(label),
      group(
        link("利用区分とMC番号", "/?access"),
        route("遊び方", "help"),
        link("利用規約・対戦ルール", "/terms"),
        link("ビート管理（管理者専用）", "/?admin"),
        link("サポート", "/support"),
        link("プライバシーポリシー", "/privacy"),
      ),
    );
  }

  function showInvite() {
    const form = element("form");
    const label = element("label", "field", "招待リンクで参加");
    const input = element("input");
    input.placeholder = "招待リンクを貼り付け";
    input.inputMode = "url";
    input.autocomplete = "off";
    input.autocapitalize = "none";
    input.spellcheck = false;
    input.enterKeyHint = "go";
    const submit = button("参加する", null, "secondary");
    submit.disabled = true;
    input.oninput = () => {
      submit.disabled = !input.value.trim();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) return;
      dismiss();
      join(value);
    };
    label.append(input);
    form.append(label, submit);
    body.append(
      button("ルームを作る", () => {
        dismiss();
        join("");
      }),
      hint("招待は同じ年齢区分の友達だけに送ってください。"),
      form,
    );
  }

  async function showBeats() {
    const loading = hint("ビートを読み込み中…");
    body.append(loading);
    let list;
    try {
      list = await tracks();
    } catch {
      loading.textContent =
        "一覧を取得できません。通信を確認してもう一度開いてください。";
      return;
    }
    if (disposed) return;
    body.replaceChildren();
    for (const song of list) {
      const info = element("div", "pair");
      const track = element("div", "track-name", song.title);
      track.append(hint(song.bpm + " BPM　8小節"));
      const progress = element("progress");
      progress.value = 0;
      progress.max = 1;
      progress.setAttribute("aria-label", "再生位置");
      const status = hint("4拍の合図から始まります。");
      const toggle = button(
        "試聴する",
        () =>
          preview((position) => {
            if (disposed) return;
            progress.value = position ?? 0;
            toggle.textContent = position == null ? "試聴する" : "停止";
            const beat = Math.min(35, Math.floor(progress.value * 36));
            status.textContent =
              position == null
                ? "4拍の合図から始まります。"
                : beat < 4
                  ? "開始まであと" + (4 - beat) + "拍"
                  : Math.floor(beat / 4) +
                    " / 8 小節　" +
                    ((beat % 4) + 1) +
                    "拍目";
          }, song),
        "listen",
      );
      info.append(track, toggle);
      const player = element("div", "player");
      player.append(info, progress, status);
      body.append(group(player));
    }
    body.append(
      hint("対戦と練習の曲は公開中のビートからランダムに決まります。"),
      button("ランダムで練習", () => {
        dismiss();
        practice(1);
      }),
    );
  }
  function render(next) {
    page = next;
    title.textContent = titles[page];
    sheet.setAttribute("aria-label", titles[page]);
    back.hidden = !stack.length;
    body.replaceChildren();
    if (page === "profile") showProfile();
    if (page === "history") showHistory();
    if (page === "stats") showStats();
    if (page === "help") showHelp();
    if (page === "settings") showSettings();
    if (page === "invite") showInvite();
    if (page === "beats") showBeats();
    if (page === "erase") {
      body.append(
        element(
          "p",
          null,
          "この端末の戦歴をすべて削除し、戦績をリセットします。元には戻せません。",
        ),
        button(
          "すべて削除",
          () => {
            save({ history: [] });
            back.click();
          },
          "secondary danger",
        ),
        button("キャンセル", () => back.click(), "secondary"),
      );
    }
    body.scrollTop = 0;
    if (sheet.open) title.focus();
  }
  sheet.addEventListener("close", dismiss);
  sheet.addEventListener("click", (event) => {
    if (event.target !== sheet) return;
    const rect = sheet.getBoundingClientRect();
    if (
      event.clientY < rect.top ||
      event.clientY > rect.bottom ||
      event.clientX < rect.left ||
      event.clientX > rect.right
    )
      dismiss();
  });
  render(page);
  document.body.append(sheet);
  sheet.showModal();
  return sheet;
}
