/*
 * Voxa — setup.js
 * First-run screen (with uninstall), merged from the old standalone setup app.
 *
 * The model download no longer happens on the TV. Instead Voxa shows a local
 * address (http://<TV-IP>:1010) plus a QR code. The user opens that address on
 * a phone or laptop on the same Wi-Fi and downloads/installs the voice model
 * from a page served by the companion setup service running on the TV.
 *
 * Because setup and assistant are now the SAME app, config lives in this
 * app's localStorage. Disk probes (voxa.json / final.mdl) remain for models
 * installed by hand or by the old standalone setup app.
 */
'use strict';

(function () {
  const RELEASE_OWNER = 'VinceDQL';
  const RELEASE_REPO = 'voxa';
  const RELEASE_TAG = 'models-v1';
  const BASE = 'https://github.com/' + RELEASE_OWNER + '/' + RELEASE_REPO
    + '/releases/download/' + RELEASE_TAG + '/';

  const SETUP_PORT = 1010;

  // lang -> tier -> {file, sizeMB, dir}  (used for the QR-page metadata shown on TV)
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
  let onReadyCb = null;
  let started = false;

  // ---------- model detection ----------
  // Order of certainty:
  // 1) this app's localStorage (saved by a prior first-run)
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

    // Skip file:// disk probes when running in browser / dev server preview
    if (window.location.protocol !== 'file:') {
      return Promise.resolve(null);
    }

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

  function storageRoot() {
    return INTERNAL_ROOT;
  }

  // ---------- IP + QR (remote setup page) ----------
  var qrCanvas = null;
  var qrTimer = null;

  function renderQrCode(url) {
    var el = $('qrcode');
    if (!el) return;
    el.innerHTML = '';
    try {
      var qr = new qrcode(4, 'L');
      qr.addData(url);
      qr.make();
      var imgHtml = qr.createImgTag(6, 2, 'QR code for ' + url);
      var tmp = document.createElement('div');
      tmp.innerHTML = imgHtml;
      var img = tmp.firstChild;
      img.style.display = 'block';
      img.style.margin = '0 auto';
      el.appendChild(img);
    } catch (e) {
      el.textContent = 'QR unavailable';
    }
  }

  function showRemotePage(ip) {
    Object.keys(pages).forEach(function (k) {
      pages[k].classList.add('hidden');
      pages[k].classList.remove('fade');
    });
    $('voxa-home').classList.add('hidden');
    $('voxa-setup-root').classList.remove('hidden');
    pages.remote.classList.remove('hidden');
    $('crumb').textContent = 'Remote Setup';

    var proto = $('remote-proto');
    var ipEl = $('remote-ip');
    var portEl = $('remote-port');
    if (proto) proto.textContent = ip ? 'http://' : 'http://';
    if (ipEl) ipEl.textContent = ip || 'detecting…';
    if (portEl) portEl.textContent = ip ? ':' + SETUP_PORT : '';

    var hint = $('remote-hint');
    var status = $('remote-status');
    var note = $('remote-note');
    if (hint) hint.textContent = ip
      ? 'Open this address on a phone or laptop on the same Wi-Fi to download the voice model for Voxa.'
      : 'Detecting this TV\'s address on the network…';
    if (status) status.textContent = ip ? 'Ready' : 'Searching…';
    if (note) note.textContent = ip ? '' : 'Make sure your phone/laptop is on the same Wi-Fi as this TV.';

    if (ip) {
      renderQrCode('http://' + ip + ':' + SETUP_PORT);
    }

    var start = $('btn-remote-start');
    if (start) start.classList.add('hidden');

    if (qrTimer) clearInterval(qrTimer);
    qrTimer = null;
    if (!ip) {
      startIpPoll();
    }
    wakeSetupService();
    requestAnimationFrame(function () {
      var first = pages.remote.querySelector('.btn:not(.hidden)');
      if (first) first.focus();
    });
  }

  var ipPolling = false;
  function startIpPoll() {
    if (ipPolling) return;
    ipPolling = true;
    var attempts = 0;
    qrTimer = setInterval(function () {
      attempts += 1;
      fetchIp().then(function (ip) {
        if (ip) {
          ipPolling = false;
          clearInterval(qrTimer);
          qrTimer = null;
          showRemotePage(ip);
        } else if (attempts > 40) {
          ipPolling = false;
          clearInterval(qrTimer);
          qrTimer = null;
          showRemotePage(null);
        }
      });
    }, 1000);
  }

  // The TV's own IP is only reachable through SSAP (this app has no direct
  // Luna bridge). connectionmanager/getStatus exposes the active interface's
  // ipAddress; anything else keeps the QR screen polling.
  function extractIp(res) {
    if (!res || typeof res !== 'object') return null;
    var ifaces = ['wired', 'wifi'];
    for (var i = 0; i < ifaces.length; i++) {
      var f = res[ifaces[i]];
      if (f && f.ipAddress && f.ipAddress !== '0.0.0.0'
          && (!f.state || f.state === 'connected')) {
        return f.ipAddress;
      }
    }
    if (typeof res.ipAddress === 'string' && res.ipAddress !== '0.0.0.0') {
      return res.ipAddress;
    }
    return null;
  }

  function fetchIp() {
    return new Promise(function (resolve) {
      try {
        if (!window.voxaSsap) { resolve(null); return; }
        window.voxaSsap.connect().then(function () {
          return window.voxaSsap.call('ssap://com.webos.service.connectionmanager/getStatus', {});
        }).then(function (res) {
          resolve(extractIp(res));
        }).catch(function () {
          resolve(null);
        });
      } catch (e) { resolve(null); }
    });
  }

  // Wake the bundled setup service (it serves the page on port 1010).
  // Fire-and-forget: the phone page is tolerant of a short startup delay,
  // and startIpPoll keeps retrying until the service is listening.
  function wakeSetupService() {
    try {
      if (!window.voxaSsap) return;
      window.voxaSsap.connect().then(function () {
        return window.voxaSsap.call('luna://com.webos.service.bus/launch', {
          id: 'com.vincedql.voxa.setup',
        });
      }).catch(function () { /* page polls tolerate the service being down */ });
    } catch (e) { /* ignore */ }
  }

  // ---------- page switching ----------
  function showHome() {
    Object.keys(pages).forEach(function (k) { pages[k].classList.add('hidden'); });
    $('voxa-setup-root').classList.add('hidden');
    $('voxa-home').classList.remove('hidden');
    $('btn-home-start').focus();
  }

  function finishToOrb() {
    $('voxa-home').classList.add('hidden');
    $('voxa-setup-root').classList.add('hidden');
    started = true;
    if (onReadyCb) onReadyCb();
  }

  // ---------- download page (remote setup) ----------
  function attemptSetup(lang, tier) {
    $('btn-remote-start').classList.add('hidden');
    $('btn-remote-check').disabled = true;
    var status = $('remote-status');
    var note = $('remote-note');
    if (status) status.textContent = 'Checking for an existing model…';
    if (note) note.textContent = '';

    detect().then(function (cfg) {
      if (cfg) {
        saveConfig(cfg.lang || lang, cfg.tier || tier, cfg.modelPath);
        if (status) status.textContent = 'Model found — Voxa is ready!';
        if (status) status.className = 'status ok';
        var detail = $('remote-detail');
        if (detail) detail.textContent = 'Using model at ' + cfg.modelPath;
        var start = $('btn-remote-start');
        if (start) {
          start.classList.remove('hidden');
          start.focus();
        }
        return;
      }
      if (status) status.textContent = 'Open the setup URL above from another device';
      if (note) note.textContent = 'Voxa needs the voice model once. Open http://<TV-IP>:1010 '
        + 'from a phone or laptop on the same Wi-Fi, pick your language and model size, '
        + 'and download it onto the TV. Then press "Check again".';
      $('btn-remote-check').disabled = false;
      $('btn-remote-check').focus();
    });
  }

  // ---------- uninstall flow ----------
  function showUninstall() {
    $('voxa-home').classList.add('hidden');
    $('voxa-setup-root').classList.remove('hidden');
    pages.remote.classList.add('hidden');
    pages.uninstall.classList.remove('hidden');
    pages.uninstall.classList.remove('fade');
    $('crumb').textContent = 'Uninstall';
    var cfg = (function () {
      try { return JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null'); } catch (e) { return null; }
    })();
    var modelPath = cfg && cfg.modelPath ? cfg.modelPath : '(' + INTERNAL_ROOT + ' or USB)';
    $('u-status').textContent = 'Remove Voxa completely?';
    $('u-status').className = 'status';
    var pre = document.createElement('pre');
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
    setTimeout(function () {
      showHome();
    }, 1200);
  }

  // ---------- init + entry ----------
  function init(opts) {
    onReadyCb = opts && opts.onReady || null;
    ['remote', 'uninstall'].forEach(function (k) {
      pages[k] = $('page-' + k);
    });

    $('btn-home-start').addEventListener('click', finishToOrb);
    $('btn-home-uninstall').addEventListener('click', showUninstall);
    $('btn-uninstall-cancel').addEventListener('click', showHome);
    $('btn-uninstall-confirm').addEventListener('click', confirmUninstall);

    $('btn-remote-check').addEventListener('click', function () {
      $('btn-remote-check').disabled = true;
      attemptSetup('en-us', 'small');
    });
    $('btn-remote-start').addEventListener('click', finishToOrb);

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
        if (el && el.tagName === 'BUTTON') {
          e.preventDefault();
          el.click();
        }
      }
      if (e.keyCode === 461 || e.key === 'GoBack' || e.key === 'Backspace') {
        e.preventDefault();
        if (!pages.uninstall.classList.contains('hidden')) {
          showHome();
        } else {
          showHome();
        }
      }
    });

    // Spatial navigation for the remote DPAD (no mouse cursor on TV).
    function focusables() {
      return Array.prototype.filter.call(
        document.querySelectorAll('button'),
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

    // Decide the entry screen: model configured → home; else remote setup page.
    detect().then(function (cfg) {
      if (cfg) {
        saveConfig(cfg.lang || 'en-us', cfg.tier || 'small', cfg.modelPath);
        showHome();
      } else {
        showRemotePage(null);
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
