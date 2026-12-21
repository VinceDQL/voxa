/*
 * Voxa — voice-worker-bridge.js
 * Mic capture → resample worker → Vosk recognizer.
 *
 * Architecture note (honest, for the README): vosk-browser's vosk.js
 * spawns its OWN internal Web Worker with the WASM binary embedded as
 * base64 — there is no separate vosk.wasm. So this bridge hosts the
 * resampler in a dedicated worker (js/voice-worker.js) and drives
 * Vosk's KaldiRecognizer from the main thread. Audio never touches
 * disk; each buffer is dropped immediately after posting.
 */
'use strict';

(function () {
  const SAMPLE_RATE = 16000;
  const CHUNK_MS = 100;          // feed Vosk every 100 ms
  const SILENCE_TIMEOUT_MS = 6000; // spec: 6 s of silence ends a session

  let audioCtx = null;
  let mediaStream = null;
  let sourceNode = null;
  let analyserNode = null;      // for orb reactivity (RMS)
  let processorNode = null;
  let resampleWorker = null;
  let model = null;
  let recognizer = null;
  let modelLoading = null;      // promise cache
  let seq = 0;
  let lastVoiceMs = 0;
  let silenceTimer = null;
  let running = false;

  // ---- callbacks the app wires up ----
  const handlers = {
    onPartial: null,   // (text) => void
    onFinal: null,     // (text) => void
    onLevel: null,     // (rms 0..1) => void
    onSilence: null,   // () => void — 6 s with no speech
    onError: null,     // (errText) => void
  };

  // localStorage is per-app on webOS, so the setup app's keys are invisible
  // here. The setup app's aria2c command writes /opt/voxa/models/voxa.json
  // instead; this app fetches it over file:// (same mechanism as the model).
  const CONFIG_URLS = [
    'file:///opt/voxa/models/voxa.json',     // internal storage (Setup default)
    'file:///tmp/usb/voxa/models/voxa.json', // USB drive (medium models)
  ];
  let configLoaded = null;

  function loadConfig() {
    if (configLoaded) return configLoaded;
    configLoaded = new Promise(function (resolve) {
      // Config file may not exist at all (model installed by filemanager or
      // manually). Probe the known model dirs as a fallback so the main app
      // still finds the model without voxa.json.
      const MODEL_DIRS = {
        'en-us': { small: 'vosk-model-small-en-us-0.15', medium: 'vosk-model-en-us-0.42-gigaspeech' },
        'fr-fr': { small: 'vosk-model-small-fr-0.22', medium: 'vosk-model-fr-0.22' },
        'de-de': { small: 'vosk-model-small-de-0.15', medium: 'vosk-model-de-0.21' },
        'es-es': { small: 'vosk-model-small-es-0.42', medium: 'vosk-model-es-0.42' },
        'it-it': { small: 'vosk-model-small-it-0.22', medium: 'vosk-model-it-0.22' },
      };
      let idx = 0;
      let probing = false;
      const tryNext = function () {
        if (idx >= CONFIG_URLS.length) {
          if (probing) return;
          probing = true;
          probeModelDirs('/opt/voxa/models', function (found) {
            if (found) return;
            probeModelDirs('/tmp/usb/voxa/models', function () { resolve(null); });
          });
          return;
        }
        try {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', CONFIG_URLS[idx++], true);
          xhr.onload = function () {
            try {
              const cfg = JSON.parse(xhr.responseText);
              if (cfg && cfg.modelPath) {
                localStorage.setItem('voxa.modelPath', cfg.modelPath);
                if (cfg.lang) localStorage.setItem('voxa.lang', cfg.lang);
                resolve(cfg);
                return;
              }
            } catch (e) { /* fall through */ }
            tryNext();
          };
          xhr.onerror = function () { tryNext(); };
          xhr.send(null);
        } catch (e) { tryNext(); }
      };
      const probeModelDirs = function (root, done) {
        const lang = localStorage.getItem('voxa.lang') || 'en-us';
        const dirs = MODEL_DIRS[lang] || MODEL_DIRS['en-us'];
        const names = Object.keys(dirs).map(function (tier) { return dirs[tier]; });
        let i = 0;
        const tryDir = function () {
          if (i >= names.length) { done(null); return; }
          const path = root + '/' + names[i++];
          const xhr = new XMLHttpRequest();
          xhr.open('GET', 'file://' + path + '/final.mdl', true);
          xhr.onload = function () {
            if (xhr.status === 0 || xhr.status === 200) {
              localStorage.setItem('voxa.modelPath', path);
              resolve({ modelPath: path, lang: lang });
            } else tryDir();
          };
          xhr.onerror = tryDir;
          xhr.send(null);
        };
        tryDir();
      };
      tryNext();
    });
    return configLoaded;
  }

  function modelUrl(cfg) {
    // Priority: /opt/voxa/models config from Setup app → bundled fallback
    // copied into the app dir by install.sh.
    if (cfg && cfg.modelPath) return cfg.modelPath;
    const lang = localStorage.getItem('voxa.lang') || 'en-us';
    return 'assets/model/' + lang + '/';
  }

  function ensureModel() {
    if (model) return Promise.resolve(model);
    if (modelLoading) return modelLoading;
    if (typeof Vosk === 'undefined') {
      return Promise.reject(new Error('vosk.js failed to load'));
    }
    modelLoading = loadConfig().then(function (cfg) {
      return Vosk.createModel(modelUrl(cfg));
    })
      .then(function (m) { model = m; return m; })
      .catch(function (err) {
        modelLoading = null;
        throw err;
      });
    return modelLoading;
  }

  function startRecognizer() {
    return ensureModel().then(function (m) {
      recognizer = new m.KaldiRecognizer(SAMPLE_RATE);
      recognizer.on('partialresult', function (e) {
        const text = (e && e.result && e.result.partial || '').trim();
        if (text && handlers.onPartial) {
          lastVoiceMs = Date.now();
          handlers.onPartial(text);
        }
      });
      recognizer.on('result', function (e) {
        const text = (e && e.result && e.result.text || '').trim();
        if (text && handlers.onFinal) handlers.onFinal(text);
      });
    });
  }

  function onPcm(pcm) {
    if (!running || !recognizer) return;
    try {
      recognizer.acceptWaveform(pcm);
    } catch (err) {
      if (handlers.onError) handlers.onError('vosk acceptWaveform: ' + err.message);
    }
    // pcm buffer is released by Vosk's internal copy; drop our ref now
  }

  function armSilenceTimer() {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(function () {
      if (running && handlers.onSilence) handlers.onSilence();
    }, SILENCE_TIMEOUT_MS);
  }

  function start() {
    if (running) return Promise.resolve();
    running = true;
    seq = 0;
    lastVoiceMs = Date.now();

    const constraints = {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    };

    return navigator.mediaDevices.getUserMedia(constraints)
      .then(function (stream) {
        mediaStream = stream;
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        sourceNode = audioCtx.createMediaStreamSource(stream);
        analyserNode = audioCtx.createAnalyser();
        analyserNode.fftSize = 256;
        // ScriptProcessor (deprecated but the only option on webOS's
        // old Chromium) — small buffer to keep latency low.
        processorNode = audioCtx.createScriptProcessor(2048, 1, 1);
        processorNode.onaudioprocess = function (e) {
          const chunk = e.inputBuffer.getChannelData(0);
          // orb level
          if (handlers.onLevel) {
            let sum = 0;
            for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
            handlers.onLevel(Math.sqrt(sum / chunk.length));
          }
          // send a COPY to the resample worker; original is reused by
          // the audio thread, so we can't transfer it
          resampleWorker.postMessage({
            cmd: 'chunk',
            seq: seq++,
            srcRate: audioCtx.sampleRate,
            chunk: new Float32Array(chunk),
          });
        };

        sourceNode.connect(processorNode);
        processorNode.connect(analyserNode);
        // mute path to speakers: connect processor to a zero-gain node
        const sink = audioCtx.createGain();
        sink.gain.value = 0;
        processorNode.connect(sink);
        sink.connect(audioCtx.destination);

        resampleWorker = new Worker('js/voice-worker.js');
        resampleWorker.onmessage = function (e) {
          if (e.data && e.data.cmd === 'pcm') onPcm(e.data.pcm);
        };
        resampleWorker.onerror = function (err) {
          if (handlers.onError) handlers.onError('worker: ' + err.message);
        };

        armSilenceTimer();
        return startRecognizer();
      })
      .catch(function (err) {
        running = false;
        const msg = err && err.name === 'NotAllowedError'
          ? 'microphone permission denied'
          : (err && err.message || String(err));
        if (handlers.onError) handlers.onError(msg);
        throw err;
      });
  }

  function stop() {
    running = false;
    clearTimeout(silenceTimer);
    if (recognizer) {
      try { recognizer.remove && recognizer.remove(); } catch (_) {}
      try { recognizer.terminate && recognizer.terminate(); } catch (_) {}
      recognizer = null;
    }
    if (processorNode) { try { processorNode.disconnect(); } catch (_) {} processorNode.onaudioprocess = null; processorNode = null; }
    if (analyserNode) { try { analyserNode.disconnect(); } catch (_) {} analyserNode = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch (_) {} sourceNode = null; }
    if (mediaStream) {
      mediaStream.getTracks().forEach(function (t) { t.stop(); });
      mediaStream = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch (_) {}
      audioCtx = null;
    }
    if (resampleWorker) { resampleWorker.terminate(); resampleWorker = null; }
  }

  function on(name, fn) {
    if (name in handlers) handlers[name] = fn;
  }

  window.VoxaVoice = {
    start: start,
    stop: stop,
    on: on,
    SAMPLE_RATE: SAMPLE_RATE,
    SILENCE_TIMEOUT_MS: SILENCE_TIMEOUT_MS,
    get isRunning() { return running; },
  };
})();
