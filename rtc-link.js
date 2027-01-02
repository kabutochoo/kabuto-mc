// One attempt per peer. Only the lower-numbered seat starts an offer. A
// replacement gets a new generation so late answers/ICE cannot cross over.
const direct = () =>
  ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
    ? []
    : [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun.cloudflare.com:3478" },
      ];

export class VoiceLink {
  constructor({
    other,
    offerer,
    modern,
    generation,
    relayServers,
    signal,
    changed,
    play,
  }) {
    this.other = other;
    this.offerer = offerer;
    this.modern = modern;
    this.generation = generation;
    this.signal = (msg) => {
      if (!this.closed) signal(other, modern ? { ...msg, generation } : msg);
    };
    this.since = this.created = performance.now();
    this.play = play;
    this.changed = changed;
    this.pending = [];
    this.outgoing = [];
    // The session may deliver an offer while /ice is still in flight. Keep
    // local setup, remote descriptions and subsequent candidates in order.
    this.enqueue(() => this.start(relayServers));
  }

  enqueue(work) {
    this.queue = Promise.resolve(this.queue)
      .then(() => {
        if (!this.closed && !this.failed) return work();
      })
      .catch(() => {
        if (this.closed) return;
        this.failed = true;
        this.changed();
      });
    return this.queue;
  }

  async start(relayServers) {
    const relays = await relayServers();
    if (this.closed) return;
    const servers = direct();
    let peer;
    try {
      peer = new RTCPeerConnection({ iceServers: [...servers, ...relays] });
    } catch (error) {
      // An unsupported TURN URL must never disable a working direct route.
      if (!relays.length) throw error;
      peer = new RTCPeerConnection({ iceServers: servers });
    }
    this.peer = peer;
    const pipe = (this.pipe = peer.createDataChannel("audio", {
      negotiated: true,
      id: 0,
      ordered: true,
      maxRetransmits: 2,
    }));
    pipe.binaryType = "arraybuffer";
    pipe.onmessage = ({ data }) => this.play(this.other, data);
    pipe.onopen =
      pipe.onclose =
      peer.onconnectionstatechange =
      peer.oniceconnectionstatechange =
        this.changed;
    if (this.modern) {
      peer.onicecandidate = ({ candidate }) => {
        if (!candidate?.candidate) return this.flush();
        const { candidate: value, sdpMid, sdpMLineIndex } = candidate;
        this.outgoing.push({ candidate: value, sdpMid, sdpMLineIndex });
        this.flushTimer ??= setTimeout(() => this.flush(), 100);
      };
    }
    if (this.offerer) await this.describe();
  }

  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.closed || !this.sent) return;
    const fresh = this.outgoing
      .splice(0)
      .filter((item) => !this.sent.includes(item.candidate));
    while (fresh.length)
      this.signal({ type: "ice", candidates: fresh.splice(0, 8) });
  }

  async describe() {
    const peer = this.peer;
    const local = this.offerer
      ? await peer.createOffer()
      : await peer.createAnswer();
    if (this.closed) return;
    await peer.setLocalDescription(local);
    if (this.closed) return;
    // Older clients only consume one SDP. New peers start checking right
    // away and accept candidates even after a slow STUN/TURN response.
    if (!this.modern && peer.iceGatheringState !== "complete") {
      await new Promise((resolve) => {
        this.endGathering = () => {
          clearTimeout(timer);
          peer.onicegatheringstatechange = null;
          this.endGathering = null;
          resolve();
        };
        const timer = setTimeout(this.endGathering, 4000);
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === "complete") this.endGathering();
        };
      });
    }
    if (this.closed) return;
    const { type, sdp } = peer.localDescription;
    this.signal({ type, sdp });
    this.sent = sdp;
    this.flush();
  }

  receive(message) {
    return this.enqueue(async () => {
      const { type, sdp, candidates } = message;
      if (type === "ice" && this.modern && Array.isArray(candidates)) {
        for (const item of candidates.slice(0, 8)) {
          if (this.pending.length >= 48) break;
          if (
            typeof item?.candidate === "string" &&
            item.candidate.startsWith("candidate:")
          )
            this.pending.push(item);
        }
      } else if (
        !this.received &&
        type === (this.offerer ? "answer" : "offer") &&
        typeof sdp === "string"
      ) {
        await this.peer.setRemoteDescription({ type, sdp });
        this.received = true;
        if (!this.offerer && !this.closed) await this.describe();
      }
      if (!this.received) return;
      for (const item of this.pending.splice(0)) {
        if (this.closed) return;
        // One unreachable interface must not discard the remaining routes.
        try {
          await this.peer.addIceCandidate(item);
        } catch {}
      }
    });
  }

  close() {
    this.closed = true;
    clearTimeout(this.flushTimer);
    this.endGathering?.();
    const { pipe, peer } = this;
    if (pipe) {
      pipe.onmessage = pipe.onopen = pipe.onclose = null;
      pipe.close();
    }
    if (peer) {
      peer.onconnectionstatechange =
        peer.oniceconnectionstatechange =
        peer.onicecandidate =
          null;
      peer.close();
    }
  }
}
