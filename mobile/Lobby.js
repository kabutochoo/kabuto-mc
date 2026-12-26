import React from "react";
import { View, Text, StyleSheet, useWindowDimensions } from "react-native";
import { SvgXml } from "react-native-svg";
import { LinearGradient } from "expo-linear-gradient";
import { vinyl, album } from "../art.mjs";
import { Screen, Icon, Tap, s, black, gold, cream, grey } from "./ui";

export default function Lobby({
  health,
  open,
  online,
  practice,
  preview,
  directPreview,
  playing,
  progress,
}) {
  const { width, height } = useWindowDimensions();
  const track = health?.track;
  const action = playing
    ? "試聴中"
    : directPreview
      ? "ビートを試聴"
      : "一覧から試聴";
  const narrow = width < 372,
    compact = height < 750;
  const gap = compact ? 13 : Math.min(22, Math.round(height * 0.022));
  const disc = Math.min(287, (width - 36) * 0.65);
  const counts =
    health?.online &&
    Number.isInteger(health.players) &&
    Number.isInteger(health.battles);
  const actions = [
    ["lock", "友達と対戦", "招待リンクでつながる", () => open("invite")],
    [
      "scales",
      "審査員として参加",
      "2人のラップを聴いて投票",
      () => online("judge"),
    ],
    ["mic", "ひとりで練習", "マイクなしで8小節", () => practice(1), !health],
    ["people", "1台で対戦", "2人で交互にラップ", () => practice(4), !health],
  ];
  return (
    <Screen>
      <View style={{ gap, marginTop: 5 }}>
        <View style={[s.row, { gap: 4 }]}>
          <View style={{ flex: 1, gap: 6 }}>
            <View
              style={styles.logoRow}
              accessible
              accessibilityRole="header"
              accessibilityLabel="カブトMCバトル"
            >
              <Text
                style={[styles.logo, narrow && { fontSize: 20 }]}
                allowFontScaling={false}
              >
                カブト
              </Text>
              <Text
                style={[styles.logo, styles.stamp, narrow && { fontSize: 20 }]}
                allowFontScaling={false}
              >
                MC
              </Text>
              <Text
                style={[styles.logo, narrow && { fontSize: 20 }]}
                allowFontScaling={false}
              >
                バトル
              </Text>
            </View>
            <View style={styles.meta}>
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor: health?.online
                      ? "#32d77e"
                      : health
                        ? "#ff735b"
                        : "#909097",
                  },
                ]}
              />
              <Text
                style={styles.status}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {health ? (health.online ? "オンライン" : "未接続") : "接続中"}
                {counts && !narrow
                  ? "  ｜  " +
                    health.players +
                    "人が参加中 · " +
                    health.battles +
                    "組が対戦中"
                  : ""}
              </Text>
            </View>
          </View>
          <Tap
            onPress={() => open("profile")}
            style={s.circle}
            label="マイページ"
          >
            <Icon name="user" />
          </Tap>
          <Tap
            onPress={() => open("settings")}
            style={[s.circle, { marginLeft: 4 }]}
            label="設定"
          >
            <Icon name="gear" />
          </Tap>
        </View>
        <LinearGradient
          style={[
            styles.hero,
            { minHeight: compact ? 174 : Math.min(220, height * 0.23) },
          ]}
          colors={["#2d2d2e", "#222224", "#5a4a24"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0.52 }}
        >
          <View
            style={{
              position: "absolute",
              right: -disc * 0.25,
              top: (compact ? 72 : 83) - disc / 2,
              transform: [{ rotate: "-11deg" }],
            }}
          >
            <SvgXml xml={vinyl} width={disc} height={disc} />
          </View>
          <View style={{ gap: 7, maxWidth: "70%" }}>
            <Text
              style={[styles.head, { fontSize: narrow ? 22 : 25 }]}
              adjustsFontSizeToFit
              numberOfLines={1}
            >
              オンライン対戦
            </Text>
            <Text style={{ color: "#d0d0d4", fontWeight: "600", fontSize: 15 }}>
              1対1　·　8小節 × 2本
            </Text>
          </View>
          <Tap onPress={() => online("match")} style={s.button}>
            <Text style={s.btnText}>対戦相手を探す</Text>
          </Tap>
        </LinearGradient>
        <View style={styles.group}>
          {actions.map(([icon, title, sub, onPress, disabled], i) => (
            <Tap
              onPress={onPress}
              disabled={disabled}
              style={[s.row, { gap: 15, paddingLeft: 17 }]}
              key={title}
            >
              <Icon name={icon} color={gold} size={25} />
              <View
                style={[
                  s.row,
                  {
                    flex: 1,
                    minHeight: compact ? 63 : Math.min(80, height * 0.087),
                    paddingVertical: 8,
                    paddingRight: 14,
                  },
                  i > 0 && styles.rule,
                ]}
              >
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={styles.rowTitle}>{title}</Text>
                  <Text style={styles.sub}>{sub}</Text>
                </View>
                <Icon name="chevron" size={16} color="#94949b" />
              </View>
            </Tap>
          ))}
        </View>
        <View style={[styles.group, s.row, { padding: 12 }]}>
          <Tap
            onPress={() => open("beats")}
            disabled={!health}
            style={[s.row, { flex: 1, gap: 13 }]}
          >
            <View style={{ overflow: "hidden", borderRadius: 10 }}>
              <SvgXml xml={album} width={49} height={49} />
            </View>
            <View style={{ flex: 1, gap: 3 }}>
              <Text
                style={styles.rowTitle}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {track?.title ?? "ビート一覧"}
              </Text>
              <Text style={styles.sub} adjustsFontSizeToFit numberOfLines={1}>
                {track
                  ? track.bpm + " BPM　·　" + action
                  : health
                    ? "一覧から試聴"
                    : "読み込み中…"}
              </Text>
            </View>
          </Tap>
          <Tap
            style={[s.circle, { backgroundColor: cream }]}
            label={
              playing
                ? "試聴を停止"
                : directPreview
                  ? "ビートを試聴"
                  : "ビート一覧を開く"
            }
            disabled={!health}
            onPress={() => preview()}
          >
            <Icon
              name={playing ? "stop" : directPreview ? "play" : "chevron"}
              color={black}
              size={21}
            />
          </Tap>
          {playing && (
            <View
              style={{
                position: "absolute",
                left: 10,
                bottom: 0,
                height: 2,
                backgroundColor: gold,
                width: Math.min(95, progress * 95) + "%",
              }}
            />
          )}
        </View>
        <View
          style={[s.row, { justifyContent: "center", gap: 8, marginTop: -6 }]}
        >
          {[
            ["history", "戦歴"],
            ["help", "遊び方"],
          ].map(([key, name]) => (
            <Tap
              key={key}
              onPress={() => open(key)}
              style={[s.row, { padding: 12, minHeight: 44 }]}
            >
              <Icon
                name={key === "history" ? key : "book"}
                color={grey}
                size={19}
              />
              <Text style={[styles.sub, { fontSize: 14 }]}>{name}</Text>
            </Tap>
          ))}
        </View>
      </View>
    </Screen>
  );
}
const styles = StyleSheet.create({
  logoRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  logo: { color: cream, fontWeight: "900", fontSize: 24, letterSpacing: -1 },
  stamp: {
    color: black,
    paddingHorizontal: 5,
    backgroundColor: gold,
    transform: [{ skewX: "-7deg" }],
  },
  meta: { flexDirection: "row", gap: 6, alignItems: "center", paddingRight: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  status: { fontSize: 12, color: grey, flexShrink: 1 },
  hero: {
    padding: 18,
    paddingTop: 22,
    borderRadius: 26,
    overflow: "hidden",
    justifyContent: "space-between",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#484643",
  },
  head: { fontWeight: "800", letterSpacing: -0.8, color: "white" },
  group: { backgroundColor: "#1c1c1f", borderRadius: 21, overflow: "hidden" },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#46464b" },
  rowTitle: { color: cream, fontSize: 16, fontWeight: "600" },
  sub: { color: grey, fontSize: 13, fontWeight: "500" },
});
