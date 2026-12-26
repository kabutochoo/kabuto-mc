// Only for TEST_WEBKIT=1. With no STUN, WebKit may advertise only mDNS
// hostnames that a second WebKit context on the same Mac cannot resolve.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";

export async function loopbackStun(origin) {
  assert.equal(process.env.TEST_WEBKIT, "1");
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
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
    udp.send(reply, src.port, "127.0.0.1");
    bindings++;
  });
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");
  return {
    get bindings() {
      return bindings;
    },
    async install(page) {
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      await page.addInitScript(
        ({ origin, port }) => {
          const local = (config = {}) => {
            if (location.origin !== origin || config.iceServers?.length)
              throw new Error("WebKit test requires local-only ICE");
            return {
              ...config,
              iceServers: [{ urls: "stun:127.0.0.1:" + port }],
            };
          };
          window.RTCPeerConnection = class extends RTCPeerConnection {
            constructor(config) {
              super(local(config));
            }
            setConfiguration(config) {
              super.setConfiguration(local(config));
            }
          };
        },
        { origin, port: udp.address().port },
      );
    },
    close() {
      udp.close();
    },
  };
}
