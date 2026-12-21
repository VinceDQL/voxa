/*
 * Voxa — voice-worker.js
 * Audio worker: resamples native-rate mono Float32 mic chunks down to
 * 16 kHz and converts to Int16 PCM, then hands the buffer back and
 * releases it. No audio is ever written to disk or /tmp.
 */
'use strict';

(function () {
  const TARGET_RATE = 16000;

  function resampleTo16k(f32, srcRate) {
    if (srcRate === TARGET_RATE) return f32;
    const ratio = srcRate / TARGET_RATE;
    const outLen = Math.floor(f32.length / ratio);
    const out = new Float32Array(outLen);
    let pos = 0;
    for (let i = 0; i < outLen; i++) {
      const srcIdx = pos | 0;
      const frac = pos - srcIdx;
      const s0 = f32[srcIdx] || 0;
      const s1 = f32[srcIdx + 1] || s0;
      out[i] = s0 + (s1 - s0) * frac;
      pos += ratio;
    }
    return out;
  }

  function floatToInt16(f32) {
    const out = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      let s = f32[i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  self.onmessage = function (e) {
    const msg = e.data;
    if (!msg || msg.cmd !== 'chunk' || !msg.chunk) return;
    const f32 = resampleTo16k(msg.chunk, msg.srcRate);
    const pcm = floatToInt16(f32);
    // Transfer ownership; the source buffer is dropped on post.
    self.postMessage(
      { cmd: 'pcm', seq: msg.seq, pcm: pcm },
      [pcm.buffer]
    );
  };
})();
