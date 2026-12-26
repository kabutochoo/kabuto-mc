export const builtin = Object.freeze({
  id: "midnight",
  title: "MIDNIGHT",
  bpm: 96,
});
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

export async function tracks() {
  const response = await fetch("/tracks", {
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("ビート一覧を取得できません。");
  const list = await response.json();
  if (!Array.isArray(list)) throw new Error("ビート一覧を確認できません。");
  return list.length ? list.map(checkTrack) : [builtin];
}

// The worklet adds its own four-beat count-in. decodeAudioData resamples the
// eight bars to this AudioContext's clock before they reach the worklet.
export async function loadBeat(ctx, track = builtin, signal) {
  const { id, bpm } = checkTrack(track);
  const config = { config: true, bpm };
  if (id === builtin.id) return config;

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
    return { ...config, samples };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}
