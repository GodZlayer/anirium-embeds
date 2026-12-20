import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
function extract(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Player function not found: ${start}`);
  return html.slice(from, to);
}

test("no-source message identifies unavailable or invalid configured sources", () => {
  const message = runInNewContext(`(${extract('function noSourcesMessage(', 'async function supportsVirtualCatalogEpisodes(').trim()})`);
  assert.match(message({ first: 'ok', second: 'offline' }, 'Example', 3), /indisponíveis/);
  assert.match(message({ first: 'invalid_manifest' }, 'Example', 3), /configuração inválida/);
  assert.doesNotMatch(message({ first: 'ok' }, 'Example', 3), /indisponíveis/);
  assert.match(message({}, 'Example', 3), /Nenhuma fonte foi retornada/);
});

test("virtual episodes send their catalog work identity only to a compatible service", async () => {
  const code = extract('const UUID_RE =', '            try {');
  const i18nCode = extract('const PLAYER_I18N = {', 'function isPrivateLANHostname(host)');
  let supported = true;
  const dom = { badgeStatus: {}, overlayStatus: {} };
  const makePayload = runInNewContext(`${i18nCode}\nconst tr = t;\n(async (state, initPrefs) => { ${code}; return preparePayload; })`, { dom, EpisodeTimeline: { offer: enabled => enabled ? { timelineModes: ["timeline-v1"] } : {} }, params: new URLSearchParams(''), supportsVirtualCatalogEpisodes: async () => supported });
  const workId = '00000000-0000-4000-8000-000000000001';
  const state = { workId, epId: `${workId}:ep:4`, episode: 4, season: 1, title: 'Example', format: 'TV', aliases: [] };
  assert.equal(await makePayload({ ...state, workId: '' }, {}), undefined);
  assert.match(dom.overlayStatus.innerText, /confirmar a obra no catálogo/);
  const payload = await makePayload(state, {});
  assert.equal(payload.workId, workId);
  assert.equal(payload.episode, 4);
  assert.equal(payload.episodeId, undefined);
  for (const wpMode of ['party', 'live_launch']) {
    assert.equal(await makePayload({ ...state, wpMode }, {}), undefined);
    assert.equal(await makePayload({ ...state, wpMode, format: 'MOVIE', epId: '' }, {}), undefined);
    const epId = '00000000-0000-4000-8000-000000000002';
    const valid = await makePayload({ ...state, epId, wpMode, wpLocked: true }, {});
    assert.equal(valid.episodeId, epId);
    assert.equal(valid.followRoom, true);
  }
  supported = false;
  assert.equal(await makePayload(state, {}), undefined);
  assert.match(dom.overlayStatus.innerText, /Atualize o Anirium Service/);
});

test("virtual episode support uses the service capability, not its displayed version", async () => {
  let identityVersion = 1;
  const check = runInNewContext(`(${extract('async function supportsVirtualCatalogEpisodes(', 'async function initPlayerImpl(').trim()})`, {
    AbortController, setTimeout, clearTimeout, SERVICE_HTTP_ORIGIN: 'http://127.0.0.1:4004',
    fetch: async () => ({ ok: true, json: async () => ({ playbackIdentityVersion: identityVersion, version: '99.0.0' }) }),
  });
  assert.equal(await check(), false);
  identityVersion = 2;
  assert.equal(await check(), true);
});

test("player retries an initially offline service and prepares after reconnecting", async () => {
  const timers = new Map(), sockets = [];
  let timerId = 0;
  class FakeWebSocket {
    static OPEN = 1;
    constructor() { this.readyState = 0; sockets.push(this); }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  const code = extract("function scheduleServiceReconnect()", "async function initPlayerImpl()");
  const api = runInNewContext(`
    let serviceWs = null, wsConnectPromise = null, wsReconnectTimer = null, wsIntentionalClose = false;
    let playerInitialization = null, attempts = 0;
    const wsPendingRequests = new Map();
    const state = { playbackTicket: '', token: 'token', deviceId: 'device' };
    const dom = { badgeStatus: {}, video: { currentTime: 22 } };
    function getEpisodeTime() { return dom.video.currentTime + (state.currentWindow?.start ?? state.episodeOffset ?? 0); }
    const SERVICE_WS_ORIGIN = 'ws://127.0.0.1:4004';
    const wsSend = () => true;
    async function initPlayerImpl() { attempts++; try { await connectServiceWebSocket(); } catch {} }
    ${code}
    ({ initPlayer, attempts: () => attempts, state })
  `, { WebSocket: FakeWebSocket, console, setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id) });

  const first = api.initPlayer();
  sockets[0].onerror();
  await first;
  const reconnectEntry = [...timers.entries()].find(([, timer]) => timer.ms === 1500);
  const reconnect = reconnectEntry?.[1];
  assert.ok(reconnect, "offline service did not schedule reconnect");
  timers.delete(reconnectEntry[0]);
  reconnect.fn();
  sockets[1].readyState = FakeWebSocket.OPEN;
  sockets[1].onopen();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(api.attempts(), 2, "reconnection did not restart player preparation");
  sockets[1].close();
  const secondEntry = [...timers.entries()].find(([, timer]) => timer.ms === 1500);
  assert.ok(secondEntry, "service restart after no sources did not schedule reconnect");
  timers.delete(secondEntry[0]);
  secondEntry[1].fn();
  sockets[2].readyState = FakeWebSocket.OPEN;
  sockets[2].onopen();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(api.attempts(), 3, "service restart did not retry preparation");
  api.state.playbackTicket = 'old-ticket';
  api.state.episodeOffset = 10;
  api.state.currentWindow = { start: 50 };
  api.state.currentStreamUrl = 'old-playlist';
  api.state.manifest = { qualities: ['720p'] };
  api.state.requestedQuality = 'old-quality';
  api.state.probedSources = 8;
  api.state.qualitySourceCounts = { '720p': 4 };
  api.state.latestPeerCount = 6;
  api.state.hasResumed = true;
  sockets[2].close();
  assert.equal(api.state.playbackTicket, '', "stale playback ticket survived disconnect");
  assert.equal(api.state.initialResumeTime, 72, "playback position was not saved using the active window");
  assert.equal(api.state.currentStreamUrl, '', "old playlist blocked the new playback window");
  assert.equal(api.state.manifest, null, "old manifest survived disconnect");
  assert.equal(api.state.requestedQuality, '', "old quality request survived disconnect");
  assert.equal(api.state.probedSources, 0, "old source count survived disconnect");
  assert.equal(Object.keys(api.state.qualitySourceCounts).length, 0, "old quality counts survived disconnect");
  assert.equal(api.state.latestPeerCount, 0, "old peer count survived disconnect");
  assert.equal(api.state.hasResumed, false, "new session could not resume at the saved position");
  const retry = [...timers.values()].find(timer => timer.ms === 1500);
  retry.fn();
  sockets[3].readyState = FakeWebSocket.OPEN;
  sockets[3].onopen();
  await Promise.resolve();
  await Promise.resolve();
  api.state.playbackTicket = 'loading-ticket';
  api.state.initialResumeTime = 120;
  sockets[3].close();
  assert.equal(api.state.initialResumeTime, 120, 'loading disconnect overwrote the saved resume position');
});

test("stalled startup retries only when a relevant source or peer appears", () => {
  const state = { currentStreamUrl: '', requestedQuality: '720p:jpn', selectedQuality: '720p', requestedQualitySourceCount: 2, requestedQualityPeerCount: 1 };
  const check = runInNewContext(`(${extract('function stalledWindowHasNewOptions(', 'async function syncStreamSelection(').trim()})`, { state });
  const base = { window: { status: 'stalled', quality: '720p' }, qualitySourceCounts: { '720p': 2 }, peers: 1 };
  assert.equal(check(base), false);
  assert.equal(check({ ...base, qualitySourceCounts: { '720p': 3 } }), true);
  assert.equal(check({ ...base, peers: 2 }), true);
  assert.equal(check({ ...base, qualitySourceCounts: { '1080p': 3 } }), false);
  assert.equal(check({ ...base, window: { status: 'stalled', quality: '1080p' }, peers: 3 }), false);
  state.currentStreamUrl = '/playing';
  assert.equal(check({ ...base, peers: 3 }), false);
});

test("reconnected player waits for current quality before requesting a window", async () => {
  const sent = [];
  const state = { playbackTicket: 'new-ticket', selectedQuality: '720p', selectedAudio: '', manifest: { qualities: [], audios: [], subtitleTracks: [], windowOnDemand: true }, qualitySourceCounts: {}, totalSources: 0 };
  const dom = { teleLinks: {}, telePeers: {}, teleRate: {}, overlayStatus: {}, video: {} };
  const sync = runInNewContext(`(${extract('async function syncStreamSelection(', '//  RENOVAÇÃO DE SESSÃO').replace(/\/\/\s*=+\s*$/, '').trim()})`, {
    state, dom, loadAccountPlayerPrefs: () => ({}), renderPresentedQuality: () => {}, renderAudioMenu: () => {}, renderSubMenu: () => {},
    updateStartupStagesUI: () => {}, getEpisodeTime: () => 0, wsSend: message => { sent.push(message); return true; },
  });
  await sync();
  assert.equal(sent.length, 0, 'requested a window using a quality from the old service');
  state.manifest.qualities = ['720p'];
  await sync();
  assert.equal(sent.length, 1, 'did not request a window once the new service confirmed the quality');
  assert.equal(sent[0].quality, '720p');
});

test("player retries after synchronous websocket construction failure", async () => {
  const timers = new Map(), sockets = [];
  let timerId = 0, fail = true;
  class FakeWebSocket {
    static OPEN = 1;
    constructor() {
      if (fail) { fail = false; throw new Error('socket unavailable'); }
      this.readyState = 0;
      sockets.push(this);
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  const code = extract("function scheduleServiceReconnect()", "async function initPlayerImpl()");
  const api = runInNewContext(`
    let serviceWs = null, wsConnectPromise = null, wsReconnectTimer = null, wsIntentionalClose = false;
    let playerInitialization = null, attempts = 0;
    const wsPendingRequests = new Map();
    const state = { playbackTicket: '', token: 'token', deviceId: 'device' };
    const dom = { badgeStatus: {} };
    const SERVICE_WS_ORIGIN = 'ws://127.0.0.1:4004';
    const wsSend = () => true;
    async function initPlayerImpl() { attempts++; try { await connectServiceWebSocket(); } catch {} }
    ${code}
    ({ initPlayer, attempts: () => attempts })
  `, { WebSocket: FakeWebSocket, console, setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id) });

  await api.initPlayer();
  await Promise.resolve();
  const reconnect = [...timers.values()].find(timer => timer.ms === 1500);
  assert.ok(reconnect, "construction failure did not schedule retry");
  reconnect.fn();
  assert.equal(sockets.length, 1, "rejected connection promise blocked retry");
  sockets[0].readyState = FakeWebSocket.OPEN;
  sockets[0].onopen();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(api.attempts(), 2);
});

test("the service player accepts only the current episode, generation and session", () => {
  const state = { epId: "ea293166-b5f1-4c44-b334-7cb58ace09b1", playbackGeneration: 4, serviceSessionId: "tab-a" };
  const accepts = runInNewContext(`(${extract("function acceptsPlaybackEvent(", "function scheduleServiceReconnect()").trim()})`, { state });
  assert.equal(accepts({ generation: 4, sessionId: "tab-a", payload: { episodeId: state.epId } }), true);
  assert.equal(accepts({ generation: 4, payload: {} }), true);
  assert.equal(accepts({ generation: 3 }), false);
  assert.equal(accepts({ sessionId: "tab-b" }), false);
  assert.equal(accepts({ payload: { catalogIdentity: { episodeId: "other" } } }), false);
});

test("pagehide flushes and releases only the bound playback before closing its socket", () => {
  const events = [];
  const sandbox = {
    wsIntentionalClose: false, wsReconnectTimer: 12,
    serviceWs: { readyState: 1, close: code => events.push(code) },
    WebSocket: { OPEN: 1 }, progressTarget: "site",
    state: { serviceSessionId: "session-1", playbackTicket: "grant-1" },
    reportPlaybackProgress: forced => events.push(forced),
    clearTimeout: handle => events.push(handle),
    wsSend: msg => events.push(JSON.parse(JSON.stringify(msg))),
  };
  const disconnect = runInNewContext(`(${extract("function disconnectPlayer()", "window.addEventListener('pagehide'").trim()})`, sandbox);
  disconnect();
  disconnect();
  assert.deepEqual(events, [true, 12, { action: "close_session", progressTarget: "site", sessionId: "session-1", playbackTicket: "grant-1" }, 1000]);
  assert.match(html, /addEventListener\('pagehide', disconnectPlayer\)/);
});
