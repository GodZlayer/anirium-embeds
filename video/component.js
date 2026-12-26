/**
 * Anirium Player Pro — Pure JS Shadow DOM Web Component (100% passive, zero <iframe>)
 * Embedded inside Anirium-service-c bootstrapper and served at /player/pro/component.js
 */
(function () {
    'use strict';

    if (typeof customElements === 'undefined' || customElements.get('anirium-player')) {
        return;
    }

    const DEFAULT_SERVICE_HTTP = 'http://127.0.0.1:4004';
    const DEFAULT_SERVICE_WS = 'ws://127.0.0.1:4004/ws';
    const HLS_CDN = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.18/dist/hls.min.js';

    let hlsLoadPromise = null;
    function ensureHls() {
        if (window.Hls) return Promise.resolve(window.Hls);
        if (hlsLoadPromise) return hlsLoadPromise;
        hlsLoadPromise = new Promise((resolve, reject) => {
            const trySrc = (url, fallback) => {
                const s = document.createElement('script');
                s.src = url;
                s.async = true;
                s.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('Hls unavailable')));
                s.onerror = () => {
                    s.remove();
                    if (fallback) trySrc(fallback, null);
                    else reject(new Error('Failed to load hls.js'));
                };
                document.head.appendChild(s);
            };
            trySrc(`${DEFAULT_SERVICE_HTTP}/player/pro/hls.min.js`, HLS_CDN);
        });
        return hlsLoadPromise;
    }

    function fmtTime(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        const p = (n) => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`;
    }

    function fmtRate(bps) {
        const kb = (Number(bps) || 0) / 1024;
        if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB/s`;
        return `${Math.max(0, Math.round(kb))} KB/s`;
    }

    function parseVttTime(str) {
        const m = String(str || '').trim().match(/(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/);
        if (!m) return NaN;
        return (Number(m[1] || 0) * 3600) + (Number(m[2]) * 60) + Number(m[3]) + (Number(m[4]) / 1000);
    }

    function parseVtt(text) {
        const cues = [];
        const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        let i = 0;
        while (i < lines.length) {
            const line = lines[i].trim();
            if (!line || line === 'WEBVTT' || line.startsWith('NOTE') || line.startsWith('STYLE')) {
                i++;
                continue;
            }
            let timing = line;
            if (!timing.includes('-->') && i + 1 < lines.length && lines[i + 1].includes('-->')) {
                i++;
                timing = lines[i].trim();
            }
            const arrow = timing.indexOf('-->');
            if (arrow === -1) {
                i++;
                continue;
            }
            const start = parseVttTime(timing.slice(0, arrow));
            const rest = timing.slice(arrow + 3).trim().split(/\s+/);
            const end = parseVttTime(rest[0]);
            const settings = rest.slice(1).join(' ');
            const lineM = settings.match(/line:(-?\d+(?:\.\d+)?)%?/i);
            const posM = settings.match(/position:(\d+(?:\.\d+)?)%?/i);
            const alignM = settings.match(/align:(start|left|center|middle|end|right)/i);
            const body = [];
            i++;
            while (i < lines.length && lines[i].trim() !== '') {
                body.push(lines[i].replace(/<[^>]+>/g, '').trim());
                i++;
            }
            if (Number.isFinite(start) && Number.isFinite(end) && end > start && body.length > 0) {
                const rawLine = lineM ? Number(lineM[1]) : null;
                const rawPos = posM ? Number(posM[1]) : null;
                cues.push({
                    start,
                    end,
                    text: body.join('\n'),
                    linePct: (rawLine !== null && rawLine >= 0 && rawLine <= 100) ? rawLine : null,
                    posPct: (rawPos !== null && rawPos >= 0 && rawPos <= 100) ? rawPos : null,
                    align: alignM ? alignM[1].toLowerCase() : 'center',
                    isPositioned: Boolean(lineM && rawLine !== null && rawLine < 80) || Boolean(posM && rawPos !== null && Math.abs(rawPos - 50) > 10),
                });
            }
        }
        return cues;
    }

    function canonicalLang(raw) {
        const l = String(raw || '').toLowerCase();
        if (l.startsWith('pt') || l.startsWith('por') || l.startsWith('pob') || l.includes('brazil') || l.includes('portug')) return 'por';
        if (l.startsWith('en') || l.startsWith('eng') || l.includes('english')) return 'eng';
        if (l.startsWith('es') || l.startsWith('spa') || l.includes('espa') || l.includes('spanish')) return 'spa';
        if (l.startsWith('fr') || l.startsWith('fre') || l.startsWith('fra') || l.includes('fran')) return 'fre';
        if (l.startsWith('de') || l.startsWith('ger') || l.startsWith('deu') || l.includes('deut')) return 'ger';
        if (l.startsWith('it') || l.startsWith('ita') || l.includes('ital')) return 'ita';
        if (l.startsWith('ja') || l.startsWith('jp') || l.includes('japan')) return 'jpn';
        return l.slice(0, 3);
    }

    const STYLES = `
        :host {
            --accent: #f5b841;
            --bg: #07080d;
            --surface: rgba(14, 17, 25, 0.92);
            --text: #f4f6fb;
            --secondary: #9aa3b2;
            --border: rgba(255, 255, 255, 0.12);
            --sub-scale: 1;
            display: block;
            width: 100%;
            height: 100%;
            position: relative;
            background: var(--bg);
            color: var(--text);
            font-family: Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
            overflow: hidden;
            user-select: none;
        }
        * { box-sizing: border-box; }
        .stage { position: relative; width: 100%; height: 100%; background: #000; overflow: hidden; }
        video { width: 100%; height: 100%; object-fit: contain; display: block; background: #000; }

        .sub-layer { position: absolute; inset: 0; pointer-events: none; z-index: 12; overflow: hidden; }
        .sub-stack {
            position: absolute;
            left: 5%; right: 5%; bottom: 86px;
            display: flex; flex-direction: column; align-items: center; gap: 6px;
            text-align: center;
            transition: bottom 0.2s ease;
        }
        .stage.controls-hidden .sub-stack { bottom: 30px; }
        .sub-cue {
            display: inline-block;
            white-space: pre-line;
            font-size: calc(clamp(15px, 2.2vw, 27px) * var(--sub-scale));
            font-weight: 800;
            line-height: 1.28;
            color: #fff;
            padding: 2px 8px;
            border-radius: 6px;
            text-shadow: 0 2px 4px rgba(0,0,0,0.95), 0 0 12px rgba(0,0,0,0.85), -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000;
        }
        .sub-cue.bg-on { background: rgba(0, 0, 0, 0.62); }
        .sub-cue.pos { position: absolute; transform: translate(-50%, -50%); max-width: 82%; }

        .osd {
            position: absolute;
            top: 22%; left: 50%;
            transform: translateX(-50%);
            z-index: 26;
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(0, 0, 0, 0.78);
            border: 1px solid var(--border);
            color: var(--text);
            font-size: 13px; font-weight: 800;
            font-variant-numeric: tabular-nums;
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.16s ease;
        }
        .osd.on { opacity: 1; }

        .skip-btn {
            position: absolute;
            right: 22px; bottom: 92px;
            z-index: 18;
            padding: 10px 18px;
            border-radius: 10px;
            background: rgba(14, 17, 25, 0.88);
            border: 1px solid var(--accent);
            color: var(--accent);
            font-size: 13px; font-weight: 800;
            cursor: pointer;
            display: none;
            backdrop-filter: blur(8px);
            transition: transform 0.15s ease, background 0.15s ease;
        }
        .skip-btn.on { display: inline-flex; align-items: center; gap: 6px; }
        .skip-btn:hover { background: var(--accent); color: #111; transform: translateY(-1px); }

        .prep-overlay {
            position: absolute; inset: 0; z-index: 20;
            display: flex; flex-direction: column; align-items: center; justify-content: center;
            gap: 22px; padding: 24px;
            background: radial-gradient(circle at 50% 44%, color-mix(in srgb, var(--accent) 11%, transparent), var(--bg) 68%);
            transition: opacity 0.4s ease, visibility 0.4s ease;
        }
        .prep-overlay.hidden { opacity: 0; visibility: hidden; pointer-events: none; }
        .orb-wrap { position: relative; width: 108px; height: 108px; display: flex; align-items: center; justify-content: center; }
        .orb-svg { position: absolute; inset: 0; width: 100%; height: 100%; transform: rotate(-90deg); }
        .orb-track { fill: none; stroke: rgba(255,255,255,0.08); stroke-width: 3; }
        .orb-arc {
            fill: none; stroke: var(--accent); stroke-width: 3.5; stroke-linecap: round;
            stroke-dasharray: 276.46; stroke-dashoffset: 276.46;
            transition: stroke-dashoffset 0.5s ease;
            filter: drop-shadow(0 0 8px color-mix(in srgb, var(--accent) 55%, transparent));
        }
        .orb-core {
            width: 24px; height: 24px; border-radius: 999px;
            background: var(--accent);
            box-shadow: 0 0 22px color-mix(in srgb, var(--accent) 65%, transparent);
            animation: ap-pulse 1.8s ease-in-out infinite;
        }
        .orb-orbit { position: absolute; inset: 8px; border-radius: 999px; animation: ap-spin 3.2s linear infinite; opacity: 0; transition: opacity 0.35s ease; }
        .orb-orbit.on { opacity: 1; }
        .orb-dot {
            position: absolute; top: 0; left: 50%; width: 7px; height: 7px; margin-left: -3.5px;
            border-radius: 999px; background: var(--accent); box-shadow: 0 0 10px var(--accent);
        }
        @keyframes ap-pulse { 0%, 100% { transform: scale(0.88); opacity: 0.78; } 50% { transform: scale(1.12); opacity: 1; } }
        @keyframes ap-spin { to { transform: rotate(360deg); } }
        .race-hud { width: min(360px, 84vw); display: flex; flex-direction: column; gap: 10px; align-items: center; }
        .magnet-list { width: 100%; display: flex; flex-direction: column; gap: 7px; }
        .magnet-row { display: flex; align-items: center; gap: 10px; height: 8px; opacity: 1; transition: height 0.35s ease, opacity 0.35s ease; overflow: hidden; }
        .magnet-row.eliminated { height: 0; opacity: 0; }
        .magnet-track { flex: 1; height: 6px; border-radius: 999px; background: rgba(255,255,255,0.09); overflow: hidden; }
        .magnet-fill { height: 100%; width: 0%; border-radius: inherit; background: rgba(255,255,255,0.52); transition: width 0.4s ease, background 0.3s ease; }
        .magnet-row.winner .magnet-fill { background: var(--accent); box-shadow: 0 0 12px color-mix(in srgb, var(--accent) 70%, transparent); }
        .ambient-metric { font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--secondary); min-height: 16px; }
        .fuse-bar { width: 100%; height: 7px; border-radius: 999px; background: rgba(255,255,255,0.10); overflow: hidden; display: none; position: relative; }
        .fuse-bar.on { display: block; }
        .fuse-fill {
            position: absolute; top: 0; bottom: 0; left: 0; width: 0%;
            border-radius: inherit; background: var(--accent);
            box-shadow: 0 0 12px color-mix(in srgb, var(--accent) 60%, transparent);
            transition: width 0.35s ease;
        }
        .block-preview { width: 100%; height: 7px; border-radius: 999px; background: rgba(255,255,255,0.08); position: relative; overflow: hidden; display: none; }
        .block-preview.on { display: block; }

        .buffer-spinner { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 15; pointer-events: none; opacity: 0; transition: opacity 0.2s ease; }
        .buffer-spinner.visible { opacity: 1; }
        .spinner-ring { width: 44px; height: 44px; border-radius: 999px; border: 3px solid rgba(255,255,255,0.14); border-top-color: var(--accent); animation: ap-spin 0.8s linear infinite; }

        .top-bar {
            position: absolute; top: 0; left: 0; right: 0; z-index: 16;
            display: flex; align-items: center; justify-content: space-between; gap: 12px;
            padding: 14px 18px;
            background: linear-gradient(to bottom, rgba(0,0,0,0.8), transparent);
            transition: opacity 0.25s ease;
        }
        .stage.controls-hidden .top-bar, .stage.controls-hidden .bottom-bar { opacity: 0; pointer-events: none; }
        .badges { display: flex; align-items: center; gap: 8px; min-width: 0; }
        .badge { padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 800; white-space: nowrap; }
        .badge-ep { background: var(--accent); color: #111; }
        .badge-mode { background: rgba(255,255,255,0.08); border: 1px solid var(--border); color: var(--text); }
        .title { font-size: 14px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        .bottom-bar {
            position: absolute; bottom: 0; left: 0; right: 0; z-index: 16;
            display: flex; flex-direction: column; gap: 8px;
            padding: 14px 16px 12px;
            background: linear-gradient(to top, rgba(0,0,0,0.9), rgba(0,0,0,0.5) 60%, transparent);
            transition: opacity 0.25s ease;
        }
        .timeline { position: relative; height: 16px; display: flex; align-items: center; cursor: pointer; }
        .timeline-track { position: relative; width: 100%; height: 5px; border-radius: 999px; background: rgba(255,255,255,0.16); overflow: hidden; transition: height 0.15s ease; }
        .timeline:hover .timeline-track { height: 7px; }
        .tl-blocks { position: absolute; inset: 0; pointer-events: none; }
        .tl-block { position: absolute; top: 0; bottom: 0; background: rgba(255,255,255,0.32); transition: left 0.35s ease, width 0.35s ease; }
        .tl-buffer { position: absolute; top: 0; bottom: 0; left: 0; width: 0%; background: color-mix(in srgb, var(--accent) 42%, transparent); transition: width 0.3s ease; }
        .tl-played { position: absolute; top: 0; bottom: 0; left: 0; width: 0%; background: var(--accent); }
        .tl-tip {
            position: absolute; bottom: 20px; transform: translateX(-50%);
            padding: 2px 7px; border-radius: 6px;
            background: rgba(0,0,0,0.9); border: 1px solid var(--border);
            font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums;
            pointer-events: none; opacity: 0; transition: opacity 0.12s ease;
        }
        .timeline:hover .tl-tip { opacity: 1; }

        .controls-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: nowrap; }
        .ctrl-group { display: flex; align-items: center; gap: 5px; }
        button {
            appearance: none; border: 1px solid transparent; background: transparent; color: var(--text);
            font: inherit; font-size: 12px; font-weight: 700;
            padding: 6px 8px; border-radius: 8px; cursor: pointer;
            transition: background 0.15s ease, border-color 0.15s ease, transform 0.12s ease, filter 0.15s ease;
        }
        button:hover { background: rgba(255,255,255,0.12); border-color: var(--border); }
        button:active { transform: scale(0.95); }
        button.is-on { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, transparent); background: color-mix(in srgb, var(--accent) 16%, transparent); }
        .btn-play { width: 34px; height: 34px; padding: 0; border-radius: 999px; background: var(--accent); color: #111; display: inline-flex; align-items: center; justify-content: center; font-size: 13px; }
        .btn-play:hover { background: var(--accent); filter: brightness(1.1); border-color: transparent; }
        .btn-ep { border: 1px solid var(--border); background: rgba(255,255,255,0.06); }
        .time-readout { font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--text); opacity: 0.92; margin-left: 4px; }
        .vol-wrap { display: inline-flex; align-items: center; gap: 4px; }
        .vol-range { width: 72px; accent-color: var(--accent); cursor: pointer; }
        .vol-pct { font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--secondary); min-width: 34px; }
        .stat-pill {
            font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px;
            background: rgba(255,255,255,0.06); border: 1px solid var(--border);
            color: var(--secondary); font-variant-numeric: tabular-nums; white-space: nowrap;
        }
        .popover {
            position: absolute; right: 16px; bottom: 72px; z-index: 25;
            min-width: 245px; max-width: 310px; max-height: 320px; overflow-y: auto;
            padding: 10px; border-radius: 12px;
            background: var(--surface); border: 1px solid var(--border);
            backdrop-filter: blur(12px);
            display: none; flex-direction: column; gap: 6px;
        }
        .popover.open { display: flex; }
        .pop-sec { font-size: 10px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: var(--secondary); margin: 4px 2px 2px; }
        .pop-row { display: flex; gap: 4px; flex-wrap: wrap; }
        .pop-chip { padding: 4px 8px; font-size: 11px; border-radius: 7px; border: 1px solid var(--border); background: rgba(255,255,255,0.05); }
        .pop-chip.active { background: color-mix(in srgb, var(--accent) 22%, transparent); border-color: var(--accent); color: var(--accent); }
        .pop-item { width: 100%; text-align: left; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; font-size: 12px; border-radius: 8px; }
        .pop-item.active { background: color-mix(in srgb, var(--accent) 20%, transparent); color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, transparent); }
    `;

    class AniriumPlayer extends HTMLElement {
        static get observedAttributes() { return ['ticket', 'title', 'ep', 'resume', 'locale']; }

        constructor() {
            super();
            this._shadow = this.attachShadow({ mode: 'open' });
            this._ws = null;
            this._hls = null;
            this._ticket = '';
            this._sessionActive = false;
            this._manifest = null;
            this._duration = 1440;
            this._resumeSec = 0;
            this._resumeApplied = false;
            this._locale = 'pt-BR';
            this._subCues = [];
            this._subOffset = 0;
            this._subScale = 1;
            this._subBg = false;
            this._selectedSubId = '';
            this._selectedSubLang = '';
            this._userPickedSub = false;
            this._selectedAudioId = '';
            this._selectedAudioLang = '';
            this._autoSkipOp = true;
            this._autoSkipEd = true;
            this._autoNextEp = true;
            this._nextTriggered = false;
            this._serviceVersion = '';
            this._volume = 1;
            this._audioCtx = null;
            this._gainNode = null;
            this._hideTimer = null;
            this._pollTimer = null;
            this._reconnTimer = null;
            this._osdTimer = null;
            this._activeMenu = '';
            this._mountDom();
            this._bindEvents();
        }

        _mountDom() {
            const style = document.createElement('style');
            style.textContent = STYLES;
            this._shadow.appendChild(style);

            const stage = document.createElement('div');
            stage.className = 'stage';
            stage.innerHTML = `
                <video playsinline crossorigin="anonymous"></video>
                <div class="sub-layer"><div class="sub-stack"></div></div>
                <div class="osd"></div>
                <button type="button" class="skip-btn">Pular ›</button>
                <div class="buffer-spinner"><div class="spinner-ring"></div></div>
                <div class="prep-overlay">
                    <div class="orb-wrap">
                        <svg class="orb-svg" viewBox="0 0 100 100">
                            <circle class="orb-track" cx="50" cy="50" r="44"></circle>
                            <circle class="orb-arc" cx="50" cy="50" r="44"></circle>
                        </svg>
                        <div class="orb-orbit on"><span class="orb-dot"></span></div>
                        <div class="orb-core"></div>
                    </div>
                    <div class="race-hud">
                        <div class="magnet-list"></div>
                        <div class="fuse-bar"><div class="fuse-fill"></div></div>
                        <div class="block-preview"></div>
                        <div class="ambient-metric"></div>
                    </div>
                </div>
                <div class="top-bar">
                    <div class="badges">
                        <span class="badge badge-ep">EP 1</span>
                        <span class="badge badge-mode">●</span>
                        <span class="title">Anirium Player Pro</span>
                    </div>
                    <div class="ctrl-group">
                        <button type="button" class="btn-ep btn-prev" title="Anterior">‹</button>
                        <button type="button" class="btn-ep btn-next" title="Próximo">›</button>
                    </div>
                </div>
                <div class="popover" data-menu="subs"></div>
                <div class="popover" data-menu="audio"></div>
                <div class="popover" data-menu="skip"></div>
                <div class="bottom-bar">
                    <div class="timeline">
                        <div class="timeline-track">
                            <div class="tl-blocks"></div>
                            <div class="tl-buffer"></div>
                            <div class="tl-played"></div>
                        </div>
                        <div class="tl-tip">0:00</div>
                    </div>
                    <div class="controls-row">
                        <div class="ctrl-group">
                            <button type="button" class="btn-play" title="Play/Pause">▶</button>
                            <button type="button" class="btn-rw" title="-10s">↺10</button>
                            <button type="button" class="btn-ff" title="+10s">10↻</button>
                            <div class="vol-wrap">
                                <button type="button" class="btn-mute" title="Mute (M)">🔊</button>
                                <input class="vol-range" type="range" min="0" max="1.25" step="0.05" value="1">
                                <span class="vol-pct">100%</span>
                            </div>
                            <span class="time-readout">0:00 / 0:00</span>
                        </div>
                        <div class="ctrl-group">
                            <span class="stat-pill stat-net">0 KB/s • 0p</span>
                            <span class="stat-pill stat-ver">v--</span>
                            <button type="button" class="btn-autoskip is-on" title="Auto-pular OP/ED">Skip</button>
                            <button type="button" class="btn-speed">1x</button>
                            <button type="button" class="btn-audio">Áudio</button>
                            <button type="button" class="btn-subs">CC</button>
                            <button type="button" class="btn-fs" title="Fullscreen (F)">⛶</button>
                        </div>
                    </div>
                </div>
            `;
            this._shadow.appendChild(stage);

            this._stage = stage;
            this._video = stage.querySelector('video');
            this._subLayer = stage.querySelector('.sub-layer');
            this._subStack = stage.querySelector('.sub-stack');
            this._osd = stage.querySelector('.osd');
            this._skipBtn = stage.querySelector('.skip-btn');
            this._bufSpin = stage.querySelector('.buffer-spinner');
            this._prep = stage.querySelector('.prep-overlay');
            this._orbArc = stage.querySelector('.orb-arc');
            this._orbOrbit = stage.querySelector('.orb-orbit');
            this._magnetList = stage.querySelector('.magnet-list');
            this._fuseBar = stage.querySelector('.fuse-bar');
            this._fuseFill = stage.querySelector('.fuse-fill');
            this._blockPreview = stage.querySelector('.block-preview');
            this._ambientMetric = stage.querySelector('.ambient-metric');
            this._epBadge = stage.querySelector('.badge-ep');
            this._modeBadge = stage.querySelector('.badge-mode');
            this._titleEl = stage.querySelector('.title');
            this._timeline = stage.querySelector('.timeline');
            this._tlBlocks = stage.querySelector('.tl-blocks');
            this._tlBuffer = stage.querySelector('.tl-buffer');
            this._tlPlayed = stage.querySelector('.tl-played');
            this._tlTip = stage.querySelector('.tl-tip');
            this._btnPlay = stage.querySelector('.btn-play');
            this._btnMute = stage.querySelector('.btn-mute');
            this._volWrap = stage.querySelector('.vol-wrap');
            this._volRange = stage.querySelector('.vol-range');
            this._volPct = stage.querySelector('.vol-pct');
            this._timeReadout = stage.querySelector('.time-readout');
            this._statNet = stage.querySelector('.stat-net');
            this._statVer = stage.querySelector('.stat-ver');
            this._btnAutoSkip = stage.querySelector('.btn-autoskip');
            this._btnSpeed = stage.querySelector('.btn-speed');
            this._popSubs = stage.querySelector('[data-menu="subs"]');
            this._popAudio = stage.querySelector('[data-menu="audio"]');
            this._popSkip = stage.querySelector('[data-menu="skip"]');
        }

        _showOsd(text) {
            this._osd.textContent = text;
            this._osd.classList.add('on');
            clearTimeout(this._osdTimer);
            this._osdTimer = setTimeout(() => this._osd.classList.remove('on'), 1100);
        }

        _setVolume(val, showToast = false) {
            const v = Math.max(0, Math.min(1.25, Number(val) || 0));
            this._volume = v;
            this._volRange.value = String(v);
            const pct = Math.round(v * 100);
            this._volPct.textContent = `${pct}%`;
            if (v === 0) {
                this._video.muted = true;
                this._video.volume = 0;
                this._btnMute.textContent = '🔇';
            } else {
                this._video.muted = false;
                if (v <= 1) {
                    this._video.volume = v;
                    if (this._gainNode) this._gainNode.gain.value = 1;
                } else {
                    this._video.volume = 1;
                    try {
                        if (!this._audioCtx) {
                            const Ctx = window.AudioContext || window.webkitAudioContext;
                            if (Ctx) {
                                this._audioCtx = new Ctx();
                                const src = this._audioCtx.createMediaElementSource(this._video);
                                this._gainNode = this._audioCtx.createGain();
                                src.connect(this._gainNode);
                                this._gainNode.connect(this._audioCtx.destination);
                            }
                        }
                        if (this._audioCtx && this._audioCtx.state === 'suspended') this._audioCtx.resume().catch(() => {});
                        if (this._gainNode) this._gainNode.gain.value = v;
                    } catch (_) {}
                }
                this._btnMute.textContent = '🔊';
            }
            if (showToast) this._showOsd(`🔊 ${pct}%`);
        }

        _bindEvents() {
            const v = this._video;
            const wake = () => {
                this._stage.classList.remove('controls-hidden');
                clearTimeout(this._hideTimer);
                if (!v.paused && !this._activeMenu) {
                    this._hideTimer = setTimeout(() => this._stage.classList.add('controls-hidden'), 3000);
                }
            };
            this._stage.addEventListener('mousemove', wake);
            this._stage.addEventListener('click', (e) => {
                if (e.target === v) {
                    if (v.paused) v.play().catch(() => {});
                    else v.pause();
                    if (this._activeMenu) this._toggleMenu('');
                }
                wake();
            });
            v.addEventListener('play', () => { this._btnPlay.textContent = '⏸'; wake(); });
            v.addEventListener('pause', () => { this._btnPlay.textContent = '▶'; wake(); });
            v.addEventListener('waiting', () => this._bufSpin.classList.add('visible'));
            v.addEventListener('playing', () => { this._bufSpin.classList.remove('visible'); this._prep.classList.add('hidden'); });
            v.addEventListener('canplay', () => { this._bufSpin.classList.remove('visible'); this._prep.classList.add('hidden'); });
            v.addEventListener('timeupdate', () => this._onTimeUpdate());
            v.addEventListener('loadedmetadata', () => {
                this._prep.classList.add('hidden');
                if (Number.isFinite(v.duration) && v.duration > 1) this._duration = v.duration;
                if (!this._resumeApplied && this._resumeSec > 5 && this._resumeSec < this._duration - 15) {
                    this._resumeApplied = true;
                    v.currentTime = this._resumeSec;
                }
            });

            this._btnPlay.addEventListener('click', () => (v.paused ? v.play().catch(() => {}) : v.pause()));
            this._stage.querySelector('.btn-rw').addEventListener('click', () => { v.currentTime = Math.max(0, v.currentTime - 10); this._showOsd('↺ -10s'); });
            this._stage.querySelector('.btn-ff').addEventListener('click', () => { v.currentTime = Math.min(this._duration, v.currentTime + 10); this._showOsd('+10s ↻'); });
            this._btnMute.addEventListener('click', () => {
                if (v.muted || this._volume === 0) this._setVolume(this._volume > 0 ? this._volume : 1, true);
                else { v.muted = true; this._btnMute.textContent = '🔇'; this._showOsd('🔇 0%'); }
            });
            this._volRange.addEventListener('input', () => this._setVolume(this._volRange.value, false));
            this._volWrap.addEventListener('wheel', (e) => {
                e.preventDefault();
                this._setVolume(this._volume + (e.deltaY < 0 ? 0.05 : -0.05), true);
            }, { passive: false });

            this._btnAutoSkip.addEventListener('click', (e) => {
                e.stopPropagation();
                this._renderSkipMenu();
                this._toggleMenu('skip');
            });
            const speeds = [1, 1.25, 1.5, 2, 0.75];
            this._btnSpeed.addEventListener('click', () => {
                const next = speeds[(speeds.indexOf(v.playbackRate) + 1) % speeds.length];
                v.playbackRate = next;
                this._btnSpeed.textContent = `${next}x`;
                this._showOsd(`${next}x`);
            });
            this._stage.querySelector('.btn-subs').addEventListener('click', (e) => { e.stopPropagation(); this._toggleMenu('subs'); });
            this._stage.querySelector('.btn-audio').addEventListener('click', (e) => { e.stopPropagation(); this._toggleMenu('audio'); });
            this._stage.querySelector('.btn-fs').addEventListener('click', () => {
                if (!document.fullscreenElement) this._stage.requestFullscreen?.().catch(() => {});
                else document.exitFullscreen?.().catch(() => {});
            });
            this._stage.querySelector('.btn-prev').addEventListener('click', () => {
                window.dispatchEvent(new CustomEvent('anirium:player:step-episode', { detail: { type: 'anirium:player:step-episode', delta: -1 } }));
            });
            this._stage.querySelector('.btn-next').addEventListener('click', () => {
                window.dispatchEvent(new CustomEvent('anirium:player:step-episode', { detail: { type: 'anirium:player:step-episode', delta: 1 } }));
            });
            this._skipBtn.addEventListener('click', () => {
                const target = Number(this._skipBtn.getAttribute('data-target') || 0);
                if (target > 0) v.currentTime = target;
            });

            this._timeline.addEventListener('mousemove', (e) => {
                const rect = this._timeline.getBoundingClientRect();
                const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                this._tlTip.style.left = `${pct * 100}%`;
                this._tlTip.textContent = fmtTime(pct * this._duration);
            });
            this._timeline.addEventListener('click', (e) => {
                const rect = this._timeline.getBoundingClientRect();
                const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                if (Number.isFinite(pct * this._duration)) v.currentTime = pct * this._duration;
            });

            this._onKeyDown = (e) => {
                if (!this.isConnected) return;
                const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
                if (tag === 'input' || tag === 'textarea') return;
                const step = e.shiftKey ? 15 : 5;
                if (e.code === 'Space' || e.key === 'k' || e.key === 'K') { e.preventDefault(); v.paused ? v.play().catch(() => {}) : v.pause(); }
                else if (e.key === 'ArrowLeft') { e.preventDefault(); v.currentTime = Math.max(0, v.currentTime - step); this._showOsd(`↺ -${step}s`); }
                else if (e.key === 'ArrowRight') { e.preventDefault(); v.currentTime = Math.min(this._duration, v.currentTime + step); this._showOsd(`+${step}s ↻`); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); this._setVolume(this._volume + 0.05, true); }
                else if (e.key === 'ArrowDown') { e.preventDefault(); this._setVolume(this._volume - 0.05, true); }
                else if (e.key === 'm' || e.key === 'M') {
                    if (v.muted || this._volume === 0) this._setVolume(this._volume > 0 ? this._volume : 1, true);
                    else { v.muted = true; this._btnMute.textContent = '🔇'; this._showOsd('🔇 0%'); }
                }
                else if (e.key === 'f' || e.key === 'F') {
                    if (!document.fullscreenElement) this._stage.requestFullscreen?.().catch(() => {});
                    else document.exitFullscreen?.().catch(() => {});
                }
                else if (e.key === 'g' || e.key === 'G') { this._subOffset = Number((this._subOffset - 0.1).toFixed(1)); this._showOsd(`CC ${this._subOffset >= 0 ? '+' : ''}${this._subOffset.toFixed(1)}s`); this._renderSubMenus(); }
                else if (e.key === 'h' || e.key === 'H') { this._subOffset = Number((this._subOffset + 0.1).toFixed(1)); this._showOsd(`CC ${this._subOffset >= 0 ? '+' : ''}${this._subOffset.toFixed(1)}s`); this._renderSubMenus(); }
                else if (e.key === 'n' || e.key === 'N') { window.dispatchEvent(new CustomEvent('anirium:player:step-episode', { detail: { type: 'anirium:player:step-episode', delta: 1 } })); }
                else if (e.key === 'p' || e.key === 'P') { window.dispatchEvent(new CustomEvent('anirium:player:step-episode', { detail: { type: 'anirium:player:step-episode', delta: -1 } })); }
            };
        }

        _toggleMenu(name) {
            this._activeMenu = this._activeMenu === name ? '' : name;
            this._popSubs.classList.toggle('open', this._activeMenu === 'subs');
            this._popAudio.classList.toggle('open', this._activeMenu === 'audio');
            if (this._popSkip) this._popSkip.classList.toggle('open', this._activeMenu === 'skip');
        }

        _renderSkipMenu() {
            if (!this._popSkip) return;
            this._popSkip.innerHTML =
                `<div class="pop-sec">Auto-Skip</div>` +
                `<button type="button" class="pop-item ${this._autoSkipOp ? 'active' : ''}" data-sk="op"><span>Auto-pular OP</span><span>${this._autoSkipOp ? 'ON' : 'OFF'}</span></button>` +
                `<button type="button" class="pop-item ${this._autoSkipEd ? 'active' : ''}" data-sk="ed"><span>Auto-pular ED</span><span>${this._autoSkipEd ? 'ON' : 'OFF'}</span></button>` +
                `<button type="button" class="pop-item ${this._autoNextEp ? 'active' : ''}" data-sk="next"><span>Auto próximo ep</span><span>${this._autoNextEp ? 'ON' : 'OFF'}</span></button>`;
            this._popSkip.querySelectorAll('[data-sk]').forEach((b) => b.addEventListener('click', () => {
                const k = b.getAttribute('data-sk');
                if (k === 'op') this._autoSkipOp = !this._autoSkipOp;
                else if (k === 'ed') this._autoSkipEd = !this._autoSkipEd;
                else if (k === 'next') this._autoNextEp = !this._autoNextEp;
                this._btnAutoSkip.classList.toggle('is-on', this._autoSkipOp || this._autoSkipEd || this._autoNextEp);
                this._renderSkipMenu();
            }));
        }

        connectedCallback() {
            window.addEventListener('keydown', this._onKeyDown);
            this._startFromAttributes();
        }

        disconnectedCallback() {
            window.removeEventListener('keydown', this._onKeyDown);
            clearTimeout(this._hideTimer);
            clearTimeout(this._reconnTimer);
            clearTimeout(this._osdTimer);
            clearInterval(this._pollTimer);
            if (this._ticket && this._ws && this._ws.readyState === WebSocket.OPEN) {
                try { this._ws.send(JSON.stringify({ action: 'close_session', playbackTicket: this._ticket })); } catch (_) {}
            }
            if (this._hls) { try { this._hls.destroy(); } catch (_) {} this._hls = null; }
            if (this._ws) { try { this._ws.close(); } catch (_) {} this._ws = null; }
        }

        attributeChangedCallback(name, oldVal, newVal) {
            if (oldVal === newVal) return;
            if (name === 'locale' && newVal) this._locale = newVal;
            if (name === 'ticket' && newVal) this._ticket = newVal;
            if (name === 'title' && newVal) this._titleEl.textContent = newVal;
            if (name === 'ep' && newVal) this._epBadge.textContent = `EP ${newVal}`;
            if (name === 'resume' && newVal) this._resumeSec = Number(newVal) || 0;
        }

        _startFromAttributes() {
            const locAttr = this.getAttribute('locale');
            if (locAttr) this._locale = locAttr;
            this._ticket = this.getAttribute('ticket') || '';
            this._epBadge.textContent = `EP ${this.getAttribute('ep') || '1'}`;
            const title = this.getAttribute('title') || '';
            if (title) this._titleEl.textContent = title;
            this._resumeSec = Number(this.getAttribute('resume') || 0) || 0;
            this._connectWs();
        }

        _connectWs() {
            if (this._ws) { try { this._ws.close(); } catch (_) {} this._ws = null; }
            clearInterval(this._pollTimer);
            const ws = new WebSocket(DEFAULT_SERVICE_WS);
            this._ws = ws;
            ws.onopen = () => {
                ws.send(JSON.stringify({ action: 'get_stats' }));
                ws.send(JSON.stringify({ action: 'get_manifest', playbackTicket: this._ticket || '' }));
                this._pollTimer = setInterval(() => {
                    if (ws.readyState !== WebSocket.OPEN) return;
                    ws.send(JSON.stringify({ action: 'get_stats' }));
                }, 2000);
            };
            ws.onmessage = (ev) => {
                let msg = null;
                try { msg = JSON.parse(ev.data); } catch (_) { return; }
                const event = msg.event || msg.type || '';
                const payload = msg.payload || msg.data || msg;
                if (event === 'status' || event === 'health') {
                    if (msg.version || payload.version) {
                        this._serviceVersion = String(msg.version || payload.version).replace(/^v/i, '');
                        this._statVer.textContent = `v${this._serviceVersion}`;
                    }
                    if (payload.theme) this._applyTheme(payload.theme);
                    if (payload.locale) this._locale = payload.locale;
                } else if (event === 'pipeline_state' && payload) {
                    if (msg.playbackTicket && !this._ticket) this._ticket = msg.playbackTicket;
                    if (payload.theme) this._applyTheme(payload.theme);
                    if (payload.locale) this._locale = payload.locale;
                    if (payload.phase === 'error') {
                        const reason = String(payload.reason || msg.reason || 'prepare_timeout');
                        this._showOsd(`Erro: ${reason}`);
                    }
                    this._renderRaceHud(payload);
                } else if (event === 'window_error') {
                    const reason = String(payload?.reason || msg.reason || 'prepare_timeout');
                    this._showOsd(`Erro: ${reason}`);
                    this._renderRaceHud({ ...(payload || {}), phase: 'error', reason });
                } else if (event === 'stats' && payload) {
                    const rate = Number(payload.totalDownloadRate ?? payload.downloadRate ?? 0);
                    const peers = Number(payload.totalPeers ?? payload.peers ?? 0);
                    this._statNet.textContent = `${fmtRate(rate)} • ${peers}p`;
                } else if (event === 'window_ready' && payload) {
                    const nextTicket = payload.playbackTicket || msg.playbackTicket || '';
                    if (nextTicket && nextTicket !== this._ticket) {
                        this._ticket = nextTicket;
                        this._subCues = [];
                        this._subRetries = 0;
                        this._selectedSubId = '';
                        this._renderSubtitles(0);
                    }
                    const nextUrl = payload.playlistUrl || msg.playlistUrl || '';
                    if (nextUrl && nextUrl !== this._hlsUrl) {
                        this._applyManifest({
                            ...(this._manifest || {}),
                            playlistUrl: nextUrl,
                            playbackTicket: this._ticket,
                        });
                    }
                } else if (event === 'manifest' && payload) {
                    this._applyManifest(payload);
                } else if (event === 'subtitle_data' && payload) {
                    const vttRaw = typeof payload.vtt === 'string' ? payload.vtt : (typeof payload.content === 'string' ? payload.content : '');
                    this._subCues = parseVtt(vttRaw);
                    this._renderSubtitles(this._video.currentTime || 0);
                    if (this._subCues.length === 0 && this._selectedSubId && (this._subRetries || 0) < 4) {
                        this._subRetries = (this._subRetries || 0) + 1;
                        const retryId = this._selectedSubId;
                        setTimeout(() => {
                            if (this._selectedSubId === retryId && this._ws && this._ws.readyState === WebSocket.OPEN) {
                                this._ws.send(JSON.stringify({ action: 'get_subtitle', playbackTicket: this._ticket || '', id: retryId, trackId: retryId }));
                            }
                        }, 2500);
                    }
                }
            };
            ws.onclose = () => {
                clearInterval(this._pollTimer);
                if (!this.isConnected) return;
                clearTimeout(this._reconnTimer);
                this._reconnTimer = setTimeout(() => { if (this.isConnected) this._connectWs(); }, 1500);
            };
        }

        _applyTheme(theme) {
            if (!theme || typeof theme !== 'object') return;
            if (theme.accent) this.style.setProperty('--accent', theme.accent);
            if (theme.background) this.style.setProperty('--bg', theme.background);
            if (theme.text) this.style.setProperty('--text', theme.text);
            if (theme.secondary) this.style.setProperty('--secondary', theme.secondary);
        }

        _renderRaceHud(p) {
            const stage = p.stage || p.phase || 'identity';
            const elapsed = Number(p.elapsedSec) || 0;
            const milestone = Math.max(1, Number(p.milestoneSec || p.nextMilestoneSec) || 60);
            const ratio = stage === 'remux_full' ? 1 : Math.max(0.08, Math.min(1, elapsed / milestone));
            if (this._orbArc) this._orbArc.style.strokeDashoffset = String(276.46 * (1 - ratio));
            if (this._orbOrbit) this._orbOrbit.classList.toggle('on', stage === 'identity' || stage === 'sources' || stage === 'metadata_race');
            this._modeBadge.textContent = (p.mode === 'full' || stage === 'remux_full') ? '●' : '▦';

            const isRemuxFull = stage === 'remux_full';
            const isRemuxBlocks = stage === 'remux_blocks';
            if (this._fuseBar) this._fuseBar.classList.toggle('on', isRemuxFull);
            if (this._blockPreview) this._blockPreview.classList.toggle('on', isRemuxBlocks);

            const mags = Array.isArray(p.magnets) ? p.magnets.slice(0, 6) : [];
            if (mags.length > 0 && !isRemuxFull) {
                this._magnetList.innerHTML = mags.map((m) => {
                    const pct = Math.max(2, Math.min(100, Math.round((Number(m.progress) || 0) * 100)));
                    const cls = m.state === 'winner' ? 'winner' : (m.state === 'eliminated' ? 'eliminated' : '');
                    return `<div class="magnet-row ${cls}"><div class="magnet-track"><div class="magnet-fill" style="width:${pct}%"></div></div></div>`;
                }).join('');
                const topRate = mags.reduce((acc, m) => Math.max(acc, Number(m.rateBps) || 0), 0);
                if (this._ambientMetric) this._ambientMetric.textContent = topRate > 1024 ? fmtRate(topRate) : '';
            } else {
                this._magnetList.innerHTML = '';
            }
        }

        _applyManifest(m) {
            this._manifest = m;
            if (m.theme) this._applyTheme(m.theme);
            if (m.locale) this._locale = m.locale;
            if (Number(m.episodeDuration) > 0) this._duration = Number(m.episodeDuration);
            if (m.timeline && m.timeline.mode) this._modeBadge.textContent = m.timeline.mode === 'blocks' ? '▦' : '●';
            this._renderTimelineBuffer();
            this._renderSubMenus();
            this._renderAudioMenu();

            const remuxedEnd = Number(m.cachedEnd ?? m.timeline?.remuxedEndSec ?? 0);
            if (remuxedEnd > 0 && this._prep && !this._prep.classList.contains('hidden')) {
                if (this._fuseBar) this._fuseBar.classList.add('on');
                if (this._fuseFill) this._fuseFill.style.width = `${Math.max(2, Math.min(100, (remuxedEnd / Math.max(1, this._duration)) * 100)).toFixed(2)}%`;
                if (this._ambientMetric) this._ambientMetric.textContent = `${fmtTime(remuxedEnd)} / ${fmtTime(this._duration)}`;
            }
            const url = m.masterPlaylistUrl ? `${DEFAULT_SERVICE_HTTP}${m.masterPlaylistUrl.startsWith('/') ? '' : '/'}${m.masterPlaylistUrl}` : '';
            if (url && m.status === 'ready' && remuxedEnd > 0 && !this._sessionActive) {
                this._sessionActive = true;
                this._attachHls(url);
            }
        }

        async _attachHls(url) {
            try {
                const Hls = await ensureHls();
                if (this._hls) { try { this._hls.destroy(); } catch (_) {} }
                if (Hls && Hls.isSupported()) {
                    const hls = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 90 });
                    this._hls = hls;
                    hls.loadSource(url);
                    hls.attachMedia(this._video);
                    hls.on(Hls.Events.MANIFEST_PARSED, () => {
                        this._prep.classList.add('hidden');
                        this._video.play().catch(() => {
                            this._video.muted = true;
                            if (this._btnMute) this._btnMute.textContent = '🔇';
                            this._video.play().catch(() => {});
                        });
                    });
                    hls.on(Hls.Events.ERROR, (_ev, data) => {
                        if (data && data.fatal) {
                            try { hls.destroy(); } catch (_) {}
                            if (this._hls === hls) this._hls = null;
                            this._sessionActive = false;
                        }
                    });
                } else if (this._video.canPlayType('application/vnd.apple.mpegurl')) {
                    this._video.src = url;
                    this._video.play().catch(() => {});
                } else {
                    this._sessionActive = false;
                }
            } catch (_) {
                this._sessionActive = false;
            }
        }

        _getSubList() {
            const m = this._manifest || {};
            if (Array.isArray(m.subtitleTracks) && m.subtitleTracks.length > 0) return m.subtitleTracks;
            if (Array.isArray(m.subtitles)) return m.subtitles;
            return [];
        }

        _getAudioList() {
            const m = this._manifest || {};
            if (Array.isArray(m.audioTracks) && m.audioTracks.length > 0) return m.audioTracks;
            if (Array.isArray(m.audioChoices) && m.audioChoices.length > 0) return m.audioChoices;
            if (Array.isArray(m.audios)) return m.audios;
            return [];
        }

        _renderSubMenus() {
            const subs = this._getSubList();
            const targetLang = canonicalLang(this._locale);
            if (!this._userPickedSub && subs.length > 0) {
                const nativeMatch = subs.find((s) => !String(s.id || '').startsWith('translated-') && canonicalLang(s.language || s.label || s.title) === targetLang);
                const translatedMatch = subs.find((s) => String(s.id || '').startsWith('translated-') && canonicalLang(s.language || s.label || s.title) === targetLang);
                const fallbackMatch = subs.find((s) => !String(s.id || '').startsWith('translated-'));
                const pick = nativeMatch || translatedMatch || fallbackMatch;
                if (pick && pick.id !== this._selectedSubId) this._selectSubtitle(pick.id, pick.language || pick.label || '', false);
            }
            const liveOffTxt = `${this._subOffset > 0 ? '+' : ''}${this._subOffset.toFixed(1)}s`;
            const sizes = [['S', 0.85], ['M', 1], ['L', 1.2], ['XL', 1.4]];
            this._popSubs.innerHTML =
                `<div class="pop-sec">Sincronia (G / H)</div>` +
                `<div class="pop-row">` +
                `<button type="button" class="pop-chip" data-delta="-2">-2s</button>` +
                `<button type="button" class="pop-chip" data-delta="-0.1">-0.1s</button>` +
                `<button type="button" class="pop-chip active" data-delta="reset">${liveOffTxt}</button>` +
                `<button type="button" class="pop-chip" data-delta="0.1">+0.1s</button>` +
                `<button type="button" class="pop-chip" data-delta="2">+2s</button>` +
                `</div>` +
                `<div class="pop-sec">Estilo</div>` +
                `<div class="pop-row">${sizes.map(([lbl, sc]) => `<button type="button" class="pop-chip ${Math.abs(this._subScale - sc) < 0.01 ? 'active' : ''}" data-sc="${sc}">${lbl}</button>`).join('')}` +
                `<button type="button" class="pop-chip ${this._subBg ? 'active' : ''}" data-bg="1">Fundo</button></div>` +
                `<div class="pop-sec">Faixas (${subs.length})</div>` +
                `<button type="button" class="pop-item ${!this._selectedSubId ? 'active' : ''}" data-sub="" data-lang=""><span>Desativada</span></button>` +
                subs.map((s) => {
                    const label = s.label || s.title || s.language || s.id;
                    const lang = s.language || label;
                    const active = s.id === this._selectedSubId ? 'active' : '';
                    return `<button type="button" class="pop-item ${active}" data-sub="${String(s.id || '')}" data-lang="${String(lang)}"><span>${String(label)}</span></button>`;
                }).join('');

            this._popSubs.querySelectorAll('[data-delta]').forEach((b) => b.addEventListener('click', () => {
                const raw = b.getAttribute('data-delta');
                this._subOffset = raw === 'reset' ? 0 : Number((this._subOffset + Number(raw)).toFixed(1));
                this._showOsd(`CC ${this._subOffset > 0 ? '+' : ''}${this._subOffset.toFixed(1)}s`);
                this._renderSubtitles(this._video.currentTime || 0);
                this._renderSubMenus();
            }));
            this._popSubs.querySelectorAll('[data-sc]').forEach((b) => b.addEventListener('click', () => {
                this._subScale = Number(b.getAttribute('data-sc'));
                this.style.setProperty('--sub-scale', String(this._subScale));
                this._renderSubMenus();
            }));
            this._popSubs.querySelectorAll('[data-bg]').forEach((b) => b.addEventListener('click', () => {
                this._subBg = !this._subBg;
                this._renderSubMenus();
            }));
            this._popSubs.querySelectorAll('[data-sub]').forEach((b) => b.addEventListener('click', () => {
                this._userPickedSub = true;
                this._selectSubtitle(b.getAttribute('data-sub') || '', b.getAttribute('data-lang') || '', true);
                this._toggleMenu('');
            }));
        }

        _renderAudioMenu() {
            const audios = this._getAudioList();
            if (!this._selectedAudioId && audios.length > 0) {
                this._selectedAudioId = String(audios[0].id || audios[0].lang || audios[0].language || '');
                this._selectedAudioLang = String(audios[0].language || audios[0].lang || audios[0].label || '');
            }
            this._popAudio.innerHTML = `<div class="pop-sec">Áudio (${audios.length})</div>` +
                (audios.map((a) => {
                    const id = String(a.id || a.lang || a.language || '');
                    const label = String(a.label || a.title || a.language || id);
                    const lang = String(a.language || a.lang || label);
                    const active = id === this._selectedAudioId ? 'active' : '';
                    return `<button type="button" class="pop-item ${active}" data-audio="${id}" data-lang="${lang}"><span>${label}</span></button>`;
                }).join('') || '<div style="padding:8px;opacity:.6;font-size:12px;">Áudio padrão</div>');
            this._popAudio.querySelectorAll('[data-audio]').forEach((b) => b.addEventListener('click', () => {
                const id = b.getAttribute('data-audio') || '';
                this._selectedAudioId = id;
                this._selectedAudioLang = b.getAttribute('data-lang') || '';
                if (this._ws && this._ws.readyState === WebSocket.OPEN) {
                    this._ws.send(JSON.stringify({ action: 'set_audio', playbackTicket: this._ticket, audio: id, lang: id }));
                }
                this._toggleMenu('');
            }));
        }

        _selectSubtitle(id, lang, userInitiated) {
            this._selectedSubId = id;
            this._selectedSubLang = lang || '';
            this._subRetries = 0;
            if (!id) {
                this._subCues = [];
                this._renderSubtitles(this._video.currentTime || 0);
                return;
            }
            if (this._ws && this._ws.readyState === WebSocket.OPEN) {
                this._ws.send(JSON.stringify({ action: 'set_subtitle', playbackTicket: this._ticket || '', id, trackId: id, userInitiated }));
                this._ws.send(JSON.stringify({ action: 'get_subtitle', playbackTicket: this._ticket || '', id, trackId: id }));
            }
        }

        _renderSubtitles(t) {
            const adj = t - this._subOffset;
            const sameLang = Boolean(this._selectedAudioLang && this._selectedSubLang &&
                canonicalLang(this._selectedAudioLang) === canonicalLang(this._selectedSubLang));
            const active = this._subCues.filter((c) => adj >= c.start && adj <= c.end);
            const posEls = [];
            const stackEls = [];
            for (const c of active) {
                if (c.isPositioned) {
                    const top = c.linePct !== null ? c.linePct : 14;
                    const left = c.posPct !== null ? c.posPct : 50;
                    posEls.push(`<span class="sub-cue pos ${this._subBg ? 'bg-on' : ''}" style="top:${top}%;left:${left}%;text-align:${c.align};">${c.text}</span>`);
                } else if (!sameLang) {
                    stackEls.push(`<span class="sub-cue ${this._subBg ? 'bg-on' : ''}">${c.text}</span>`);
                }
            }
            this._subStack.innerHTML = stackEls.join('');
            this._subLayer.querySelectorAll('.sub-cue.pos').forEach((el) => el.remove());
            if (posEls.length > 0) this._subLayer.insertAdjacentHTML('beforeend', posEls.join(''));
        }

        _checkSkipTimes(t) {
            if (this._autoNextEp && !this._nextTriggered && this._duration > 60 && t >= this._duration - 3) {
                this._nextTriggered = true;
                window.dispatchEvent(new CustomEvent('anirium:player:step-episode', { detail: { type: 'anirium:player:step-episode', delta: 1 } }));
                return;
            }
            const st = this._manifest?.skipTimes || null;
            if (!st) { this._skipBtn.classList.remove('on'); return; }
            const check = (seg, label, autoEnabled) => {
                if (!seg) return false;
                const s = Number(seg.start ?? seg.startTime ?? 0);
                const e = Number(seg.end ?? seg.endTime ?? 0);
                if (e > s && t >= s && t < e - 1.5) {
                    if (autoEnabled && !this._video.paused) {
                        this._skipBtn.classList.remove('on');
                        this._video.currentTime = e;
                        this._showOsd(`${label} ⏭`);
                        return true;
                    }
                    this._skipBtn.textContent = `Pular ${label} ›`;
                    this._skipBtn.setAttribute('data-target', String(e));
                    this._skipBtn.classList.add('on');
                    return true;
                }
                return false;
            };
            if (!check(st.op || st.intro, 'OP', this._autoSkipOp) && !check(st.ed || st.outro, 'ED', this._autoSkipEd)) {
                this._skipBtn.classList.remove('on');
            }
        }

        _renderTimelineBuffer() {
            const dur = Math.max(1, this._duration);
            const tl = this._manifest?.timeline || null;
            if (tl && tl.mode === 'blocks' && Array.isArray(tl.downloadedRanges)) {
                this._tlBlocks.innerHTML = tl.downloadedRanges.map((b) => {
                    if (!Array.isArray(b) || b.length < 2) return '';
                    const s = Math.max(0, Math.min(dur, Number(b[0]) || 0));
                    const e = Math.max(s, Math.min(dur, Number(b[1]) || 0));
                    if (!(e > s)) return '';
                    return `<div class="tl-block" style="left:${((s / dur) * 100).toFixed(2)}%;width:${(((e - s) / dur) * 100).toFixed(2)}%"></div>`;
                }).join('');
            } else {
                this._tlBlocks.innerHTML = '';
            }
            const remuxedEnd = tl && Number.isFinite(Number(tl.remuxedEndSec))
                ? Number(tl.remuxedEndSec)
                : Number(this._manifest?.cachedEnd || 0);
            let brEnd = 0;
            try {
                const br = this._video.buffered;
                if (br && br.length > 0) brEnd = br.end(br.length - 1);
            } catch (_) {}
            this._tlBuffer.style.width = `${Math.max(0, Math.min(100, (Math.max(remuxedEnd, brEnd) / dur) * 100)).toFixed(2)}%`;
        }

        _onTimeUpdate() {
            const t = this._video.currentTime || 0;
            const dur = Math.max(1, this._duration);
            this._tlPlayed.style.width = `${Math.max(0, Math.min(100, (t / dur) * 100)).toFixed(2)}%`;
            this._timeReadout.textContent = `${fmtTime(t)} / ${fmtTime(this._duration)}`;
            this._renderTimelineBuffer();
            this._renderSubtitles(t);
            this._checkSkipTimes(t);
        }
    }

    customElements.define('anirium-player', AniriumPlayer);
})();
