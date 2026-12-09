// The extension's background script: keeps the connection to LDM, the cached capture rules and the
// toolbar button. Runs as a service worker in Chrome and Edge and as an event page in Firefox, so
// it may be stopped when idle; everything that must survive lives in storage.local.

import { AllLinks, LinksMessage } from './all-links.js';
import { browserInfo } from './browser-info.js';
import { DownloadCapture } from './capture.js';
import { baseName } from './capture-rules.js';
import { LdmConnection, State } from './connection.js';
import { applyMenu, clickedAddress, clickedVideoPage, menuItems, MenuId } from './context-menu.js';
import { FormPosts } from './form-posts.js';
import { downloadVerdict, keySettings, sendsForcedLinkToLdm } from './key-rules.js';
import { cleanKeys, LinkClicks } from './link-clicks.js';
import { MediaDetector } from './media-detect.js';
import { OffTabDownloads } from './off-tab-downloads.js';
import { OffTabs } from './off-tabs.js';
import { replacesPage } from './media-rules.js';
import { isDownloadAddress, makeCookies, makeSiteRequest, menuSettings, parseCookiesRequest, parseMediaList }
  from './protocol.js';
import { cookieStoreFor } from './cookie-stores.js';
import { isSiteAddress, SitePages } from './site-pages.js';
import { applyToolbar, toolbarAppearance } from './toolbar.js';
import { VideoPositions } from './video-positions.js';

const api = globalThis.browser ?? globalThis.chrome;

const RECONNECT_ALARM = 'ldm-reconnect';
// Chrome's shortest alarm period. Each attempt starts ldm-host.exe, which exits at once while LDM
// is not running, so this costs nothing noticeable.
const RECONNECT_MINUTES = 0.5;

let enabled = true;
// Capture rules from LDM's Options, kept while LDM is not running.
let rules = { capturedExtensions: [], siteExceptions: [], addressExceptions: [] };

const connection = new LdmConnection(api, {
  helloInfo: async () => ({
    ...(await browserInfo(api, navigator)),
    extensionVersion: api.runtime.getManifest().version,
    incognitoAllowed: await api.extension.isAllowedIncognitoAccess(),
  }),
  onConfig: (config) => {
    const menuChanged = JSON.stringify(menuOf(config)) !== JSON.stringify(menuOf(rules));
    rules = config;
    api.storage.local.set({ config });
    if (menuChanged) {
      updateMenu();
    }
    // Each config follows a new connection or a change in LDM's Options: with site videos on,
    // LDM hears the open tabs' site addresses again (it ignores a video it already knows).
    if (config.sitePages) {
      sitePages.announceAll().catch((error) => console.warn('LDM: site pages failed', error));
    } else {
      sitePages.stopWatching();
    }
  },
  onMessage: (message) => {
    // LDM has something to offer for a tab (or no longer): follow that tab's video for the panel.
    const mediaList = parseMediaList(message);
    if (mediaList) {
      videoPositions.setHasMedia(mediaList.tabId, mediaList.hasMedia);
      return;
    }
    // The Site Grabber asks for the cookies the browser sends to a project's start page. Only the
    // normal store's: a private window's session stays out of a project LDM keeps.
    const cookiesRequest = parseCookiesRequest(message);
    if (cookiesRequest) {
      api.cookies.getAll({ url: cookiesRequest.url })
        .catch(() => [])
        .then((cookies) => connection.post(makeCookies(cookiesRequest.requestId, cookies ?? [])));
      return;
    }
    // Refresh download address (checklist ENG-08): LDM asks to open the page a download came from.
    if (message?.type === 'open-page' && isDownloadAddress(message.url) && /^https?:/i.test(message.url)) {
      api.tabs.create({ url: message.url, active: true })
        .then((tab) => api.windows?.update(tab.windowId, { focused: true }))
        .catch((error) => console.warn('LDM: could not open the page', error));
    }
  },
  onState: (state) => {
    render();
    if (state === State.Connected) {
      // A new LDM knows nothing of the tabs yet: report their media again as it comes.
      mediaDetector.forgetAll();
      videoPositions.forgetAll();
    }
    if (state === State.Connected || state === State.Connecting) {
      api.alarms.clear(RECONNECT_ALARM);
    } else {
      api.alarms.create(RECONNECT_ALARM, { periodInMinutes: RECONNECT_MINUTES });
    }
  },
});

const settingsLoaded = api.storage.local.get(['enabled', 'config']).then((stored) => {
  enabled = stored.enabled !== false;
  rules = { ...rules, ...(stored.config ?? {}) };
});

const clicks = new LinkClicks();
const forms = new FormPosts();
const offTabs = new OffTabs(api);
const offTabDownloads = new OffTabDownloads(api, (tabId) => offTabs.isOff(tabId));

const capture = new DownloadCapture(api, connection, {
  ready: Promise.all([settingsLoaded, offTabs.ready]),
  fromOffTab: (download) => offTabDownloads.fromOffTab(download),
  isEnabled: () => enabled,
  rules: () => rules,
  postFor: (url) => forms.postFor(url),
  keyVerdict: ({ url, finalUrl, referrer, mimeType, fileName }) => {
    const clickKeys = clicks.clickKeysFor({ url, finalUrl, referrer });
    const heldKeys = clicks.heldKeys();
    const verdict = downloadVerdict(keySettings(rules), clickKeys, heldKeys, mimeType, fileName);
    // Shown in the extension's own console only; helps answer "why did LDM (not) take this?".
    console.info('LDM: download', url, { verdict, clickKeys, heldKeys });
    return verdict;
  },
  userAgent: navigator.userAgent,
  canHideDownloadUi: typeof api.downloads.setUiOptions === 'function',
});

const allLinks = new AllLinks(api, connection, { userAgent: navigator.userAgent, tell });

const mediaDetector = new MediaDetector(api, connection, {
  ready: settingsLoaded,
  isEnabled: () => enabled,
  rules: () => rules,
  userAgent: navigator.userAgent,
});
const videoPositions = new VideoPositions(api, connection, (tabId) => offTabs.isOff(tabId));
const sitePages = new SitePages(api, connection, {
  ready: settingsLoaded,
  isEnabled: () => enabled && rules.sitePages === true,
  hosts: () => rules.siteHosts ?? null,
  signInHosts: () => rules.signInHosts ?? [],
  cookiesFor: signInCookies,
  userAgent: navigator.userAgent,
});

/**
 * The cookies the browser sends to `url`, from the store of `tab`'s window (a private window has
 * its own): the user's sign-in for a site LDM's Options let sign in. None when that store cannot
 * be found.
 */
async function signInCookies(url, tab) {
  const storeId = await cookieStoreFor(api, tab);
  if (storeId === null) {
    return [];
  }
  return (await api.cookies.getAll(storeId ? { url, storeId } : { url }).catch(() => [])) ?? [];
}

/** Shows `text` in the page the user is on; pages the browser protects show nothing. */
function tell(tab, text) {
  if (tab?.id === undefined) {
    return;
  }
  api.scripting.executeScript({ target: { tabId: tab.id }, func: (message) => alert(message), args: [text] })
    .catch(() => console.warn('LDM:', text));
}

// The right-click items the config turns on. "Download video" needs an LDM that takes site
// requests: one with site videos on that sends its list of sites (an older one would close the
// connection on the unknown message).
function menuOf(config) {
  return { ...menuSettings(config), videos: config?.sitePages === true && Array.isArray(config?.siteHosts) };
}

// Menu updates run one after another, so a removeAll never races the creates of another update.
let menuUpdate = Promise.resolve();
function updateMenu() {
  menuUpdate = menuUpdate
    .then(() => applyMenu(api, menuItems({ ...menuOf(rules), enabled })))
    .catch((error) => console.warn('LDM: could not update the right-click menu', error));
}

async function onMenuClick(info, tab) {
  await settingsLoaded;
  switch (info.menuItemId) {
    case MenuId.Link:
    case MenuId.Page: {
      const href = clickedAddress(info);
      if (!isDownloadAddress(href)) {
        tell(tab, 'Last Download Manager cannot download this address: it is only valid inside this page.');
      } else if (!(await capture.sendLink(href, isDownloadAddress(info.pageUrl) ? info.pageUrl : undefined,
        { chosen: true, tab }))) {
        tell(tab, LinksMessage.NoContact);
      }
      break;
    }
    case MenuId.Integration:
      await setEnabled(info.checked === true);
      break;
    case MenuId.Selected:
    case MenuId.All:
      await allLinks.start(tab, info.frameId ?? 0, info.menuItemId === MenuId.Selected);
      break;
    case MenuId.VideoPage:
    case MenuId.VideoLink: {
      const page = clickedVideoPage(info);
      const signIn = isSiteAddress(page, rules.signInHosts ?? []);
      const message = makeSiteRequest({
        url: page,
        cookies: signIn ? await signInCookies(page, tab) : undefined,
        referrer: info.menuItemId === MenuId.VideoLink ? info.pageUrl : undefined,
        incognito: Boolean(tab?.incognito),
        pageTitle: info.menuItemId === MenuId.VideoPage ? tab?.title : undefined,
        tabId: info.menuItemId === MenuId.VideoPage ? tab?.id : undefined,
        userAgent: navigator.userAgent,
      });
      if (!message) {
        tell(tab, 'Last Download Manager cannot look for a video at this address.');
      } else if (!connection.post(message)) {
        tell(tab, LinksMessage.NoContact);
      }
      break;
    }
    default:
      break;
  }
}

/** The toolbar button for every tab, and for each tab with a look of its own. */
function render() {
  const warn = (error) => console.warn('LDM: could not update the toolbar button', error);
  applyToolbar(api, toolbarAppearance({ enabled, connection: connection.state })).catch(warn);
  for (const tabId of offTabs.switchedTabs()) {
    renderTab(tabId);
  }
}

function renderTab(tabId) {
  const look = toolbarAppearance({ enabled, connection: connection.state, tabOff: offTabs.isOff(tabId) });
  // A tab that closed meanwhile refuses; nothing to do then.
  applyToolbar(api, look, tabId).catch(() => {});
}

/** Integration on or off for the whole browser (the toolbar button's right-click menu). */
async function setEnabled(on) {
  enabled = on;
  await api.storage.local.set({ enabled });
  render();
  updateMenu();
}

// Listeners are registered synchronously, so events that woke the script are not missed.
api.action.onClicked.addListener(async (tab) => {
  await Promise.all([settingsLoaded, offTabs.ready]);  // a click can wake the script first
  // A grey button means "click to turn on": with integration off, the click turns it back on.
  if (!enabled) {
    await setEnabled(true);
    return;
  }
  if (!Number.isSafeInteger(tab?.id) || tab.id < 0) {
    return;
  }
  await offTabs.toggle(tab.id);
  videoPositions.panelSwitched(tab.id);
  renderTab(tab.id);
});

if (api.downloads.onDeterminingFilename) {
  // Chrome and Edge: here the name is known, also when it comes from Content-Disposition.
  api.downloads.onDeterminingFilename.addListener((item, suggest) => {
    capture.takeBeforeNaming(item, suggest).catch((error) => console.warn('LDM: capture failed', error));
    return true;  // suggest comes later, once LDM has answered
  });
} else {
  // Firefox decides the name before the download is created.
  api.downloads.onCreated.addListener((item) => {
    capture.take(item, baseName(item.filename)).catch((error) => console.warn('LDM: capture failed', error));
  });
}

// Form submissions of pages and frames, for downloads that answer them.
const FORM_FILTER = { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame'] };
api.webRequest.onBeforeRequest.addListener((details) => {
  forms.onBeforeRequest(details);
  offTabDownloads.onBeforeRequest(details);
}, FORM_FILTER, ['requestBody']);
api.webRequest.onSendHeaders.addListener((details) => forms.onSendHeaders(details), FORM_FILTER, ['requestHeaders']);
api.webRequest.onHeadersReceived.addListener((details) => forms.onHeadersReceived(details), FORM_FILTER, ['responseHeaders']);

// Media for the panel over web players (M3 design section 6): responses are only observed.
// A tab that loads another page starts with nothing to offer, decided on the page's answer before
// that answer is looked at as media: a link that turns out to be a download, or a request that
// never answers, leaves the page and its media as they were. Single-page sites that change the
// video without loading a page keep their earlier media until they do.
const forgetTab = (tabId) => {
  mediaDetector.reset(tabId);
  videoPositions.forget(tabId);
  sitePages.reset(tabId);
};
api.webRequest.onHeadersReceived.addListener((details) => {
  if (details.type === 'main_frame' && details.tabId >= 0 && replacesPage(details)) {
    forgetTab(details.tabId);
  }
  mediaDetector.onHeadersReceived(details).catch((error) => console.warn('LDM: media check failed', error));
}, { urls: ['http://*/*', 'https://*/*'] }, ['responseHeaders']);
// Pages without web answers (another scheme) replace the page too.
api.webRequest.onBeforeRequest.addListener((details) => {
  if (details.tabId >= 0 && !/^https?:/i.test(details.url)) {
    forgetTab(details.tabId);
  }
}, { urls: ['<all_urls>'], types: ['main_frame'] });
api.tabs.onRemoved.addListener((tabId) => {
  mediaDetector.reset(tabId);
  videoPositions.forget(tabId);
  sitePages.reset(tabId);
  offTabs.forget(tabId).catch(() => {});
});
// Video sites change the video without loading a page; the address still changes.
api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // Firefox drops a tab's own button look when the tab loads a page.
  if (changeInfo.status === 'loading' && offTabs.switchedTabs().includes(tabId)) {
    renderTab(tabId);
  }
  // First and at once: LDM starts the tab's media again before it hears the new site page.
  if (changeInfo.url !== undefined) {
    mediaDetector.addressChanged(tabId, changeInfo.url);
  }
  sitePages.onUpdated(tabId, changeInfo, tab).catch((error) => console.warn('LDM: site page failed', error));
});
api.tabs.onActivated.addListener(() => videoPositions.refreshAll());
api.windows.onFocusChanged.addListener(() => videoPositions.refreshAll());
api.windows.onBoundsChanged?.addListener(() => videoPositions.refreshAll());

api.contextMenus.onClicked.addListener((info, tab) => {
  onMenuClick(info, tab).catch((error) => console.warn('LDM: menu action failed', error));
});

api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) {
    connection.connect();
  }
});

// Pages opened before the extension was installed or updated have no page script; give them one,
// so the special keys work there without reloading every tab.
async function addPageScriptToOpenTabs() {
  const tabs = await api.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.all(tabs.map((tab) => api.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    files: ['src/page-keys.js', 'src/video-finder.js', 'src/stream-finder.js'],
  }).catch(() => {})));  // pages the browser protects refuse; nothing to do there
}

api.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    api.tabs.create({ url: api.runtime.getURL('pages/welcome.html') });
  }
  addPageScriptToOpenTabs().catch((error) => console.warn('LDM: could not prepare open tabs', error));
});

// Reports from src/page-keys.js in web pages. Page code runs beside that script, so every field
// is checked here. Returns true when `reply` will be called later.
function onPageMessage(message, sender, reply) {
  const pageUrl = typeof message.pageUrl === 'string' ? message.pageUrl : undefined;
  switch (message.type) {
    case 'video-rect':
      videoPositions.onFrameReport(message, sender);
      break;
    case 'video-finder-ready':
      videoPositions.frameReady(sender);
      sitePages.frameReady(sender.tab?.id, sender.frameId);
      break;
    case 'player-script':
      mediaDetector.onPlayerScript(sender, message.text)
        .catch((error) => console.warn('LDM: player stream failed', error));
      break;
    case 'video-post':
      sitePages.onPostFound(sender.tab?.id, sender.frameId, message.url)
        .catch((error) => console.warn('LDM: site page failed', error));
      break;
    case 'keys':
      clicks.recordKeys(cleanKeys(message.keys));
      break;
    case 'link-click':
      if (isDownloadAddress(message.href)) {
        clicks.recordClick({ href: message.href, pageUrl, keys: cleanKeys(message.keys) });
      }
      break;
    case 'force-link': {
      // A link clicked with the force keys. Links that load in the browser instead (web pages and
      // links without a file extension, unless the settings say otherwise) are answered at once;
      // their download, if any, is forced when it starts.
      const settings = keySettings(rules);
      if (!enabled || offTabs.isOff(sender.tab?.id) || !settings.force.enabled || !isDownloadAddress(message.href) ||
          !sendsForcedLinkToLdm(settings, message.href)) {
        reply({ handled: false });
        return false;
      }
      capture.sendLink(message.href, isDownloadAddress(pageUrl) ? pageUrl : undefined, { tab: sender.tab })
        .then((accepted) => reply({ handled: accepted }))
        .catch(() => reply({ handled: false }));
      return true;
    }
    default:
      break;
  }
}

api.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== api.runtime.id || message === null || typeof message !== 'object') {
    return false;
  }
  // The extension's own pages come first: they open in tabs too, so they have a sender.tab.
  const ownPage = String(sender.url ?? '').startsWith(api.runtime.getURL(''));
  if (!ownPage) {
    return sender.tab ? onPageMessage(message, sender, reply) === true : false;
  }
  // Status for the extension's own pages.
  if (message?.type === 'status') {
    api.storage.local.get('config').then(({ config }) => {
      reply({ enabled, connection: connection.state, appVersion: config?.appVersion ?? '' });
    });
    return true;  // answers asynchronously
  }
  return false;
});

Promise.all([settingsLoaded, offTabs.ready]).then(() => {
  render();
  updateMenu();
  connection.connect();
});
