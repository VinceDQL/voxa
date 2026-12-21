/*
 * Voxa remote setup service (com.vincedql.voxa.setup)
 *
 * Runs on the TV as a Node.js JS service. Two jobs:
 *   1. HTTP server on port 1010 — serves the phone/laptop setup page and
 *      receives model-install requests from it.
 *   2. Downloads the chosen Vosk model zip from the GitHub release and
 *      unzips it into /opt/voxa/models (or a USB mount when present).
 *
 * Started lazily by the Voxa app via an LS2 "ping" call, or by ares-launch.
 * The HTTP server stays up for the lifetime of the service.
 */
'use strict';

const Service = require('webos-service');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const service = new Service('com.vincedql.voxa.setup');

const PORT = 1010;
const RELEASE_OWNER = 'VinceDQL';
const RELEASE_REPO = 'voxa';
const RELEASE_TAG = 'models-v1';
const BASE = 'https://github.com/' + RELEASE_OWNER + '/' + RELEASE_REPO
  + '/releases/download/' + RELEASE_TAG + '/';

const STORAGE_ROOTS = ['/opt/voxa/models', '/tmp/usb/voxa/models'];
const TMP_DIR = '/tmp/voxa-setup';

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

// ---------- install state ----------
const install = {
  active: false,
  lang: null,
  tier: null,
  file: null,
  bytesDone: 0,
  bytesTotal: 0,
  phase: 'idle',   // idle | download | extract | done | error
  error: null,
  startedAt: null,
  finishedAt: null,
  modelPath: null,
};

function modelRoot() {
  for (var i = 0; i < STORAGE_ROOTS.length; i++) {
    try {
      if (fs.existsSync(path.dirname(STORAGE_ROOTS[i]))) return STORAGE_ROOTS[i];
    } catch (e) { /* keep probing */ }
  }
  return STORAGE_ROOTS[0];
}

function pickZipPath(file) {
  return path.join(TMP_DIR, file);
}

// ---------- download ----------
function downloadFile(url, dest, onProgress) {
  return new Promise(function (resolve, reject) {
    var req = https.get(url, function (res) {
      // GitHub release assets redirect to a CDN
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        downloadFile(res.headers.location, dest, onProgress).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode + ' for ' + url));
        return;
      }
      var total = parseInt(res.headers['content-length'] || '0', 10);
      if (onProgress) onProgress(0, total);
      var out = fs.createWriteStream(dest);
      var done = 0;
      res.on('data', function (chunk) {
        done += chunk.length;
        if (onProgress) onProgress(done, total);
      });
      res.pipe(out);
      out.on('finish', function () { out.close(function () { resolve(dest); }); });
      out.on('error', reject);
    });
    req.on('error', reject);
  });
}

// ---------- extract ----------
// webOS TVs ship unzip(1); fall back to python3 zipfile, then busybox unzip.
function extractZip(zipPath, destDir) {
  return new Promise(function (resolve, reject) {
    var candidates = [
      ['unzip', ['-o', zipPath, '-d', destDir]],
      ['python3', ['-c',
        'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
        zipPath, destDir]],
      ['busybox', ['unzip', '-o', zipPath, '-d', destDir]],
    ];
    var tryOne = function (i) {
      if (i >= candidates.length) {
        reject(new Error('no unzip tool found on TV (tried unzip, python3, busybox)'));
        return;
      }
      var proc = spawn(candidates[i][0], candidates[i][1]);
      var stderr = '';
      proc.stderr.on('data', function (d) { stderr += d; });
      proc.on('error', function () { tryOne(i + 1); });
      proc.on('close', function (code) {
        if (code === 0) resolve(candidates[i][0]);
        else tryOne(i + 1);
      });
    };
    tryOne(0);
  });
}

function writeMarker(modelPath, lang, tier) {
  try {
    fs.mkdirSync(modelPath, { recursive: true });
    fs.writeFileSync(path.join(modelPath, 'voxa.json'), JSON.stringify({
      lang: lang,
      tier: tier,
      modelPath: modelPath,
      downloadedAt: new Date().toISOString(),
    }, null, 2));
  } catch (e) { /* marker is best-effort */ }
}

// ---------- install orchestration ----------
function startInstall(lang, tier) {
  return new Promise(function (resolve, reject) {
    if (install.active) {
      reject(new Error('An install is already running'));
      return;
    }
    var m = MODELS[lang] && MODELS[lang][tier];
    if (!m) {
      reject(new Error('Unknown model ' + lang + '/' + tier));
      return;
    }
    var root = modelRoot();
    var finalDir = path.join(root, m.dir);
    if (fs.existsSync(path.join(finalDir, 'final.mdl'))) {
      resolve({ alreadyInstalled: true, modelPath: finalDir });
      return;
    }

    install.active = true;
    install.lang = lang;
    install.tier = tier;
    install.file = m.file;
    install.phase = 'download';
    install.error = null;
    install.startedAt = new Date().toISOString();
    install.finishedAt = null;
    install.modelPath = null;

    try { fs.mkdirSync(TMP_DIR, { recursive: true }); } catch (e) { /* exists */ }
    var zipPath = pickZipPath(m.file);

    downloadFile(BASE + m.file, zipPath, function (done, total) {
      install.bytesDone = done;
      install.bytesTotal = total;
    }).then(function () {
      install.phase = 'extract';
      return extractZip(zipPath, root);
    }).then(function () {
      try { fs.unlinkSync(zipPath); } catch (e) { /* best effort */ }
      if (!fs.existsSync(path.join(finalDir, 'final.mdl'))) {
        throw new Error('zip extracted but ' + finalDir + '/final.mdl is missing');
      }
      writeMarker(finalDir, lang, tier);
      install.phase = 'done';
      install.finishedAt = new Date().toISOString();
      install.modelPath = finalDir;
      install.active = false;
      resolve({ modelPath: finalDir });
    }).catch(function (err) {
      install.phase = 'error';
      install.error = String(err && err.message || err);
      install.finishedAt = new Date().toISOString();
      install.active = false;
      try { fs.unlinkSync(zipPath); } catch (e2) { /* best effort */ }
      reject(err);
    });
  });
}

// ---------- HTTP server ----------
const PAGE_HTML = String(fs.readFileSync(
  path.join(__dirname, 'setup-page.html')));

function sendJson(res, code, obj) {
  var body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    var chunks = [];
    var size = 0;
    req.on('data', function (c) {
      size += c.length;
      if (size > 4096) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

const server = http.createServer(function (req, res) {
  var urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(PAGE_HTML);
    return;
  }
  if (req.method === 'GET' && urlPath === '/models') {
    sendJson(res, 200, { models: MODELS, root: modelRoot(), install: installStatus() });
    return;
  }
  if (req.method === 'GET' && urlPath === '/status') {
    sendJson(res, 200, Object.assign({ ip: tvIp(), port: PORT }, installStatus()));
    return;
  }
  if (req.method === 'POST' && urlPath === '/install') {
    readBody(req).then(function (raw) {
      var body;
      try { body = JSON.parse(raw || '{}'); } catch (e) { body = null; }
      if (!body || !body.lang || !body.tier) {
        sendJson(res, 400, { error: 'lang and tier are required' });
        return;
      }
      if (install.active) {
        sendJson(res, 409, { error: 'An install is already running', install: installStatus() });
        return;
      }
      // respond immediately; the page polls /status for progress
      sendJson(res, 202, { started: true });
      startInstall(String(body.lang), String(body.tier)).catch(function () {
        /* reflected through /status */
      });
    }).catch(function (err) {
      sendJson(res, 400, { error: String(err && err.message || err) });
    });
    return;
  }
  sendJson(res, 404, { error: 'not found' });
});

function installStatus() {
  return {
    active: install.active,
    lang: install.lang,
    tier: install.tier,
    phase: install.phase,
    bytesDone: install.bytesDone,
    bytesTotal: install.bytesTotal,
    percent: install.bytesTotal
      ? Math.round(install.bytesDone / install.bytesTotal * 100)
      : null,
    error: install.error,
    modelPath: install.modelPath,
  };
}

// Best-effort LAN IP of the TV, for display on the Voxa setup screen.
function tvIp() {
  var ifaces = os.networkInterfaces();
  var names = Object.keys(ifaces);
  for (var i = 0; i < names.length; i++) {
    var addrs = ifaces[names[i]] || [];
    for (var j = 0; j < addrs.length; j++) {
      var a = addrs[j];
      if (a.family !== 'IPv4' || a.internal) continue;
      // Prefer 192.168.x.x / 10.x.x.x — home-network ranges
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) {
        return a.address;
      }
    }
  }
  for (i = 0; i < names.length; i++) {
    addrs = ifaces[names[i]] || [];
    for (j = 0; j < addrs.length; j++) {
      var b = addrs[j];
      if (b.family === 'IPv4' && !b.internal) return b.address;
    }
  }
  return null;
}

server.on('error', function (err) {
  console.warn('[voxa-setup] HTTP server error:', err && err.message);
});

function listen() {
  server.listen(PORT, '0.0.0.0', function () {
    console.log('[voxa-setup] setup page on http://0.0.0.0:' + PORT);
  });
}
listen();

// ---------- LS2 methods ----------
service.register('ping', function (message) {
  message.respond({ returnValue: true, pong: Date.now() });
});

service.register('status', function (message) {
  message.respond({
    returnValue: true,
    install: installStatus(),
    listening: server.listening,
    ip: tvIp(),
    port: PORT,
  });
});

// Keep the service alive (JS services exit when the event loop empties).
setInterval(function () {}, 1 << 30);
