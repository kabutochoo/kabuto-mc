import assert from "node:assert/strict";
import test from "node:test";
import { infoPage } from "../worker/info.mjs";

async function page(path) {
  const response = infoPage(path);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html.*utf-8/i);
  return response.text();
}

test("規約はラップと招待通話の両方で4種類の表現を禁止する", async () => {
  const html = await page("/terms");
  assert.match(html, /試合中のラップ.*招待対戦.*試合前後の通話.*禁止します/);
  assert.match(html, /<li>乱暴な言葉・下品な表現<\/li>/);
  assert.match(html, /<li>酒・たばこ・薬物への言及<\/li>/);
  assert.match(html, /<li>銃などの武器への言及<\/li>/);
  assert.match(html, /<li>成人向けの重いテーマ.*<\/li>/);
  assert.match(html, /発言内容を事前に自動判定する機能はなく/);
  assert.match(html, /18歳未満.*保護者自身が同意/);
});

test("規約は権利を持つラップと許可を得たラップに限定し、権利の移転や再利用を含めない", async () => {
  const html = await page("/terms");
  assert.match(
    html,
    /自分が権利を持つか、権利者から必要な許可を得たラップだけ/,
  );
  assert.match(html, /本人が持つ権利は.*本人に残ります/);
  assert.match(
    html,
    /この同意に、運営者による音声の録音・保存や配信後の再利用は含まれません/,
  );
});

test("規約はMCの送信先と時間を限定し、審査員の音声や招待通話を他者に送信しない", async () => {
  const html = await page("/terms");
  assert.match(
    html,
    /MCは、試合中の自分の番.*に限り、自分のラップを対戦相手と参加中の審査員にリアルタイムで送信することに同意/,
  );
  assert.match(html, /審査員の声は送信しません/);
  assert.match(
    html,
    /18歳以上同士の招待対戦に限り.*マイクの許可後.*試合の前後も通話の音声を対戦相手にだけ送信することに同意/,
  );
});

test("通報を確認する人・期限・違反時の措置が公開3ページで一致する", async () => {
  for (const path of ["/terms", "/support", "/privacy"]) {
    assert.match(
      await page(path),
      /運営者本人が通報を原則48時間以内に確認し、違反.*オンライン利用の停止.*対応を行います/,
      path,
    );
  }
  const support = await page("/support");
  assert.match(support, /「その他の違反」.*受付番号/);
  assert.match(support, /「ブロックのみ」.*通報は行いません/);
});

test("プライバシーは音声の経路と事業者ログ・復旧用データを分けて説明する", async () => {
  const html = await page("/privacy");
  assert.match(
    html,
    /WebRTC.*録音・保存しません.*通報時にも録音は添付されません/,
  );
  assert.match(html, /同意前でも.*ホーム画面.*通信します/);
  assert.match(html, /音量の設定値をURLに含めて/);
  assert.match(html, /GoogleのSTUN.*IPアドレス.*対戦・審査の相手/);
  assert.match(html, /WebRTC.*暗号化.*Cloudflareの中継（TURN）/);
  assert.match(await page("/terms"), /暗号化.*Cloudflareの中継/);
  assert.match(await page("/support"), /音声を再接続.*部屋を出ずに/);
  assert.match(html, /通信・配信事業者.*IPアドレス.*URL.*ログに記録/);
  assert.match(html, /Cloudflare.*自動アクセス.*Cookie/);
  assert.match(html, /運営者は独自のアクセスログを保存しません/);
  assert.match(
    html,
    /広告配信.*利用状況の分析.*トラッキング.*二次利用は行いません/,
  );
  assert.match(html, /削除したデータ.*復旧用バックアップ.*保管期間.*残る場合/);
});

test("問い合わせの90日と通報・ブロックの30日を別の起算日で案内する", async () => {
  for (const path of ["/privacy", "/support"]) {
    assert.match(
      await page(path),
      /お問い合わせのメールは、対応完了から原則90日後に運営者本人が削除します/,
      path,
    );
  }
  const html = await page("/privacy");
  assert.match(
    html,
    /対応が完了した通報の詳細は30日経過後の次回更新処理で削除/,
  );
  assert.match(
    html,
    /「ブロックのみ」の詳細は操作から30日経過後の次回更新処理で削除/,
  );
  assert.match(html, /ブロック関係.*利用停止.*解除まで保持/);
  assert.match(html, /同意を取り消しても.*自動で消えません/);
  assert.match(html, /データの確認・削除の依頼.*MC番号/);
});

test("公開ビルド用の連絡先を渡さない場合はメールアドレスを埋め込まない", async () => {
  for (const path of ["/terms", "/support", "/privacy"]) {
    const html = await page(path);
    assert.doesNotMatch(html, /mailto:|@|SUPPORT_EMAIL/);
    for (const target of ["/terms", "/support", "/privacy"])
      assert.ok(html.includes(`href="${target}"`));
  }
});
