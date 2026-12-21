/*
 * Voxa — setup-wizard.js
 * First-run wizard + home screen (with uninstall), merged from the old
 * standalone setup app. When no voice model is configured, this wizard
 * takes over the screen; once a model is detected it hands control back
 * to main.js via onReady. The home screen is the app's landing page and
 * hosts the Uninstall button.
 *
 * Because wizard and assistant are now the SAME app, config lives in
 * this app's localStorage — no more cross-app voxa.json. Disk probes
 * (voxa.json / final.mdl) remain for models installed by hand or by the
 * old standalone setup app.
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
  const APP_DIR = '/media/cryptofs/apps/usr/palm/applications/com.vincedql.voxa';

  // ---------- DOM ----------
  const $ = function (id) { return document.getElementById(id); };
  const pages = {};
  let currentLang = null;
  let currentTier = null;
  let currentStorage = 'internal';
  let onReadyCb = null;
  let started = false;

  function storageRoot() {
    return currentStorage === 'usb' ? USB_ROOT : INTERNAL_ROOT;
  }

  // ---------- model detection ----------
  // Order of certainty:
  // 1) this app's localStorage (wizard saved it here — same app now)
  // 2) legacy voxa.json on disk (old standalone setup app / SSH installs)
  // 3) brute-force probe of every known model dir's final.mdl, internal
  //    then USB — catches models installed by filemanager or manually.
  function xhrOk(url) {
    return new Promise(function (resolve) {
      try {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.onload = function () { resolve(xhr.status === 0 || xhr.status === 200); };
        xhr.onerror = function () { resolve(false); };
        xhr.send(null);
      } catch (e) { resolve(false); }
    });
  }

  function detect() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (raw) {
        const cfg = JSON.parse(raw);
        if (cfg && cfg.modelPath) return Promise.resolve(cfg);
      }
    } catch (e) { /* fall through to disk */ }

    const roots = [INTERNAL_ROOT, USB_ROOT];
    const jsonProbe = function (i) {
      if (i >= roots.length) return dirProbe(0);
      return fetch('file://' + roots[i] + '/voxa.json', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; })
        .then(function (cfg) {
          if (cfg && cfg.modelPath) return cfg;
          return jsonProbe(i + 1);
        });
    };

    const pairs = [];
    roots.forEach(function (root) {
      Object.keys(MODELS).forEach(function (lang) {
        Object.keys(MODELS[lang]).forEach(function (tier) {
          pairs.push({ root: root, dir: MODELS[lang][tier].dir, lang: lang, tier: tier });
        });
      });
    });
    const dirProbe = function (i) {
      if (i >= pairs.length) return Promise.resolve(null);
      const p = pairs[i];
      return xhrOk('file://' + p.root + '/' + p.dir + '/final.mdl')
        .then(function (ok) {
          if (ok) return { lang: p.lang, tier: p.tier, modelPath: p.root + '/' + p.dir };
          return dirProbe(i + 1);
        });
    };
    return jsonProbe(0);
  }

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

  function wipeConfig() {
    try {
      localStorage.removeItem(CONFIG_KEY);
      localStorage.removeItem(LANG_KEY);
      localStorage.removeItem('voxa.modelPath');
    } catch (e) {}
  }

  // ---------- SSH helper commands ----------
  function sshCommand(lang, tier) {
    const m = MODELS[lang][tier];
    const url = BASE + m.file;
    const root = storageRoot();
    return 'mkdir -p ' + root + ' && aria2c -c -x 4 -s 4 -d ' + root + ' -o ' + m.file
      + ' "' + url + '" && unzip -o ' + root + '/' + m.file + ' -d ' + root
      + ' && rm -f ' + root + '/' + m.file;
  }

  function uninstallCommand() {
    return 'rm -rf ' + INTERNAL_ROOT + ' ' + USB_ROOT;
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

  function showHome() {
    Object.keys(pages).forEach(function (k) { pages[k].classList.add('hidden'); });
    $('voxa-setup-root').classList.add('hidden');
    $('voxa-home').classList.remove('hidden');
    $('btn-home-start').focus();
  }

  function showWizard() {
    $('voxa-home').classList.add('hidden');
    $('voxa-setup-root').classList.remove('hidden');
    currentLang = null;
    currentTier = null;
    $('btn-next').disabled = true;
    buildLangGrid();
    showPage('pick');
  }

  function finishToOrb() {
    $('voxa-home').classList.add('hidden');
    $('voxa-setup-root').classList.add('hidden');
    started = true;
    if (onReadyCb) onReadyCb();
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
      grid.appendChild(card);
    });
    if (grid.children[0]) grid.children[0].click();
  }

  // ---------- UI: storage grid ----------
  function buildStorageGrid() {
    const grid = $('storage-grid');
    grid.innerHTML = '';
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
      grid.appendChild(card);
    });
    if (grid.children[0]) grid.children[0].click();
  }

  // ---------- download page: check → guide → detect again ----------
  function attemptSetup(lang, tier) {
    const m = MODELS[lang][tier];
    $('btn-start-voxa').classList.add('hidden');
    $('btn-recheck').disabled = true;
    setStatus('Checking for an existing model…');
    setDetail('');
    setNote('');

    detect().then(function (cfg) {
      if (cfg) {
        saveConfig(cfg.lang || lang, cfg.tier || tier, cfg.modelPath);
        setStatus('Model found — Voxa is ready!', 'ok');
        setDetail('Using model at ' + cfg.modelPath);
        $('btn-start-voxa').classList.remove('hidden');
        $('btn-start-voxa').focus();
        return;
      }
      setStatus('One-time setup needed — model not found yet');
      const pre = document.createElement('pre');
      pre.className = 'cmd';
      pre.textContent = sshCommand(lang, tier);
      $('detail').innerHTML = '';
      $('detail').appendChild(pre);
      setNote('Voxa needs the voice model file on the TV once. Two ways to do it:\n'
        + '1. Easiest — open the file manager app on this TV (e.g. filemanager2), '
        + 'download ' + BASE + m.file + ' and unzip it into ' + storageRoot() + '.\n'
        + '2. Or run the command above from your laptop while the TV is on the same network '
        + '(ssh root@TV-IP), then press "Check again".');
      $('btn-recheck').disabled = false;
      $('btn-recheck').focus();
    });
  }

  // ---------- uninstall flow ----------
  function showUninstall() {
    $('voxa-home').classList.add('hidden');
    $('voxa-setup-root').classList.remove('hidden');
    showPage('uninstall', 'Uninstall');
    const cfg = (function () {
      try { return JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null'); } catch (e) { return null; }
    })();
    const modelPath = cfg && cfg.modelPath ? cfg.modelPath : '(' + INTERNAL_ROOT + ' or USB)';
    $('u-status').textContent = 'Remove Voxa completely?';
    $('u-status').className = 'status';
    const pre = document.createElement('pre');
    pre.className = 'cmd';
    pre.textContent = uninstallCommand();
    $('u-detail').innerHTML = '';
    $('u-detail').appendChild(pre);
    $('u-note').textContent = 'This resets Voxa and removes the voice model from the TV.\n'
      + '1. Voxa is reset immediately — the app returns to first-run setup.\n'
      + '2. To also delete the model files (currently at ' + modelPath
      + '), run the command above from your laptop: ssh root@TV-IP.\n'
      + '3. To remove the Voxa app itself too, also run:\n'
      + '   rm -rf ' + APP_DIR + '\n'
      + '   then restart the TV (or the LunaSysMgr service).';
  }

  function confirmUninstall() {
    wipeConfig();
    $('u-status').textContent = 'Voxa reset. Model files remain until you run the removal command.';
    $('u-status').className = 'status ok';
    // fall straight into the fresh wizard
    setTimeout(function () {
      showWizard();
    }, 1200);
  }

  // ---------- init + entry ----------
  function init(opts) {
    onReadyCb = opts && opts.onReady || null;
    ['pick', 'model', 'storage', 'download', 'uninstall'].forEach(function (k) {
      pages[k] = $('page-' + k);
    });

    $('btn-home-start').addEventListener('click', finishToOrb);
    $('btn-home-uninstall').addEventListener('click', showUninstall);
    $('btn-uninstall-cancel').addEventListener('click', showHome);
    $('btn-uninstall-confirm').addEventListener('click', confirmUninstall);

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
    $('btn-start-voxa').addEventListener('click', finishToOrb);

    // remote keys: DPAD spatial nav + card activation + Back
    window.addEventListener('keydown', function (e) {
      const homeVisible = !$('voxa-home').classList.contains('hidden');
      const setupVisible = !$('voxa-setup-root').classList.contains('hidden');
      if (!homeVisible && !setupVisible) return;   // orb session owns keys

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
        e.preventDefault();
        if (!pages.uninstall.classList.contains('hidden')) {
          showHome();
        } else if (!pages.download.classList.contains('hidden')) {
          $('btn-storage-back').click();
        } else if (!pages.storage.classList.contains('hidden')) {
          $('btn-back').click();
        } else if (!pages.model.classList.contains('hidden')) {
          $('btn-back').click();
        } else if (!pages.pick.classList.contains('hidden')) {
          showHome();
        }
      }
    });

    // Spatial navigation for the remote DPAD (no mouse cursor on TV).
    function focusables() {
      return Array.prototype.filter.call(
        document.querySelectorAll('button, .model-card, .storage-card'),
        function (el) {
          return !el.classList.contains('hidden')
            && el.offsetParent !== null
            && !el.disabled;
        });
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
        const gapRight = r.left - from.right;
        const gapLeft  = from.left - r.right;
        const gapDown  = r.top - from.bottom;
        const gapUp    = from.top - r.bottom;
        let primary, cross;
        if (dir === 'right') { primary = gapRight; cross = Math.max(gapUp, gapDown, 0); }
        if (dir === 'left')  { primary = gapLeft;  cross = Math.max(gapUp, gapDown, 0); }
        if (dir === 'down')  { primary = gapDown;  cross = Math.max(gapLeft, gapRight, 0); }
        if (dir === 'up')    { primary = gapUp;    cross = Math.max(gapLeft, gapRight, 0); }
        if (primary < 0 && cross > 0) return;
        if (primary < 0) return;
        const cFrom = dir === 'up' || dir === 'down'
          ? from.left + from.width / 2 : from.top + from.height / 2;
        const cCand = dir === 'up' || dir === 'down'
          ? r.left + r.width / 2 : r.top + r.height / 2;
        const score = Math.max(primary, 0) + cross * 3
          + Math.max(-primary, 0)
          + Math.abs(cCand - cFrom) * 0.01;
        if (score < bestScore) { bestScore = score; best = cand; }
      });
      if (best) best.focus();
    }

    // Decide the entry screen: model configured → home; else first-run wizard.
    detect().then(function (cfg) {
      if (cfg) {
        saveConfig(cfg.lang || 'en-us', cfg.tier || 'small', cfg.modelPath);
        showHome();
      } else {
        showWizard();
      }
    });
  }

  window.VoxaSetup = {
    init: init,
    detect: detect,
    showHome: showHome,
    get configured() {
      try {
        const raw = localStorage.getItem(CONFIG_KEY);
        return !!(raw && JSON.parse(raw).modelPath);
      } catch (e) { return false; }
    },
  };
})();
