// Only for TEST_WEBKIT=1. With no STUN, WebKit may advertise only mDNS
// hostnames that a second WebKit context on the same Mac cannot resolve.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";

export async function loopbackStun(origin) {
  assert.equal(process.env.TEST_WEBKIT, "1");
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const delay = Number(process.env.STUN_DELAY_MS ?? 0);
  assert.ok(Number.isSafeInteger(delay) && delay >= 0 && delay <= 30000);
  const failFirst = process.env.STUN_FAIL_FIRST === "1";
  const pending = new Set();
  const udp = createSocket("udp4");
  let bindings = 0;
  udp.on("message", (request, src) => {
    // RFC 5389 IPv4 Binding only. Reply to the local source port, never relay.
    if (
      src.address !== "127.0.0.1" ||
      request.length < 20 ||
      request.readUInt16BE(0) !== 0x0001 ||
      request.readUInt16BE(2) !== request.length - 20 ||
      request.readUInt32BE(4) !== 0x2112a442
    )
      return;
    const reply = Buffer.alloc(32);
    reply.writeUInt16BE(0x0101, 0); // Binding success
    reply.writeUInt16BE(12, 2);
    request.copy(reply, 4, 4, 20); // Magic cookie and transaction ID
    reply.writeUInt16BE(0x0020, 20); // XOR-MAPPED-ADDRESS
    reply.writeUInt16BE(8, 22);
    reply.writeUInt16BE(1, 24); // IPv4
    reply.writeUInt16BE(src.port ^ 0x2112, 26);
    reply.writeUInt32BE(0x7f000001 ^ 0x2112a442, 28);
    const send = () => {
      udp.send(reply, src.port, "127.0.0.1");
      bindings++;
    };
    if (!delay) return send();
    const timer = setTimeout(() => {
      pending.delete(timer);
      send();
    }, delay);
    pending.add(timer);
  });
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");
  // Keep the failed attempt on a separate socket. Retransmissions from the
  // original peer must never see a success meant for its replacement.
  let dropped = 0;
  const silent = failFirst ? createSocket("udp4") : null;
  if (silent) {
    silent.on("message", () => dropped++);
    silent.bind(0, "127.0.0.1");
    await once(silent, "listening");
  }
  return {
    async install(page, kind) {
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      await page.addInitScript(
        ({ origin, port, silentPort, inspect }) => {
          const local = (config = {}, target) => {
            if (location.origin !== origin || config.iceServers?.length)
              throw new Error("WebKit test requires local-only ICE");
            return {
              ...config,
              iceServers: [{ urls: "stun:127.0.0.1:" + target }],
            };
          };
          const peers = [];
          if (inspect) window.stunPeers = peers;
          window.RTCPeerConnection = class extends RTCPeerConnection {
            constructor(config) {
              // The MCs create their mutual link before the judge link.
              super(
                local(config, silentPort && !peers.length ? silentPort : port),
              );
              if (inspect) peers.push(this);
            }
            setConfiguration(config) {
              const failed = silentPort && this === peers[0];
              super.setConfiguration(local(config, failed ? silentPort : port));
            }
          };
        },
        {
          origin,
          port: udp.address().port,
          silentPort: kind === "match" ? silent?.address().port : undefined,
          inspect: kind === "match" && (delay > 0 || failFirst),
        },
      );
    },
    async verify(a, b) {
      assert.ok(bindings > 0, "No WebKit loopback STUN requests");
      if (failFirst) {
        assert.ok(dropped > 0, "No STUN requests reached the silent socket");
        for (const p of [a, b]) {
          assert.ok(
            await p.evaluate(
              () =>
                window.stunPeers.length >= 3 &&
                window.stunPeers[0].connectionState === "closed",
            ),
            "Expected a new MC connection after the silent STUN attempt",
          );
        }
        console.log("WebKit retried after an unanswered STUN attempt");
      }
      if (delay && !failFirst) {
        // WebKit may record one side as peer-reflexive. The other side
        // must have selected a remote candidate from a delayed STUN reply.
        const selected = await Promise.all(
          [a, b].map((p) =>
            p.evaluate(async () => {
              const stats = await window.stunPeers[0].getStats();
              return [...stats.values()].some(
                (pair) =>
                  pair.type === "candidate-pair" &&
                  pair.nominated &&
                  pair.state === "succeeded" &&
                  stats.get(pair.remoteCandidateId)?.candidateType === "srflx",
              );
            }),
          ),
        );
        assert.ok(selected.some(Boolean), "The MCs did not use delayed STUN");
        console.log("WebKit selected a STUN candidate delayed by", delay, "ms");
      }
    },
    close() {
      for (const timer of pending) clearTimeout(timer);
      silent?.close();
      udp.close();
    },
  };
}
