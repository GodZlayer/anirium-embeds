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

test("only real progress renews solo and Party HLS recovery after a stalled append", () => {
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
  assert.equal(state.hlsRecoveryAttempts, 1);
  video.currentTime = 18.25;
  reset();
  assert.equal(state.hlsRecoveryAttempts, 0);
});

test("solo and party seeks share the attached playlist clock while a new frame loads", () => {
  const video = { currentTime: 16.36, seeking: true };
  const state = { wpMode: "party", currentWindow: { start: 16 }, attachedTimelineStart: 0 };
  const position = runInNewContext(`(${extract("function getEpisodeTime(", "function getSubtitleTargetTime(").trim()})`, {
    state, dom: { video }, isContinuousStreamActive: () => true,
  });
  assert.equal(position(), 16.36);
  state.wpMode = "";
  video.currentTime = 19;
  assert.equal(position(), 19);
  video.seeking = false;
  state.isSeeking = true;
  assert.equal(position(), 19);
  state.isSeeking = false;
  video.seeking = true;
  state.wpMode = "live_launch";
  state.attachedTimelineStart = 12;
  video.currentTime = 4.36;
  assert.equal(position(), 16.36);
  video.seeking = false;
  assert.equal(position(), 16.36);
});

test("a solo or party seek outside the local buffer requests the exact position even with a full Service cache", () => {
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

  state.wpMode = "";
  state.wpLocked = false;
  state.hls = { destroy() {} };
  state.currentStreamUrl = "local";
  state.serverCachedEnd = 36;
  seek(12.2);
  assert.equal(video.currentTime, 9.36);
  assert.equal(sent[1].position, 12.2);
  assert.equal(state.pendingSeekTarget, 12.2);
});

test("legacy audio failure uses only the active grant and exact next VOD window", () => {
  const state = { selectedQuality: '720p', playbackTicket: 'grant' };
  const played = [];
  let at = 4.59;
  const api = runInNewContext(`${extract("function rememberWindowPlaylist(", "function attachWindowStream(")}
    ({ rememberWindowPlaylist, recoverWindowAudio })`, {
      state, dom: { video: { paused: false } }, getEpisodeTime: () => at, SERVICE_HTTP_ORIGIN: "http://localhost",
      playStream: (url, quality, options) => played.push([url, options.startPosition])
  });
  const win = (n, start) => ({
    status: 'ready', windowId: `window-1-${n}`, playlistUrl: `/hls/window-1-${n}-video/master.m3u8`,
    continuousPlaylistUrl: '/hls/window-1-1-video/continuous-master.m3u8', quality: '720p', start, cachedEnd: start + 4.64,
  });
  state.currentWindow = win(1, 0);
  api.rememberWindowPlaylist({ ...win(2, 4.64), playlistUrl: 'http://other.invalid' });
  api.rememberWindowPlaylist({ ...win(2, 4.64), reusedTimeline: true });
  api.rememberWindowPlaylist({ ...win(3, 4.64), continuousPlaylistUrl: '/hls/window-1-3-video/continuous-master.m3u8' });
  assert.equal(api.recoverWindowAudio(), false);
  api.rememberWindowPlaylist(win(2, 4.64));
  assert.equal(api.recoverWindowAudio(), true);
  assert.deepEqual(played, [['http://localhost/hls/window-1-2-video/master.m3u8?playbackTicket=grant', 0]]);
  assert.equal(api.recoverWindowAudio(), false);
  at = 9.32;
  api.rememberWindowPlaylist(win(3, 9.28));
  state.playbackTicket = 'new';
  assert.equal(api.recoverWindowAudio(true), false);
  state.playbackTicket = 'grant';
  assert.equal(api.recoverWindowAudio(true), true);
  assert.ok(Math.abs(played[1][1] - .04) < .001);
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
  video.ended = true;
  report(true);
  assert.equal(sent.length, 1, "ending an intermediate HLS window does not finish an episode");
  state.manifest.episodeDuration = 913.82;
  state.seekPendingAck = true;
  report(true);
  assert.equal(sent.length, 1);
  state.seekPendingAck = false;
  report(true);
  report(true);
  assert.equal(sent.length, 2, "ending within the same second is counted exactly once");
  assert.equal(sent[1].completed, true);
  assert.equal(sent[1].duration, 913);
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

test("party readiness needs audio and video in the same range, independent of Service cache", () => {
  const ranges = (...rows) => ({ length: rows.length, start: i => rows[i][0], end: i => rows[i][1] });
  const video = { currentTime: 4, buffered: ranges([0, 9], [10, 50]) };
  const state = { serverCachedEnd: 370 };
  const buffered = runInNewContext(`(${extract("function getWatchPartyBufferedSeconds(", "let wpLastBufferPostAt").trim()})`, {
    state, dom: { video },
  });
  assert.equal(buffered(), 5);
  video.currentTime = 9.5;
  assert.equal(buffered(), 0);
  video.currentTime = 4;
  state.hls = {};
  state.wpBuffers = { video: { buffer: { buffered: video.buffered } } };
  assert.equal(buffered(), 0);
  state.wpBuffers.audio = { buffer: { buffered: ranges([0, 6], [6.1, 22]) } };
  assert.equal(buffered(), 2);
  state.isSeeking = true;
  assert.equal(buffered(), 0);
  state.isSeeking = false;
  video.currentTime = 0;
  video.readyState = 4;
  video.buffered = ranges([0.021334, 6]);
  state.wpBuffers.video.buffer.buffered = ranges([0, 8]);
  assert.equal(buffered(), 0);
  state.wpFrame = { generation: 1, local: 0.021334 };
  state.wpSeekGeneration = 1;
  assert.equal(buffered(), 6 - 0.021334);
  video.buffered = ranges([0.03, 25]);
  assert.equal(buffered(), 0);
  video.currentTime = 4;
  state.timeline = { jointAhead: () => 1.25 };
  assert.equal(buffered(), 1.25);
  video.buffered = ranges();
  assert.equal(buffered(), 0);
});

test("party readiness rejects a previous frame, a pending seek and blocked autoplay", () => {
  const video = { currentTime: 12, buffered: { length: 1, start: () => 0, end: () => 32 }, readyState: 4 };
  const state = { wpTarget: 12, serviceSessionId: "viewer", playbackGeneration: 82, wpSeekGeneration: 3,
    initialPlaybackStarted: true, wpFrame: { local: 12, generation: 2 }, serverCachedEnd: 52 };
  const ready = runInNewContext(`${extract("function getWatchPartyBufferedSeconds(", "// Native events can be caused")} partyReadiness`, {
    state, dom: { video }, getEpisodeTime: () => video.currentTime, isWatchPartySyncHold: () => false,
  });
  assert.equal(ready().reason, "waiting_decoder");
  assert.equal(ready().bufferedSeconds, 0);
  assert.equal(ready().preparedAheadUs, "40000000");
  assert.equal(ready().playableAheadUs, "20000000");
  state.wpFrame.generation = 3;
  assert.equal(ready().bufferedSeconds, 20);
  assert.equal(ready().generation, "82");
  assert.equal(ready().frameAtTarget, true);
  state.wpFrame.local = 5;
  assert.equal(ready().frameAtTarget, false);
  state.wpFrame.local = 12;
  state.wpAutoplayBlocked = true;
  assert.equal(ready().reason, "autoplay_blocked");
  assert.equal(ready().bufferedSeconds, 0);
  video.seeking = true;
  assert.equal(ready().frameAtTarget, false);
});

test("party v2 accepts the latest room cursor, bounds drift, and clears idle without an episode", () => {
  const state = { wpRoomId: "ABC", wpMode: "party", wpLocked: true, epId: "ep", wpPhase: "playing" };
  const video = { paused: false, currentTime: 12, playbackRate: 1, pause() { this.paused = true; } };
  const seeks = [];
  const sync = runInNewContext(`(${extract("function applyWatchPartySync(", "// Recebe credenciais e contexto").trim()})`, {
    state, dom: { video }, getEpisodeTime: () => video.currentTime, applyWatchPartyRoomMode() {},
    seekTo: seconds => seeks.push(seconds), setTimeout() {}, clearTimeout() {},
  });
  const msg = { roomId: "ABC", roomEpoch: "a".repeat(32), roomRev: "12", matchRound: "1",
    phase: "playing", episodeId: "ep", positionSeconds: 12.18, isPlaying: true };
  sync(msg);
  assert.equal(video.playbackRate, 1.03);
  sync({ ...msg, roomRev: "9", positionSeconds: 120 });
  sync({ ...msg, roomEpoch: "b".repeat(32), positionSeconds: 120 });
  sync({ ...msg, roomId: "other", positionSeconds: 120 });
  assert.deepEqual(seeks, []);
  sync({ ...msg, roomRev: "13", positionSeconds: 35 });
  sync({ ...msg, roomRev: "13", positionSeconds: 35 });
  assert.deepEqual(seeks, [35]);
  sync({ ...msg, roomRev: "14", episodeId: undefined, phase: "idle" });
  assert.equal(video.paused, true);
  assert.equal(state.wpPhase, "idle");
  assert.equal(state.wpTarget, null);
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

test("HLS advances only live polls when the Service has new media on the attached clock", () => {
  const calls = [];
  let deferred;
  const details = { live: true, edge: 4, requestScheduled: 5600 };
  const audio = { ...details, edge: 12 };
  const hls = {
    levels: [{ details }], loadLevel: 0, audioTracks: [{ details: audio }], audioTrack: 0,
    levelController: { loadPlaylist: () => calls.push("video") },
    audioTrackController: { loadPlaylist: () => calls.push("audio") },
  };
  const state = { hls, attachedTimelineStart: 16, serverCachedEnd: 24 };
  const nudge = runInNewContext(`(${extract("function nudgeActiveHlsPlaylistRefresh(", "// The compositor").trim()})`, {
    state, setTimeout(callback) { deferred = callback; return 1; },
  });
  nudge();
  assert.equal(details.requestScheduled, 0);
  assert.equal(audio.requestScheduled, 5600);
  assert.deepEqual(calls, ["video", "audio"]);
  nudge();
  state.hls = null;
  deferred();
  assert.equal(calls.length, 2);
  state.hls = hls;
  state.lastHlsRefreshAt = 0;
  audio.live = details.live = false;
  nudge();
  assert.equal(calls.length, 2);
});
