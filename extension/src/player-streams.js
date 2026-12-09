// Streams a page's own player hides from the network. Some embedded players build their playlist
// inside the page (a data: address with made-up segment addresses) and fetch encrypted segments
// under other names, so no manifest ever crosses the network for src/media-detect.js to see. The
// player family handled here keeps a standard AES-128 HLS playlist for browsers without Media
// Source Extensions, at "<frame origin>/<prefix>/<video id>/native.m3u8?t=<token>", and writes the
// video id, the token and that path into an inline script of its frame. LDM downloads such a
// playlist like any other.
//
// The script text comes from the page (src/stream-finder.js), so it is only searched for these
// values, each checked strictly; the origin is the frame's own, as the browser reports it.

// The most text of one script the page script sends and this module reads.
export const MAX_PLAYER_SCRIPT_CHARS = 2 * 1024 * 1024;

// `"/m/" + MSG_ID + "/native.m3u8"`: the fallback's path, with the prefix the player uses.
const NATIVE_PATH = /["'](\/[A-Za-z0-9_-]{1,32}\/)["']\s*\+\s*MSG_ID\s*\+\s*["']\/native\.m3u8["']/;
const VIDEO_ID = /\b(?:var|let|const)\s+MSG_ID\s*=\s*(\d{1,15})\s*;/;
const TOKEN = /\b(?:var|let|const)\s+STOK\s*=\s*["']([A-Za-z0-9._~-]{1,512})["']\s*;/;

/**
 * The address of the standard HLS playlist the player in `scriptText` falls back to, or null when
 * the script is not such a player's.
 * @param {string} scriptText an inline script of the frame
 * @param {string} frameUrl the frame's address, as the browser reports it (never the page's word)
 */
export function playerStream(scriptText, frameUrl) {
  if (typeof scriptText !== 'string' || scriptText.length > MAX_PLAYER_SCRIPT_CHARS || typeof frameUrl !== 'string') {
    return null;
  }
  let origin;
  try {
    const frame = new URL(frameUrl);
    if (frame.protocol !== 'https:' && frame.protocol !== 'http:') {
      return null;
    }
    origin = frame.origin;
  } catch {
    return null;
  }
  const prefix = NATIVE_PATH.exec(scriptText)?.[1];
  const videoId = VIDEO_ID.exec(scriptText)?.[1];
  if (!prefix || !videoId) {
    return null;
  }
  // The player asks without a token when it has none; the playlist then decides.
  const token = TOKEN.exec(scriptText)?.[1];
  return `${origin}${prefix}${videoId}/native.m3u8${token ? `?t=${encodeURIComponent(token)}` : ''}`;
}
