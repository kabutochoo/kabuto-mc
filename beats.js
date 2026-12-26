import { builtin, smoothHatenkoTail } from "./fallback.mjs";
export { builtin };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function checkTrack(track) {
  if (track?.id === builtin.id) return builtin;
  const { id, title, bpm } = track ?? {};
  if (
    typeof id !== "string" ||
    !uuid.test(id) ||
    typeof title !== "string" ||
    !title.trim() ||
    !Number.isInteger(bpm) ||
    bpm < 60 ||
    bpm > 200
  )
    throw new Error("ビート情報を確認できません。");
  return { id, title: title.trim(), bpm };
}

// Ignore the non-UUID placeholder returned by earlier catalog servers.
// A bundled fallback is never a second ticket in the published song pool.
export function selectableTracks(list) {
  if (!Array.isArray(list)) throw new Error("ビート一覧を確認できません。");
  const songs = list
    .filter(
      (item) =>
        typeof item?.id === "string" &&
        uuid.test(item.id) &&
        item.id !== builtin.id,
    )
    .map(checkTrack);
  return songs.length ? songs : [builtin];
}

export async function tracks(signal = AbortSignal.timeout(10000)) {
  const response = await fetch("/tracks", {
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("ビート一覧を取得できません。");
  return selectableTracks(await response.json());
}

// The worklet adds its own four-beat count-in. decodeAudioData resamples the
// eight bars to this AudioContext's clock before they reach the worklet.
export async function loadBeat(ctx, track = builtin, signal) {
  const { id, bpm } = checkTrack(track);
  const config = { config: true, bpm };

  const request = new AbortController();
  const cancel = () => request.abort();
  signal?.throwIfAborted();
  signal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, 15000);
  try {
    const response = await fetch("/beats/" + id + ".m4a", {
      signal: request.signal,
    });
    if (!response.ok) throw new Error("ビートを取得できません。");
    const bytes = await response.arrayBuffer();
    request.signal.throwIfAborted();
    const decoded = await ctx.decodeAudioData(bytes);
    request.signal.throwIfAborted();
    // Allow AAC encoder padding but reject a wrong file or tempo.
    if (Math.abs(decoded.duration - (32 * 60) / bpm) > 0.15)
      throw new Error("ビートの長さが8小節と一致しません。");
    const channels = decoded.numberOfChannels;
    const samples = decoded.getChannelData(0);
    if (channels > 1) {
      for (let ch = 1; ch < channels; ch++) {
        const data = decoded.getChannelData(ch);
        for (let i = 0; i < samples.length; i++) samples[i] += data[i];
      }
      for (let i = 0; i < samples.length; i++) samples[i] /= channels;
    }
    smoothHatenkoTail(track, samples, decoded.sampleRate);
    return { ...config, samples };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}
