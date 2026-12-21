/*
 * Voxa — voice-sound.js
 * Web Audio synthesized SFX (no audio files). One shared AudioContext,
 * one master GainNode at ~30%. All tones are short, soft sine/triangle
 * blips so they sit under TV audio.
 */
'use strict';

(function () {
  const MASTER_GAIN = 0.3;
  let ctx = null;
  let master = null;

  function ensureCtx() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = MASTER_GAIN;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
  }

  // tone(freqStart, freqEnd, durSec, type, delaySec, peak)
  function tone(o) {
    ensureCtx();
    const t0 = ctx.currentTime + (o.delay || 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f0, t0);
    if (o.f1) osc.frequency.exponentialRampToValueAtTime(o.f1, t0 + o.dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(o.peak || 0.5, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
    osc.connect(g); g.connect(master);
    osc.start(t0); osc.stop(t0 + o.dur + 0.05);
  }

  const sfx = {
    // session open — two quick rising notes
    open() {
      tone({ f0: 520, f1: 780, dur: 0.10, peak: 0.35 });
      tone({ f0: 780, f1: 1040, dur: 0.14, peak: 0.30, delay: 0.09 });
    },
    // heard speech / processing start
    think() {
      tone({ f0: 660, f1: 500, dur: 0.18, type: 'triangle', peak: 0.25 });
    },
    // command accepted, executing
    confirm() {
      tone({ f0: 620, dur: 0.07, peak: 0.30 });
      tone({ f0: 930, dur: 0.12, peak: 0.30, delay: 0.07 });
    },
    // cancelled / closed
    cancel() {
      tone({ f0: 700, f1: 320, dur: 0.22, type: 'triangle', peak: 0.28 });
    },
    // error / didn't understand
    error() {
      tone({ f0: 300, f1: 220, dur: 0.25, type: 'sawtooth', peak: 0.18 });
    },
    // session timed out silently
    timeout() {
      tone({ f0: 480, f1: 380, dur: 0.16, peak: 0.18 });
    },
  };

  window.VoxaSound = sfx;
})();
