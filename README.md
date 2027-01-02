# カブトMCバトル

[Safariで開く](https://kabuto-mc.kabuto-masaya.chatgpt.site)　·　[サポート](https://kabuto-mc.kabuto-masaya.chatgpt.site/support)　·　[プライバシー](https://kabuto-mc.kabuto-masaya.chatgpt.site/privacy)

iPhone向けの音声MCバトルです。黒と黄色のホームから、オンライン対戦、招待、審査、ひとり練習、1台での交互練習を選べます。

<p>
  <img src="docs/ios.png" alt="iPhoneのホーム画面" width="245">
  <img src="docs/beat-admin.png" alt="管理者専用の音源登録画面" width="245">
</p>

## 使い方

1. 「対戦相手を探す」から参加します。友達と対戦する場合は「友達と対戦」でルームを作り、招待リンクを共有します。相手が参加する前のリンクは3分で失効します。
2. 初回のオンライン参加時に年齢区分を申告し、規約を確認します。18歳未満の方は保護者本人の同意が必要です。招待・対戦・審査とも同じ年齢区分の人同士で行います。申告内容や本人の身元を認証する機能はありません。
3. マイク許可、ビートの読み込み、音声接続がそろうと「準備完了」を押せます。入室後に接続が遅いときは自動で再試行します。「音声を再接続」が出たら部屋を出ずに押してください。準備中に音声が切れたら、つながってから再度「準備完了」を押します。
4. 両者が「準備完了」を押すと、試合の最初にだけ4拍のカウントが鳴ります。先攻8小節 → 後攻8小節を2周します。交代のたびにカウントや待ち時間を挟まず、各端末が同じビートを32小節続けて再生します。自分の番の声だけが相手と審査員に届きます。
5. オンライン対戦の開始前に審査員が1名まで参加できます。審査員には試合前後の会話は届きません。試合後45秒以内に投票がなければ判定なしです。18歳以上同士の招待対戦だけ、マイクの許可後に試合前と終了後も通話できます。

ラップ・通話とも、乱暴な言葉や下品な表現、酒・たばこ・薬物・武器への言及、成人向けの重いテーマは禁止です。毎回、参加前にルールを表示します。

相手を「消音」すると、そのMCの音声とビートが同時に止まります。「通報・ブロック」で退出し、受付番号を控えてください。運営は原則48時間以内に確認します。設定の「利用区分とMC番号」から同意撤回とMC番号の確認ができます。端末上のデータを消去するとブロックが解除されることがあります。プロフィール、音量、直近50件の戦歴は各端末内に保存します。SafariとiOSアプリの戦歴は別々です。

[利用規約・対戦ルール](https://kabuto-mc.kabuto-masaya.chatgpt.site/terms) を公開しています。管理画面の「通報履歴」では、受付番号・MC番号を検索し、対応済みへの変更、利用停止と解除を行えます。通報の詳細は対応済みから30日経過後の次の処理で削除し、ブロック・利用停止は解除まで維持します。

「1台で対戦」でも同じ流れで交代します。「ひとりで練習」とビート一覧の試聴は4拍の合図に続いて8小節です。参加者の中に更新前の対戦画面を開いたままの人がいる場合、互換性のため従来どおり交代ごとに合図が入ります。全員が一度ホームを開き直し、新しい部屋で対戦してください。

## ビートの追加と停止

「設定」→「ビート管理」で管理者がログインします。管理画面を閉じると再認証が必要です。

- 「新規登録」で曲名と整数のBPM（60〜200）を入力し、4拍子で8小節に編集したWAV・MP3・M4Aを選びます。上限は16 MiBです。
- 先頭を1拍目に合わせ、カウントを入れずに書き出します。必要な秒数は `1920 ÷ BPM` です。96 BPMなら20秒、120 BPMなら16秒です。デコード後の許容差は±0.15秒です。
- 試聴と配信権の確認後に「登録して公開」を押します。音源は元のファイルのまま保存します。再生時に8小節の長さに合わせるため、許容差の範囲で再生速度がわずかに変わる場合があります。スクラッチは8小節に収め、終わりから先頭につながるように書き出してください。公開中は利用者が音源を取得できます。
- 新しいオンライン対戦・招待ルーム・練習のたびに公開中の登録曲からランダムに選びます。同じルームでの再戦では同じ曲を使います。公開中の登録曲がない場合とアプリのオフライン練習では内蔵の「kabuto808-破天荒」（156 BPM）を使用します。公開曲がある間は、その中から選び、内蔵版は一覧や抽選に加えません。「破天荒」の内蔵版と元の登録曲だけ、ループの末尾3ミリ秒をなめらかにしています。登録した原本は変更しません。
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

- `entry.web.js` が画面進行、`worker/service.mjs` がマッチング、投票、通報、ビート公開を処理します。`rtc-link.js` がWebRTC接続を作り、`session-audio.js` と `public/booth.js` が音声を処理します。直接通信またはCloudflare TURNで暗号化した音声を送ります。マイクの録音はサーバーに保存しません。
- `npm run build` はWeb版とWorkerを `dist/index.mjs` にまとめます。D1のバインディングは `DB`、R2は `BUCKET` です。スキーマは `drizzle/` にあります。
- 公開時は用意済みのSites Workerプロジェクトを `site/` に置き、公開連絡先を環境変数 `SUPPORT_EMAIL` に設定して `node scripts/build.mjs --site` を実行します。Sitesからそのプロジェクトをビルド・検証・公開します。GitHubの更新とサイトの公開は別の操作です。
- 管理用パスワードには20〜128文字のランダムな半角英数字・記号を使います。SHA-256の16進ダイジェストをサーバーのシークレット `BEAT_KEY_SHA256` に設定します。未設定の環境では管理APIが無効になります。平文やダイジェストをソースに含めないでください。

### 音声接続と中継

- 接続候補を見つけ次第、対戦者ごとにまとめて送信します。応答が遅い場合も候補を追加し、初回が9秒でつながらなければ接続を作り直します。旧画面の参加者には従来の一括送信を使います。試合中の回線切断は従来どおり終了扱いです。
- [Cloudflare Realtime TURN](https://developers.cloudflare.com/realtime/turn/generate-credentials/) の鍵の `uid` と `secret` を、Sitesのサーバー側シークレット `TURN_KEY_ID` と `TURN_KEY_API_TOKEN` に設定してデプロイします。Git、iOSアプリ、公開環境変数には入れません。未設定時や発行障害時もGoogleとCloudflareのSTUNを使って直接接続を試みます。
- `POST /ice` は入室済みのMC2人とその審査員だけに有効期間15分の接続情報を発行します。発行リクエストは60秒間にセッションごとに1回、全体で96回までです。長時間の再戦では期限切れによる切断時に新しい部屋を作ってください。[中継の使用量と料金](https://developers.cloudflare.com/realtime/sfu/platform/pricing/)はCloudflareで確認できます。

### 自動テスト

```sh
npm run check
node scripts/ios-battle-beat.mjs
npm run test:library
npm run test:safety
npm test
MIXED=1 npm run test:call
TEST_WEBKIT=1 npm run test:call
TEST_WEBKIT=1 STUN_DELAY_MS=3600 npm run test:call
TEST_WEBKIT=1 STUN_FAIL_FIRST=1 npm run test:call
TEST_LIBRARY=1 npm run test:call
TEST_FALLBACK=1 npm run test:call
```

`npm test` はビルド後、ローカルの独立したサーバーでMC2名と審査員1名の試合を模擬します。MIXEDはWebKitとChromiumの組み合わせ、TEST_LIBRARYはテスト用WAVの周波数を調べる検証、TEST_FALLBACKは公開音源がない状態で内蔵曲を使う検証です。別途 `npm run dev` の実行中に `npm run test:smoke` で画面・招待・練習とiOS連携のメッセージを確認できます。

`TEST_WEBKIT=1` はmacOSで3人ともWebKitを使い、同じMacのループバックアドレスだけに応答する一時的なSTUNサーバーを使用します。音声は模擬入力です。外部回線や実機マイクの動作は別途確認します。

`STUN_DELAY_MS` は応答を遅らせ、`STUN_FAIL_FIRST=1` はMC間の初回接続を失敗させて、再試行後の試合を検証します。

TURNだけを使う招待対戦をローカルで試す場合は、Goでテスト用サーバーをビルドして実行します。待受と中継はループバック限定です。`TEST_RECONNECT=1` は準備完了後に接続を切り、自動再試行も失敗させて後攻側からの再接続を検証します。

```sh
npm run build
mkdir -p tools
(cd tests/local-turn && go build -o ../../tools/turn-local .)
TEST_TURN_BIN="$PWD/tools/turn-local" TEST_RECONNECT=1 TEST_WEBKIT=1 node tests/relay-call.mjs
```

公開先での確認は `TEST_LIVE_RELAY=1 TEST_WEBKIT=1 node tests/relay-call.mjs` です。招待ルーム1つを使い、両側の中継経路、模擬マイクの双方向通話、準備完了、先攻の音声受信、棄権とマイク解放を確認します。公開の対戦待ちには参加しません。`TEST_WEBKIT=1` を外すとChromiumを使います。

`TEST_FULL_BATTLE=1` を追加すると4ターンの受信数、試合終了と再戦まで検証します。公開先で `TEST_TURN_TLS=1` を追加すると、UDPを使わずTCPの443番ポートに絞って中継を確認できます。

### 実機で確認すること

- 別回線のiPhone同士でのマイク許可、Bluetoothイヤホン、音の遅れ、ミュート、着信後の復帰、退出時のマイク解放。
- 回線を切り替えた後の準備完了と、直接通信を制限する回線での中継接続。現行版は同時参加上限64人の小規模テスト向けです。
- 連続再生と「破天荒」の内蔵に対応するiPhone版は1.0.0（ビルド4）以降です。ビルド3では、ホーム画面の試聴とオフライン再生に以前の内蔵曲を使います。オンラインの対戦画面は開き直すと更新されます。
- 音声の事前判定はありません。不適切な発言の防止や通報後の運用を含めて[App Reviewガイドラインの1.2](https://developer.apple.com/app-store/review/guidelines/#user-generated-content)を確認してください。
