import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MediaDetector } from '../src/media-detect.js';
import { MAX_PLAYER_SCRIPT_CHARS, playerStream } from '../src/player-streams.js';

// The parts of such a player's inline script that matter, as it writes them.
const PLAYER = `
var STOK = "1796861957.807ed2b5eaf8f690.78b742ba537be2c675869a8b409c93c4aa238bb7";
var MSG_ID = 363191;
var BASE_URL = location.origin + "/b";
function mediaPL(durs, td, segPrefix) { return "https://xseg.invalid/?" + segPrefix; }
(async function() {
  if (!window.MediaSource && !window.ManagedMediaSource) {
    _vn.src = "/m/" + MSG_ID + "/native.m3u8" + (typeof STOK !== "undefined" && STOK ? ("?t=" + encodeURIComponent(STOK)) : "");
  }
})();
`;
const FRAME = 'https://player.test/e/q0ZIcSJg9Iv4';
const STREAM = 'https://player.test/m/363191/native.m3u8?t=1796861957.807ed2b5eaf8f690.78b742ba537be2c675869a8b409c93c4aa238bb7';

test('the player\'s standard playlist is found on the frame\'s own origin', () => {
  assert.equal(playerStream(PLAYER, FRAME), STREAM);
  assert.equal(playerStream(PLAYER, 'http://other.test:8080/embed/1?x=1#y'),
    'http://other.test:8080/m/363191/native.m3u8?t=1796861957.807ed2b5eaf8f690.78b742ba537be2c675869a8b409c93c4aa238bb7');
});

test('the path prefix is the one the player names', () => {
  assert.equal(playerStream(PLAYER.replace('"/m/"', '\'/hn/\''), FRAME),
    STREAM.replace('/m/', '/hn/'));
});

test('without a token the playlist is asked for without one', () => {
  assert.equal(playerStream(PLAYER.replace(/var STOK = "[^"]*";/, ''), FRAME), 'https://player.test/m/363191/native.m3u8');
});

test('scripts of other players, or values out of shape, give nothing', () => {
  assert.equal(playerStream('var MSG_ID = 5; var url = "/native.m3u8";', FRAME), null, 'no fallback path');
  assert.equal(playerStream(PLAYER.replace('var MSG_ID = 363191;', 'var MSG_ID = "363191";'), FRAME), null, 'id not a number');
  assert.equal(playerStream(PLAYER.replace('var MSG_ID = 363191;', 'var MSG_ID = 1234567890123456;'), FRAME), null,
    'id too long');
  assert.equal(playerStream(PLAYER.replace('"/m/"', '"/a/../"'), FRAME), null, 'prefix with a dot path');
  assert.equal(playerStream(PLAYER.replace('"/m/"', '"//evil.test/"'), FRAME), null, 'prefix naming another host');
  assert.equal(playerStream(PLAYER.replace(/var STOK = "[^"]*"/, 'var STOK = "a&b=c"'), FRAME),
    'https://player.test/m/363191/native.m3u8', 'a token with other characters is left out');
});

test('only a web frame, and a script within the bound, counts', () => {
  assert.equal(playerStream(PLAYER, 'about:blank'), null);
  assert.equal(playerStream(PLAYER, 'data:text/html,x'), null);
  assert.equal(playerStream(PLAYER, 'not an address'), null);
  assert.equal(playerStream(PLAYER, undefined), null);
  assert.equal(playerStream(undefined, FRAME), null);
  assert.equal(playerStream(PLAYER + ' '.repeat(MAX_PLAYER_SCRIPT_CHARS), FRAME), null);
});

function detector({ enabled = true, media = { types: ['mp4'] } } = {}) {
  const sent = [];
  const tab = { id: 7, url: 'https://site.test/videos/one/', title: 'One', incognito: false };
  const api = {
    tabs: { get: async (id) => (id === tab.id ? tab : Promise.reject(new Error('no tab'))) },
    cookies: { getAll: async () => [], getAllCookieStores: async () => [] },
  };
  const connection = { post: (message) => { sent.push(message); return true; } };
  const instance = new MediaDetector(api, connection, { ready: Promise.resolve(), isEnabled: () => enabled,
    rules: () => ({ media }), userAgent: 'UA' });
  return { instance, sent };
}

test('a player\'s hidden stream is reported as an HLS stream of its tab and frame', async () => {
  const { instance, sent } = detector();
  const sender = { tab: { id: 7 }, frameId: 3, url: FRAME };
  await instance.onPlayerScript(sender, PLAYER);
  await instance.onPlayerScript(sender, PLAYER);
  assert.equal(sent.length, 1, 'once per page');
  assert.equal(sent[0].type, 'media');
  assert.equal(sent[0].kind, 'hls');
  assert.equal(sent[0].url, STREAM);
  assert.equal(sent[0].tabId, 7);
  assert.equal(sent[0].frameId, 3);
  assert.equal(sent[0].pageUrl, 'https://site.test/videos/one/');
});

test('a hidden stream follows the same rules as one seen on the network', async () => {
  const sender = { tab: { id: 7 }, frameId: 3, url: FRAME };
  for (const options of [{ enabled: false }, { media: { types: [] } }, { media: { enabled: false, types: ['mp4'] } },
    { media: { types: ['mp4'], siteExceptions: ['site.test'] } }]) {
    const { instance, sent } = detector(options);
    await instance.onPlayerScript(sender, PLAYER);
    assert.equal(sent.length, 0, JSON.stringify(options));
  }
  const { instance, sent } = detector();
  await instance.onPlayerScript({ frameId: 0, url: FRAME }, PLAYER);
  await instance.onPlayerScript({ tab: { id: 7 }, frameId: 0, url: FRAME }, 'var x = 1;');
  assert.equal(sent.length, 0, 'no tab, or not a player\'s script');
});
