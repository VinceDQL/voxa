/*
 * Voxa Setup — setup.js
 * Language / model-size / storage picker, one-time model install flow, and
 * SSAP launch of the Voxa voice app.
 *
 * Reality check (unchanged): a webOS TV web app cannot exec shell commands, so
 * the app cannot download the model by itself. Instead of dead-ending in an
 * error, the flow now: 1) checks whether the model is ALREADY installed
 * (fetch /opt/voxa/models/voxa.json over file://), 2) if not, shows the exact
 * one-line SSH command to run from the laptop, 3) offers "Check again" once
 * it's been run, and saves config as soon as the model is detected.
 */
'use strict';

(function () {
  const RELEASE_OWNER = 'VinceDQL';
  const RELEASE_REPO = 'voxa';
  const RELEASE_TAG = 'models-v1';
  const BASE = 'https://github.com/' + RELEASE_OWNER + '/' + RELEASE_REPO
    + '/releases/download/' + RELEASE_TAG + '/';

  // lang -> tier -> {file, sizeMB, dir}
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
      medium: { file: 'vosk-model-de-0.21.zip', sizeMB: 950, dir: 'vosk-model-de-0.21' },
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

  // CSS-drawn flags (emoji flags are missing from webOS TV fonts)
  const FLAGS = {
    'en-us': '<span class="flag"><span class="flag-us"></span></span>',
    'fr-fr': '<span class="flag"><i style="background:#0055A4"></i><i style="background:#fff"></i><i style="background:#EF4135"></i></span>',
    'de-de': '<span class="flag"><i style="background:#000"></i><i style="background:#DD0000"></i><i style="background:#FFCE00"></i></span>',
    'es-es': '<span class="flag"><i class="v" style="background:#AA151B"></i><i class="v mid" style="background:#F1BF00"></i><i class="v" style="background:#AA151B"></i></span>',
    'it-it': '<span class="flag"><i style="background:#009246"></i><i style="background:#fff"></i><i style="background:#CE2B37"></i></span>',
  };

  const INTERNAL_ROOT = '/opt/voxa/models';
  const USB_ROOT = '/tmp/usb/voxa/models';   // common webOS USB automount point
  const CONFIG_KEY = 'voxa.setup';
  const LANG_KEY = 'voxa.lang';

  // ---------- DOM ----------
  const $ = function (id) { return document.getElementById(id); };
  const pages = {
    pick: $('page-pick'),
    model: $('page-model'),
    storage: $('page-storage'),
    download: $('page-download'),
  };
  let currentLang = null;
  let currentTier = null;
  let currentStorage = 'internal';
  let modelReady = false;

  function storageRoot() {
    return currentStorage === 'usb' ? USB_ROOT : INTERNAL_ROOT;
  }

  // ---------- page switching ----------
  function showPage(name, crumb) {
    Object.keys(pages).forEach(function (k) {
      pages[k].classList.add('hidden');
      pages[k].classList.remove('fade');
    });
    pages[name].classList.remove('hidden');
    $('crumb').textContent = crumb || '';
    document.querySelectorAll('#steps .step').forEach(function (s) {
      const order = ['pick', 'model', 'storage', 'download'];
      const idx = order.indexOf(name);
      const my = order.indexOf(s.dataset.step);
      s.classList.toggle('active', my === idx);
      s.classList.toggle('done', my < idx);
    });
    requestAnimationFrame(function () {
      pages[name].classList.add('fade');
      // focus the page's first actionable element so the remote works at once
      const first = pages[name].querySelector('.lang-btn, .model-card, .storage-card, .btn:not(.hidden)');
      if (first) first.focus();
    });
  }

  function setStatus(text, cls) {
    const el = $('status');
    el.textContent = text;
    el.className = 'status' + (cls ? ' ' + cls : '');
  }
  function setDetail(text) { $('detail').textContent = text || ''; }
  function setNote(text) { $('note').textContent = text || ''; }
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
      btn.type = 'button';
      btn.className = 'lang-btn';
      btn.setAttribute('tabindex', '0');
      btn.dataset.lang = lang;
      btn.innerHTML = FLAGS[lang] + '<div class="lang-name">'
        + LABELS[lang] + '</div>';
      const select = function () {
        document.querySelectorAll('.lang-btn').forEach(function (b) {
          b.classList.remove('selected');
        });
        btn.classList.add('selected');
        currentLang = lang;
        $('btn-next').disabled = false;
      };
      btn.addEventListener('click', select);
      btn.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); }
      });
      grid.appendChild(btn);
    });
    if (grid.children[0]) grid.children[0].click();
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
      card.setAttribute('tabindex', '0');
      card.setAttribute('role', 'button');
      card.innerHTML =
        '<div class="model-tier">' + tier.toUpperCase() + '</div>'
        + '<div class="model-name">' + m.file + '</div>'
        + '<div class="model-size">~' + m.sizeMB + ' MB download</div>'
        + '<div class="model-dir">' + storageRoot() + '/' + m.dir + '</div>';
      const select = function () {
        document.querySelectorAll('.model-card').forEach(function (c) {
          c.classList.remove('selected');
        });
        card.classList.add('selected');
        currentTier = tier;
        $('btn-download').disabled = false;
      };
      card.addEventListener('click', select);
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); }
      });
      grid.appendChild(card);
    });
    if (grid.children[0]) grid.children[0].click();
  }

  // ---------- UI: storage grid ----------
  function buildStorageGrid() {
    const grid = $('storage-grid');
    grid.innerHTML = '';
    const m = MODELS[currentLang][currentTier];
    const options = [
      { key: 'internal', title: 'Internal storage', desc: 'Always available. Recommended for small models.', path: INTERNAL_ROOT },
      { key: 'usb', title: 'USB drive', desc: 'Required for medium models (~1 GB+). Plug the drive in and keep it connected.', path: USB_ROOT },
    ];
    options.forEach(function (opt) {
      const card = document.createElement('div');
      card.className = 'storage-card';
      card.setAttribute('tabindex', '0');
      card.setAttribute('role', 'button');
      card.innerHTML =
        '<div class="storage-title">' + opt.title + '</div>'
        + '<div class="storage-desc">' + opt.desc + '</div>'
        + '<div class="storage-path">' + opt.path + '</div>';
      const select = function () {
        document.querySelectorAll('.storage-card').forEach(function (c) {
          c.classList.remove('selected');
        });
        card.classList.add('selected');
        currentStorage = opt.key;
        $('btn-start').disabled = false;
      };
      card.addEventListener('click', select);
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); }
      });
      grid.appendChild(card);
    });
    if (grid.children[0]) grid.children[0].click();
  }

  // ---------- tiny SSAP client (launch only) ----------
  const Ssap = (function () {
    let ws = null;
    let clientKey = null;
    let connected = false;
    let connectedResolve = null;

    function connect() {
      return new Promise(function (resolve, reject) {
        if (connected) { resolve(); return; }
        connectedResolve = resolve;
        try {
          ws = new WebSocket('ws://127.0.0.1:3000', 'luna-websocket');
          ws.onopen = function () {
            sendRaw({ type: 'register', id: 1 }, true);
          };
          ws.onmessage = onMessage;
          ws.onerror = function () { reject(new Error('SSAP connect failed')); };
          ws.onclose = function () { connected = false; };
        } catch (err) { reject(err); }
      });
    }

    function onMessage(evt) {
      let msg;
      try { msg = JSON.parse(evt.data); } catch (e) { return; }
      if (msg.type === 'registered' && msg.clientKey) {
        clientKey = msg.clientKey;
        try { localStorage.setItem('voxa.clientKey', clientKey); } catch (e) {}
        connected = true;
        if (connectedResolve) { connectedResolve(); connectedResolve = null; }
      }
      if (msg && typeof msg.id === 'number' && pending[msg.id]) {
        const p = pending[msg.id];
        delete pending[msg.id];
        if (msg.error) p.reject(new Error(msg.error.errorMessage || 'SSAP error'));
        else p.resolve(msg);
      }
    }

    const pending = {};

    function sendRaw(payload, noQueue) {
      return new Promise(function (resolve, reject) {
        pending[payload.id] = { resolve: resolve, reject: reject };
        ws.send(JSON.stringify(payload));
        setTimeout(function () {
          if (pending[payload.id]) {
            delete pending[payload.id];
            reject(new Error('SSAP timeout'));
          }
        }, 5000);
      });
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
    };
  })();

  // ---------- config persistence ----------
  function saveConfig(lang, tier, modelPath) {
    const cfg = {
      lang: lang,
      tier: tier,
      modelPath: modelPath,
      downloadedAt: new Date().toISOString(),
      storageRoot: modelPath.replace(/\/[^/]+$/, ''),
    };
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg)); } catch (e) {}
    try { localStorage.setItem(LANG_KEY, lang); } catch (e) {}
    try { localStorage.setItem('voxa.modelPath', modelPath); } catch (e) {}
  }

  // ---------- model detection + install flow ----------
  function checkModelAlreadyInstalled() {
    // Detection, in order of certainty:
    // 1) voxa.json (written by the SSH command) — also tells us lang/tier.
    // 2) The model dir itself: every Vosk model zip contains <dir>/am/
    //    or <dir>/final.mdl — probing the dir catches models installed by
    //    filemanager or manually, where voxa.json was never written.
    const root = storageRoot();
    const m = MODELS[currentLang][currentTier];
    const dirProbe = fetch('file://' + root + '/' + m.dir + '/final.mdl', { method: 'HEAD', cache: 'no-store' })
      .then(function (r) {
        return r.ok ? { modelPath: root + '/' + m.dir } : null;
      })
      .catch(function () { return null; });
    return fetch('file://' + root + '/voxa.json', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (cfg) {
        if (cfg && cfg.modelPath) return cfg;
        return null;
      })
      .catch(function () { return null; })
      .then(function (cfg) {
        return cfg || dirProbe;
      });
  }

  function sshCommand(lang, tier) {
    const m = MODELS[lang][tier];
    const url = BASE + m.file;
    const root = storageRoot();
    // voxa.json is the cross-app config: localStorage is per-app on webOS, so
    // com.vincedql.voxa cannot read this app's keys — it fetches this file.
    const cfg = "printf '%s' '{\"lang\":\"" + lang + "\",\"tier\":\"" + tier
      + "\",\"modelPath\":\"" + root + "/" + m.dir
      + "\"}' > " + root + "/voxa.json";
    return 'mkdir -p ' + root + ' && aria2c -c -x 4 -s 4 -d ' + root + ' -o ' + m.file
      + ' "' + url + '" && unzip -o ' + root + '/' + m.file + ' -d ' + root
      + ' && rm -f ' + root + '/' + m.file + ' && ' + cfg;
  }

  function attemptSetup(lang, tier) {
    modelReady = false;
    $('btn-launch').classList.add('hidden');
    $('btn-recheck').disabled = true;
    setStatus('Checking for an existing model…');
    setDetail('');
    setNote('');
    setPct(0);

    checkModelAlreadyInstalled().then(function (cfg) {
      if (cfg) {
        modelReady = true;
        saveConfig(cfg.lang || lang, cfg.tier || tier, cfg.modelPath);
        setPct(100);
        setStatus('Model found — Voxa is ready!', 'ok');
        setDetail('Using model at ' + cfg.modelPath);
        $('btn-launch').classList.remove('hidden');
        $('btn-launch').focus();
        return;
      }
      // no model: show the exact one-liner to run from the laptop
      setStatus('One-time setup needed — model not found yet');
      setDetail('');
      const pre = document.createElement('pre');
      pre.className = 'cmd';
      pre.textContent = sshCommand(lang, tier);
      $('detail').innerHTML = '';
      $('detail').appendChild(pre);
      setNote('Voxa needs the voice model file on the TV once. Two ways to do it:\n'
        + '1. Easiest — open the file manager app on this TV (e.g. filemanager2), '
        + 'download ' + BASE + m_file(lang, tier) + ' and unzip it into ' + storageRoot() + '.\n'
        + '2. Or run the command above from your laptop while the TV is on the same network, '
        + 'then press "Check again".');
      $('btn-recheck').disabled = false;
      $('btn-recheck').focus();
    });
  }

  function m_file(lang, tier) { return MODELS[lang][tier].file; }

  // ---------- launch ----------
  function launchVoxa() {
    Ssap.launchApp('com.vincedql.voxa').then(function () {
      // app is opening; setup can close
    }).catch(function (err) {
      setStatus('Could not launch Voxa: ' + (err && err.message), 'error');
    });
  }

  // ---------- init ----------
  function init() {
    buildLangGrid();
    buildModelGrid();
    buildStorageGrid();

    $('btn-next').addEventListener('click', function () {
      if (!currentLang) return;
      $('btn-next').disabled = true;
      showPage('model', LABELS[currentLang] + '  ›');
      buildModelGrid();
    });

    $('btn-back').addEventListener('click', function () {
      $('btn-next').disabled = false;
      showPage('pick');
    });

    $('btn-download').addEventListener('click', function () {
      if (!currentLang || !currentTier) return;
      $('btn-download').disabled = true;
      showPage('storage', LABELS[currentLang] + '  ›  ' + currentTier.toUpperCase() + '  ›');
      buildStorageGrid();
    });

    $('btn-storage-back').addEventListener('click', function () {
      $('btn-download').disabled = false;
      showPage('model', LABELS[currentLang] + '  ›');
    });

    $('btn-start').addEventListener('click', function () {
      if (!currentLang || !currentTier) return;
      showPage('download', LABELS[currentLang] + '  ›  ' + currentTier.toUpperCase());
      attemptSetup(currentLang, currentTier);
    });

    $('btn-recheck').addEventListener('click', function () {
      attemptSetup(currentLang, currentTier);
    });

    $('btn-launch').addEventListener('click', launchVoxa);

    // Save config from the last known good selection when user presses Back
    // out of the download page — keeps main app working even if setup aborted.
    window.addEventListener('keydown', function (e) {
      // webOS remotes: 13=OK/Enter, 37-40=DPAD, 461=Back button
      const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
      if (ARROWS[e.key] || (e.keyCode >= 37 && e.keyCode <= 40)) {
        e.preventDefault();
        moveFocus(ARROWS[e.key] || { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }[e.keyCode]);
        return;
      }
      if (e.key === 'Enter' || e.keyCode === 13) {
        const el = document.activeElement;
        if (el && (el.classList.contains('model-card') || el.classList.contains('storage-card'))) {
          e.preventDefault();
          el.click();
        }
      }
      if (e.keyCode === 461 || e.key === 'GoBack' || e.key === 'Backspace') {
        // remote Back button: walk backwards through the wizard
        e.preventDefault();
        if (!pages.download.classList.contains('hidden')) {
          $('btn-storage-back').click();
        } else if (!pages.storage.classList.contains('hidden')) {
          $('btn-back').click();
        } else if (!pages.model.classList.contains('hidden')) {
          $('btn-back').click();
        }
      }
    });

    // Spatial navigation: on an arrow press, move focus to the nearest
    // focusable element in that direction (remote DPAD has no mouse cursor).
    function focusables() {
      const visible = Array.prototype.filter.call(
        document.querySelectorAll('button, .model-card, .storage-card'),
        function (el) {
          return !el.classList.contains('hidden')
            && el.offsetParent !== null
            && !el.disabled;
        });
      return visible;
    }

    function moveFocus(dir) {
      const el = document.activeElement;
      if (!el || el === document.body) {
        const first = focusables()[0];
        if (first) first.focus();
        return;
      }
      const from = el.getBoundingClientRect();
      let best = null;
      let bestScore = Infinity;
      focusables().forEach(function (cand) {
        if (cand === el) return;
        const r = cand.getBoundingClientRect();
        // Signed edge-gap per axis: positive = candidate is in that
        // direction, negative = candidate is in the opposite direction,
        // 0 = rows/columns overlap.
        const gapRight = r.left - from.right;   // >0: cand is to the right
        const gapLeft  = from.left - r.right;   // >0: cand is to the left
        const gapDown  = r.top - from.bottom;   // >0: cand is below
        const gapUp    = from.top - r.bottom;   // >0: cand is above
        const overlapX = Math.min(from.right, r.right) - Math.max(from.left, r.left);
        const overlapY = Math.min(from.bottom, r.bottom) - Math.max(from.top, r.top);
        let primary, cross;
        if (dir === 'right') { primary = gapRight; cross = Math.max(gapUp, gapDown, 0); }
        if (dir === 'left')  { primary = gapLeft;  cross = Math.max(gapUp, gapDown, 0); }
        if (dir === 'down')  { primary = gapDown;  cross = Math.max(gapLeft, gapRight, 0); }
        if (dir === 'up')    { primary = gapUp;    cross = Math.max(gapLeft, gapRight, 0); }
        // Reject anything behind the movement direction (negative gap means
        // the candidate overlaps or sits opposite to where we're heading).
        if (primary < 0 && cross > 0) return;
        if (primary <= 0 && cross === 0 && (primary < 0 || true)) {
          // directly overlapping/at same position: skip self-like candidates
          if (primary < 0) return;
        }
        // Directional edge-gap score: nearest element ahead in the pressed
        // direction wins. Overlap on the cross axis ranks a same-row/column
        // neighbour above anything diagonal. Center distance on the cross
        // axis breaks ties (down from the right card → right button).
        const cFrom = dir === 'up' || dir === 'down'
          ? from.left + from.width / 2 : from.top + from.height / 2;
        const cCand = dir === 'up' || dir === 'down'
          ? r.left + r.width / 2 : r.top + r.height / 2;
        const score = Math.max(primary, 0) + cross * 3
          + Math.max(-primary, 0) // partial overlap still counts distance
          + Math.abs(cCand - cFrom) * 0.01;
        if (score < bestScore) { bestScore = score; best = cand; }
      });
      if (best) best.focus();
    }
  }

  window.VoxaSetup = { init: init };
})();
