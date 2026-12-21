/*
 * Voxa Setup — setup.js
 * Language/model picker, aria2c (Entware) download with filemanager2 fallback,
 * config persistence to localStorage, and SSAP launch of the Voxa voice app.
 *
 * Honest note: a webOS TV web app cannot exec arbitrary shell commands, so the
 * exact aria2c command is shown for manual Entware/SSH execution. It downloads
 * the model AND writes /opt/voxa/models/voxa.json — the cross-app config file
 * com.vincedql.voxa reads at startup (localStorage is per-app on webOS, so it
 * cannot carry settings between the two apps).
 */
'use strict';

(function () {
  const RELEASE_OWNER = 'VinceDQL';
  const RELEASE_REPO = 'voxa';
  const RELEASE_TAG = 'models-v1';
  const BASE = 'https://github.com/' + RELEASE_OWNER + '/' + RELEASE_REPO
    + '/releases/download/' + RELEASE_TAG + '/';

  // lang -> tier -> {file, size, dir}
  const MODELS = {
    'en-us': {
      small:  { file: 'vosk-model-small-en-us-0.15.zip', sizeMB: 68, dir: 'vosk-model-small-en-us-0.15' },
      medium: { file: 'vosk-model-en-us-0.42-gigaspeech.zip', sizeMB: 1500, dir: 'vosk-model-en-us-0.42-gigaspeech' },
    },
    'fr-fr': {
      small:  { file: 'vosk-model-small-fr-0.22.zip', sizeMB: 42, dir: 'vosk-model-small-fr-0.22' },
      medium: { file: 'vosk-model-fr-0.22.zip', sizeMB: 1200, dir: 'vosk-model-fr-0.22' },
    },
    'de-de': {
      small:  { file: 'vosk-model-small-de-0.15.zip', sizeMB: 34, dir: 'vosk-model-small-de-0.15' },
      medium: { file: 'vosk-model-de-0.15.zip', sizeMB: 900, dir: 'vosk-model-de-0.15' },
    },
    'es-es': {
      small:  { file: 'vosk-model-small-es-0.42.zip', sizeMB: 46, dir: 'vosk-model-small-es-0.42' },
      medium: { file: 'vosk-model-es-0.42.zip', sizeMB: 1100, dir: 'vosk-model-es-0.42' },
    },
    'it-it': {
      small:  { file: 'vosk-model-small-it-0.22.zip', sizeMB: 38, dir: 'vosk-model-small-it-0.22' },
      medium: { file: 'vosk-model-it-0.22.zip', sizeMB: 950, dir: 'vosk-model-it-0.22' },
    },
  };

  const LABELS = {
    'en-us': 'English',
    'fr-fr': 'Français',
    'de-de': 'Deutsch',
    'es-es': 'Español',
    'it-it': 'Italiano',
  };

  const STORAGE_ROOT = '/opt/voxa/models';   // Entware writable root (webOS 22-26)
  const CONFIG_KEY = 'voxa.setup';
  const LANG_KEY = 'voxa.lang';              // read by main.js / voice-worker-bridge.js

  // ---------- DOM ----------
  const $ = function (id) { return document.getElementById(id); };
  const pages = {
    pick: $('page-pick'),
    model: $('page-model'),
    download: $('page-download'),
    error: $('page-error'),
  };
  let currentLang = null;
  let currentTier = null;
  let downloadError = null;

  function showPage(name) {
    Object.keys(pages).forEach(function (k) {
      pages[k].classList.add('hidden');
      pages[k].classList.remove('fade');
    });
    pages[name].classList.remove('hidden');
    requestAnimationFrame(function () {
      pages[name].classList.add('fade');
    });
  }

  function setStatus(text) { $('status').textContent = text; }
  function setDetail(text) { $('detail').textContent = text; }
  function setPct(n) {
    $('progress-fill').style.width = n + '%';
    $('pct').textContent = n + '%';
  }

  // ---------- UI: language grid ----------
  function buildLangGrid() {
    const grid = $('lang-grid');
    grid.innerHTML = '';
    Object.keys(MODELS).forEach(function (lang) {
      const btn = document.createElement('button');
      btn.className = 'lang-btn';
      btn.dataset.lang = lang;
      btn.innerHTML = '<div class="lang-flag"></div><div class="lang-name">'
        + LABELS[lang] + '</div>';
      btn.addEventListener('click', function () {
        document.querySelectorAll('.lang-btn').forEach(function (b) {
          b.classList.remove('selected');
        });
        btn.classList.add('selected');
        currentLang = lang;
        $('btn-next').disabled = false;
      });
      grid.appendChild(btn);
    });
    // default select English
    grid.children[0] && grid.children[0].click();
  }

  // ---------- UI: model grid ----------
  function buildModelGrid() {
    const grid = $('model-grid');
    grid.innerHTML = '';
    const byLang = MODELS[currentLang];
    Object.keys(byLang).forEach(function (tier) {
      const m = byLang[tier];
      const card = document.createElement('div');
      card.className = 'model-card';
      card.innerHTML =
        '<div class="model-tier">' + tier.toUpperCase() + '</div>'
        + '<div class="model-name">' + m.file + '</div>'
        + '<div class="model-size">~' + m.sizeMB + ' MB</div>'
        + '<div class="model-dir small">' + STORAGE_ROOT + '/' + m.dir + '</div>';
      card.addEventListener('click', function () {
        document.querySelectorAll('.model-card').forEach(function (c) {
          c.classList.remove('selected');
        });
        card.classList.add('selected');
        currentTier = tier;
        $('btn-download').disabled = false;
      });
      grid.appendChild(card);
    });
    grid.children[0] && grid.children[0].click();
  }

  // ---------- tiny SSAP client (launch only) ----------
  const Ssap = (function () {
    let ws = null;
    let clientKey = null;
    let queue = [];
    let sending = false;
    let connectedResolve = null;
    let connected = false;

    function connect() {
      return new Promise(function (resolve, reject) {
        if (connected) { resolve(); return; }
        connectedResolve = resolve;
        try {
          ws = new WebSocket('ws://127.0.0.1:3000', 'luna-websocket');
          ws.onopen = onOpen;
          ws.onmessage = onMessage;
          ws.onerror = function () { reject(new Error('ssap connect failed')); };
          ws.onclose = function () { connected = false; };
        } catch (err) { reject(err); }
      });
    }

    function onOpen() {
      // registration handshake
      sendRaw({ type: 'register', id: 1 }, true);
    }

    function onMessage(evt) {
      let msg;
      try { msg = JSON.parse(evt.data); } catch (e) { return; }
      if (msg.type === 'registered' && msg.clientKey) {
        clientKey = msg.clientKey;
        localStorage.setItem('voxa.clientKey', clientKey);
        connected = true;
        if (connectedResolve) connectedResolve();
      }
      resolveQueued(msg);
    }

    function sendRaw(payload, noQueue) {
      return new Promise(function (resolve, reject) {
        const item = { payload: payload, resolve: resolve, reject: reject,
          id: payload.id || Date.now() };
        if (noQueue || !sending) flush([item]);
        else queue.push(item);
      });
    }

    function flush(items) {
      sending = true;
      const next = items.shift();
      ws.send(JSON.stringify(next.payload));
      // response resolves via resolveQueued; flush continues there
    }

    function resolveQueued(msg) {
      // match response to queued call by id / subscription
      if (msg && typeof msg.id === 'number') {
        const idx = queue.findIndex(function (q) { return q.id === msg.id; });
        if (idx >= 0) {
          const item = queue[idx];
          queue.splice(idx, 1);
          if (msg.error) item.reject(new Error(msg.error.errorMessage || 'ssap error'));
          else item.resolve(msg);
        }
      }
      if (sending && queue.length) {
        flush(queue);
      } else {
        sending = false;
      }
    }

    return {
      connect: connect,
      launchApp: function (appId, params) {
        return connect().then(function () {
          return sendRaw({
            type: 'call',
            id: Date.now(),
            service: 'luna://com.palm.applicationManager/launch',
            params: { id: appId, params: params || {} },
          });
        });
      },
      isConnected: function () { return connected; },
    };
  })();

  // ---------- config persistence ----------
  function saveConfig(lang, tier, modelPath) {
    const cfg = {
      lang: lang,
      tier: tier,
      modelPath: modelPath,
      downloadedAt: new Date().toISOString(),
      storageRoot: STORAGE_ROOT,
    };
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg)); } catch (e) {}
    try { localStorage.setItem(LANG_KEY, lang); } catch (e) {}
    try { localStorage.setItem('voxa.modelPath', modelPath); } catch (e) {}
  }

  // ---------- download orchestration ----------
  function aria2cUrl(lang, tier) {
    const m = MODELS[lang][tier];
    return BASE + m.file;
  }

  function aria2cCommand(lang, tier) {
    const m = MODELS[lang][tier];
    const url = aria2cUrl(lang, tier);
    // voxa.json is the cross-app config: localStorage is per-app on webOS, so
    // com.vincedql.voxa cannot read this app's keys — it fetches this file
    // instead (same file:// mechanism it uses to load the model).
    const cfg = "printf '%s' '{\"lang\":\"" + lang + "\",\"tier\":\"" + tier
      + "\",\"modelPath\":\"" + STORAGE_ROOT + "/" + m.dir
      + "\"}' > " + STORAGE_ROOT + "/voxa.json";
    return 'mkdir -p ' + STORAGE_ROOT + ' && aria2c -c -x 4 -s 4 -o ' + m.file
      + ' -d ' + STORAGE_ROOT + ' ' + url + ' && unzip -o ' + STORAGE_ROOT + '/' + m.file
      + ' -d ' + STORAGE_ROOT + ' && rm ' + STORAGE_ROOT + '/' + m.file + ' && ' + cfg;
  }

  function filemanager2Command(lang, tier) {
    const m = MODELS[lang][tier];
    return 'Open filemanager2, navigate to ' + BASE + m.file
      + ', download to ' + STORAGE_ROOT + ', then unzip into ' + STORAGE_ROOT + '/';
  }

  function attemptDownload(lang, tier) {
    const cmd = aria2cCommand(lang, tier);
    showManual(cmd);
  }

  function showManual(cmd) {
    downloadError = 'shell-service-unavailable';
    setStatus('Entware aria2c not reachable from this app.');
    setDetail('Run this on the TV via SSH / Entware, then click "Redownload":');
    var pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.wordBreak = 'break-all';
    pre.style.fontSize = '12px';
    pre.style.margin = '12px 0';
    pre.textContent = cmd;
    var container = $('detail');
    container.innerHTML = '';
    container.appendChild(pre);
    $('note').textContent = 'Fallback: filemanager2 -> ' + filemanager2Command(currentLang, currentTier);
    $('btn-redownload').classList.remove('hidden');
    $('btn-launch').classList.remove('hidden');
    showPage('error');
  }

  function finishDownload(lang, tier) {
    const m = MODELS[lang][tier];
    const modelPath = STORAGE_ROOT + '/' + m.dir;
    saveConfig(lang, tier, modelPath);
    setStatus('Model ready at ' + modelPath);
    setDetail('Voxa will use this offline model for voice commands.');
    setPct(100);
    $('btn-launch').classList.remove('hidden');
    showPage('download');
  }

    // ---------- launch ----------
  function launchVoxa() {
    Ssap.launchApp('com.vincedql.voxa').then(function () {
      // app is opening; setup can close
    }).catch(function (err) {
      setStatus('Could not launch Voxa: ' + (err && err.message));
    });
  }

  // ---------- init ----------
  function init() {
    buildLangGrid();
    buildModelGrid();

    $('btn-next').addEventListener('click', function () {
      if (!currentLang) return;
      $('btn-next').disabled = true;
      showPage('model');
      buildModelGrid();
    });

    $('btn-back').addEventListener('click', function () {
      showPage('pick');
    });

    $('btn-download').addEventListener('click', function () {
      if (!currentLang || !currentTier) return;
      $('btn-download').disabled = true;
      showPage('download');
      attemptDownload(currentLang, currentTier);
    });

    $('btn-launch').addEventListener('click', launchVoxa);

    $('btn-redownload').addEventListener('click', function () {
      $('btn-redownload').classList.add('hidden');
      $('btn-launch').classList.add('hidden');
      showPage('download');
      attemptDownload(currentLang, currentTier);
    });

    $('btn-err-retry').addEventListener('click', function () {
      showPage('download');
      attemptDownload(currentLang, currentTier);
    });

    $('btn-err-ignore').addEventListener('click', function () {
      // save config anyway and launch
      const m = MODELS[currentLang][currentTier];
      saveConfig(currentLang, currentTier, STORAGE_ROOT + '/' + m.dir);
      launchVoxa();
    });
  }

  window.VoxaSetup = { init: init };
})();
