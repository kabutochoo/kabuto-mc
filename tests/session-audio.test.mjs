// Test the same browser module as the app without real devices, ICE or network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

const {
  outputFiles: [module],
} = await build({
  entryPoints: ["session-audio.js"],
  format: "iife",
  globalName: "session",
  bundle: true,
  write: false,
});
const load = new Function(
  "document",
  "navigator",
  "AudioContext",
  "AudioWorkletNode",
  module.text + "\nreturn session.BattleAudio;",
);

class Node {
  connect() {}
  disconnect() {
    this.disconnected = true;
  }
}
class Processor extends Node {
  messages = [];
  port = { postMessage: (value) => this.messages.push(value), close() {} };
  emit(data) {
    this.port.onmessage({ data });
  }
}
class Context {
  currentTime = 1;
  state = "running";
  audioWorklet = { async addModule() {} };
  playback = [];
  async resume() {}
  async close() {}
  createGain() {
    return Object.assign(new Node(), { gain: {} });
  }
  createMediaStreamSource() {
    return new Node();
  }
  createBuffer(_, length, rate) {
    return {
      getChannelData: () => new Float32Array(length),
      duration: length / rate,
    };
  }
  createBufferSource() {
    const node = Object.assign(new Node(), {
      start(when) {
        this.startTime = when;
      },
      stop() {
        this.stopped = true;
      },
    });
    this.playback.push(node);
    return node;
  }
}
const pcm = new Int16Array(1200).fill(1000);
function packet(match, turn = -1) {
  const frame = new Int16Array(1202);
  frame.set([match, turn + 1]);
  frame.set(pcm, 2);
  return frame.buffer;
}

async function session(t, id, allowChat) {
  const document = new EventTarget();
  document.hidden = false;
  const visibility = (hidden) => {
    document.hidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const mic = {
    readyState: "live",
    stop() {
      this.readyState = "ended";
    },
  };
  const navigator = {
    mediaDevices: {
      async getUserMedia() {
        return { getTracks: () => [mic], getAudioTracks: () => [mic] };
      },
    },
  };
  const BattleAudio = load(document, navigator, Context, Processor);
  const audio = new BattleAudio({
    allowChat,
    changed() {},
    done() {},
    error: (text) => assert.fail(text),
  });
  t.after(() => audio.close());
  await audio.unlock();
  audio.id = id;
  const sent = [];
  for (const to of [0, 1, 2]) {
    if (to === id || (allowChat && to === 2)) continue;
    audio.links.set(to, {
      peer: { connectionState: "connected", close() {} },
      pipe: {
        readyState: "open",
        bufferedAmount: 0,
        close() {},
        send: (frame) => sent.push([to, frame[1]]),
      },
    });
  }
  if (id !== 2) await audio.microphone();
  return { audio, mic, sent, visibility, playback: audio.ctx.playback };
}

test("Public battles never send or play chat, including after a turn", async (t) => {
  const { audio, mic, sent, visibility, playback } = await session(t, 0);
  assert(!audio.talk);
  audio.mode("chat"); // An accidental UI request must not open a public call.
  assert.equal(audio.talking, false);
  assert.equal(mic.enabled, false);
  assert.equal(audio.send(1, pcm), false);
  audio.play(1, packet(0));
  assert.equal(playback.length, 0);

  audio.mode("turn", 0);
  await delay(5);
  assert.equal(mic.enabled, true);
  audio.booth.emit(pcm);
  assert.deepEqual(sent, [
    [1, 1],
    [2, 1],
  ]);
  visibility(true);
  assert.equal(mic.enabled, false);
  audio.booth.emit(pcm);
  assert.equal(sent.length, 2);
  visibility(false);
  assert.equal(mic.enabled, true);
  audio.booth.emit("done");
  assert.equal(mic.enabled, false);
  audio.mode("chat");
  audio.play(1, packet(1));
  assert.equal(playback.length, 0);
  assert.equal(audio.send(1, pcm), false);
  assert.equal(mic.enabled, false);
});

test("Invitation chat obeys independent local and remote mute and visibility", async (t) => {
  const { audio, mic, sent, visibility, playback } = await session(t, 1, true);
  audio.mode("chat");
  assert.equal(audio.talking, true);
  audio.play(0, packet(0));
  audio.play(0, packet(0));
  assert.equal(playback.length, 2);
  audio.setPeerMuted(0, true);
  assert(audio.isPeerMuted(0));
  assert(playback.every((node) => node.stopped && node.disconnected));
  audio.play(0, packet(0));
  assert.equal(playback.length, 2);
  audio.talk.emit(pcm);
  assert.deepEqual(sent, [[0, 0]]);
  audio.setMuted(true);
  audio.setPeerMuted(0, false);
  assert.equal(mic.enabled, false);
  audio.play(0, packet(0));
  assert.equal(playback.length, 3);
  audio.talk.emit(pcm);
  assert.equal(sent.length, 1);
  audio.setMuted(false);
  visibility(true);
  assert.equal(mic.enabled, false);
  assert.equal(audio.talk.messages.at(-1), false);
  audio.talk.emit(pcm);
  assert.equal(sent.length, 1);
  assert(playback[2].stopped);
  visibility(false);
  assert.equal(mic.enabled, true);
  assert.equal(audio.talk.messages.at(-1), true);
  audio.mode("turn", 0);
  audio.talk.emit(pcm);
  audio.play(0, packet(1));
  assert.equal(playback.length, 3);
  assert.equal(sent.length, 1);
});

test("Judge mutes only the selected MC, without a timeout or listening credit", async (t) => {
  const { audio, playback } = await session(t, 2);
  audio.setPeerMuted(0, true);
  audio.mode("turn", 0);
  audio.lastAudio = performance.now() - 6000;
  audio.play(0, packet(1, 0));
  audio.ctx.currentTime += 1;
  audio.check();
  assert(audio.elapsed > 0);
  assert.equal(playback.length, 0);
  assert.equal(audio.heard[0], 0);
  audio.mode("turn", 1);
  audio.play(1, packet(1, 1));
  assert.equal(audio.heard[1], 1);
  assert.equal(playback.length, 1);
  audio.setPeerMuted(0, true);
  assert(!playback[0].stopped);
  audio.setPeerMuted(1, true);
  assert(playback[0].stopped);
  audio.play(1, packet(1, 1));
  assert.equal(audio.heard[1], 1);
  audio.setPeerMuted(1, false);
  audio.play(1, packet(1, 1));
  assert.equal(audio.heard[1], 2);
  audio.mode("silent");
  audio.mode("turn", 0);
  audio.play(0, packet(2, 0));
  assert(audio.isPeerMuted(0));
  assert.deepEqual(audio.heard, [0, 0, 0, 0]);
});
