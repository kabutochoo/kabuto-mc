# 極戦MCバトル

[Safariで開く](https://gokusen-mc.kabuto-masaya.chatgpt.site)　·　[サポート](https://gokusen-mc.kabuto-masaya.chatgpt.site/support)　·　[プライバシー](https://gokusen-mc.kabuto-masaya.chatgpt.site/privacy)

iPhone向けの音声MCバトルです。黒と黄色のホームから、オンライン対戦、招待、審査、ひとり練習、1台での交互練習を選べます。

<p>
  <img src="docs/ios.png" alt="iPhoneのホーム画面" width="245">
  <img src="docs/beat-admin.png" alt="管理者専用の音源登録画面" width="245">
</p>

## 使い方

1. 「対戦相手を探す」から参加します。友達と対戦する場合は「友達と対戦」でルームを作り、招待リンクを共有します。相手が参加する前のリンクは3分で失効します。
2. マッチ成立後にマイクを許可すると、2人の通話が始まります。ハウリングを防ぐためイヤホンを推奨します。通話はミュートまたは退出で止められます。
3. 両者が「準備完了」を押すと、4拍のカウントから8小節ずつ交互に2本、合計4ターン進みます。自分の番だけ声がビートと一緒に届きます。
4. オンライン対戦の開始前に審査員が1名まで参加できます。審査員には試合前後の会話は届きません。試合後45秒以内に投票がなければ判定なしです。結果表示後にMC同士の通話が再開します。

迷惑行為があれば「通報・ブロック」で退出できます。端末上のデータを消去するとブロックが解除されることがあります。プロフィール、音量、直近50件の戦歴は各端末内に保存します。SafariとiOSアプリの戦歴は別々です。

## ビートの追加と停止

「設定」→「ビート管理」で管理者がログインします。管理画面を閉じると再認証が必要です。

- 「新規登録」で曲名と整数のBPM（60〜200）を入力し、4拍子で8小節に編集したWAV・MP3・M4Aを選びます。上限は16 MiBです。
- 先頭を1拍目に合わせ、カウントを入れずに書き出します。必要な秒数は `1920 ÷ BPM` です。96 BPMなら20秒、120 BPMなら16秒です。デコード後の許容差は±0.15秒です。
- 試聴と配信権の確認後に「登録して公開」を押します。ファイルの自動切り出しや再エンコードは行いません。公開中は利用者が音源を取得できます。
- 新しいオンライン対戦・招待ルーム・練習のたびに公開中の登録曲からランダムに選びます。同じルームでの再戦では同じ曲を使います。公開中の登録曲がない場合とアプリのオフライン練習では内蔵のMIDNIGHTを使用します。
- 「登録曲」で公開を停止すると、新しい選曲の候補から外れます。既存ルームは引き続きその曲で遊べます。停止した音源は保管され、再公開できます。

## 開発環境

VS Codeでリポジトリのルートを開きます。開発とテストにはNode.js 24、npm、iOS版にはMac上のXcodeとCocoaPodsを使います。

```sh
npm ci
npx playwright install chromium webkit
npm run dev
```

ローカルのWeb版を [127.0.0.1:18968](http://127.0.0.1:18968/) で開けます。簡易サーバーのDBと音源はメモリ内にあり、終了時に消去されます。サーバーは変更後に再起動してください。対戦テストにはストレージの異なるブラウザを使います。

### Expo / iOS

```sh
npx expo prebuild --platform ios
npx expo run:ios
```

- `entry.ios.js` と `mobile/` がホーム、プロフィール、戦歴、オフライン練習を担当します。オンラインの試合とビート一覧にはWKWebViewを使います。
- 初期接続先は公開サイトです。テスト環境へ接続するには、端末からアクセス可能なHTTPSのオリジンを `EXPO_PUBLIC_BATTLE_ORIGIN` に設定してビルドします。公開変数に秘密情報は入れません。
- iOSのバンドルIDは `com.kabuto-tadou.gokusenmc` です。実機用には開発チームと登録端末をXcodeで設定し、ReleaseでArchiveしてDevelopment用に書き出します。署名情報、IPA、生成されたiOSプロジェクトはリポジトリの管理対象外です。

### Webとサーバー

- `entry.web.js` が画面進行、`worker/service.mjs` がマッチング、投票、通報、ビート公開を処理します。音声は `session-audio.js` と `public/booth.js` からWebRTCで直接送ります。マイクの録音はサーバーに保存しません。
- `npm run build` はWeb版とWorkerを `dist/index.mjs` にまとめます。D1のバインディングは `DB`、R2は `BUCKET` です。スキーマは `drizzle/` にあります。
- 公開時は用意済みのSites Workerプロジェクトを `site/` に置き、公開連絡先を環境変数 `SUPPORT_EMAIL` に設定して `node scripts/build.mjs --site` を実行します。Sitesからそのプロジェクトをビルド・検証・公開します。GitHubの更新とサイトの公開は別の操作です。
- 管理用パスワードには20〜128文字のランダムな半角英数字・記号を使います。SHA-256の16進ダイジェストをサーバーのシークレット `BEAT_KEY_SHA256` に設定します。未設定の環境では管理APIが無効になります。平文やダイジェストをソースに含めないでください。

### 自動テスト

```sh
npm run check
npm run test:library
npm test
MIXED=1 npm run test:call
TEST_LIBRARY=1 npm run test:call
```

`npm test` はビルド後、ローカルの独立したサーバーでMC2名と審査員1名の試合を模擬します。MIXEDはWebKitとChromiumの組み合わせ、TEST_LIBRARYはテスト用WAVを使う検証です。別途 `npm run dev` の実行中に `npm run test:smoke` で画面・招待・練習とiOS連携のメッセージを確認できます。

### 実機で確認すること

- 別回線のiPhone同士でのマイク許可、Bluetoothイヤホン、音の遅れ、ミュート、着信後の復帰、退出時のマイク解放。
- WebRTCはSTUNを利用し、TURN中継は未構成です。直接通信を制限する回線では接続できない場合があります。現行版は同時参加上限64人の小規模テスト向けです。
- App Store未提出です。公開配信に向けて、不適切な発言の防止や通報後の運用を含めて[App Reviewガイドラインの1.2](https://developer.apple.com/app-store/review/guidelines/#user-generated-content)を確認してください。
