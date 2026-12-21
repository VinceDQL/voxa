/*
 * Voxa — voice-overlay.js
 * DOM overlay controller + UI state machine.
 * States: idle → listening → thinking → confirming → executing → idle
 * Fade-in target: ≤200 ms from launch (CSS transition 0.18s).
 */
'use strict';

(function () {
  const CONFIRM_MS = 1500;
  const LEVEL_FLOOR = 0.02;

  const root = document.getElementById('voxa-root');
  const orb = document.getElementById('voxa-orb');
  const stateWord = document.getElementById('voxa-state-word');
  const caption = document.getElementById('voxa-caption');
  const answer = document.getElementById('voxa-answer');

  let state = 'idle';
  let levelRaf = null;
  let latestLevel = 0;
  let lastLevelDraw = 0;
  let onConfirmResolve = null; // (confirmed:boolean) => void
  let confirmTimer = null;

  const STATE_LABELS = {
    listening: 'Listening',
    thinking: 'Thinking',
    confirming: 'Confirm',
    executing: 'Executing',
    error: 'Oops',
  };

  function setState(next) {
    state = next;
    orb.className = 'orb-' + next;
    stateWord.textContent = STATE_LABELS[next] || '';
    if (next === 'idle') {
      caption.textContent = '';
      answer.textContent = '';
    }
    if (next !== 'listening') stopLevelLoop();
  }

  // ---- orb reactivity: AnalyserNode RMS → blob scale, max 30 fps ----
  function startLevelLoop() {
    if (levelRaf) return;
    let phase = 0;
    function frame(ts) {
      levelRaf = requestAnimationFrame(frame);
      if (ts - lastLevelDraw < 33) return; // ~30 fps cap
      lastLevelDraw = ts;
      phase += 0.06;
      const lvl = Math.min(1, latestLevel / LEVEL_FLOOR);
      const breathe = 1 + 0.05 * Math.sin(phase * 2);
      orb.style.transform = 'scale(' + (breathe + lvl * 0.18).toFixed(3) + ')';
    }
    levelRaf = requestAnimationFrame(frame);
  }
  function stopLevelLoop() {
    if (levelRaf) { cancelAnimationFrame(levelRaf); levelRaf = null; }
    orb.style.transform = '';
  }

  function show() {
    root.classList.add('visible');
    setState('listening');
  }

  function hide() {
    clearTimeout(confirmTimer);
    confirmTimer = null;
    onConfirmResolve = null;
    stopLevelLoop();
    root.classList.remove('visible');
    setTimeout(function () { setState('idle'); }, 200);
  }

  // ---- per-state helpers ----
  function setPartial(text) {
    caption.textContent = text;
    latestLevel = 1; // speech present — pulse
  }

  function setAnswer(text) {
    answer.textContent = text;
  }

  // 1.5 s confirmation window. OK/Mic = skip wait (resolve true now).
  // Back/Home/Exit = cancel (resolve false). D-pad ignored.
  function confirm(actionText) {
    caption.textContent = actionText;
    setState('confirming');
    return new Promise(function (resolve) {
      onConfirmResolve = function (ok) {
        clearTimeout(confirmTimer);
        confirmTimer = null;
        onConfirmResolve = null;
        resolve(ok);
      };
      confirmTimer = setTimeout(function () {
        if (onConfirmResolve) onConfirmResolve(true); // window expired → proceed
      }, CONFIRM_MS);
    });
  }

  function keyHandler(e) {
    if (state === 'idle') return;
    const code = e.keyCode;
    // Back (461) / Home (415) / Exit (1018)
    if (code === 461 || code === 415 || code === 1018) {
      e.preventDefault();
      e.stopPropagation();
      if (onConfirmResolve) onConfirmResolve(false);
      else document.dispatchEvent(new CustomEvent('voxa-cancel'));
      return;
    }
    // OK (13) / Mic (447): during confirm, skip the wait
    if (state === 'confirming' && (code === 13 || code === 447)) {
      e.preventDefault();
      e.stopPropagation();
      if (onConfirmResolve) onConfirmResolve(true);
    }
    // D-pad and everything else: swallowed while overlay is up
    e.preventDefault();
    e.stopPropagation();
  }

  document.addEventListener('keydown', keyHandler, true);

  window.VoxaOverlay = {
    show: show,
    hide: hide,
    setState: setState,
    setPartial: setPartial,
    setAnswer: setAnswer,
    setLevel: function (rms) { latestLevel = rms; if (state === 'listening') startLevelLoop(); },
    confirm: confirm,
    CONFIRM_MS: CONFIRM_MS,
    get state() { return state; },
  };
})();
