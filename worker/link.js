export class MatchLink {
  constructor(consent) {
    this.consent = consent;
    this.sid = crypto.randomUUID().replaceAll("-", "");
    this.readyState = 1;
    this.bufferedAmount = Infinity;
    this.queue = [];
    this.ack = 0;
    this.seq = 0;
    this.last = Date.now();
    this.clockSamples = [];
    queueMicrotask(() => this.onopen());
  }
  syncClock(sent, received, server) {
    // A delayed response must not move the downbeat. Use a recent low-RTT
    // sample and discard it after a few polls, even if it was exceptionally fast.
    const sample = {
      rtt: received - sent,
      offset: server - (sent + received) / 2,
    };
    this.clockSamples.push(sample);
    if (this.clockSamples.length > 8) this.clockSamples.shift();
    this.offset = this.clockSamples.reduce((best, s) =>
      s.rtt <= best.rtt ? s : best,
    ).offset;
  }
  send(msg) {
    if (typeof msg === "string" && this.readyState === 1) {
      this.queue.push(msg);
      clearTimeout(this.timer);
      this.poll();
    }
  }
  forfeit() {
    this.close("forfeit");
  }
  close(reason = "bye") {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    clearTimeout(this.timer);
    this.request(
      { cmds: [reason], ack: this.ack, seq: this.seq + 1 },
      true,
    ).catch(() => {});
  }
  async request(batch, keepalive = false) {
    const res = await fetch("/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sid: this.sid,
        ...batch,
        ...(batch.seq === 1 ? { consent: this.consent, flow: 1 } : {}),
      }),
      keepalive,
      signal: keepalive ? undefined : AbortSignal.timeout(8000),
    });
    if (!res.ok) throw Error("offline");
    return res.json();
  }
  async poll() {
    if (this.busy || this.readyState !== 1) return;
    this.busy = true;
    let delay = 850;
    try {
      this.batch ??= {
        cmds: this.queue.splice(0, 12),
        ack: this.ack,
        seq: ++this.seq,
      };
      const t = Date.now(),
        msg = await this.request(this.batch);
      this.batch = null;
      this.last = Date.now();
      if (this.readyState !== 1) return;
      if (msg.code) {
        this.readyState = 3;
        return this.onclose({ code: msg.code });
      }

      if (msg.blocked)
        return this.onmessage({
          data: JSON.stringify({ type: "blocked", receipt: msg.receipt }),
        });
      this.syncClock(t, this.last, msg.now);
      delay = msg.active ? 570 : 1400;
      for (const [n, data] of msg.events) {
        if (n <= this.ack) continue;
        this.ack = n;
        this.onmessage({ data });
      }
    } catch {
      delay = 1350;
      if (Date.now() - this.last > 24000) {
        this.close();
        this.onclose({ code: 4002 });
      }
    } finally {
      this.busy = false;
      if (this.readyState === 1)
        this.timer = setTimeout(
          () => this.poll(),
          this.queue.length && !this.batch ? 10 : delay + Math.random() * 130,
        );
    }
  }
}
