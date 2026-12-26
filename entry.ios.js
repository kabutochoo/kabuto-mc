import React, { useState, useRef, useEffect } from "react";
import { registerRootComponent } from "expo";
import {
  Alert,
  Linking,
  Share,
  Settings,
  Text,
  View,
  AppState,
  StatusBar,
  ActivityIndicator,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import {
  useAudioPlayer,
  useAudioPlayerStatus,
  setAudioModeAsync,
} from "expo-audio";

import {
  readProfile,
  statsOf,
  withRecord,
  pulse,
  invitation,
} from "./record.mjs";
import Lobby from "./mobile/Lobby";
import Panels from "./mobile/Panels";
import { Screen, Button, s, black, cream, gold } from "./mobile/ui";

const base = (
  process.env.EXPO_PUBLIC_BATTLE_ORIGIN ||
  "https://kabuto-mc.kabuto-masaya.chatgpt.site"
).replace(/\/$/, "");
const configKey = "gokusenMCProfile";
function TapClose({ onPress }) {
  return (
    <View style={{ paddingHorizontal: 18, backgroundColor: black }}>
      <Button sub onPress={onPress}>
        ホームへ戻る
      </Button>
    </View>
  );
}
function Online({ uri, leave, record }) {
  const [loaded, setLoaded] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(false);
  const ref = useRef(null);
  const back = () => {
    if (loading || error) leave();
    else
      ref.current?.injectJavaScript(
        'window.returnToLobby ? window.returnToLobby() : window.ReactNativeWebView.postMessage("exit");true;',
      );
  };
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setError(true), 22000);
    return () => clearTimeout(t);
  }, [loading]);
  const valid = (url) => url === base || url.startsWith(base + "/");
  function message({ nativeEvent: { data, url } }) {
    if (!valid(url)) return;
    if (data === "loaded") return setLoaded(true);
    if (data === "exit") return leave();
    if (["terms", "privacy", "support"].includes(data))
      return Linking.openURL(base + "/" + data).catch(() =>
        Alert.alert("Safariで開けませんでした"),
      );
    if (invitation(data, base))
      return Share.share({ message: data }).catch(() =>
        Alert.alert("共有を中止しました"),
      );
    try {
      const info = JSON.parse(data);
      if (
        info.event === "completed" &&
        ["win", "loss", "free", "judge", "local", "solo"].includes(info.result)
      )
        record(info.result, info.beat);
    } catch {}
  }
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: black }}>
      {error ? (
        <View style={{ margin: 22, flex: 1, justifyContent: "center" }}>
          <Text style={s.title}>オンライン接続が切れました</Text>
          <Text style={[s.body, { marginTop: 14 }]}>
            通信環境を確認して、もう一度お試しください。
          </Text>
          <Button onPress={leave}>ホームへ戻る</Button>
        </View>
      ) : (
        <>
          <WebView
            ref={ref}
            source={{ uri }}
            style={{ backgroundColor: black }}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            mediaCapturePermissionGrantType="prompt"
            originWhitelist={[base]}
            onShouldStartLoadWithRequest={({ url }) => valid(url)}
            onMessage={message}
            onError={() => setError(true)}
            onHttpError={({ nativeEvent }) => {
              if (nativeEvent.url === uri) setError(true);
            }}
            onContentProcessDidTerminate={() => setError(true)}
            onLoad={() => setLoading(false)}
          />
          {!loading && !loaded && <TapClose onPress={back} />}
          {loading && (
            <View
              style={{
                position: "absolute",
                inset: 0,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: black,
              }}
            >
              <ActivityIndicator color={gold} />
              <Button sub onPress={back}>
                キャンセル
              </Button>
            </View>
          )}
        </>
      )}
    </SafeAreaView>
  );
}
function App() {
  const [profile, setProfile] = useState(() =>
    readProfile(Settings.get(configKey)),
  );
  const [pages, setPages] = useState([]),
    [room, setRoom] = useState(""),
    [health, setHealth] = useState(null);
  const [mode, setMode] = useState(0),
    [turn, setTurn] = useState(0),
    [playing, setPlaying] = useState(false);

  const generation = useRef(0);
  const player = useAudioPlayer(require("./assets/midnight.m4a"), {
    updateInterval: 60,
  });
  const status = useAudioPlayerStatus(player);
  const page = pages.at(-1);
  const { count, bar, beat } = pulse(status.currentTime || 0);
  function update(next) {
    Settings.set({ [configKey]: JSON.stringify(next) });
    setProfile(next);
  }
  const record = (result, beat = "MIDNIGHT") =>
    update(withRecord(profile, result, beat));
  function stop() {
    ++generation.current;
    player.pause();
    setMode(0);
    setTurn(0);
    setPlaying(false);
  }
  async function play(n, i = 0) {
    const run = ++generation.current;
    try {
      setMode(n);
      setTurn(i);
      setPlaying(true);
      player.volume = profile.volume / 100;
      await player.seekTo(0);
      if (run === generation.current) player.play();
    } catch {
      if (run === generation.current) {
        stop();
        Alert.alert("再生できませんでした");
      }
    }
  }
  useEffect(() => {
    if (!status.didJustFinish || !playing) return;
    if (mode > 1 && turn + 1 < mode) play(mode, turn + 1);
    else {
      if (mode) record(mode === 1 ? "solo" : "local");
      stop();
    }
  }, [status.didJustFinish]);
  useEffect(() => {
    if (!room) setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "background" && !room) stop();
    });
    return () => sub.remove();
  }, [room, player]);
  useEffect(() => {
    if (room || page || mode) return;
    let request;
    async function check() {
      request = new AbortController();
      const t = setTimeout(() => request.abort(), 8000);
      try {
        const response = await fetch(base + "/health", {
          signal: request.signal,
          cache: "no-store",
        });
        const data = await response.json();
        if (!cancelled) setHealth(data);
      } catch {
        if (!cancelled) setHealth({ online: false });
      } finally {
        clearTimeout(t);
      }
    }
    let cancelled = false;
    check();
    const timer = setInterval(check, 20000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      request?.abort();
    };
  }, [room, page, mode]);
  const open = (page) => {
    if (page === "access") return online("access");
    if (page === "beats" && health?.online) return online("beats");
    stop();
    setPages((x) => [...x, page]);
  };
  const back = () => {
    stop();
    setPages((x) => x.slice(0, -1));
  };
  const preview = () => (playing ? stop() : play(0));
  const link = (path) =>
    Linking.openURL(base + "/" + path).catch(() =>
      Alert.alert("ブラウザを開けませんでした"),
    );
  function online(path, hash = "") {
    stop();
    setRoom(base + "/?" + path + "&volume=" + profile.volume + hash);
  }
  function join(input) {
    if (!input.trim()) return online("invite");
    const url = invitation(input, base);
    if (!url)
      return Alert.alert(
        "招待リンクを確認してください",
        "カブトMCバトルで作成されたリンクを貼り付けてください。",
      );
    online("invite", url.slice(base.length + 1));
  }

  if (room)
    return (
      <Online
        uri={room}
        record={record}
        leave={() => {
          setRoom("");
          setPages([]);
        }}
      />
    );
  if (mode)
    return (
      <Screen title={mode === 1 ? "ひとり練習" : "1台で対戦"} back={stop}>
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            gap: 11,
          }}
        >
          <Text style={s.label}>
            {mode === 1
              ? profile.name
              : "MC 0" + (1 + (turn % 2)) + "　 /　" + (turn + 1) + " of 4"}
          </Text>
          <Text
            style={{
              fontSize: 120,
              lineHeight: 145,
              color: count ? gold : cream,
              fontWeight: "800",
              fontVariant: ["tabular-nums"],
            }}
          >
            {count || bar}
          </Text>
          <Text style={s.title}>
            {count ? "カウントイン" : "小節 / 8　・　" + beat + "拍目"}
          </Text>
          <View style={[s.row, { marginVertical: 14 }]}>
            {Array.from({ length: 8 }, (_, i) => (
              <View
                key={i}
                style={{
                  flex: 1,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: i < bar ? gold : "#39393e",
                }}
              />
            ))}
          </View>
          <Text style={s.body}>MIDNIGHT　·　96 BPM</Text>
        </View>
        <Button sub onPress={stop}>
          終了
        </Button>
      </Screen>
    );
  const props = {
    open,
    profile,
    practice: (turns) => {
      if (health?.online) return online(turns === 1 ? "solo" : "local");
      play(turns);
    },
    preview,
    playing,
    progress: playing ? Math.min(1, status.currentTime / 22.5) : 0,
    link,
  };
  return page ? (
    <Panels
      key={page}
      {...props}
      page={page}
      back={back}
      update={update}
      join={join}
    />
  ) : (
    <Lobby
      {...props}
      stats={statsOf(profile)}
      online={online}
      health={health}
    />
  );
}
function Root() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      <App />
    </SafeAreaProvider>
  );
}
registerRootComponent(Root);
