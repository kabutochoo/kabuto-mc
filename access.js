import "./access.css";
const adult = "v2-adult";
const minor = "v2-minor-guardian";
const ageKey = "mcBracket",
  accessKey = "mcAccess";
const native = window.ReactNativeWebView;
export const conductNotice = `
  <section class="conduct">
    <h3>ラップ・通話での禁止事項</h3>
    <ul>
      <li>乱暴な言葉・下品な表現</li>
      <li>酒・たばこ・薬物・武器への言及</li>
      <li>成人向けの重いテーマ</li>
      <li>脅迫・差別・性的な発言・嫌がらせ</li>
    </ul>
  </section>`;
function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function access() {
  const choice = read(accessKey);
  if (choice === adult && read(ageKey) !== "minor") return adult;
  if (choice === minor && read(ageKey) !== "adult") return minor;
  return null;
}
export function deviceToken() {
  let token = read("mcId");
  if (!/^[\da-f]{32}$/.test(token || "")) {
    token = crypto.randomUUID().replaceAll("-", "");
    localStorage.setItem("mcId", token);
  }
  return token;
}
export async function identity() {
  const raw = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(deviceToken()),
  );
  const prefix = Array.from(new Uint8Array(raw).subarray(0, 5), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return { number: "MC-" + prefix.toUpperCase() };
}
// A declaration only applies to the session opened from this screen.
let accepted = null;
export const verifyAccess = () => accepted !== null && accepted === access();
export const canTalk = (kind) =>
  accepted === adult && (kind === "create" || kind === "join");
export function requireAccess(kind, done) {
  const next = () => {
    accepted = access();
    if (accepted) done();
  };
  if (access()) return next();
  gate(next);
}
export function showAccess() {
  gate(null);
}
function gate(done) {
  if (document.querySelector("dialog.entry")) return;
  const sheet = document.createElement("dialog");
  sheet.className = "entry";
  sheet.setAttribute("aria-labelledby", "gate-title");
  document.body.append(sheet);
  const $ = (sel) => sheet.querySelector(sel);
  const close = (proceed = false) => {
    if (!sheet.isConnected) return;
    sheet.close();
    sheet.remove();
    if (proceed && done) done();
    else if (native) native.postMessage("exit");
    else if (location.search || location.hash)
      history.replaceState(null, "", "/");
  };
  sheet.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  function render(title, body, cancel = "戻る") {
    sheet.innerHTML =
      '<div class="overline">カブト MC バトル</div><h2 id="gate-title" tabindex="-1" autofocus></h2>' +
      body +
      '<p role="alert"></p><div class="legal"><button class="inline" data-page="terms">利用規約</button><button class="inline" data-page="privacy">プライバシー</button><button class="inline" data-page="support">サポート</button></div><button class="cancel">' +
      cancel +
      "</button>";
    $("h2").textContent = title;
    $(".cancel").onclick = () => close();
    for (const b of sheet.querySelectorAll("[data-page]"))
      b.onclick = () => {
        if (native) native.postMessage(b.dataset.page);
        else window.open("/" + b.dataset.page, "_blank", "noopener,noreferrer");
      };
    if (!sheet.open) sheet.showModal();
    $("h2").focus();
    sheet.scrollTop = 0;
  }
  function persist(k, value) {
    try {
      localStorage.setItem(k, value);
      if (read(k) === value) return true;
    } catch {}
    $("[role=alert]").textContent =
      "端末への保存を許可して、もう一度お試しください。";
    return false;
  }
  function select() {
    render(
      "年齢区分を選択",
      '<p>同じ年齢区分の人と対戦・審査します。生年月日や本名の入力は不要です。18歳未満の方は保護者の同意が必要です。</p><button id="ageYoung">18歳未満</button><button id="ageAdult">18歳以上</button><p>年齢は自己申告です。相手の実年齢を保証するものではありません。ひとり練習と1台対戦は年齢を申告せずに遊べます。</p>',
    );
    $("#ageYoung").onclick = () => confirmAge(true);
    $("#ageAdult").onclick = () => confirmAge(false);
  }
  function confirmAge(young) {
    render(
      young ? "18歳未満で参加" : "18歳以上で参加",
      '<p>利用区分の確定後はこの画面から変更できません。入力を間違えた場合はサポートへご相談ください。</p><button class="primary" id="confirmAge">この区分に決定</button><button id="chooseAgain">選び直す</button>',
    );
    $("#chooseAgain").onclick = select;
    $("#confirmAge").onclick = () => {
      if (read(ageKey)) return initial();
      if (!persist(ageKey, young ? "minor" : "adult")) return;
      if (young) handoff();
      else agree(false);
    };
  }
  function handoff() {
    render(
      "保護者の方に交代",
      '<p>オンラインで遊ぶには保護者の同意が必要です。保護者の方に端末を渡してください。</p><button id="guardian" class="primary">保護者の方へ</button>',
      "今は参加しない",
    );
    $("#guardian").onclick = () => agree(true);
  }
  function agree(young) {
    const body =
      (young
        ? "<p>保護者の方がご確認ください。18歳未満と申告した方同士の対戦・審査・招待です。試合前後の通話はありません。本人確認は行っていません。</p>"
        : "<p>18歳以上と申告した方同士の対戦・審査・招待です。招待対戦のMCは試合の前後も相手とだけ通話します。</p>") +
      "<p>MCは送信する権利のあるラップだけを使い、自分の番に対戦相手と参加中の審査員へリアルタイムで送ることに同意します。審査員の声は送信しません。</p>" +
      conductNotice +
      "<p>個人情報の開示、連絡先の交換、出会いの誘いも禁止です。違反者の参加を停止することがあります。</p>" +
      "<p>音声は暗号化し、必要に応じてCloudflareの中継を使います。相手にIPアドレスが伝わる場合があります。運営は録音しません。相手の録音は防げません。</p>" +
      "<p>発言の自動判定はありません。不快な発言には「消音」「通報・ブロック」を使えます。</p>" +
      (young
        ? '<label><input id="parentCheck" type="checkbox">私は保護者です。上記を子どもと確認し、MC参加時の音声送信と端末識別子の利用を含むオンライン参加に同意します。</label>'
        : "") +
      '<label><input id="termsCheck" type="checkbox">利用規約とプライバシーポリシーを確認し、上記の参加条件に同意します。</label>' +
      '<button class="primary" id="agree" disabled>同意して続ける</button>';
    render(young ? "保護者の同意" : "対戦のルール", body, "同意しない");
    const valid = () =>
      $("#termsCheck").checked && (!young || $("#parentCheck").checked);
    for (const box of sheet.querySelectorAll("input"))
      box.onchange = () => ($("#agree").disabled = !valid());
    $("#agree").onclick = () => {
      if (!valid() || read(ageKey) !== (young ? "minor" : "adult")) return;
      if (!persist(accessKey, young ? minor : adult)) return;
      if (!done) return initial();
      close(true);
    };
  }
  function initial() {
    const auth = access(),
      young = read(ageKey) === "minor" || auth === minor;
    if (!done) {
      const category =
        auth || read(ageKey) ? (young ? "18歳未満" : "18歳以上") : "未設定";
      render(
        "利用区分とMC番号",
        '<div class="card"><small>この端末の利用区分</small><strong>' +
          category +
          "</strong>　" +
          (auth ? (young ? "保護者同意済み" : "同意済み") : "同意前") +
          '</div><div class="card"><small>お問い合わせ用のMC番号</small><strong id="mcNumber">確認中…</strong></div><p>同じ年齢区分を申告した方同士で参加します。番号はこのアプリ・ブラウザ専用です。端末データの消去で変わることがあります。</p><button id="changeAccess">' +
          (auth ? "オンライン参加の同意を取り消す" : "参加条件を確認する") +
          "</button>",
        "閉じる",
      );
      identity()
        .then(({ number }) => {
          if ($("#mcNumber")) $("#mcNumber").textContent = number;
        })
        .catch(() => {
          if ($("#mcNumber"))
            $("#mcNumber").textContent = "保存を許可してください";
        });
      $("#changeAccess").onclick = () => {
        if (auth) {
          if (
            !window.confirm(
              "同意を取り消しますか？ 次のオンライン参加には再同意が必要です。年齢区分とブロックは維持されます。",
            )
          )
            return;
          localStorage.removeItem(accessKey);
          initial();
        } else choose();
      };
    } else choose();
  }
  function choose() {
    if (read(ageKey) === "minor") return handoff();
    if (read(ageKey) === "adult") return agree(false);
    select();
  }
  initial();
}
