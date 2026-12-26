import React, { useState } from "react";
import {
  Alert,
  Keyboard,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { cleanName, labels, statsOf } from "../record.mjs";
import { builtin } from "../fallback.mjs";
import { Screen, Tap, Icon, Button, s, black, cream, gold, grey } from "./ui";

const titles = {
  profile: "マイページ",
  history: "戦歴",
  stats: "戦績",
  help: "遊び方",
  settings: "設定",
  invite: "プライベート対戦",
  beats: "ビート一覧",
};

function Group({ title, children }) {
  return (
    <View style={styles.section}>
      {title && (
        <Text style={styles.heading} accessibilityRole="header">
          {title}
        </Text>
      )}
      <View style={styles.list}>{children}</View>
    </View>
  );
}

function Row({ title, value, detail, onPress, last, highlight }) {
  const content = (
    <View style={[styles.row, !last && styles.divider]}>
      <View style={styles.textBlock}>
        <Text style={styles.title}>{title}</Text>
        {detail && <Text style={styles.hint}>{detail}</Text>}
      </View>
      {value != null && (
        <Text style={[styles.value, highlight && styles.accent]}>{value}</Text>
      )}
      {!!onPress && <Icon name="chevron" color={grey} size={16} />}
    </View>
  );
  return onPress ? <Tap onPress={onPress}>{content}</Tap> : content;
}

function Profile({ profile, update, open }) {
  const [draft, setDraft] = useState(profile.name);
  const name = cleanName(draft);
  const tooLong = [...draft.trim()].length > 12;
  const canSave = !!draft.trim() && !tooLong && name !== profile.name;
  const save = () => {
    if (!canSave) return;
    update({ ...profile, name });
    setDraft(name);
    Keyboard.dismiss();
  };
  return (
    <>
      <Group title="MCネーム">
        <View style={styles.row}>
          <TextInput
            style={styles.input}
            accessibilityLabel="MCネーム"
            placeholder="MCネームを入力"
            placeholderTextColor={grey}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            returnKeyType="done"
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={save}
          />
          <Tap onPress={save} disabled={!canSave} style={styles.save}>
            <Text style={styles.action}>保存</Text>
          </Tap>
        </View>
      </Group>
      <Text style={[styles.note, tooLong && styles.warning]}>
        {tooLong
          ? "12文字以内で入力してください。"
          : "この端末だけに表示する名前です。12文字まで。"}
      </Text>
      <Group>
        <Row title="戦績" onPress={() => open("stats")} />
        <Row title="戦歴" onPress={() => open("history")} last />
      </Group>
    </>
  );
}

const date = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function History({ profile, update }) {
  const history = profile.history.slice(0, 50);
  if (!history.length)
    return <Text style={styles.empty}>まだ戦歴がありません</Text>;
  const clear = () =>
    Alert.alert(
      "戦歴をすべて削除しますか？",
      "この端末の戦績もリセットされます。元には戻せません。",
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除",
          style: "destructive",
          onPress: () => update({ ...profile, history: [] }),
        },
      ],
    );
  return (
    <>
      <Group title="この端末の記録（最新50件）">
        {history.map(({ beat, at, result }, i) => (
          <Row
            key={at + "-" + i}
            title={beat}
            detail={date.format(at)}
            value={labels[result]}
            highlight={result === "win"}
            last={i === history.length - 1}
          />
        ))}
      </Group>
      <Tap onPress={clear} style={styles.delete}>
        <Text style={[styles.title, styles.warning]}>戦歴をすべて削除</Text>
      </Tap>
    </>
  );
}

function Stats({ profile, open }) {
  const { total, wins, losses, free, judged, practice } = statsOf(profile);
  return (
    <>
      <Group title="オンライン対戦">
        <Row title="対戦数" value={total + " 戦"} />
        <Row title="勝利" value={wins + " 勝"} highlight />
        <Row title="敗北" value={losses + " 敗"} />
        <Row title="判定なし" value={free + " 戦"} last />
      </Group>
      <Group>
        <Row title="審査員として参加" value={judged + " 回"} />
        <Row title="ひとり練習・1台対戦" value={practice + " 回"} last />
      </Group>
      <Text style={styles.note}>この端末の最新50件を集計しています。</Text>
      <Group>
        <Row title="戦歴を見る" onPress={() => open("history")} last />
      </Group>
    </>
  );
}

function Settings({ profile, update, link, open }) {
  const { volume } = profile;
  const change = (delta) =>
    update({ ...profile, volume: Math.max(0, Math.min(100, volume + delta)) });
  return (
    <>
      <Group title="ビート・受信音量">
        <View style={styles.row}>
          <Icon name="speaker" color={gold} />
          <Text style={[styles.title, styles.textBlock]}>{volume}%</Text>
          <View style={styles.stepper}>
            <Tap
              style={styles.step}
              label="音量を10%下げる"
              disabled={volume === 0}
              onPress={() => change(-10)}
            >
              <Text style={styles.sign}>−</Text>
            </Tap>
            <View style={styles.separator} />
            <Tap
              style={styles.step}
              label="音量を10%上げる"
              disabled={volume === 100}
              onPress={() => change(10)}
            >
              <Text style={styles.sign}>＋</Text>
            </Tap>
          </View>
        </View>
      </Group>
      <Group>
        <Row
          title="利用区分とMC番号"
          detail="年齢区分・保護者の同意・安全設定"
          onPress={() => open("access")}
        />
        <Row title="遊び方" onPress={() => open("help")} />
        <Row title="利用規約・対戦ルール" onPress={() => link("terms")} />
        <Row
          title="ビート管理"
          detail="管理者専用・ブラウザで開く"
          onPress={() => link("?admin")}
        />
        <Row title="サポート" onPress={() => link("support")} />
        <Row
          title="プライバシーポリシー"
          onPress={() => link("privacy")}
          last
        />
      </Group>
    </>
  );
}

function Help() {
  return (
    <>
      <Group title="バトルの流れ">
        <Row
          title="相手を探す"
          detail="オンライン対戦で相手を探すか、招待リンクで友達と対戦します。"
        />
        <Row
          title="ビートを聴いて準備"
          detail="オンライン対戦で声が届くのは自分の8小節だけです。イヤホンがおすすめです。"
        />
        <Row
          title="8小節ずつ交代"
          detail="最初だけ4拍の合図が鳴ります。ビートは止まらず、先攻と後攻が交互に2本ずつラップします。"
        />
        <Row
          title="審査と結果"
          detail="審査員がいる試合では、最後に審査員が勝者を選びます。"
          last
        />
      </Group>
      <Group title="マイクと安全">
        <Row
          title="参加できる相手"
          detail="18歳未満と18歳以上は別々に対戦・審査します。18歳未満の参加には保護者の同意が必要です。"
        />
        <Row
          title="招待対戦の通話"
          detail="18歳以上同士の招待対戦のみ、マイクを許可すると試合前後に2人で話せます。"
        />
        <Row
          title="言葉のルール"
          detail="乱暴な言葉や下品な表現、酒・たばこ・薬物・武器への言及、成人向けの重いテーマは禁止です。"
        />
        <Row
          title="安心して対戦するために"
          detail="個人情報は話さないでください。「消音」で相手の音を止め、「通報・ブロック」で迷惑行為をお知らせください。"
          last
        />
      </Group>
    </>
  );
}

function Invite({ join }) {
  const [draft, setDraft] = useState("");
  const url = draft.trim();
  const enter = () => {
    if (url) join(url);
  };
  return (
    <>
      <Text style={styles.explanation}>
        ルームを作って、友達だけにリンクを送ります。18歳未満と18歳以上は別のルームになります。
      </Text>
      <Button onPress={() => join("")}>ルームを作る</Button>
      <View style={s.line} />
      <Text style={styles.heading}>招待された方</Text>
      <TextInput
        style={s.input}
        accessibilityLabel="招待リンク"
        placeholder="招待リンクを貼り付ける"
        placeholderTextColor={grey}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        keyboardType="url"
        returnKeyType="go"
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={enter}
      />
      <Button sub disabled={!url} onPress={enter}>
        リンクで参加する
      </Button>
    </>
  );
}

function Beats({ preview, playing, position, practice }) {
  const { count, bar, beat, progress } = position;
  const label = count ? "カウント " + count : `${bar} / 8 小節　${beat} 拍目`;
  return (
    <>
      <Group>
        <Tap
          onPress={() => preview()}
          style={styles.track}
          label={
            playing
              ? "試聴を停止"
              : builtin.title + "を試聴、" + builtin.bpm + " BPM"
          }
        >
          <View style={styles.row}>
            <View style={styles.play}>
              <Icon name={playing ? "stop" : "play"} size={18} color={black} />
            </View>
            <View style={styles.textBlock}>
              <Text style={styles.title}>{builtin.title}</Text>
              <Text style={styles.hint}>{builtin.bpm} BPM</Text>
            </View>
            <Text style={styles.action}>{playing ? "停止" : "試聴"}</Text>
          </View>
          <View style={styles.meter}>
            <View
              style={[
                styles.progress,
                { width: (playing ? progress * 100 : 0) + "%" },
              ]}
            />
          </View>
        </Tap>
      </Group>
      <Text style={styles.note}>
        {playing ? label : "4拍の合図に続いて8小節を再生します。"}
      </Text>
      <Button onPress={() => practice(1)}>ひとりで練習する</Button>
    </>
  );
}

const panels = {
  profile: Profile,
  history: History,
  stats: Stats,
  settings: Settings,
  help: Help,
  invite: Invite,
  beats: Beats,
};

export default function Panels({
  page,
  back,
  open,
  profile,
  update,
  join,
  link,
  preview,
  playing,
  position,
  practice,
}) {
  const Content = panels[page];
  return (
    <Screen key={page} title={titles[page]} back={back}>
      <Content
        {...{
          open,
          profile,
          update,
          join,
          link,
          preview,
          playing,
          position,
          practice,
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: { marginBottom: 18, gap: 7 },
  list: { borderRadius: 16, backgroundColor: "#1c1c1f", paddingHorizontal: 16 },
  heading: {
    fontSize: 13,
    fontWeight: "600",
    color: grey,
    paddingHorizontal: 8,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 52,
    gap: 12,
    paddingVertical: 12,
  },
  divider: {
    borderBottomColor: "#424246",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  textBlock: { flex: 1, gap: 4 },
  title: { fontSize: 16, fontWeight: "500", color: cream },
  value: { fontSize: 15, color: grey, fontVariant: ["tabular-nums"] },
  accent: { color: gold },
  hint: { fontSize: 14, lineHeight: 21, color: grey },
  note: {
    fontSize: 13,
    lineHeight: 19,
    color: grey,
    paddingHorizontal: 8,
    marginTop: -10,
    marginBottom: 22,
  },
  explanation: { fontSize: 15, lineHeight: 23, color: grey },
  empty: { fontSize: 16, color: grey, textAlign: "center", marginTop: 58 },
  input: { flex: 1, fontSize: 17, color: cream, minHeight: 44 },
  action: { fontSize: 16, fontWeight: "600", color: gold },
  save: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  delete: {
    minHeight: 50,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#1c1c1f",
    borderRadius: 16,
  },
  warning: { color: "#ff7873" },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    backgroundColor: "#323236",
  },
  step: {
    minWidth: 48,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  separator: { width: 1, height: 20, backgroundColor: "#505054" },
  sign: { fontSize: 22, color: cream, fontWeight: "500" },
  track: { paddingBottom: 17 },
  play: {
    alignItems: "center",
    justifyContent: "center",
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: gold,
  },
  meter: {
    height: 4,
    backgroundColor: "#434347",
    borderRadius: 2,
    overflow: "hidden",
  },
  progress: { height: 4, backgroundColor: gold },
});
