// Only pass on documented Cloudflare TURN transports. STUN is configured by
// the client, and port 53 can cause the entire ICE configuration to be rejected.
const allowed = new Set([
  "turn:turn.cloudflare.com:3478?transport=udp",
  "turn:turn.cloudflare.com:3478?transport=tcp",
  "turns:turn.cloudflare.com:5349?transport=tcp",
  "turn:turn.cloudflare.com:443?transport=udp",
  "turn:turn.cloudflare.com:80?transport=tcp",
  "turns:turn.cloudflare.com:443?transport=tcp",
]);

export function turnConfigured({ TURN_KEY_ID: id, TURN_KEY_API_TOKEN: token }) {
  return (
    typeof id === "string" &&
    /^[a-f0-9]{32}$/i.test(id) &&
    typeof token === "string" &&
    /^[!-~]{20,256}$/.test(token)
  );
}

export async function generateIceServers(env) {
  const { TURN_KEY_ID: id, TURN_KEY_API_TOKEN: token } = env;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    // Do not copy request headers, session IDs or room details into this call.
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`,
      {
        method: "POST",
        // Reject non-2xx below without forwarding the bearer on a redirect.
        // "manual" also works on Workers with older compatibility dates.
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: 900 }),
      },
    );
    if (!response.ok) return [];
    const { iceServers } = await response.json();
    if (!Array.isArray(iceServers)) return [];
    const result = [];
    const seen = new Set();
    for (const server of iceServers) {
      const { urls, username, credential } = server ?? {};
      if (
        ![username, credential].every(
          (value) =>
            typeof value === "string" &&
            /^[!-~]{1,256}$/.test(value) &&
            !value.includes(token) &&
            !value.includes(id),
        )
      )
        continue;
      const safe = [];
      for (const url of Array.isArray(urls) ? urls : [urls]) {
        if (!allowed.has(url) || seen.has(url)) continue;
        safe.push(url);
        seen.add(url);
      }
      if (safe.length) result.push({ urls: safe, username, credential });
    }
    return result;
  } catch {
    // Direct connections remain available on issuer timeout or bad responses.
    // Provider errors may contain secrets and must not be logged or relayed.
    return [];
  } finally {
    clearTimeout(timer);
  }
}
