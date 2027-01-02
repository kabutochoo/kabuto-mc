import { VoiceLink } from "./rtc-link.js";
import { builtin, checkTrack, loadBeat } from "./beats.js";

// The signalling service never handles PCM. Each data channel carries only
// mono 24 kHz, 50 ms packets, tagged with the match number and turn (0 = chat).
const SAMPLES = 1200;
const RATE = 24000;
const PACKET_BYTES = (SAMPLES + 2) * 2;
const NETWORK_ERROR =
  "音声が途切れました。回線を確認して、もう一度お試しください。";
const CONNECT_ERROR =
  "音声接続ができません。Wi-Fiとモバイル回線を切り替えてお試しください。";
const MICROPHONE_ERROR = "マイクが切断されました。接続を確認してください。";
const clamp = (value) => Math.max(0, Math.min(1, value));

export class BattleAudio {
  constructor({
    signal,
    relayServers = async () => [],
    done,
    error,
    changed,
    volume = 0.8,
    allowChat = false,
  }) {
    this.signal = signal;
    this.relayServers = relayServers;
    this.done = done;
    this.error = error;
    this.changed = changed;
    this.volume = clamp(volume);
    this.allowChat = allowChat === true;
    this.muted = false;
    this.mutedPeers = new Set();
    this.links = new Map();
    this.sources = new Map();
    this.heard = [0, 0, 0, 0];
    this.id = -1;
    this.state = "silent";
    this.index = -1;
    this.flow = false;
    this.match = 0;
    this.beat = builtin;
    this.config = null;
    this.start = null;
    this.next = 0;
    this.closed = false;
    this.visibility = () => {
      if (document.hidden) {
        this.stopPlayback();
      } else {
        this.lastAudio = performance.now();
        for (const link of this.links.values()) link.since = this.lastAudio;
        this.ctx?.resume().catch(() => {});
      }
      this.update();
    };
    document.addEventListener("visibilitychange", this.visibility);
  }

  get hasMic() {
    return !this.closed && this.track?.readyState === "live";
  }
  open(id) {
    const link = this.links.get(id);
    return (
      link?.pipe?.readyState === "open" &&
      !["disconnected", "failed", "closed"].includes(link.peer.connectionState)
    );
  }
  get connected() {
    if (this.closed || document.hidden || this.id < 0) return false;
    return this.id === 2
      ? this.open(0) && this.open(1)
      : this.open(1 - this.id);
  }
  get opponent() {
    return this.links.get(1 - this.id);
  }
  get retryable() {
    return !!this.opponent?.retryable && !this.connected;
  }
  get reconnecting() {
    return !!this.opponent?.generation && !this.connected;
  }
  get talking() {
    return (
      this.allowChat &&
      this.state === "chat" &&
      this.id < 2 &&
      this.connected &&
      this.hasMic &&
      !this.muted &&
      this.ctx?.state === "running"
    );
  }
  get mine() {
    return this.state === "turn" && this.id === this.index % 2;
  }
  get elapsed() {
    return this.start == null || this.state !== "turn"
      ? 0
      : Math.max(
          0,
          Math.min(
            ((this.flow ? 132 : 36) * 60) / this.beat.bpm,
            this.ctx.currentTime - this.start,
          ),
        );
  }

  async unlock() {
    if (this.closed) throw new Error("音声セッションは終了しました");
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.output = this.ctx.createGain();
      this.output.gain.value = document.hidden ? 0 : this.volume;
      this.output.connect(this.ctx.destination);
      this.ctx.onstatechange = () => this.update();
    }
    // Resume synchronously from the button handler, before awaiting a fetch.
    const resume = this.ctx.resume();
    this.module ??= this.ctx.audioWorklet
      .addModule("/booth.js")
      .catch((error) => {
        this.module = null;
        throw error;
      });
    await Promise.all([resume, this.module]);
    if (this.closed) throw new Error("音声セッションは終了しました");
    this.update();
  }

  async prepare(track = builtin) {
    if (this.closed || !this.ctx) throw new Error("音声を開始してください。");
    const beat = checkTrack(track);
    if (beat.id === this.beat.id && beat.bpm === this.beat.bpm) {
      if (this.loading) return this.loading;
      if (this.config) return;
    }
    if (this.state === "turn")
      throw new Error("試合中はビートを変更できません。");
    this.fetchBeat?.abort();
    this.beat = beat;
    this.config = null;
    // Judges also play the local beat in continuous rooms.
    const request = (this.fetchBeat = new AbortController());
    this.loading = loadBeat(this.ctx, beat, request.signal)
      .then((config) => {
        request.signal.throwIfAborted();
        this.booth?.port.postMessage(config);
        this.config = config;
      })
      .finally(() => {
        if (this.fetchBeat === request) {
          this.fetchBeat = null;
          this.loading = null;
        }
      });
    return this.loading;
  }

  async microphone() {
    if (this.id === 2) throw new Error("審査員はマイクを使用できません");
    if (this.hasMic) return this.unlock();
    this.request ??= this.acquireMic().finally(() => {
      this.request = null;
    });
    return this.request;
  }

  async acquireMic() {
    await this.unlock();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const [track] = stream.getAudioTracks();
    try {
      if (this.closed || !track || this.id === 2)
        throw new Error(MICROPHONE_ERROR);
      track.enabled = false;
      this.stream = stream;
      track.onended = () => this.fail(MICROPHONE_ERROR);
      // iOS can suspend Web Audio while the input device changes.
      await this.ctx.resume();
      if (this.closed || track.readyState !== "live")
        throw new Error(MICROPHONE_ERROR);
      this.input = this.ctx.createMediaStreamSource(stream);
      if (this.allowChat) {
        this.talk = this.processor("talk");
        this.talk.port.onmessage = ({ data }) => {
          if (this.talking) this.send(1 - this.id, data);
        };
      }
      this.track = track;
      this.update();
    } catch (error) {
      stream.getTracks().forEach((item) => item.stop());
      this.dispose("talk");
      this.dispose("booth");
      this.input?.disconnect();
      this.stream = null;
      this.track = null;
      throw error;
    }
  }

  processor(name) {
    const node = new AudioWorkletNode(this.ctx, name, {
      outputChannelCount: [1],
    });
    node.onprocessorerror = () =>
      this.fail("音声処理が停止しました。再度お試しください。");
    this.input?.connect(node);
    node.connect(this.output);
    if (name === "booth" && this.config) node.port.postMessage(this.config);
    return node;
  }

  dispose(name) {
    const node = this[name];
    if (!node) return;
    node.port.onmessage = null;
    node.port.close();
    node.onprocessorerror = null;
    this.input?.disconnect(node);
    node.disconnect();
    this[name] = null;
  }

  setMuted(muted) {
    this.muted = !!muted;
    this.update();
  }

  isPeerMuted(id) {
    return this.mutedPeers.has(id);
  }

  setPeerMuted(id, muted) {
    if (this.closed || id === this.id || (id !== 0 && id !== 1)) return;
    if (muted) {
      this.mutedPeers.add(id);
      // Stop both the current packet and any already queued for this MC.
      this.stopPlayback(id);
    } else this.mutedPeers.delete(id);
    this.sequence?.port.postMessage({ silentPeers: this.silentPeers });
    this.update();
  }

  get silentPeers() {
    return Number(this.isPeerMuted(0)) + 2 * Number(this.isPeerMuted(1));
  }

  setVolume(volume) {
    if (!Number.isFinite(volume)) return;
    this.volume = clamp(volume);
    if (this.output && !document.hidden) this.output.gain.value = this.volume;
  }

  update() {
    if (this.closed) return;
    if (this.output) this.output.gain.value = document.hidden ? 0 : this.volume;
    const talking = this.talking;
    // The worklet gates each sample, including the brief hardware warm-up.
    if (this.hasMic) {
      this.track.enabled =
        talking ||
        ((this.flow ? this.inputActive : this.mine) &&
          this.start != null &&
          !this.finished &&
          this.connected &&
          !this.muted);
    }
    if (this.talk && this.sending !== talking) {
      this.sending = talking;
      this.talk.port.postMessage(talking);
    }
    const status = [
      this.connected,
      this.retryable,
      this.reconnecting,
      this.hasMic,
      talking,
      this.muted,
      this.isPeerMuted(0),
      this.isPeerMuted(1),
      document.hidden,
    ].join();
    if (status === this.status) return;
    this.status = status;
    this.changed();
  }

  room(id, judged, ice = []) {
    if (this.closed) return;
    this.id = id;
    if (!judged) this.drop(2);
    for (let other = 0; other < (judged ? 3 : 2); other++) {
      if (other === id || this.links.has(other)) continue;
      this.connect(other, ice[other] === true);
    }
    this.watchdog ??= setInterval(() => this.check(), 500);
    this.update();
  }

  connect(other, modern, generation = 0) {
    this.drop(other);
    const link = new VoiceLink({
      other,
      offerer: this.id < other,
      modern,
      generation,
      relayServers: this.relayServers,
      signal: this.signal,
      play: (from, data) => this.play(from, data),
      changed: () => {
        if (this.links.get(other) !== link) return;
        if (this.open(other)) {
          link.since = performance.now();
          link.opened = true;
          link.retryable = false;
        }
        this.update();
      },
    });
    this.links.set(other, link);
    this.update();
    return link;
  }

  // Recreate both ends, including on WebKit versions that don't implement
  // restartIce(). The answerer can ask for a restart but never sends offers.
  retry(link = this.opponent, requested = false) {
    if (!link?.modern || this.closed || (!requested && this.open(link.other)))
      return;
    if (this.state === "turn" && this.id !== 2 && link.other !== 2) return;
    if (link.offerer) this.connect(link.other, true, link.generation + 1);
    else {
      link.since = performance.now();
      link.retryable = false;
      link.signal({ type: "retry" });
      this.update();
    }
  }

  receive(from, message) {
    let link = this.links.get(from);
    if (!link || !message || this.closed) return;
    if (link.modern) {
      const n = message.generation;
      if (!Number.isSafeInteger(n) || n < 0) return;
      if (message.type === "retry") {
        // The previous offer may not have made it as far as signalling.
        if (
          link.offerer &&
          performance.now() - link.created >= 4000 &&
          (n === link.generation || (n < link.generation && !this.open(from)))
        )
          this.retry(link, true);
        return;
      }
      if (n < link.generation) return;
      if (n > link.generation) {
        if (
          link.offerer ||
          message.type !== "offer" ||
          typeof message.sdp !== "string" ||
          (this.state === "turn" && this.id !== 2 && from !== 2)
        )
          return;
        link = this.connect(from, true, n);
      }
    }
    return link.receive(message);
  }

  drop(other) {
    const link = this.links.get(other);
    if (!link) return;
    this.links.delete(other);
    link.close();
  }

  check() {
    if (this.closed || document.hidden) return;
    const now = performance.now();
    for (const link of this.links.values()) {
      if (this.open(link.other)) {
        link.opened = true;
        link.since = now;
        continue;
      }
      const age = now - link.since;
      const joining =
        link.modern &&
        (this.state !== "turn" || this.id === 2 || link.other === 2);
      if (
        joining &&
        (link.generation === 0 || link.opened) &&
        link.offerer &&
        (age >= 9000 || ((link.failed || link.opened) && age >= 2500))
      ) {
        this.retry(link);
        continue;
      }
      // A judge's failed link never ends the MCs' battle.
      if (link.other === 2) continue;
      if (joining && this.id !== 2) {
        if (age > 90000) return this.fail(CONNECT_ERROR);
        if (
          !link.retryable &&
          (age >= (link.generation ? 9000 : 13000) ||
            (link.generation && link.failed && age >= 3000))
        ) {
          link.retryable = true;
          this.update();
        }
      } else if (age > (link.opened ? 5000 : 20000)) {
        return this.fail(link.opened ? NETWORK_ERROR : CONNECT_ERROR);
      }
    }
    if (
      this.flow &&
      !this.finished &&
      this.sequence &&
      Math.abs(
        now - this.wallStart - (this.ctx.currentTime - this.start) * 1000,
      ) > 700
    )
      return this.fail("再生の同期が外れました。もう一度お試しください。");
    if (this.state === "turn" && !this.finished && now - this.lastAudio > 5000)
      this.fail(NETWORK_ERROR);
  }

  mode(state, index = -1, delayMs = 0, flow = false) {
    // Chat is strictly opt-in for the two MCs in an invitation room.
    if (state === "chat" && (!this.allowChat || this.id === 2))
      state = "silent";
    if (state !== "turn") index = -1;
    if (this.closed || (state === this.state && this.index === index)) return;
    clearTimeout(this.timer);
    this.stopPlayback();
    if (this.mine && !this.finished) this.dispose("booth");
    this.dispose("sequence");
    this.flow = state === "turn" && flow;
    this.inputActive = false;
    this.state = state;
    this.index = index;
    this.start = null;
    this.finished = false;
    if (state === "turn") {
      if (index === 0) {
        this.match = (this.match + 1) & 0x7fff;
        this.heard.fill(0);
      }
      if (this.flow) return this.scheduleBattle(delayMs);
      const delay = Math.max(0, delayMs);
      this.lastAudio = performance.now() + delay;
      if (this.mine) {
        if (!this.hasMic) return this.fail(MICROPHONE_ERROR);
        if (!this.config) return this.fail("ビートを読み込めませんでした。");
        this.timer = setTimeout(() => this.perform(), delay);
      }
    }
    this.update();
  }

  scheduleBattle(delayMs) {
    if (this.id !== 2 && !this.hasMic) return this.fail(MICROPHONE_ERROR);
    // Give the judge a small playout buffer so the first syllable can arrive
    // before the local beat starts. MCs always start on the same downbeat.
    const delay = delayMs + (this.id === 2 ? 240 : 0);
    this.wallStart = performance.now() + delay;
    this.start = this.ctx.currentTime + delay / 1000;
    this.lastAudio = this.wallStart + 240000 / this.beat.bpm;
    this.nextVoice = [0, 0, 0, 0];
    this.update();
    const begin = () => {
      if (!this.flow || this.closed) return;
      if (!this.config) return this.fail("ビートを読み込めませんでした。");
      const node = (this.sequence = this.processor("sequence"));
      node.port.onmessage = ({ data }) => {
        if (this.closed || node !== this.sequence || this.finished) return;
        if (data === "done") {
          this.inputActive = false;
          this.finished = true;
        } else if (data.pcm) {
          if (data.turn !== this.index || !this.mine || !this.connected) return;
          if (this.muted) data.pcm.fill(0);
          if (this.send(1 - this.id, data.pcm))
            this.lastAudio = performance.now();
          if (this.links.has(2)) this.send(2, data.pcm);
          return;
        } else if (data.warm != null) {
          this.inputActive = this.id === data.warm % 2;
        } else {
          this.index = data.turn;
          this.inputActive = this.mine;
        }
        this.update();
      };
      node.port.postMessage({
        ...this.config,
        role: this.id,
        start: this.start,
        turns: 4,
        silentPeers: this.silentPeers,
      });
    };
    // A judge can enter just as the second MC taps Ready.
    if (this.loading) this.loading.then(begin, () => {});
    else begin();
  }

  perform() {
    if (!this.mine || this.closed) return;
    this.booth ??= this.processor("booth");
    this.start = this.ctx.currentTime;
    this.update();
    this.booth.port.onmessage = ({ data }) => {
      if (this.closed || !this.mine || this.finished) return;
      if (data === "done") {
        this.finished = true;
        this.update();
        // Give the listener's playout buffer time for the last syllable.
        this.timer = setTimeout(() => this.done(), 250);
        return;
      }
      if (document.hidden) return;
      if (this.send(1 - this.id, data)) this.lastAudio = performance.now();
      if (this.links.has(2)) this.send(2, data);
    };
    this.booth.port.postMessage("go");
  }

  send(to, pcm) {
    if (this.closed || document.hidden || !this.open(to)) return false;
    if (this.state === "chat") {
      if (!this.talking || to !== 1 - this.id) return false;
    } else if (!this.mine || this.start == null || this.finished) return false;
    const { pipe } = this.links.get(to);
    if (pipe.bufferedAmount > PACKET_BYTES * 8) return false;
    if (this.flow) {
      const time = (performance.now() - this.wallStart) / 1000;
      const start = ((4 + this.index * 32) * 60) / this.beat.bpm;
      if (time < start - 0.05 || time > start + 1920 / this.beat.bpm + 0.2)
        return false;
    }
    const frame = new Int16Array(SAMPLES + 2);
    frame[0] = this.match;
    frame[1] = this.index + 1;
    frame.set(pcm, 2);
    try {
      pipe.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  play(from, data) {
    if (
      this.closed ||
      document.hidden ||
      this.ctx?.state !== "running" ||
      !(data instanceof ArrayBuffer) ||
      data.byteLength !== PACKET_BYTES
    )
      return;
    const frame = new Int16Array(data);
    if (frame[0] !== this.match) return;
    if (this.flow) return this.playVoice(from, frame);
    if (frame[1] !== this.index + 1) return;
    if (this.state === "chat") {
      if (!this.allowChat || this.id === 2 || from !== 1 - this.id) return;
    } else if (this.state !== "turn" || from !== this.index % 2) return;
    const now = this.ctx.currentTime;
    if (this.isPeerMuted(from)) {
      // Keep time and transport health without playing or counting a muted
      // MC's mixed audio towards the judge's listening requirement.
      if (this.state === "turn") {
        this.start ??= now + 0.12;
        this.lastAudio = performance.now();
      }
      return;
    }
    // Bound the playout queue on jitter and reject a flood of late packets.
    if (this.next > now + 0.5) return;
    if (this.next < now || !this.next) this.next = now + 0.12;
    const buffer = this.ctx.createBuffer(1, SAMPLES, RATE);
    const channel = buffer.getChannelData(0);
    let audible = false;
    for (let i = 0; i < SAMPLES; i++) {
      const value = frame[i + 2];
      channel[i] = value / 32768;
      if (Math.abs(value) > 16) audible = true;
    }
    if (this.state === "turn") {
      if (this.start == null) this.start = this.next;
      if (audible) this.lastAudio = performance.now();
      this.heard[this.index]++;
    }
    this.enqueue(buffer, from, this.next);
    this.next += buffer.duration;
  }

  enqueue(buffer, from, start) {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output);
    this.sources.set(source, from);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
    };
    source.start(start);
  }

  playVoice(from, frame) {
    const turn = frame[1] - 1;
    if (turn < 0 || turn > 3 || from !== turn % 2 || from === this.id) return;
    const now = this.ctx.currentTime;
    const at = this.start + ((4 + turn * 32) * 60) / this.beat.bpm;
    const end = at + 1920 / this.beat.bpm;
    // Allow the tail of the previous MC's already captured voice to arrive.
    // Do not let late audio shift the beat or delay the next MC.
    if (now < at - (this.id === 2 ? 0.32 : 0.08) || now > end + 0.32) return;
    this.lastAudio = performance.now();
    if (this.isPeerMuted(from)) return;
    const when = Math.max(at, this.nextVoice[turn] || 0, now + 0.006);
    if (when > now + 0.36 || when > end + 0.32) return;
    const first = !this.nextVoice[turn] || this.nextVoice[turn] < now;
    const start = first ? Math.max(when, now + 0.035) : when;
    this.nextVoice[turn] = start + SAMPLES / RATE;
    this.heard[turn]++;
    const buffer = this.ctx.createBuffer(1, SAMPLES, RATE);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < SAMPLES; i++) samples[i] = frame[i + 2] / 32768;
    this.enqueue(buffer, from, start);
  }

  stopPlayback(from) {
    for (const [source, sender] of this.sources) {
      if (from !== undefined && sender !== from) continue;
      source.onended = null;
      source.stop();
      source.disconnect();
      this.sources.delete(source);
    }
    if (!this.sources.size) this.next = 0;
  }

  fail(text) {
    if (this.closed) return;
    this.close();
    this.error(text);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.fetchBeat?.abort();
    this.config = null;
    document.removeEventListener("visibilitychange", this.visibility);
    clearInterval(this.watchdog);
    clearTimeout(this.timer);
    this.stopPlayback();
    for (const id of this.links.keys()) this.drop(id);
    this.stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.enabled = false;
      track.stop();
    });
    this.dispose("talk");
    this.dispose("booth");
    this.dispose("sequence");
    this.input?.disconnect();
    this.output?.disconnect();
    if (this.ctx) {
      this.ctx.onstatechange = null;
      this.ctx.close().catch(() => {});
    }
    this.state = "silent";
  }
}
