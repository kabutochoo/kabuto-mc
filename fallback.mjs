// Only used when no published tracks are available or the phone is offline.
// A dedicated ID keeps the built-in audio independent of the upload library.
export const builtin = Object.freeze({
  id: "1576d68b-5105-4b29-89fa-d1064c49cc84",
  title: "kabuto808-破天荒",
  bpm: 156,
});

// Apply the same 3 ms tail as the bundled WAV only to the matching upload.
// Its stored file, the timing of the scratch and all other beats stay intact.
export const originalId = "d2bfaae3-e73b-4745-94f0-74c75bc49be8";
export function smoothHatenkoTail(track, samples, rate) {
  if (track.id !== originalId) return;
  const frames = Math.min(samples.length, Math.round(rate * 0.003));
  if (frames < 2) return;
  for (let n = 0; n < frames; n++) {
    const gain = (1 + Math.cos((Math.PI * n) / (frames - 1))) / 2;
    samples[samples.length - frames + n] *= gain;
  }
}
