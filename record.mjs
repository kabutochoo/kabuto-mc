// Only completed performances are saved. Never persist invites, audio or peer identifiers.
export const homeDefaults = { name: "ゲストMC", volume: 80, history: [] };
const outcomes = ["win", "loss", "free", "judge", "solo", "local"];
export const labels = {
  win: "勝利",
  loss: "敗北",
  free: "判定なし",
  judge: "審査",
  solo: "ひとり練習",
  local: "1台対戦",
};
export function readProfile(value) {
  try {
    const p = JSON.parse(value);
    return {
      name:
        typeof p.name === "string" && p.name.trim()
          ? cleanName(p.name)
          : homeDefaults.name,
      volume:
        Number.isInteger(p.volume) && p.volume >= 0 && p.volume <= 100
          ? p.volume
          : 80,
      history: Array.isArray(p.history)
        ? p.history.filter(validRecord).slice(0, 50)
        : [],
    };
  } catch {
    return { ...homeDefaults, history: [] };
  }
}
export function cleanName(name) {
  return (
    [...name.replace(/[\p{Control}\p{Bidi_Control}]/gu, "").trim()]
      .slice(0, 12)
      .join("") || homeDefaults.name
  );
}
export function validRecord(item) {
  return (
    item &&
    outcomes.includes(item.result) &&
    typeof item.beat === "string" &&
    [...item.beat].length <= 60 &&
    Number.isSafeInteger(item.at) &&
    item.at > 0 &&
    item.at <= 8640000000000000
  );
}
export function withRecord(profile, result, beat) {
  const record = { result, beat, at: Date.now() };
  if (!validRecord(record)) return profile;
  return { ...profile, history: [record, ...profile.history].slice(0, 50) };
}
export function statsOf({ history }) {
  const count = (r) => history.filter((item) => item.result === r).length;
  const wins = count("win"),
    losses = count("loss"),
    free = count("free");
  return {
    wins,
    losses,
    total: wins + losses + free,
    free,
    judged: count("judge"),
    practice: count("solo") + count("local"),
  };
}
export function invitation(value, origin) {
  const url = value.trim();
  const prefix = origin + "/#";
  return url.startsWith(prefix) &&
    /^[0-9a-f]{32}$/.test(url.slice(prefix.length))
    ? url
    : null;
}
export function pulse(seconds, bpm = 96) {
  const n = Math.min(35, Math.max(0, Math.floor((seconds * bpm) / 60)));
  return {
    count: Math.max(0, 4 - n),
    bar: Math.floor(n / 4),
    beat: (n % 4) + 1,
  };
}

// There is just one bar of count-in on the timeline, even in a four-turn battle.
export function battlePosition(seconds, bpm = 96, turns = 4) {
  const beats = Math.min(4 + 32 * turns, Math.max(0, (seconds * bpm) / 60));
  // Treat floating-point noise at an exact downbeat as part of the new bar.
  const n = Math.min(4 + 32 * turns - 1, Math.floor(beats + 1e-9));
  const turn = Math.max(0, Math.floor((n - 4) / 32));
  const offset = turn ? 4 + turn * 32 : 0;
  return {
    turn,
    count: Math.max(0, 4 - n),
    bar: n < 4 ? 0 : 1 + Math.floor(((n - 4) % 32) / 4),
    beat: (n % 4) + 1,
    progress: Math.max(0, (beats - offset) / (turn ? 32 : 36)),
  };
}
