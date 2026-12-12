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
  api.state.currentStreamUrl = 'old-playlist';
  api.state.manifest = { qualities: ['720p'] };
  api.state.requestedQuality = 'old-quality';
  api.state.hasResumed = true;
  sockets[2].close();
  assert.equal(api.state.playbackTicket, '', "stale playback ticket survived disconnect");
  assert.equal(api.state.initialResumeTime, 32, "playback position was not saved for reconnect");
  assert.equal(api.state.currentStreamUrl, '', "old playlist blocked the new playback window");
  assert.equal(api.state.manifest, null, "old manifest survived disconnect");
  assert.equal(api.state.requestedQuality, '', "old quality request survived disconnect");
  assert.equal(api.state.hasResumed, false, "new session could not resume at the saved position");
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
