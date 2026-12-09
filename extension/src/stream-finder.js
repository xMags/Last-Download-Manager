// Sends the background the inline script of an embedded player that hides its stream from the
// network (see src/player-streams.js), so LDM can offer that stream. Runs once in every frame and
// only looks for two names in the frame's inline scripts; the background reads and checks the rest.
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (globalThis.__ldmStreamFinder) {
    return;  // injected twice (on install and by the manifest)
  }
  globalThis.__ldmStreamFinder = true;

  // The same bound as MAX_PLAYER_SCRIPT_CHARS in src/player-streams.js (a page script is no module).
  const MAX_SCRIPT_CHARS = 2 * 1024 * 1024;

  for (const script of document.querySelectorAll('script:not([src])')) {
    const text = script.textContent ?? '';
    if (text.length <= MAX_SCRIPT_CHARS && text.includes('/native.m3u8') && text.includes('MSG_ID')) {
      try {
        api.runtime.sendMessage({ type: 'player-script', text }).catch(() => {});
      } catch {
        // the extension was reloaded; this frame's script is orphaned
      }
      return;
    }
  }
})();
