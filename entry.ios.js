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
import { useAudioPlayer, setAudioModeAsync } from "expo-audio";

import { builtin, originalId } from "./fallback.mjs";
import { selectableTracks } from "./beats.js";
import {
  readProfile,
  statsOf,
  withRecord,
  battlePosition,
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
// The original upload and the offline copy have distinct IDs. Never infer
// that a different upload is the same recording from its title or tempo.
function isBundled(track) {
  return (
    track?.id === builtin.id ||
    (track?.id === originalId && track.bpm === builtin.bpm)
  );
}
function featuredTrack(list) {
  if (!Array.isArray(list)) return null;
  const songs = selectableTracks(list);
  return songs.find((song) => !isBundled(song)) ?? songs[0];
}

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
  // null = stopped, 0 = preview, 1 = solo, 4 = alternating battle.
  const [mode, setMode] = useState(null),
    [elapsed, setElapsed] = useState(0);
  const playing = mode !== null;
  const playback = useRef(null);
  const shortPlayer = useAudioPlayer(require("./assets/hatenko.m4a"), {
    updateInterval: 60,
  });
  // One continuous file lets the MC change without restarting the player.
  const battlePlayer = useAudioPlayer(require("./assets/hatenko-battle.m4a"), {
    updateInterval: 60,
  });
  const page = pages.at(-1);
  const position = battlePosition(elapsed, builtin.bpm, mode || 1);
  const { turn, count, bar, beat } = position;
  function update(next) {
    Settings.set({ [configKey]: JSON.stringify(next) });
    setProfile(next);
  }
  const record = (result, beat = builtin.title) =>
    update(withRecord(profile, result, beat));
  function cancelPlayback() {
    const run = playback.current;
    playback.current = null;
    run?.subscription?.remove();
    run?.player.pause();
  }
  function stop() {
    cancelPlayback();
    setMode(null);
    setElapsed(0);
  }
  async function play(n) {
    cancelPlayback();
    const player = n === 4 ? battlePlayer : shortPlayer;
    const run = { player };
    playback.current = run;
    function failed() {
      if (playback.current !== run) return;
      stop();
      Alert.alert("再生できませんでした");
    }
    try {
      setMode(n);
      setElapsed(0);
      player.volume = profile.volume / 100;
      await player.seekTo(0, 0, 0);
      if (playback.current !== run) return;
      run.subscription = player.addListener(
        "playbackStatusUpdate",
        (status) => {
          if (playback.current !== run) return;
          if (status.error) return failed();
          if (!status.didJustFinish) return setElapsed(status.currentTime || 0);
          stop();
          if (n) record(n === 1 ? "solo" : "local");
        },
      );
      player.play();
    } catch {
      failed();
    }
  }
  useEffect(() => {
    if (!room) setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "background" && !room) stop();
    });
    return () => {
      sub.remove();
      playback.current?.subscription?.remove();
      playback.current = null;
    };
  }, [room, shortPlayer, battlePlayer]);
  useEffect(() => {
    if (room || page || playing) return;
    let request;
    async function check() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const t = setTimeout(() => controller.abort(), 3000);
      async function get(path) {
        const response = await fetch(base + path, {
          signal: controller.signal,
          cache: "no-store",
        });
        return response.ok ? response.json() : null;
      }
      try {
        const [status, track] = await Promise.all([
          get("/health").catch(() => null),
          get("/tracks")
            .then(featuredTrack)
            .catch(() => null),
        ]);
        if (request !== controller) return;
        const online = status?.online === true || !!track;
        setHealth({ ...status, online, track: online ? track : builtin });
      } finally {
        clearTimeout(t);
      }
    }
    check();
    const timer = setInterval(check, 20000);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    return () => {
      sub.remove();
      clearInterval(timer);
      request?.abort();
      request = null;
    };
  }, [room, page, playing]);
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
  const directPreview = isBundled(health?.track);
  function preview() {
    if (playing) return stop();
    if (!directPreview) return online("beats");
    play(0);
  }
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
          <Text style={s.body}>
            {builtin.title}　·　{builtin.bpm} BPM
          </Text>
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
    link,
  };
  return page ? (
    <Panels
      key={page}
      {...props}
      page={page}
      position={position}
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
      directPreview={directPreview}
      progress={position.progress}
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
