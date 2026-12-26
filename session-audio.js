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

function waitForCandidates(peer) {
  if (peer.iceGatheringState === "complete") return;
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      peer.onicegatheringstatechange = null;
      resolve();
    };
    const timer = setTimeout(finish, 3000);
    peer.onicegatheringstatechange = () => {
      if (peer.iceGatheringState === "complete") finish();
    };
  });
}

export class BattleAudio {
  constructor({
    signal,
    done,
    error,
    changed,
    volume = 0.8,
    allowChat = false,
  }) {
    this.signal = signal;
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
    this.match = 0;
    this.beat = builtin;
    this.config = { config: true, bpm: builtin.bpm };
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
      link?.pipe.readyState === "open" &&
      !["disconnected", "failed", "closed"].includes(link.peer.connectionState)
    );
  }
  get connected() {
    if (this.closed || document.hidden || this.id < 0) return false;
    return this.id === 2
      ? this.open(0) && this.open(1)
      : this.open(1 - this.id);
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
            (36 * 60) / this.beat.bpm,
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
      if (this.config || this.id === 2) return;
    }
    if (this.state === "turn")
      throw new Error("試合中はビートを変更できません。");
    this.fetchBeat?.abort();
    this.beat = beat;
    this.config = null;
    // Judges hear the mixed stream and only need the tempo for the clock.
    if (this.id === 2) return;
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
      this.booth = this.processor("booth");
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
    this.input.connect(node);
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
    this.input.disconnect(node);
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
    this.update();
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
    // Booth gates the voice until beat five. Keep the input live during its
    // count-in so iOS can warm up the microphone before the first bar.
    if (this.hasMic) {
      this.track.enabled =
        talking ||
        (this.mine &&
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

  room(id, judged) {
    if (this.closed) return;
    this.id = id;
    if (!judged) this.drop(2);
    for (let other = 0; other < (judged ? 3 : 2); other++) {
      if (other === id || this.links.has(other)) continue;
      try {
        this.connect(other);
      } catch {
        if (other !== 2) return this.fail(CONNECT_ERROR);
      }
    }
    this.watchdog ??= setInterval(() => this.check(), 500);
    this.update();
  }

  connect(other) {
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(
      location.hostname,
    );
    const peer = new RTCPeerConnection({
      iceServers: local ? [] : [{ urls: "stun:stun.l.google.com:19302" }],
    });
    const pipe = peer.createDataChannel("audio", {
      negotiated: true,
      id: 0,
      ordered: true,
      maxRetransmits: 2,
    });
    const link = { peer, pipe, other, since: performance.now() };
    this.links.set(other, link);
    pipe.binaryType = "arraybuffer";
    pipe.onmessage = ({ data }) => this.play(other, data);
    pipe.onopen =
      pipe.onclose =
      peer.onconnectionstatechange =
        () => {
          if (this.open(other)) link.opened = true;
          this.update();
        };
    // The lower-numbered participant always offers, avoiding simultaneous offers.
    if (this.id < other)
      this.describe(link, true).catch(() => this.negotiationFailed(link));
  }

  async describe(link, offer) {
    const { peer, other } = link;
    const local = offer ? await peer.createOffer() : await peer.createAnswer();
    await peer.setLocalDescription(local);
    await waitForCandidates(peer);
    if (this.links.get(other) !== link) return;
    const { type, sdp } = peer.localDescription;
    this.signal(other, { type, sdp });
  }

  async receive(from, description) {
    const link = this.links.get(from);
    if (
      !link ||
      link.received ||
      description?.type !== (from < this.id ? "offer" : "answer") ||
      typeof description.sdp !== "string"
    )
      return;
    link.received = true;
    try {
      await link.peer.setRemoteDescription(description);
      if (from < this.id && this.links.get(from) === link)
        await this.describe(link, false);
    } catch {
      this.negotiationFailed(link);
    }
  }

  negotiationFailed(link) {
    if (link.other !== 2 && this.links.get(link.other) === link)
      this.fail(CONNECT_ERROR);
  }

  drop(other) {
    const link = this.links.get(other);
    if (!link) return;
    this.links.delete(other);
    link.pipe.onmessage = link.pipe.onopen = link.pipe.onclose = null;
    link.peer.onconnectionstatechange = null;
    link.pipe.close();
    link.peer.close();
  }

  check() {
    if (this.closed || document.hidden) return;
    const now = performance.now();
    for (const link of this.links.values()) {
      // A missing judge never ends the MCs' match. The judge checks both links.
      if (link.other === 2) continue;
      if (this.open(link.other)) {
        link.opened = true;
        link.since = now;
      } else if (now - link.since > (link.opened ? 5000 : 20000)) {
        return this.fail(link.opened ? NETWORK_ERROR : CONNECT_ERROR);
      }
    }
    if (this.state === "turn" && !this.finished && now - this.lastAudio > 5000)
      this.fail(NETWORK_ERROR);
  }

  mode(state, index = -1, delayMs = 0) {
    // Chat is strictly opt-in for the two MCs in an invitation room.
    if (state === "chat" && (!this.allowChat || this.id === 2))
      state = "silent";
    if (state !== "turn") index = -1;
    if (this.closed || (state === this.state && this.index === index)) return;
    clearTimeout(this.timer);
    this.stopPlayback();
    if (this.mine && !this.finished) this.dispose("booth");
    this.state = state;
    this.index = index;
    this.start = null;
    this.finished = false;
    if (state === "turn") {
      if (index === 0) {
        this.match = (this.match + 1) & 0x7fff;
        this.heard.fill(0);
      }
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
    if (frame[0] !== this.match || frame[1] !== this.index + 1) return;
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
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output);
    this.sources.set(source, from);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
    };
    source.start(this.next);
    this.next += buffer.duration;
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
    this.input?.disconnect();
    this.output?.disconnect();
    if (this.ctx) {
      this.ctx.onstatechange = null;
      this.ctx.close().catch(() => {});
    }
    this.state = "silent";
  }
}
