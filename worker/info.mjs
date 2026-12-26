// Deployment contact is provided at build time. It does not belong in the public repository.
export function infoPage(path) {
  const policy = path === "/privacy";
  const title = policy ? "プライバシーポリシー" : "サポート";
  const contact = typeof SUPPORT_EMAIL === "string" ? SUPPORT_EMAIL : "";
  const guidance = policy
    ? `
    <h2>通話とマイク</h2>
    <p>MCが入室してマイクの使用を許可すると、試合の前と結果発表後は2人で通話できます。試合では各MCの8小節の声とビートが相手と参加中の審査員に届きます。通話を止めるにはミュートまたは退出を選んでください。審査員、試聴、練習にはマイクを使いません。</p>
    <p>音声はWebRTCで参加者同士に直接送ります。運営は音声を録音・保存しません。他の参加者による録音を防ぐことはできません。</p>
    <h2>通信と保存</h2>
    <p>試合の進行、接続、投票、通報のために、端末ごとの無作為な識別子とそのハッシュ、接続情報、選んだ役割、準備・投票状況を処理します。接続にはCloudflare上のSitesとGoogleのSTUNを使います。接続先や他の参加者にIPアドレスが伝わることがあります。</p>
    <p>試合情報は退出やタイムアウトの処理時に削除します。次の通信まで情報が残る場合があります。通報理由、日時、双方の識別子のハッシュは、再対戦防止と違反対応のため運営が削除するまで保存します。端末のデータを消すとブロックが解除される場合があります。</p>
    <p>MC名、音量、直近50件の戦歴は端末内だけに保存されます。戦歴はアプリ内で消去できます。マイク権限は端末設定から変更できます。</p>
    <h2>お問い合わせ・削除依頼</h2><p>日時、役割、状況をお知らせください。情報を特定できない場合があります。</p>`
    : `
    <h2>対戦するには</h2><p>オンライン対戦はもう1人のMCが必要です。待ち時間が長いときは友達に招待リンクを送るか、ひとりで練習できます。審査員はオンライン対戦の開始前に1人まで参加できます。</p>
    <h2>音が聞こえないとき</h2><p>イヤホンと音量、マイクの許可を確認し、画面を開いたままにしてください。直接通信を制限している回線ではWi-Fiとモバイル通信を切り替えて再度入室してください。</p>
    <h2>通報とブロック</h2><p>脅迫、差別、性的な発言、個人情報の公開は禁止です。迷惑行為があった場合は「通報・ブロック」から退出してください。運営に相談するときは日時と状況を添えてください。招待URLや個人情報は送らないでください。</p>`;
  return new Response(
    `<!doctype html><html lang="ja"><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>${title}｜極戦MCバトル</title><style>body{font:16px/1.8 system-ui;margin:auto;padding:28px 22px;max-width:41rem;color:#f5f5f7;background:#0b0b0c}a{color:#ffdb31;text-underline-offset:4px}h1{font-size:26px}h2{font-size:19px;margin:28px 0 4px}p{margin:6px 0;color:#c6c6c9}footer{border-top:1px solid #444;margin-top:30px;padding:22px 0}</style><a href="/">極戦MCバトルに戻る</a><h1>${title}</h1>${guidance}<footer>運営　kabuto808<br>${contact ? `<a href="mailto:${contact}">${contact}</a>` : ""}<p><a href="/support">サポート</a>　<a href="/privacy">プライバシー</a></p></footer></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
