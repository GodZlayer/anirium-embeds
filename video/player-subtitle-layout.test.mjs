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
