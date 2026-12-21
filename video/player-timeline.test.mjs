import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const code = html.slice(html.indexOf("const EpisodeTimeline ="), html.indexOf("function startEpisodeTimeline("));
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, start = 0, initial = {}) {
  let now = 1000;
  const buffers = new Map();
  const sent = [], ready = [], fallback = [], removed = [], renewed = [], revoked = [];
  const ranges = { length: 1, start: () => 0, end: () => 80 };
  class Buffer extends EventTarget {
    buffered = ranges;
    appended = [];
    errors = 0;
    updating = false;
    finish() {
      this.updating = true;
      queueMicrotask(() => {
        this.updating = false;
        this.dispatchEvent(new Event("updateend"));
      });
    }
    appendBuffer(data) {
      assert.ok(!this.updating);
      this.appended.push(data[0]);
      if (this.errors) {
        this.errors--;
        throw new DOMException("fixture", "QuotaExceededError");
      }
      this.finish();
    }
    remove(from, to) {
      assert.ok(!this.updating);
      removed.push([from, to]);
      this.finish();
    }
    abort() { this.dispatchEvent(new Event("abort")); }
  }
  class MediaSource extends EventTarget {
    readyState = "open";
    static isTypeSupported(mime) { return /avc1|mp4a/.test(mime); }
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event("sourceopen")));
    }
    addSourceBuffer(mime) {
      const buf = new Buffer();
      const kind = mime.split("/")[0];
      if (initial[kind]) buf.buffered = initial[kind];
      buffers.set(kind, buf);
      return buf;
    }
    endOfStream() { this.readyState = "ended"; }
  }
  const runtime = {
    MediaSource, performance: { now: () => now },
    URL: { createObjectURL: () => "blob:timeline", revokeObjectURL: url => revoked.push(url) },
    setTimeout, clearTimeout,
  };
  const api = runInNewContext(code + "\nEpisodeTimeline", runtime);
  const video = Object.assign(new EventTarget(), {
    paused: false, currentTime: start, buffered: ranges, removeAttribute() {}, load() {}
  });
  const view = api.create(video, "7", {
    send: m => { sent.push(m); return true; },
    attached() {}, inventory() {}, wait() {},
    ready: at => ready.push(at), fallback: (...args) => fallback.push(args),
    renew: (...args) => renewed.push(args),
  });
  const track = kind => ({ track: kind, codec: kind === "audio" ? "mp4a.40.2" : "avc1.64001f", initId: kind + "-init" });
  const base = (at = start, cut = "edit") => view.onDelta("timeline_ready", {
    ...view.identity(), rev: "1", mode: "timeline-v1", positionUs: String(at * 1e6),
    durationUs: "90000000", editId: cut, tracks: [track("video"), track("audio")],
  });
  const fragment = (rev, kind, from, to, init = true, id = kind + "-init") => {
    const entry = {
      ...track(kind), initId: id, fragmentId: "chunk" + rev, startUs: String(from * 1e6),
      endUs: String(to * 1e6), offsetUs: "0", rap: "1", needsInit: init ? "1" : "0",
    };
    const envelope = { ...view.identity(), rev: String(rev), baseRev: String(rev - 1) };
    view.onDelta("timeline_delta", { ...envelope, upsert: [entry] });
    return (type = "media") => view.onMedia({
      ...envelope, track: kind, initId: id, fragmentId: entry.fragmentId,
      kind: "timeline_media", version: "1", type, length: "1",
    }, new Uint8Array([type === "init" ? 0 : rev]));
  };
  const play = async (at = start) => {
    base(at);
    const first = fragment(2, "video", at, at + 2);
    first("init");
    first();
    await flush();
    const audio = fragment(3, "audio", at, at + 2);
    audio("init");
    audio();
    await flush();
  };
  view.begin(start);
  t.after(() => view.dispose());
  return { view, api, sent, ready, fallback, renewed, revoked, removed, buffers, video,
    base, fragment, play, advance(ms) { now += ms; } };
}

test("negotiation, disjoint coverage and independent A/V feedback use the presentation clock", async t => {
  const f = fixture(t);
  assert.equal(f.api.offer(false).timelineModes, undefined);
  assert.deepEqual(Array.from(f.api.offer(true).timelineCodecs), ["avc1","mp4a"]);
  const intervals = { length: 2, start: i => [0,16][i], end: i => [4,20][i] };
  assert.equal(f.api.bufferedAt(intervals, 3), 1);
  assert.equal(f.api.bufferedAt(intervals, 5), 0);
  f.base();
  const video = f.fragment(2, "video", 0, 2);
  video("init");
  video();
  await flush();
  assert.deepEqual(f.ready, []);
  const audio = f.fragment(3, "audio", 0, 2);
  audio("init");
  audio();
  await flush();
  assert.deepEqual(f.ready, [0]);
  assert.equal(f.sent.at(-1).presented, "0");
  f.view.presented(480, 0);
  assert.equal(f.sent.at(-1).height, "480");
  const upgrade = f.fragment(4, "video", 2, 4, true, "high");
  upgrade("init");
  upgrade();
  await flush();
  assert.deepEqual(f.buffers.get("audio").appended, [0,3]);
  assert.equal(f.sent.at(-1).height, "480");
  f.view.presented(1080, 0);
  assert.equal(f.sent.at(-1).height, "1080");
  f.buffers.get("audio").buffered = intervals;
  assert.equal(f.view.jointAhead(3), 1);
  assert.equal(f.view.seekWithin(7), false);
  assert.equal(f.view.seekWithin(17), true);
  f.view.presented(480, 2);
  assert.equal(f.sent.at(-1).presented, "0");
});

test("a seek drops pending fragments, stale bases, subtitles and previous append acknowledgements", async t => {
  const f = fixture(t);
  await f.play();
  const previous = f.view.identity();
  const late = f.fragment(4, "audio", 2, 4, false);
  f.view.begin(12, "timeline_seek");
  f.view.begin(28, "timeline_seek");
  late();
  f.view.onDelta("timeline_fallback", { ...previous, reason: "no_media" });
  assert.equal(f.view.acceptsSubtitle({ timelineGeneration: "7", seekSeq: "1", editId: "edit" }), false);
  f.base(28);
  await flush();
  assert.equal(f.sent.at(-1).seekSeq, "3");
  assert.equal(f.sent.at(-1).appended, "0");
  assert.equal(f.view.clock(), 28);
  assert.deepEqual(f.buffers.get("audio").appended, [0,3]);
  assert.deepEqual(f.fallback, []);
  f.view.begin(31, "timeline_seek");
  f.base(31, "wrong-cut");
  assert.equal(f.fallback[0][0], 31);
  f.view.dispose();
  assert.deepEqual(f.revoked, ["blob:timeline"]);
});

test("only one resync is requested for missing revisions or out-of-order binary frames", async t => {
  const f = fixture(t);
  f.base();
  f.fragment(2, "video", 0, 2);
  const next = f.fragment(3, "video", 2, 4, false);
  next();
  assert.equal(f.sent.at(-1).action, "timeline_resync");
  f.base();
  f.view.onDelta("timeline_delta", { ...f.view.identity(), rev: "4", baseRev: "3" });
  assert.equal(f.fallback[0][1], "resync");
  assert.equal(f.sent.filter(m => m.action === "timeline_resync").length, 1);
  await flush();
});

test("quota recovery evicts only eligible history and retries the same media once", async t => {
  const f = fixture(t, 12);
  await f.play();
  f.removed.length = 0;
  const buf = f.buffers.get("video");
  f.video.currentTime = 22;
  buf.errors = 1;
  f.fragment(4, "video", 14, 16, false)();
  await flush();
  assert.deepEqual(f.removed, [[0,14]]);
  assert.deepEqual(buf.appended.slice(-2), [4,4]);
  assert.equal(f.sent.at(-1).quota, "1");
  buf.errors = 2;
  f.fragment(5, "video", 16, 18, false)();
  await flush();
  assert.deepEqual(f.fallback, [[22, "quota", true]]);
  assert.deepEqual(buf.appended.slice(-2), [5,5]);
});

test("protected history is retained when quota is exhausted near the start", async t => {
  const f = fixture(t);
  await f.play();
  f.removed.length = 0;
  f.buffers.get("audio").errors = 1;
  f.fragment(4, "audio", 2, 4, false)();
  await flush();
  assert.deepEqual(f.removed, []);
  assert.deepEqual(f.fallback, [[0, "quota", true]]);
});

test("reconnect reuses a short-lived grant and renews an expired session at the paused frame", async t => {
  const f = fixture(t, 4);
  await f.play();
  f.view.disconnected();
  f.advance(1500);
  f.view.reconnect();
  assert.equal(f.sent.at(-1).action, "timeline_start");
  await f.play(4);
  f.video.currentTime = 7.5;
  f.video.paused = true;
  f.view.disconnected();
  f.advance(8100);
  assert.equal(f.view.reconnect(), false);
  assert.deepEqual(f.renewed, [[7.5, false]]);
  assert.deepEqual(f.revoked, ["blob:timeline"]);
});

test("startup selects the first joint sample within rounding error without jumping a real gap", async t => {
  const video = { length: 1, start: () => .000081, end: () => 2 };
  const f = fixture(t, 0, { video });
  await f.play();
  assert.deepEqual(f.ready, [.000081]);
  assert.equal(f.video.currentTime, .000081);
  const hole = fixture(t, 0, { video: { ...video, start: () => .04 } });
  await hole.play();
  assert.deepEqual(hole.ready, []);
});

test("seek waits for both lanes past a short GOP tail and releases a real end of stream", async t => {
  const video = { length: 1, start: () => 17.28, end: () => 19.2 };
  const f = fixture(t, 19, { video });
  await f.play();
  assert.deepEqual(f.ready, []);
  video.end = () => 22;
  f.fragment(4, "video", 21, 22, false)();
  await flush();
  assert.deepEqual(f.ready, [19]);

  const last = fixture(t, 19, { video: { ...video, end: () => 19.2 } });
  await last.play();
  last.view.onDelta("timeline_delta", { ...last.view.identity(), rev: "4", baseRev: "3", ended: "1" });
  await flush();
  assert.deepEqual(last.ready, [19]);
});
