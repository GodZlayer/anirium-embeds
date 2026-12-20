import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");

test("the external player handles watch party synchronization messages", () => {
  assert.ok(html.includes("anirium:watch-party:sync"));
  assert.ok(html.includes("anirium:wp:state"));
});
function extract(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Player function not found: ${start}`);
  return html.slice(from, to);
}

test("only identical simultaneously active subtitle texts are suppressed", () => {
  const unique = runInNewContext(`(${extract("function uniqueActiveSubtitleCues(", "let lastLoggedCueTime").trim()})`);
  const first = { text: "Olá", zone: "bottom" };
  const duplicate = { text: "Olá", zone: "top" };
  const other = { text: "Outra fala", zone: "top" };
  const distinct = { text: "Olá!", zone: "bottom" };
  assert.deepEqual(Array.from(unique([first, duplicate, other, distinct])), [first, other, distinct]);
  assert.deepEqual(Array.from(unique([duplicate])), [duplicate]);
});

test("party synchronization applies remote seeks when participant controls are locked", () => {
  const state = { wpLocked: true, epId: "episode", wpPhase: "playing" };
  const video = { paused: false, playbackRate: 1 };
  const seeks = [];
  const sync = runInNewContext(`(${extract("function applyWatchPartySync(", "// Recebe credenciais e contexto").trim()})`, {
    state, dom: { video }, getEpisodeTime: () => 10, applyWatchPartyRoomMode() {},
    seekTo: (position, options) => seeks.push({ position, remote: options.fromRemoteSync }),
    setTimeout: () => {},
  });

  sync({ positionSeconds: 40, isPlaying: true });
  sync({ episodeId: "episode", positionSeconds: 30, isPlaying: true });

  assert.equal(seeks.length, 1);
  assert.equal(seeks[0].position, 30);
  assert.equal(seeks[0].remote, true);
});

test("a partial fragment or an immediate replay does not renew a stalled party recovery", () => {
  const state = { wpMode: "party", wpRecoveryPosition: 16, hlsRecoveryAttempts: 3 };
  const video = { currentTime: 16.18, readyState: 4 };
  const reset = runInNewContext(`(${extract("function resetHlsRecoveryAfterProgress(", "function playStream(").trim()})`, { state, dom: { video } });
  reset();
  assert.equal(state.hlsRecoveryAttempts, 3);
  video.currentTime = 18.5;
  video.seeking = true;
  reset();
  assert.equal(state.hlsRecoveryAttempts, 3);
  video.seeking = false;
  reset();
  assert.equal(state.hlsRecoveryAttempts, 0);
  state.wpMode = "";
  state.hlsRecoveryAttempts = 1;
  video.currentTime = 16.1;
  reset();
  assert.equal(state.hlsRecoveryAttempts, 0);
});

test("a continuous party seek uses the attached origin while the new frame loads", () => {
  const video = { currentTime: 16.36, seeking: true };
  const state = { wpMode: "party", currentWindow: { start: 16 }, attachedTimelineStart: 0 };
  const position = runInNewContext(`(${extract("function getEpisodeTime(", "function getSubtitleTargetTime(").trim()})`, {
    state, dom: { video }, isContinuousStreamActive: () => true,
  });
  assert.equal(position(), 16.36);
  state.wpMode = "live_launch";
  state.attachedTimelineStart = 12;
  video.currentTime = 4.36;
  assert.equal(position(), 16.36);
  video.seeking = false;
  assert.equal(position(), 16.36);
});

test("a party seek outside the local buffer requests the exact position even with a full Service cache", () => {
  const sent = [];
  const video = { currentTime: 4, duration: 36, buffered: { length: 1, start: () => 0, end: () => 12.192 } };
  const state = { wpLocked: true, wpMode: "party", playbackTicket: "local", manifest: { episodeDuration: 36, windowOnDemand: true },
    serverCachedEnd: 36, currentStreamUrl: "local", hls: { destroy() {} } };
  const seek = runInNewContext(`(${extract("function seekTo(", "// Timeline Scrubber").trim()})`, {
    state, dom: { video, timeCurrent: {}, timelineProgress: { style: {} }, timelineThumb: { style: {} }, badgeStatus: {} },
    isWatchPartySyncHold: () => false, isContinuousStreamActive: () => true, getActiveTimelineOffset: () => 0,
    nudgeActiveHlsPlaylistRefresh() {}, updateSubtitleCue() {}, reportPlaybackProgress() {}, formatTime: String,
    wsSend: message => sent.push(message),
  });
  seek(16.36);
  assert.equal(sent.length, 0);
  seek(9.36, { fromRemoteSync: true });
  assert.equal(video.currentTime, 9.36);
  assert.equal(sent.length, 0);
  seek(16.36, { fromRemoteSync: true });
  assert.equal(video.currentTime, 9.36);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, "seek");
  assert.equal(sent[0].position, 16.36);
  assert.equal(state.pendingSeekTarget, 16.36);
});

test("only a local played range contributes progress, including after a late join", () => {
  const state = { epId: "ea293166-b5f1-4c44-b334-7cb58ace09b1", wpMode: "party", wpLocked: true, playbackTicket: "local", initialPlaybackStarted: true,
    manifest: { windowOnDemand: true }, pendingPlaybackTarget: 0, pendingStartPosition: 0 };
  const video = { currentTime: 910, readyState: 3, duration: 12, played: { length: 0 } };
  const sent = [];
  const report = runInNewContext(`${extract("let lastReportedProgressSec =", "dom.video.addEventListener('loadedmetadata'")} reportPlaybackProgress`, {
    state, dom: { video }, progressTarget: "site", wsSend: p => sent.push(p),
    getEpisodeTime: () => state.isSeeking ? 1330 : video.currentTime,
    isWatchPartySyncHold: () => state.holding,
  });
  report(true);
  video.played = { length: 1, start: () => 910, end: () => 913.8 };
  video.currentTime = 913.8;
  state.isSeeking = true;
  report(true);
  state.isSeeking = false;
  state.holding = true;
  report(true);
  state.holding = false;
  video.readyState = 1;
  report(true);
  assert.equal(sent.length, 0);
  video.readyState = 3;
  report(true);
  report(true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].episodeId, state.epId);
  assert.equal(sent[0].position, 913);
  assert.equal(sent[0].duration, 0);
  assert.equal(sent[0].playbackTicket, "local");
  assert.equal(sent[0].action, "progress");
  assert.equal(sent[0].progressTarget, "site");
  assert.equal(sent[0].completed, undefined);
});

test("party samples only a paused, decoded frame after the seek completes", () => {
  const state = { isSeeking: false };
  const video = { paused: true, seeking: false, readyState: 2, videoWidth: 640, videoHeight: 360 };
  const data = new Uint8ClampedArray(16 * 16 * 4);
  data.set([255, 32, 128, 255], (1 * 16 + 1) * 4);
  data.set([0, 255, 0, 255], (10 * 16 + 13) * 4);
  const ctx = { drawImage() {}, getImageData: () => ({ data }) };
  const sample = runInNewContext(`(${extract("function watchPartyFrameColors(", "function getWatchPartyBufferedSeconds(").trim()})`, {
    state, document: { createElement: () => ({ getContext: () => ctx }) },
  });
  assert.equal(sample(video), "e6" + "00".repeat(14) + "1c");
  for (const pending of [{ seeking: true }, { paused: false }, { readyState: 1 }, { videoWidth: 0 }]) {
    assert.equal(sample({ ...video, ...pending }), "");
  }
  state.isSeeking = true;
  assert.equal(sample(video), "");
  state.isSeeking = false;
  ctx.drawImage = () => { throw new Error("no frame"); };
  assert.equal(sample(video), "");
});

test("party readiness reports buffered time ahead of the episode position", () => {
  const state = { serverCachedEnd: 370 };
  const bufferedSeconds = runInNewContext(`(${extract("function getWatchPartyBufferedSeconds(", "let wpLastBufferPostAt").trim()})`, {
    state, getEpisodeTime: () => 300, getBrowserBufferedEnd: () => 330,
  });

  assert.equal(bufferedSeconds(), 70);
  state.serverCachedEnd = 280;
  assert.equal(bufferedSeconds(), 30);
});

test("party sync pauses and requests the correct episode before applying its position", () => {
  const state = { epId: "ep1", wpLocked: true };
  const messages = [];
  const video = { paused: false, pause() { this.paused = true; } };
  const parent = { postMessage: message => messages.push(message) };
  const apply = runInNewContext(`(${extract("function applyWatchPartySync(", "// Recebe credenciais e contexto").trim()})`, {
    state, dom: { video }, window: { parent }, sendPlayerEvent: parent.postMessage,
  });

  apply({ episodeId: "ep2", positionSeconds: 90, isPlaying: true });

  assert.equal(video.paused, true);
  assert.equal(messages[0].episodeId, "ep2");
  assert.equal(messages[0].type, "anirium:wp:episode-change");
});

test("party sync applies play and pause without changing local media preferences", () => {
  const state = { epId: "ep1", wpLocked: true, wpPhase: "playing", manifest: {} };
  const video = {
    paused: false, currentTime: 42, playbackRate: 1, volume: 0.3,
    buffered: { length: 1, start: () => 0, end: () => 100 },
    pause() { this.paused = true; },
  };
  const calls = [];
  const apply = runInNewContext(`(${extract("function applyWatchPartySync(", "// Recebe credenciais e contexto").trim()})`, {
    state, dom: { video }, window: {}, Date,
    applyWatchPartyRoomMode: () => {}, getEpisodeTime: () => video.currentTime,
    getActiveTimelineOffset: () => 0, seekTo: () => calls.push("seek"),
    ensureWatchPartyAutoplay: () => { video.paused = false; calls.push("play"); },
    clearTimeout: () => {}, setTimeout: () => {},
  });

  video.currentTime = 42.123;
  apply({ episodeId: "ep1", positionSeconds: 42, isPlaying: false, phase: "playing" });
  assert.equal(video.paused, true);
  assert.equal(video.currentTime, 42);
  apply({ episodeId: "ep1", positionSeconds: 42, isPlaying: true, phase: "playing" });

  assert.equal(video.paused, false);
  assert.equal(video.volume, 0.3);
  assert.deepEqual(calls, ["play"]);
});

test("embedded player delegates episode navigation to the site and blocks participant navigation", () => {
  const state = { episode: 4, releasedEpisodes: 8, totalEpisodes: 8, wpLocked: false };
  const messages = [];
  const parent = { postMessage: (message, origin) => messages.push({ message, origin }) };
  const step = runInNewContext(`(${extract("function stepEpisode(", "//  SINCRONIZAÇÃO COM ANIRIUM SERVICE").replace(/\/\/\s*=+\s*$/, "").trim()})`, {
    state, window: { parent, location: { origin: "http://127.0.0.1:4004" } }, isWatchPartySyncHold: () => false,
    sendPlayerEvent: message => parent.postMessage(message, "https://example.test"),
    console,
  });

  step(1);
  assert.equal(messages[0].message.type, "anirium:player:step-episode");
  assert.equal(messages[0].message.delta, 1);
  assert.equal(messages[0].origin, "https://example.test");
  assert.equal(state.episode, 4);
  state.wpLocked = true;
  step(-1);
  assert.equal(messages.length, 1);
});

test("only the embedding site and its own window can control a player on the LAN", () => {
  const posts = [], calls = [];
  const parent = { postMessage: (message, origin) => posts.push({ message, origin }) };
  const window = {
    location: { search: "?parentOrigin=https://app.test", origin: "http://127.0.0.1:4004" },
    parent, addEventListener: (_, handler) => { window.listen = handler; },
  };
  const sandbox = {
    window, document: { referrer: "https://app.test/watch" }, URL, URLSearchParams,
    applyWatchPartySync: data => calls.push(data), initPlayer() {}, state: {}, getEpisodeTime: () => 0,
  };
  const messaging = extract("const params = new URLSearchParams(", "const PLAYER_I18N = {");
  const listener = extract("// Recebe credenciais e contexto", "</script>");
  runInNewContext(messaging + listener, sandbox);
  assert.equal(posts[0].origin, "https://app.test");
  const data = { type: "anirium:watch-party:sync", isPlaying: true };
  window.listen({ data, source: parent, origin: "https://elsewhere.test" });
  window.listen({ data, source: {}, origin: "https://app.test" });
  assert.equal(calls.length, 0);
  window.listen({ data, source: parent, origin: "https://app.test" });
  assert.deepEqual(calls, [data]);
});

test("room sync cannot start playback before the media and subtitle gate opens", () => {
  const state = { epId: "ep1", wpLocked: true, initialPlaybackStarted: false };
  const video = { paused: true, currentTime: 0 };
  const apply = runInNewContext(`(${extract("function applyWatchPartySync(", "// Recebe credenciais e contexto").trim()})`, {
    state, dom: { video }, applyWatchPartyRoomMode() {},
  });
  apply({ episodeId: "ep1", positionSeconds: 420, isPlaying: true, phase: "playing" });
  assert.equal(state.initialResumeTime, 420);
  assert.equal(video.paused, true);
  assert.equal(state.initialPlaybackStarted, false);
});

const parseVtt = runInNewContext(`(${extract("function parseVtt(", "let isFetchingSubtitle").trim()})`);
const videoBounds = runInNewContext(`(${extract("function subtitleVideoBounds(", "function ensureMultiSubtitleRegions(").trim()})`);

test("subtitle timing supports fine adjustment, reset and immediate redraw", () => {
  const subConfig = { delay: 0 };
  const state = { lastRenderedCueSig: 'old' };
  const calls = [];
  const dom = { cardSub: { querySelector: () => ({ focus: () => calls.push('focus') }) } };
  const adjust = runInNewContext(`(${extract("function adjustSubDelay(", "function renderSpeedMenu(").trim()})`, {
    subConfig, state, dom, saveSubConfig: () => calls.push('save'), renderSubMenu: () => {},
    updateSubtitleCue: time => calls.push(time), getEpisodeTime: () => 42,
  });
  adjust(-0.1);
  assert.equal(subConfig.delay, -0.1);
  assert.equal(state.lastRenderedCueSig, '');
  assert.ok(calls.includes(42));
  assert.ok(calls.includes('focus'));
  adjust(0);
  assert.equal(subConfig.delay, 0);
});

test("preserves the authored timing when subtitle blocks are assembled", () => {
  const state = { subtitleBlockCues: { 0: [{ start: 1, end: 1.2, text: "Olá", zone: "bottom" }] } };
  const rebuild = runInNewContext(`(${extract("function rebuildMergedSubtitleCues(", "function requestSubtitleBlockWS(").trim()})`, { state });
  rebuild();
  assert.equal(state.parsedSubtitleCues[0].start, 1);
  assert.equal(state.parsedSubtitleCues[0].end, 1.2);
});

test("positions subtitles in the visible picture when the video is letterboxed or pillarboxed", () => {
  const letterboxed = videoBounds(1600, 900, 1920, 800);
  assert.equal(letterboxed.left, 0);
  assert.ok(Math.abs(letterboxed.top - 116.6667) < 0.001);
  assert.equal(letterboxed.width, 1600);

  const pillarboxed = videoBounds(1600, 900, 640, 480);
  assert.equal(pillarboxed.left, 200);
  assert.equal(pillarboxed.top, 0);
  assert.equal(pillarboxed.width, 1200);
  assert.equal(pillarboxed.height, 900);
});

test("retains explicit ASS positioning even in the lower dialogue band", () => {
  const [cue] = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:03.000 line:85% position:50%\n<c.an2>Fala posicionada</c>\n");
  assert.equal(cue.zone, "pos");
  assert.equal(cue.linePct, 85);
  assert.equal(cue.posPct, 50);
  assert.equal(cue.anchor, 2);
});

test("keeps ordinary dialogue in the bottom dock", () => {
  const [cue] = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nFala normal\n");
  assert.equal(cue.zone, "bottom");
  assert.equal(cue.role, "dialogue");
});
