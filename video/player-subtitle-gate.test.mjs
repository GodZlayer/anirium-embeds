import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext, Script } from "node:vm";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
function extract(start, end) {
  const from = html.indexOf(start), to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return html.slice(from, to);
}

test("startup waits for selected subtitle coverage and resumes when it arrives", () => {
  const code = extract("function releaseStartupGateIfReady(", "function showActionFeedback(");
  let coverage = 0, played = 0;
  const state = { initialPlaybackStarted: false, videoReadyForStartup: true, isCustomMedia: false, selectedSubtitleTrackId: "portuguese", subtitleTracks: [{}], discoveryComplete: true, startupGateTimer: null };
  const dom = { centralOverlay: { style: {} }, video: { paused: true, play: () => { played++; return Promise.resolve(); } } };
  const gate = runInNewContext(`(${code.trim()})`, { state, dom, getSubtitleCoverageAhead: () => coverage, getSubtitleTargetTime: () => 300, updateStartupStagesUI() {}, clearTimeout() {}, updateSubtitleCue() {}, getEpisodeTime() {}, isWatchPartySyncHold: () => false, window: {} });
  gate("timeout");
  assert.equal(played, 0);
  coverage = 16;
  gate("subtitle_data");
  assert.equal(played, 1);
});

test("embedded player scripts parse", () => {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  for (const [, code] of scripts) if (code.trim()) new Script(code);
});

test("translation fallback uses only the requested interval and never exposes untranslated text on failure", async () => {
  const code = extract("function sliceSubtitleForTranslation(", "function handleWSSubtitleData(p)");
  let delivered = [], failures = [], translatedText = '';
  const state = { selectedSubtitleTrackId: 'translated-pt-BR:english', pendingUpgradeSubtitleTrackId: '' };
  const fns = runInNewContext(`(() => { ${code}; return { sliceSubtitleForTranslation, handleWSSubtitleDataWithAutoTranslate }; })()`, {
    state, SERVICE_HTTP_ORIGIN: 'http://localhost', translatedRequestOffsets: new Map(), getSubtitleTargetTime: () => 300,
    handleWSSubtitleData: p => delivered.push(p), handleWSSubtitleError: p => failures.push(p), evaluatePlaybackProgressGate() {}, console,
    fetch: async (_, options) => { translatedText = JSON.parse(options.body).vtt; return { ok: true, json: async () => ({ translated: false }) }; }
  });
  const vtt = 'WEBVTT\n\n00:01:00.000 --> 00:01:02.000\nEarly\n\n00:05:03.000 --> 00:05:05.000\nLater\n';
  await fns.handleWSSubtitleDataWithAutoTranslate({ trackId: state.selectedSubtitleTrackId, vtt, complete: true });
  assert.match(translatedText, /00:00:03.000 --> 00:00:05.000/);
  assert.doesNotMatch(translatedText, /Early/);
  assert.equal(delivered.length, 0);
  assert.equal(failures[0].reason, 'translation_unavailable');
});


test("subtitle requests follow playback after an earlier zero-position target", () => {
  const code = extract("function getSubtitleTargetTime()", "const dom =");
  const state = { isSeeking: false, pendingSeekTarget: null, pendingPlaybackTarget: 0, currentStreamUrl: 'cached', hasResumed: true, initialResumeTime: 0 };
  const target = runInNewContext(`(${code.trim()})`, { state, getEpisodeTime: () => 299 });
  assert.equal(target(), 299);
  state.isSeeking = true;
  state.pendingSeekTarget = 540;
  assert.equal(target(), 540);
});

test("playback progress gate releases pause hold when current subtitle block is bypassed", () => {
  const code = extract("let playbackGateHold =", "// Ticker de alta precisão");
  let pausedCalls = 0;
  let playedCalls = 0;
  let loadingStates = [];
  const state = {
    currentStreamUrl: "ws://local/hls/window-1-1-video/continuous-master.m3u8",
    selectedSubtitleTrackId: "sub-por",
    manifest: { episodeDuration: 1440 },
    initialPlaybackStarted: true,
    switchingMedia: false,
    subtitleGateBypassKey: ""
  };
  const dom = {
    video: {
      paused: false,
      ended: false,
      duration: 1440,
      pause() { this.paused = true; pausedCalls++; },
      play() { this.paused = false; playedCalls++; return Promise.resolve(); }
    }
  };
  const fn = runInNewContext(`(() => { ${code}; return evaluatePlaybackProgressGate; })()`, {
    state,
    dom,
    getEpisodeTime: () => 5,
    getSubtitleCoverageAhead: () => 0,
    isComplementaryAutoModeActive: () => false,
    setMediaSwitchLoading: (active, reason = "") => loadingStates.push({ active, reason })
  });

  fn();
  assert.equal(pausedCalls, 1);
  assert.equal(dom.video.paused, true);

  state.subtitleGateBypassKey = "sub-por:0";
  fn();
  assert.equal(dom.video.paused, false);
  assert.equal(playedCalls, 1);
  assert.equal(loadingStates[loadingStates.length - 1].active, false);
});

test("a missing primary language uses secondary without waiting for an unselected track", () => {
  const code = extract("function isForcedSubtitleTrack(", "let subtitleRetryCooldowns");
  const choose = runInNewContext(`(() => { ${code}; return preferredSubtitleTrack; })()`, {
    canonicalSubLang: value => ({ "pt-BR": "por", "en-US": "eng" })[value] || value,
  });
  const available = [{ id: "jpn1", language: "jpn" }, { id: "eng1", language: "eng" }];
  assert.equal(choose(available, "pt-BR", "en-US").id, "eng1");
  assert.equal(choose(available, "pt-BR", ""), null);
  assert.equal(choose([...available, { id: "pt", language: "por" }], "pt-BR", "en-US").id, "pt");
  const state = { videoReadyForStartup: true, selectedSubtitleTrackId: "", subtitleTracks: available, discoveryComplete: false };
  const gate = runInNewContext(`(${extract("function releaseStartupGateIfReady(", "function showActionFeedback(").trim()})`, {
    state, dom: { centralOverlay: { style: {} } }, updateStartupStagesUI() {}, updateSubtitleCue() {}, getEpisodeTime() {},
    getSubtitleTargetTime: () => 75, getSubtitleCoverageAhead: () => 0,
  });
  gate();
  assert.ok(!state.initialPlaybackStarted);
  state.discoveryComplete = true;
  gate();
  assert.equal(state.initialPlaybackStarted, true);
  state.initialPlaybackStarted = false;
  state.selectedSubtitleTrackId = "eng1";
  state.subtitleGateBypassKey = "eng1:0";
  gate();
  assert.ok(!state.initialPlaybackStarted);
  state.subtitleGateBypassKey = "eng1:60";
  gate();
  assert.equal(state.initialPlaybackStarted, true);
  assert.equal(state.subtitleReadyForStartup, false);
});
