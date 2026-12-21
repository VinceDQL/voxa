'use strict';

/**
 * Voxa intent parser — app discovery (Fuse.js), vague-name matching with
 * modded priority + usage tie-break, search-template inheritance, and the
 * command patterns from Section 6.5.
 */
const VoxaIntent = (() => {
  const CHAINED_RE = /(?:open|launch|start)\s+(.+?)\s+(?:and|then)\s+(?:search|look up|find|play)\s+(.+)/i;
  const SETTINGS_SECTIONS = ['network', 'picture', 'sound', 'general', 'accessibility'];

  let fuse = null;
  let appIndex = []; // { appId, title, titleLower }

  // 6.3 — search templates by keyword, not hardcoded ID
  const SEARCH_TEMPLATES = [
    { keyword: 'youtube', url: 'https://youtube.com/results?search_query={q}' },
    { keyword: 'spotify', url: 'spotify:search:{q}' },
    { keyword: 'stremio', url: 'stremio:///search?search={q}' },
  ];

  function normalizeText(text) {
    let t = ' ' + text.toLowerCase().trim() + ' ';
    // 6.4 strip fillers
    const fillers = [
      'yo', 'please', 'can you', 'that shit', 'thing', 'for me',
      'could you', 'would you', 'kindly', 'thanks', 'thank you',
    ];
    for (const f of fillers) {
      t = t.replace(new RegExp('(^|\\s)' + f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=\\s|$)', 'gi'), ' ');
    }
    return t.replace(/\s+/g, ' ').trim();
  }

  // 6.1 — discovery
  async function discoverApps() {
    const resp = await window.voxaSsap.listApps();
    const points = (resp && resp.launchPoints) || [];
    appIndex = points
      .filter(app => app && app.id && app.title)
      .map(app => ({
        appId: app.id,
        title: app.title,
        titleLower: app.title.toLowerCase(),
      }));
    rebuildFuse();
    return appIndex.length;
  }

  function rebuildFuse() {
    fuse = new Fuse(appIndex, {
      keys: [
        { name: 'titleLower', weight: 0.7 },
        { name: 'appId', weight: 0.3 },
      ],
      threshold: 0.45,
      ignoreLocation: true,
      minMatchCharLength: 2,
    });
  }

  function usageCount(appId) {
    const raw = localStorage.getItem('voxa.usage.' + appId);
    const n = parseInt(raw, 10);
    return isNaN(n) ? 0 : n;
  }

  function bumpUsage(appId) {
    localStorage.setItem('voxa.usage.' + appId, String(usageCount(appId) + 1));
  }

  // 6.2 — modded boost + usage tie-break
  function isModded(appId) {
    const a = appId.toLowerCase();
    return /adfree|mod|brew/.test(a) ||
      /(^|\.)(com|org|net|tv)\.(?!webos|palm|lg)[a-z0-9]+\.[a-z0-9]/.test(a) &&
      !/^com\.webos\.|^com\.palm\.|^com\.lg\.|^com\.lge\./.test(a);
  }

  function isStock(appId) {
    return /^com\.webos\.|^com\.palm\.|^com\.lg\.|^com\.lge\./.test(appId);
  }

  function scoreApp(app) {
    let score = 0;
    if (isModded(app.appId)) score += 100; // modded boost
    if (isStock(app.appId)) score -= 10;
    score += Math.min(usageCount(app.appId), 50); // usage tie-break
    return score;
  }

  function resolveApp(name) {
    if (!fuse || !appIndex.length) return null;
    const cleaned = name.trim();
    const results = fuse.search(cleaned);
    if (!results.length) return null;
    // Fuse v6 returns [{item, score}]; among plausible matches pick the best
    // by our score (modded boost + usage), falling back to Fuse's own ranking.
    const bestScore = results[0].score;
    const candidates = results.filter(r => r.score <= bestScore + 0.05);
    candidates.sort((a, b) => scoreApp(b.item) - scoreApp(a.item));
    return candidates[0].item;
  }

  function findTemplate(app) {
    const hay = (app.titleLower + ' ' + app.appId.toLowerCase());
    for (const t of SEARCH_TEMPLATES) {
      if (hay.includes(t.keyword)) return t;
    }
    return null;
  }

  function buildSearchUrl(template, query) {
    return template.url.replace('{q}', encodeURIComponent(query));
  }

  /**
   * Parse a final transcript into an action descriptor, or null.
   * Action shapes:
   *   { type:'launch', appId, appName, params }
   *   { type:'settings', section? }
   *   { type:'home' }
   *   { type:'volume', level }
   *   { type:'mute', value: true|false }
   *   { type:'hdmi', n }
   */
  function parse(transcript) {
    const text = normalizeText(transcript);
    if (!text) return null;

    // Chained: "open X and search Y"
    const chained = text.match(CHAINED_RE);
    if (chained) {
      const appName = chained[1].trim();
      const query = chained[2].trim();
      const app = resolveApp(appName);
      if (app) {
        const template = findTemplate(app);
        if (template) {
          const url = buildSearchUrl(template, query);
          return { type: 'launch', appId: app.appId, appName: app.title, params: { target: url } };
        }
        // No template → launch cleanly, ignore the search part? No — try
        // passing the query as generic params; most apps ignore extras.
        return { type: 'launch', appId: app.appId, appName: app.title, params: {} };
      }
      return null;
    }

    // Settings with section
    const settingsSection = text.match(/(?:open|go to|show)\s+(network|picture|sound|general|accessibility)\s+settings/);
    if (settingsSection) {
      return { type: 'settings', section: settingsSection[1] };
    }
    // Bare settings
    if (/(?:open|go to|show)\s+settings/.test(text)) {
      return { type: 'settings' };
    }

    // Home
    if (/(?:go|take me)\s+home|^home$|open\s+launcher/.test(text)) {
      return { type: 'home' };
    }

    // Volume
    const volume = text.match(/volume\s+(\d{1,3})/);
    if (volume) {
      const level = Math.min(100, parseInt(volume[1], 10));
      return { type: 'volume', level };
    }
    const volumeUp = text.match(/(?:volume|turn)\s+up/);
    if (volumeUp) return { type: 'volume', level: '+10' };
    const volumeDown = text.match(/(?:volume|turn)\s+down/);
    if (volumeDown) return { type: 'volume', level: '-10' };

    // Mute / unmute
    if (/\bmute\b/.test(text) && !/\bunmute\b|\bnot mute\b/.test(text)) {
      return { type: 'mute', value: true };
    }
    if (/\bunmute\b|\bsound on\b|\baudio on\b/.test(text)) {
      return { type: 'mute', value: false };
    }

    // HDMI
    const hdmi = text.match(/hdmi\s*(\d)/);
    if (hdmi) {
      const n = parseInt(hdmi[1], 10);
      if (n >= 1 && n <= 4) return { type: 'hdmi', n };
    }

    // Plain open/launch/start <app>
    const open = text.match(/(?:open|launch|start|run)\s+(.+)/);
    if (open) {
      const appName = open[1].trim();
      const app = resolveApp(appName);
      if (app) return { type: 'launch', appId: app.appId, appName: app.title, params: {} };
    }

    return null;
  }

  function customLauncherId() {
    return localStorage.getItem('voxa.launcherId') || 'com.webos.app.home';
  }

  return {
    parse,
    discoverApps,
    resolveApp,
    normalizeText,
    bumpUsage,
    customLauncherId,
    get appCount() { return appIndex.length; },
  };
})();

window.VoxaIntent = VoxaIntent;
