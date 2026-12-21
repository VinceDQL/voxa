/*
 * Voxa — main.js
 * Orchestrator: SSAP connect, app discovery, auto-listen on launch,
 * auto-mute lifecycle, parse → confirm → execute, cancel handling,
 * silence timeout, echo guard, low-confidence recovery.
 */
'use strict';

(function () {
  const LOW_CONF_MIN_LEN = 3;
  const MAX_STRIKES = 3;

  const overlay = window.VoxaOverlay;
  const voice = window.VoxaVoice;
  const sound = window.VoxaSound;
  const intent = window.VoxaIntent;
  const ssap = window.voxaSsap;

  let sessionToken = 0;      // invalidates stale async callbacks
  let strikes = 0;
  let mutedForSession = false;
  let tvWasMuted = false;    // echo guard baseline
  let executedOnce = false;
  let connecting = false;

  // ---------- auto-mute lifecycle ----------
  function muteForCapture() {
    return ssap.getMute()
      .then(function (muted) {
        tvWasMuted = !!muted;
        if (!muted) return ssap.setMute(true).then(function () { mutedForSession = true; });
        mutedForSession = false;
      })
      .catch(function () { /* if mute control fails, still capture */ });
  }

  function unmuteAfterSession() {
    if (!mutedForSession) return Promise.resolve();
    mutedForSession = false;
    return ssap.setMute(false).catch(function () {});
  }

  // ---------- session ----------
  function startSession() {
    if (connecting || overlay.state !== 'idle') return;
    connecting = true;
    executedOnce = false;

    const token = ++sessionToken;

    const ready = ssap.isConnected() ? Promise.resolve() : ssap.connect();
    ready
      .then(function () { return intent.discoverApps(); })
      .then(function () { return muteForCapture(); })
      .then(function () {
        if (token !== sessionToken) { unmuteAfterSession(); return; }
        connecting = false;
        overlay.show();
        sound.open();
        strikes = 0;
        return voice.start();
      })
      .catch(function (err) {
        connecting = false;
        if (token !== sessionToken) return;
        overlay.show();
        overlay.setState('error');
        overlay.setAnswer(err && err.message ? err.message : 'could not start');
        sound.error();
        setTimeout(closeSession, 2200);
      });
  }

  function closeSession() {
    sessionToken++;
    voice.stop();
    overlay.hide();
    sound.cancel();
    unmuteAfterSession();
  }

  document.addEventListener('voxa-cancel', closeSession);
  document.addEventListener('visibilitychange', function () {
    // left the app (e.g. another app launched) — never leave TV muted
    if (document.hidden) {
      sessionToken++;
      voice.stop();
      overlay.hide();
      unmuteAfterSession();
    }
  });

  // ---------- recognition events ----------
  voice.on('onLevel', function (rms) { overlay.setLevel(rms); });

  voice.on('onPartial', function (text) {
    overlay.setPartial(text);
  });

  voice.on('onFinal', function (text) {
    if (!text || text.length < LOW_CONF_MIN_LEN) {
      handleStrike("sorry, I didn't catch that");
      return;
    }
    handleCommand(text);
  });

  voice.on('onSilence', function () {
    sound.timeout();
    closeSession();
  });

  voice.on('onError', function (msg) {
    handleStrike(msg);
  });

  function handleStrike(msg) {
    overlay.setState('error');
    overlay.setAnswer(msg);
    sound.error();
    strikes++;
    if (strikes >= MAX_STRIKES) {
      setTimeout(closeSession, 1400);
    } else {
      // restart listening for another try
      voice.stop();
      setTimeout(function () {
        if (overlay.state !== 'idle') {
          overlay.setState('listening');
          voice.start().catch(function () {});
        }
      }, 900);
    }
  }

  // ---------- parse → confirm → execute ----------
  function handleCommand(text) {
    const action = intent.parse(text);
    if (!action) {
      handleStrike("I didn't understand that");
      return;
    }

    const describe = describeAction(action);
    overlay.setState('thinking');
    sound.think();
    overlay.setPartial(text);

    // short thinking beat so the state reads, then confirm window
    setTimeout(function () {
      overlay.confirm(describe).then(function (confirmed) {
        if (!confirmed) { closeSession(); return; }
        execute(action, text);
      });
    }, 350);
  }

  function describeAction(a) {
    switch (a.type) {
      case 'launch':   return a.appName ? 'Open ' + a.appName : 'Open app';
      case 'settings': return a.section ? 'Settings · ' + a.section : 'Open Settings';
      case 'home':     return 'Go Home';
      case 'volume':   return 'Volume ' + a.level;
      case 'mute':     return a.value ? 'Mute' : 'Unmute';
      case 'hdmi':     return 'Switch to HDMI ' + a.n;
      default:         return 'Run command';
    }
  }

  function execute(a, rawText) {
    const token = sessionToken;
    overlay.setState('executing');
    sound.confirm();
    if (a.appId) intent.bumpUsage(a.appId);

    const done = function (ok, note) {
      if (token !== sessionToken) return;
      executedOnce = true;
      overlay.setAnswer(note || (ok ? 'done' : 'failed'));
      setTimeout(function () {
        if (token !== sessionToken) return;
        // stay open for a second command if SSAP worked; else close
        if (ok) {
          strikes = 0;
          voice.stop();
          overlay.setState('listening');
          voice.start().catch(function () {});
        } else {
          closeSession();
        }
      }, 1200);
    };

    const p = (function () {
      switch (a.type) {
        case 'launch':
          return ssap.launchApp(a.appId, a.params);
        case 'settings': {
          const params = a.section ? { target: a.section } : undefined;
          return ssap.launchApp('com.palm.app.settings', params);
        }
        case 'home':
          return ssap.launchApp(intent.customLauncherId());
        case 'volume':
          if (a.level === '+10' || a.level === '-10') {
            return ssap.getVolume().then(function (v) {
              const cur = typeof v.volume === 'number' ? v.volume : 50;
              const next = Math.max(0, Math.min(100, cur + parseInt(a.level, 10)));
              return ssap.setVolume(next);
            });
          }
          return ssap.setVolume(a.level);
        case 'mute':
          return ssap.setMute(a.value);
        case 'hdmi':
          return ssap.switchInput(a.n === 1 ? 'hdmi1' : 'hdmi' + a.n);
        default:
          return Promise.reject(new Error('unsupported action'));
      }
    })();

    p.then(function () { done(true); })
     .catch(function (err) { done(false, err && err.message || 'command failed'); });
  }

  // ---------- launch entry ----------
  window.addEventListener('load', function () {
    // First run: the setup wizard / home screen owns the display until a
    // voice model is configured. Once configured (or after wizard
    // completion), hand over to the voice session.
    const setup = window.VoxaSetup;
    setup.init({
      onReady: function () {
        // First run: need SSAP pairing (TV shows the prompt). After that
        // the client-key in localStorage makes connect() silent.
        startSession();
      },
    });
  });

  // Relaunch while already running (mic pressed again): restart session
  window.addEventListener('voxa-relaunch', startSession);
})();
