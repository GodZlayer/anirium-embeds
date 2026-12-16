import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');

function extractBlock(startMarker, endMarker) {
    const start = html.indexOf(startMarker);
    assert.ok(start !== -1, `Missing start marker: ${startMarker}`);
    const end = html.indexOf(endMarker, start);
    assert.ok(end !== -1, `Missing end marker: ${endMarker}`);
    return html.slice(start, end);
}

const i18nScript = extractBlock('const PLAYER_I18N = {', 'function isPrivateLANHostname(host)');

function createSandbox({ search = '', savedLang = '' } = {}) {
    const teleVersion = { textContent: '', title: '' };
    const sandbox = {
        params: new URLSearchParams(search),
        localStorage: {
            getItem: (k) => (k === 'anirium_lang' ? savedLang : null),
        },
        navigator: { language: 'en-US' },
        state: {
            uiLang: 'pt-BR',
            playerVersion: (new URLSearchParams(search).get('v') || '').trim().replace(/^v/i, ''),
            serviceVersion: '',
        },
        dom: { teleVersion },
    };
    vm.createContext(sandbox);
    sandbox.PLAYER_I18N = vm.runInContext(`${i18nScript}\nPLAYER_I18N;`, sandbox);
    return { sandbox, teleVersion };
}

test('PLAYER_I18N supports all 6 canonical site languages with identical keys and delta interpolation', () => {
    const { sandbox } = createSandbox();
    const expectedLangs = ['pt-BR', 'en-US', 'ja-JP', 'es-ES', 'fr-FR', 'de-DE'];
    const baseKeys = Object.keys(sandbox.PLAYER_I18N['pt-BR']).sort();

    for (const lang of expectedLangs) {
        assert.ok(sandbox.PLAYER_I18N[lang], `Missing language ${lang}`);
        assert.deepEqual(Object.keys(sandbox.PLAYER_I18N[lang]).sort(), baseKeys, `Key mismatch for ${lang}`);
        sandbox.state.uiLang = lang;
        const epText = sandbox.t('episodeBadge', { ep: 12 });
        assert.ok(epText.includes('12'), `Delta {ep} not interpolated for ${lang}: ${epText}`);
        assert.ok(!epText.includes('{ep}'), `Unresolved placeholder in ${lang}: ${epText}`);
    }
});

test('resolveInitialPlayerLang uses navigator language before service sync (no site param/storage coupling)', () => {
    assert.equal(createSandbox({ search: '?lang=ja-JP' }).sandbox.resolveInitialPlayerLang(), 'en-US');
    assert.equal(createSandbox({ savedLang: 'fr-FR' }).sandbox.resolveInitialPlayerLang(), 'en-US');
    assert.equal(createSandbox({}).sandbox.resolveInitialPlayerLang(), 'en-US');
    const { sandbox } = createSandbox({});
    sandbox.setPlayerLanguage('ja-JP');
    assert.equal(sandbox.state.uiLang, 'ja-JP');
    sandbox.setPlayerLanguage('de');
    assert.equal(sandbox.state.uiLang, 'de-DE');
});

test('updateVersionBadge displays service version cleanly without wiping on empty updates', () => {
    const { sandbox, teleVersion } = createSandbox({ search: '?lang=en-US' });

    sandbox.updateVersionBadge('');
    assert.equal(teleVersion.textContent, 'v—');

    sandbox.updateVersionBadge('2.4.36');
    assert.equal(teleVersion.textContent, 'v2.4.36');
    assert.equal(teleVersion.title, 'Anirium Service v2.4.36');

    // Calling updateVersionBadge('') later (e.g. on manifest refresh) must NOT wipe serviceVersion
    sandbox.updateVersionBadge('');
    assert.equal(teleVersion.textContent, 'v2.4.36');
});

test('updateVersionBadge shows both versions only when player and service versions differ', () => {
    const { sandbox, teleVersion } = createSandbox({ search: '?lang=pt-BR&v=2.4.35' });
    sandbox.updateVersionBadge('2.4.36');
    assert.equal(teleVersion.textContent, 'P v2.4.35 • S v2.4.36');

    sandbox.updateVersionBadge('2.4.35');
    assert.equal(teleVersion.textContent, 'v2.4.35');
});
