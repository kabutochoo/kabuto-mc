import "./beat-admin.css";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const formats = { wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4" };
const reasons = {
  abuse: "脅迫・差別・嫌がらせ",
  sexual: "性的な発言",
  other: "その他の違反",
  block: "ブロックのみ",
};

function formatOf(file, bytes) {
  const ext = file.name.split(".").pop().toLowerCase();
  const magic = String.fromCharCode(...new Uint8Array(bytes.slice(0, 12)));
  if (ext === "wav" && magic.startsWith("RIFF") && magic.slice(8) === "WAVE")
    return formats.wav;
  if (
    ext === "m4a" &&
    magic.slice(4, 8) === "ftyp" &&
    /^(M4A |isom|iso2|mp4[12])$/.test(magic.slice(8))
  )
    return formats.m4a;
  if (
    ext === "mp3" &&
    (magic.startsWith("ID3") ||
      (magic.charCodeAt(0) === 255 &&
        (magic.charCodeAt(1) & 0xe6) === 0xe2 &&
        (magic.charCodeAt(1) & 0x18) !== 8))
  )
    return formats.mp3;
  throw Error("WAV、MP3、M4Aのいずれかを選んでください。");
}

function element(tag, text, cls) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

export function openAdmin() {
  if (document.querySelector("dialog.admin[open]")) return;
  const sheet = document.createElement("dialog");
  sheet.className = "admin";
  sheet.setAttribute("aria-labelledby", "admin-heading");
  sheet.innerHTML = `
  <header>
    <button type="button" class="ad-close">閉じる</button>
    <h2 id="admin-heading" autofocus tabindex="-1">ビート管理</h2>
    <button type="button" class="ad-logout" hidden>ログアウト</button>
  </header>
  <div class="ad-body">
    <form class="ad-login" method="post">
      <input type="hidden" name="username" autocomplete="username" value="admin">
      <div class="ad-symbol" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 10V8a6 6 0 0 1 12 0v2 M6 10h12q3 0 3 3v6q0 3-3 3H6q-3 0-3-3v-6q0-3 3-3 M12 15v2"/></svg></div>
      <h3>管理者ログイン</h3>
      <label>管理用パスワード
        <input type="password" name="password" autocomplete="current-password" required autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go">
      </label>
      <button class="ad-primary">ログイン</button>
    </form>
    <nav hidden aria-label="管理メニュー">
      <button data-tab="list">登録曲</button>
      <button data-tab="upload">新規登録</button>
      <button data-tab="reports">通報履歴</button>
    </nav>
    <p class="ad-status" role="status" aria-live="polite"></p>
    <section class="ad-list" hidden></section>
    <form class="ad-upload" hidden>
      <label><span>曲名<small class="ad-count" aria-hidden="true">0 / 40</small></span><input name="title" required type="text" placeholder="曲名を入力" autocomplete="off"></label>
      <div class="ad-tempo">
        <label>BPM<input name="bpm" required type="number" min="60" max="200" step="1" inputmode="numeric" value="96"></label>
        <span>4拍子・8小節<strong class="ad-duration"></strong></span>
      </div>
      <label>音源ファイル<input type="file" name="audio" required accept=".wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4"></label>
      <p>WAV・MP3・M4A、最大16 MiB。先頭を1拍目に揃えた8小節の音源を、変換せずに公開します。</p>
      <p class="ad-inspect" role="status"></p>
      <button type="button" class="ad-preview" disabled>試聴する</button>
      <label class="ad-check"><input type="checkbox" name="rights" required>配信と対戦で使用する権利を確認しました</label>
      <button class="ad-primary" disabled>登録して公開</button>
    </form>
    <section class="ad-reports" hidden>
      <div class="ad-filters">
        <input type="search" aria-label="受付番号・MC番号で検索" placeholder="受付番号・MC番号" autocomplete="off" autocorrect="off" spellcheck="false">
        <select aria-label="対応状況">
          <option value="all">すべての通報</option>
          <option value="open">未対応</option>
          <option value="late">48時間経過</option>
          <option value="resolved">対応済み</option>
          <option value="suspended">利用停止中</option>
          <option value="block">ブロックのみ</option>
        </select>
      </div>
      <div class="ad-summary"><span role="status"></span><button type="button">更新</button></div>
      <p class="ad-guidance"></p>
      <div class="ad-cases"></div>
      <a href="/support" target="_blank" rel="noopener noreferrer">お問い合わせ窓口を確認</a>
    </section>
  </div>`;
  const $ = (selector) => sheet.querySelector(selector);
  const login = $(".ad-login"),
    form = $(".ad-upload"),
    secret = login.elements.password;
  const { title, bpm, audio, rights } = form.elements;
  const tabs = [...sheet.querySelectorAll("[data-tab]")];
  const status = $(".ad-status"),
    info = $(".ad-inspect"),
    preview = $(".ad-preview");
  const publish = form.querySelector(".ad-primary");
  const count = $(".ad-count");
  const lifetime = new AbortController();
  let password = "",
    songs = [],
    selected,
    generation = 0,
    busy = false;
  let context,
    source,
    playing,
    run = 0;

  function stop() {
    run++;
    if (source) {
      source.onended = null;
      source.stop();
      source.disconnect();
      source = null;
    }
    if (playing)
      playing.textContent = playing === preview ? "試聴する" : "再生";
    playing = null;
  }
  function discard() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    password = secret.value = "";
    selected = null;
    generation++;
    songs = [];
    reports = [];
    query.value = "";
    stop();
    context?.close().catch(() => {});
    context = null;
    form.reset();
    if (sheet.open) sheet.close();
    sheet.replaceChildren();
    sheet.remove();
  }
  $(".ad-close").onclick = discard;
  $(".ad-logout").onclick = discard;
  sheet.onclose = sheet.oncancel = discard;
  window.addEventListener("pagehide", discard, { signal: lifetime.signal });

  function message(value, error = false) {
    status.textContent = value;
    status.classList.toggle("ad-error", error);
  }
  async function request(action, body, headers) {
    const res = await fetch("/publish?action=" + action, {
      method: "POST",
      mode: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: lifetime.signal,
      referrerPolicy: "same-origin",
      headers: { ...headers, Authorization: "Bearer " + password },
      body,
    });
    if (res.status === 401 || res.status === 403) {
      password = "";
      if (login.hidden) {
        discard();
        openAdmin();
      }
      throw Error("管理用パスワードを確認してください。");
    }
    if (action === "moderate" && !res.ok) {
      if (res.status === 409 || res.status === 404) return { conflict: true };
      throw Error("対応を保存できませんでした。一覧を更新してください。");
    }
    if (!res.ok)
      throw Error(
        {
          400: "曲名、BPMとファイルを確認してください。",
          404: "曲が見つかりません。登録曲を更新してください。",
          409: "すでに登録済みです。登録曲を確認してください。",
          413: "音源は16 MiB以内にしてください。",
          415: "ファイルの形式を確認してください。",
          429: "しばらく待ってからログインしてください。",
        }[res.status] ||
          "処理できませんでした。しばらく待って再度お試しください。",
      );
    const data = await res.json();
    if (action === "list" || action === "reports") {
      if (Array.isArray(data)) return data;
    } else if (data?.ok === true) return data;
    throw Error("サーバーからの応答を確認できませんでした。");
  }

  async function task(action) {
    if (busy) return;
    busy = true;
    const controls = sheet.querySelectorAll(
      "nav button,.ad-body form :enabled,.ad-body section :enabled",
    );
    controls.forEach((node) => (node.disabled = true));
    message("通信中…");
    try {
      await action();
    } catch (error) {
      if (!lifetime.signal.aborted) {
        if (!login.hidden) password = "";
        message(
          error instanceof TypeError
            ? "通信に失敗しました。接続を確認してください。"
            : error.message,
          true,
        );
      }
    } finally {
      busy = false;
      if (!lifetime.signal.aborted) {
        controls.forEach((node) => (node.disabled = false));
        validate();
      }
    }
  }

  function show(page) {
    stop();
    login.hidden = true;
    $("#admin-heading").textContent =
      page === "reports" ? "通報管理" : "ビート管理";
    $(".ad-logout").hidden = $("nav").hidden = false;
    for (const tab of tabs) {
      const active = page === tab.dataset.tab;
      tab.setAttribute("aria-pressed", String(active));
      $(".ad-" + tab.dataset.tab).hidden = !active;
    }
    $(".ad-body").scrollTop = 0;
    message("");
  }

  login.onsubmit = (event) => {
    event.preventDefault();
    if (busy) return;
    if (!/^[!-~]{20,128}$/.test(secret.value)) {
      message("管理用パスワードは半角英数字・記号で20〜128文字です。", true);
      return;
    }
    password = secret.value;
    secret.value = "";
    task(async () => {
      const data = await request("list");
      if (lifetime.signal.aborted) return;
      showList(data);
    });
  };

  // Use a single playback source for local audition and published tracks.
  async function play(button, song) {
    const same = button === playing;
    stop();
    if (same || busy) return;
    const current = run;
    message("");
    playing = button;
    button.textContent = "準備中…";
    try {
      context ??= new AudioContext();
      await context.resume();
      let buffer;
      if (song) {
        const res = await fetch("/beats/" + song.id + ".m4a", {
          mode: "same-origin",
          redirect: "error",
          cache: "no-store",
          signal: lifetime.signal,
        });
        if (!res.ok) throw Error();
        const bytes = await res.arrayBuffer();
        if (current !== run) return;
        buffer = await context.decodeAudioData(bytes);
      } else buffer = selected.buffer;
      if (current !== run) return;
      source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        if (run === current) stop();
      };
      source.start();
      button.textContent = "停止";
      if (!song) {
        selected.heard = true;
        validate();
      }
    } catch {
      if (current !== run) return;
      stop();
      message("試聴できませんでした。ファイルと接続を確認してください。", true);
    }
  }

  preview.onclick = () => play(preview);

  function showList(data) {
    songs = data.filter(
      (s) => s && uuid.test(s.id) && typeof s.enabled === "boolean",
    );
    show("list");
    const list = $(".ad-list");
    list.replaceChildren();
    if (!songs.length)
      list.append(
        element(
          "p",
          "登録曲はありません。「新規登録」から追加できます。",
          "ad-empty",
        ),
      );
    for (const song of songs) {
      const row = element("article", "");
      const meta = element("div", "");
      meta.append(
        element("strong", song.title),
        element(
          "small",
          song.bpm + " BPM　" + (song.enabled ? "公開中" : "停止中"),
        ),
      );
      const listen = element("button", "再生");
      listen.disabled = !song.enabled;
      listen.setAttribute("aria-label", song.title + "の試聴");
      listen.onclick = () => play(listen, song);
      const toggle = element(
        "button",
        song.enabled ? "公開停止" : "再公開",
        "ad-toggle",
      );
      toggle.onclick = () =>
        task(async () => {
          stop();
          const change = { id: song.id, enabled: !song.enabled };
          await request("toggle", JSON.stringify(change), {
            "Content-Type": "application/json",
          });
          if (lifetime.signal.aborted) return;
          song.enabled = change.enabled;
          showList(songs);
          message(song.enabled ? "再公開しました。" : "公開を停止しました。");
        });
      row.append(meta, listen, toggle);
      list.append(row);
    }
  }

  const filters = $(".ad-reports select");
  const query = $(".ad-reports input");
  const actions = {
    resolve: [
      "対応済みにする",
      "対応済み",
      "通報を対応済みにします。利用制限は変更しません。",
    ],
    reopen: [
      "未対応に戻す",
      "未対応に変更",
      "通報を未対応に戻します。利用制限は変更しません。",
    ],
    suspend: [
      "利用を停止",
      "利用停止",
      "対象のMCの通話を切断し、オンライン対戦と審査への参加を停止します。通報を削除した後も解除するまで停止が続きます。",
    ],
    restore: [
      "停止を解除",
      "停止解除",
      "対象の端末から再び参加できます。個人間のブロックは維持されます。",
    ],
  };
  const mc = (tag) => "MC-" + String(tag).slice(0, 10).toUpperCase();
  const receipt = (item) =>
    String(item.receipt || item.id || "")
      .slice(0, 8)
      .toUpperCase();
  const date = (value) => new Date(value).toLocaleString("ja-JP");
  const overdue = (item) =>
    item.status === "open" && item.dueAt && Date.now() >= item.dueAt;
  const reference = (item) =>
    item.reason === "suspension" ? mc(item.to) : "受付番号 " + receipt(item);
  let reports = [];

  function confirmAction(item, action) {
    if (
      busy ||
      item.reason === "block" ||
      (item.reason === "suspension" && action !== "restore")
    )
      return;
    const [title, , explanation] = actions[action];
    const prompt = element("dialog", "", "ad-confirm");
    prompt.setAttribute("aria-labelledby", "ad-prompt");
    const heading = element(
      "h3",
      {
        resolve: "対応済みにしますか？",
        reopen: "未対応に戻しますか？",
        suspend: "利用を停止しますか？",
        restore: "利用停止を解除しますか？",
      }[action],
    );
    heading.id = "ad-prompt";
    const cancel = element("button", "キャンセル");
    cancel.autofocus = true;
    cancel.onclick = () => prompt.close();
    const confirm = element(
      "button",
      title,
      action === "suspend" ? "ad-stop" : "",
    );
    confirm.onclick = () => {
      prompt.close();
      task(async () => {
        const result = await request(
          "moderate",
          JSON.stringify({ id: item.id, action, version: item.version }),
          { "Content-Type": "application/json" },
        );
        if (lifetime.signal.aborted) return;
        // A device may be involved in multiple cases. Re-read all decisions and versions.
        const latest = await request("reports");
        if (lifetime.signal.aborted) return;
        showReports(latest);
        if (result.conflict)
          message(
            "別の操作で更新されています。最新の状態を確認してください。",
            true,
          );
        else message(reference(item) + " の変更を保存しました。");
      });
    };
    prompt.append(
      heading,
      element(
        "p",
        item.reason === "suspension"
          ? "停止日時 " + date(item.at)
          : reference(item),
      ),
      element("strong", "対象　" + mc(item.to)),
      element("p", explanation),
      cancel,
      confirm,
    );
    prompt.onclose = () => prompt.remove();
    sheet.append(prompt);
    prompt.showModal();
  }

  function reportRow(item) {
    const block = item.reason === "block";
    const resolved = item.status === "resolved";
    const row = element("article", "", "ad-case");
    if (item.reason === "suspension") {
      row.append(
        element("strong", "利用停止中の端末"),
        element("strong", "対象　　" + mc(item.to)),
        element("small", "停止日時　" + date(item.at)),
        element("small", "対応済みの通報は削除されました。"),
      );
      const restore = element("button", actions.restore[0]);
      restore.onclick = () => confirmAction(item, "restore");
      row.append(restore);
      return row;
    }
    const heading = element("div", "", "ad-case-heading");
    heading.append(element("strong", reasons[item.reason] || "その他"));
    if (!block) {
      heading.append(
        element(
          "span",
          resolved ? "対応済み" : "未対応",
          resolved ? "ad-done" : "ad-new",
        ),
      );
      row.append(element("small", reference(item)));
    }
    row.append(
      heading,
      element("small", (block ? "操作日時　" : "受付日時　") + date(item.at)),
      element("small", (block ? "操作元　" : "通報者　") + mc(item.from)),
      element(
        "strong",
        "対象　　" +
          mc(item.to) +
          (!block && item.suspended ? "　利用停止中" : ""),
      ),
    );
    if (block) return row;
    if (item.dueAt) {
      const late = overdue(item);
      row.append(
        element(
          "small",
          (late ? "48時間経過　" : "確認目安　") + date(item.dueAt),
          late ? "ad-error" : "ad-due",
        ),
      );
    } else if (item.reviewedAt) {
      row.append(
        element("small", "削除予定　" + date(item.reviewedAt + 30 * 86400000)),
      );
    }
    if (item.history?.length) {
      const history = element("details", "");
      history.append(
        element("summary", "対応履歴（" + item.history.length + "）"),
      );
      for (const entry of item.history)
        history.append(
          element(
            "small",
            date(entry.at) + "　" + (actions[entry.action]?.[1] || "対応"),
          ),
        );
      row.append(history);
    } else if (item.reviewedAt)
      row.append(element("small", "対応日時　" + date(item.reviewedAt)));
    // Earlier server versions only return display metadata. Never infer the target from a partial MC number.
    if (
      !uuid.test(item.id) ||
      !Number.isSafeInteger(item.version) ||
      typeof item.suspended !== "boolean"
    )
      return row;
    const controls = element("div", "", "ad-decisions");
    for (const action of [
      resolved ? "reopen" : "resolve",
      item.suspended ? "restore" : "suspend",
    ]) {
      const button = element(
        "button",
        actions[action][0],
        action === "suspend" ? "ad-stop" : "",
      );
      button.onclick = () => confirmAction(item, action);
      controls.append(button);
    }
    row.append(controls);
    return row;
  }

  function renderReports() {
    const needle = query.value.trim().toUpperCase().replace(/^MC-?/, "");
    const mode = filters.value;
    const matches = reports.filter((item) => {
      if (mode === "block" ? item.reason !== "block" : item.reason === "block")
        return false;
      if (mode === "late" && !overdue(item)) return false;
      if (mode === "resolved" && item.reason === "suspension") return false;
      if (mode === "suspended" && !item.suspended) return false;
      if ((mode === "open" || mode === "resolved") && item.status !== mode)
        return false;
      return [item.receipt ? receipt(item) : "", item.from ?? "", item.to].some(
        (field) => String(field).toUpperCase().includes(needle),
      );
    });
    $(".ad-summary span").textContent =
      matches.length +
      " 件" +
      (mode === "all"
        ? "　未対応 " +
          matches.filter((item) => item.status === "open").length +
          " 件"
        : "");
    $(".ad-guidance").textContent =
      mode === "block"
        ? "ブロックのみの記録です。違反通報や利用停止の対象にはなりません。"
        : "原則48時間以内に確認します。対応済みの通報は30日後に削除し、ブロックと利用停止は維持します。";
    const list = $(".ad-cases");
    list.replaceChildren(...matches.map(reportRow));
    if (!matches.length)
      list.append(element("p", "該当する記録はありません。", "ad-empty"));
  }
  function showReports(data) {
    reports = data.sort((a, b) => {
      if (a.status !== b.status) return a.status === "open" ? -1 : 1;
      return a.status === "open" ? a.at - b.at : b.at - a.at;
    });
    show("reports");
    renderReports();
  }
  query.oninput = filters.onchange = renderReports;
  $(".ad-summary button").onclick = () => $('[data-tab="reports"]').click();
  for (const tab of tabs)
    tab.onclick = () => {
      const page = tab.dataset.tab;
      if (page === "upload") return show(page);
      task(async () => {
        stop();
        const data = await request(page);
        if (!lifetime.signal.aborted)
          (page === "reports" ? showReports : showList)(data);
      });
    };

  function validate() {
    const tempo = bpm.valueAsNumber;
    const seconds =
      Number.isInteger(tempo) && tempo >= 60 && tempo <= 200
        ? 1920 / tempo
        : null;
    $(".ad-duration").textContent = seconds
      ? seconds.toFixed(2) + " 秒"
      : "60〜200 BPM";
    const delta =
      selected && seconds ? selected.buffer.duration - seconds : null;
    const matches = delta !== null && Math.abs(delta) <= 0.1500001;
    const name = title.value.trim();
    count.textContent = [...name].length + " / 40";
    count.classList.toggle("ad-error", [...name].length > 40);
    title.setCustomValidity(
      name &&
        [...name].length <= 40 &&
        !/[\p{Control}\p{Bidi_Control}]/u.test(name)
        ? ""
        : "曲名は40文字以内で入力してください。",
    );
    if (selected) {
      const actual = selected.buffer.duration.toFixed(2) + " 秒";
      info.classList.toggle("ad-error", !matches);
      info.textContent = !seconds
        ? "BPMは60〜200の整数で入力してください。"
        : matches
          ? "音源 " +
            actual +
            (selected.heard ? "　試聴済み" : "　公開前に試聴してください。")
          : `音源は${actual}です。${tempo} BPMの8小節（${seconds.toFixed(2)} 秒）より${Math.abs(delta).toFixed(2)} 秒${delta > 0 ? "長い" : "短い"}ため、登録できません。`;
    }
    preview.disabled = busy || !selected;
    publish.disabled =
      busy ||
      !matches ||
      !selected.heard ||
      !rights.checked ||
      !title.validity.valid;
  }
  for (const input of [bpm, title, rights]) input.oninput = validate;
  audio.onchange = async () => {
    stop();
    const check = ++generation;
    selected = null;
    rights.checked = false;
    validate();
    const file = audio.files[0];
    info.classList.remove("ad-error");
    info.textContent = file ? "音源を確認中…" : "";
    if (!file) return;
    try {
      if (!file.size || file.size > 16 * 1024 * 1024)
        throw Error("音源は16 MiB以内にしてください。");
      const bytes = await file.arrayBuffer();
      if (check !== generation) return;
      const mime = formatOf(file, bytes);
      const decoder = new OfflineAudioContext(1, 1, 44100);
      const buffer = await decoder.decodeAudioData(bytes);
      if (check !== generation) return;
      selected = { file, mime, buffer, heard: false };
      validate();
    } catch (error) {
      if (check !== generation) return;
      info.classList.add("ad-error");
      info.textContent =
        error.name === "Error"
          ? error.message
          : "音源を読み込めません。再生可能なファイルを選んでください。";
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    validate();
    if (publish.disabled) return;
    const song = {
      id: crypto.randomUUID(),
      title: title.value.trim(),
      bpm: bpm.valueAsNumber,
    };
    task(async () => {
      stop();
      message("公開中…");
      await request("upload", selected.file, {
        "Content-Type": selected.mime,
        "x-track": encodeURIComponent(JSON.stringify(song)),
      });
      if (lifetime.signal.aborted) return;
      selected = null;
      generation++;
      info.textContent = "";
      form.reset();
      showList([{ ...song, enabled: true }, ...songs]);
      message("「" + song.title + "」を公開しました。");
    });
  };
  document.body.append(sheet);
  sheet.showModal();
}
