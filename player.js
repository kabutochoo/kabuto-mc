import { battlePosition } from "./record.mjs";
import { builtin, loadBeat } from "./beats.js";
export class BoothPlayer {
  constructor({ volume, record }) {
    this.volume = volume;
    this.record = record;
    this.run = 0;
  }
  stop() {
    ++this.run;
    clearInterval(this.timer);
    this.request?.abort();
    this.request = null;
    this.previewId = null;
    if (this.node) {
      this.node.port.onmessage = null;
      this.node.port.close();
    }
    this.node?.disconnect();
    this.node = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    const cb = this.cb;
    this.cb = null;
    this.modal?.remove();
    this.modal = null;
    cb?.(null);
  }
  preview(cb, track = builtin) {
    const same = this.previewId === track.id;
    this.stop();
    if (!cb || same) return;
    const run = this.run;
    this.previewId = track.id;
    this.cb = cb;
    cb(0);
    if (this.run === run) return this.begin(0, track);
  }
  practice(turns, track = builtin) {
    this.stop();
    const d = (this.modal = document.createElement("dialog"));
    d.className = "modal practice";
    d.innerHTML = `<small></small>
     <h2>読み込み中…</h2><strong></strong><p></p><progress max="36"></progress><button>終了</button>`;

    document.body.append(d);
    d.showModal();
    d.oncancel = () => this.stop();
    d.querySelector("button").onclick = () => this.stop();
    return this.begin(turns, track);
  }
  // Opening the practice WebView can lose the native tap's user activation.
  // WebKit sometimes leaves resume() pending until the first in-page tap.
  resume(ctx, signal) {
    if (!this.modal) return ctx.resume();
    const modal = this.modal;
    const start = document.createElement("button");
    start.className = "primary";
    start.textContent = "音を出してスタート";
    const heading = modal.querySelector("h2");
    const progress = modal.querySelector("progress");
    let timer, cancel;
    return new Promise((resolve, reject) => {
      cancel = () => reject(new Error("Playback cancelled"));
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => {
        if (signal.aborted || ctx.state === "running") return;
        heading.textContent = "準備ができたら再生";
        progress.hidden = true;
        modal.querySelector("button").before(start);
      }, 450);
      ctx.resume().then(resolve, (e) => {
        if (e.name !== "NotAllowedError") reject(e);
      });
      start.onclick = () => ctx.resume().then(resolve, reject);
    }).finally(() => {
      clearTimeout(timer);
      start.remove();
      progress.hidden = false;
      heading.textContent = "読み込み中…";
      signal.removeEventListener("abort", cancel);
    });
  }
  async begin(turns, track) {
    const run = this.run;
    try {
      const request = (this.request = new AbortController());
      const ctx = (this.ctx = new AudioContext());
      const [, , config] = await Promise.all([
        this.resume(ctx, request.signal),
        ctx.audioWorklet.addModule("/booth.js"),
        Promise.resolve(track).then((song) => {
          track = song;
          return loadBeat(ctx, song, request.signal);
        }),
      ]);
      if (this.run !== run) return;
      if (this.modal)
        this.modal.querySelector("small").textContent =
          track.title + "　·　" + track.bpm + " BPM";
      const node = (this.node = new AudioWorkletNode(ctx, "sequence", {
        numberOfInputs: 0,
        outputChannelCount: [1],
      }));
      const gain = ctx.createGain();
      gain.gain.value = this.volume();
      node.connect(gain);
      gain.connect(ctx.destination);
      const start = ctx.currentTime + 0.06;
      const update = () => {
        if (run !== this.run) return;
        const t = ctx.currentTime - start;
        const { turn, count, bar, beat, progress } = battlePosition(
          t,
          config.bpm,
          turns || 1,
        );
        this.cb?.(progress);
        if (this.modal) {
          this.modal.querySelector("h2").textContent =
            turns === 1
              ? "ひとり練習"
              : "MC 0" + (1 + (turn % 2)) + "　" + (turn + 1) + "/" + turns;
          this.modal.querySelector("strong").textContent = count || bar;
          this.modal.querySelector("p").textContent = count
            ? "カウントイン"
            : "小節 / 8　·　" + beat + "拍目";
          this.modal.querySelector("progress").value = progress * 36;
        }
      };
      node.port.onmessage = ({ data }) => {
        if (run !== this.run) return;
        if (data !== "done") return update();
        if (turns) this.record(turns === 1 ? "solo" : "local", track.title);
        this.stop();
      };
      node.onprocessorerror = () => {
        if (run !== this.run) return;
        this.stop();
        alert("音声の再生が停止しました。もう一度お試しください。");
      };
      node.port.postMessage({ ...config, start, turns: turns || 1 });
      update();
      this.timer = setInterval(update, 50);
    } catch {
      if (run === this.run) {
        this.stop();
        alert("音声を開始できません。もう一度お試しください。");
      }
    }
  }
}
