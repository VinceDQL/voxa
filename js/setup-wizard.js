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
  var qrTimer = null;

  // Get the TV's LAN IP. Primary path: the bundled Node setup service
  // (http://127.0.0.1:1010/status) reports it via os.networkInterfaces().
  // Fallback for browser preview: host-candidate parse from an
  // RTCPeerConnection (works in browsers, not on webOS file:// pages).
  // webOS JS services only start when an LS2 call arrives. Nothing else
  // wakes com.vincedql.voxa.setup, so without this ping port 1010 never
  // listens and the phone page loads nothing. Sent over the SSAP WebSocket.
  function wakeService() {
    try {
      if (!window.voxaSsap || typeof window.voxaSsap.call !== 'function') return;
      var ready = window.voxaSsap.isConnected && window.voxaSsap.isConnected()
        ? Promise.resolve() : window.voxaSsap.connect();
      ready.then(function () {
        return window.voxaSsap.call('luna://com.vincedql.voxa.setup/ping', {});
      }).catch(function () { /* service may already be up or SSAP busy */ });
    } catch (e) { /* non-fatal */ }
  }

  function detectIp() {
    if (window.location.protocol === 'file:') {
      // On-TV: wake the setup service, then race its /status against SSAP
      // so a slow service start can't stall detection.
      wakeService();
      return Promise.race([
        pollServiceIp(0),
        fetchIp().then(function (ip) { return ip; }),
      ]);
    }
    return Promise.race([
      pollServiceIp(0).then(function (ip) { return ip || rtcDetect(); }),
      new Promise(function (resolve) {
        setTimeout(function () { resolve(null); }, 4000);
      }),
    ]);
  }

  function pollServiceIp(attempt) {
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', 'http://127.0.0.1:' + SETUP_PORT + '/status', true);
      xhr.timeout = 1500;
      xhr.onload = function () {
        try {
          var s = JSON.parse(xhr.responseText);
          resolve(s.ip || null);
        } catch (e) { resolve(null); }
      };
      xhr.onerror = xhr.ontimeout = function () { resolve(null); };
      xhr.send(null);
    }).then(function (ip) {
      if (ip) return ip;
      if (attempt < 8) {
        return new Promise(function (r) { setTimeout(r, 1500); })
          .then(function () { return pollServiceIp(attempt + 1); });
      }
      return null;
    });
  }

  function rtcDetect() {
    return new Promise(function (resolve) {
      try {
        if (typeof RTCPeerConnection === 'undefined') { resolve(null); return; }
        var pc = new RTCPeerConnection({ iceServers: [] });
        var found = false;
        pc.createDataChannel('x');
        pc.onicecandidate = function (e) {
          if (found) return;
          if (!e.candidate) { pc.close(); resolve(null); return; }
          var m = / candidate:[^ ]+ 1 UDP \d+ ([0-9.]+) /.exec(' ' + e.candidate.candidate + ' ');
          if (m && m[1] && !/^127\./.test(m[1])) {
            found = true;
            pc.close();
            resolve(m[1]);
          }
        };
        pc.createOffer().then(function (o) { return pc.setLocalDescription(o); })
          .catch(function () { if (!found) resolve(null); });
        setTimeout(function () { if (!found) { try { pc.close(); } catch (e2) {} resolve(null); } }, 3000);
      } catch (e) { resolve(null); }
    });
  }
  var ipPollTimer = null;
  var ipAttempts = 0;
  var ipFound = null;

  // Ask the TV itself for its current IP over SSAP. Returns a Promise of
  // the IP string, or null when unavailable. Guarded with its own short
  // timeout so a wedged SSAP connection can never stall detection.
  function fetchIp() {
    return new Promise(function (resolve) {
      var settled = false;
      var done = function (ip) {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        resolve(ip);
      };
      var t = setTimeout(function () { done(null); }, 4000);
      try {
        if (!window.voxaSsap || typeof window.voxaSsap.call !== 'function') {
          done(null);
          return;
        }
        // call() rejects immediately when the socket isn't open, so make sure
        // SSAP is connected before asking for the IP.
        var ready = window.voxaSsap.isConnected
          ? (window.voxaSsap.isConnected() ? Promise.resolve() : window.voxaSsap.connect())
          : Promise.resolve();
        ready
          .then(function () {
            return window.voxaSsap.call('ssap://com.webos.service.connectionmanager/getStatus', {});
          })
          .then(function (st) {
            var ip = st && (st.ipAddress || (st.network && st.network.ipAddress));
            done(ip || null);
          })
          .catch(function () { done(null); });
      } catch (e) { done(null); }
    });
  }

  // Poll until the TV reports an IP (or we give up). Fast first retries so
  // "detecting…" never hangs longer than a few seconds when the network is
  // fine but SSAP is still warming up.
  function startIpPoll() {
    stopIpPoll();
    ipAttempts = 0;
    var tick = function () {
      ipAttempts += 1;
      if (ipFound) { stopIpPoll(); return; }
      fetchIp().then(function (ip) {
        if (ip) {
          ipFound = ip;
          stopIpPoll();
          // Only re-render if the remote page is still on screen.
          if (!$('page-remote').classList.contains('hidden')) {
            showRemotePage(ip);
          }
          return;
        }
        if (ipAttempts >= 20) {
          stopIpPoll();
          var status = $('remote-status');
          var hint = $('remote-hint');
          if (status) status.textContent = 'Could not detect the TV address';
          if (hint) hint.textContent = 'Find the TV IP in Settings → Network → Connection Status, then open http://<TV-IP>:' + SETUP_PORT + ' on your phone or laptop.';
          return;
        }
        ipPollTimer = setTimeout(tick, ipAttempts <= 5 ? 1000 : 2000);
      });
    };
    tick();
  }

  function stopIpPoll() {
    if (ipPollTimer) { clearTimeout(ipPollTimer); ipPollTimer = null; }
  }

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

    var ipEl = $('remote-ip');
    var portEl = $('remote-port');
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
      stopIpPoll();
      ipFound = ip;
    } else if (!ipFound) {
      // In browser preview / non-file context, fall back to localhost / simulated IP immediately
      if (window.location.protocol !== 'file:') {
        showRemotePage('127.0.0.1');
      } else {
        startIpPoll();
      }
    }

    var start = $('btn-remote-start');
    if (start) start.classList.add('hidden');

    if (qrTimer) clearInterval(qrTimer);
    qrTimer = null;
    requestAnimationFrame(function () {
      var first = pages.remote.querySelector('.btn:not(.hidden)');
      if (first) first.focus();
    });
  }

  // ---------- page switching ----------
  function showHome() {
    stopIpPoll();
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
        if (status) {
            status.textContent = 'Model found — Voxa is ready!';
            status.className = 'status ok';
        }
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
        showHome();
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
        // Resolve the TV's IP (setup service, then SSAP poll as fallback)
        // before rendering, so the QR code can show the real address.
        detectIp().then(function (ip) { showRemotePage(ip); }).catch(function () { showRemotePage(null); });
      }
    });
  }

  // Exposed entry point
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
