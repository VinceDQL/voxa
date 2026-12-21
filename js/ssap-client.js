'use strict';

/**
 * Voxa SSAP client — ws://127.0.0.1:3000 only. No Luna, no PalmServiceBridge.
 * Registers with a persisted client-key, serializes requests (one in flight).
 */
class SsapClient {
  constructor() {
    this._ws = null;
    this._queue = [];
    this._inFlight = false;
    this._callId = 0;
    this._pending = new Map();
    this._connected = false;
    this._connectPromise = null;
  }

  connect() {
    if (this._connectPromise) return this._connectPromise;
    this._connectPromise = new Promise((resolve, reject) => {
      const fail = (err) => {
        // Drop the cached promise so a later call can retry (e.g. IP polling
        // during setup, or a re-connect after the TV slept).
        this._connectPromise = null;
        clearTimeout(timeout);
        reject(err);
      };
      const timeout = setTimeout(() => {
        fail(new Error('SSAP pairing timeout'));
      }, 10000);
      try {
        this._ws = new WebSocket('ws://127.0.0.1:3000', 'luna-websocket');
      } catch (e) {
        fail(new Error('SSAP unreachable'));
        return;
      }
      this._ws.onopen = () => {
        const regId = 'register' + (++this._callId);
        this._pending.set(regId, (msg) => {
          clearTimeout(timeout);
          const payload = msg.payload || {};
          if (payload.clientKey) {
            localStorage.setItem('voxa.clientKey', payload.clientKey);
            this._connected = true;
            resolve();
          } else if (payload.pairing) {
            // TV is showing the pairing prompt; wait for the follow-up
            // message that carries the accepted clientKey on this same id.
            this._pending.set(regId, (msg2) => {
              if (msg2.payload && msg2.payload.clientKey) {
                localStorage.setItem('voxa.clientKey', msg2.payload.clientKey);
                this._connected = true;
                resolve();
              } else {
                reject(new Error('SSAP pairing denied'));
              }
            });
          } else {
            reject(new Error('SSAP pairing failed'));
          }
        });
        const regParams = { appId: 'com.vincedql.voxa', appID: 'com.vincedql.voxa' };
        const clientKey = localStorage.getItem('voxa.clientKey');
        if (clientKey) regParams['client-key'] = clientKey;
        this._sendRaw({
          id: regId,
          method: 'luna://com.webos.service/registration/registerStatusCall',
          params: regParams,
        });
      };
      this._ws.onmessage = (ev) => this._onMessage(ev.data);
      this._ws.onerror = () => {
        clearTimeout(timeout);
        reject(new Error('SSAP unreachable'));
      };
      this._ws.onclose = () => {
        if (!this._connected) {
          clearTimeout(timeout);
          reject(new Error('SSAP unreachable'));
        }
        this._connected = false;
      };
    });
    return this._connectPromise;
  }

  _onMessage(data) {
    let msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (!msg || !msg.id) return;
    const cb = this._pending.get(msg.id);
    if (cb) {
      this._pending.delete(msg.id);
      cb(msg);
    }
  }

  _sendRaw(obj) {
    if (this._ws && this._ws.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  /**
   * Generic serialized call. Returns a Promise of the response payload.
   */
  call(uri, params) {
    return new Promise((resolve, reject) => {
      this._queue.push({ uri, params, resolve, reject });
      this._drain();
    });
  }

  _drain() {
    if (this._inFlight || !this._queue.length) return;
    if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
      this._queue.forEach(q => q.reject(new Error('SSAP unreachable')));
      this._queue = [];
      return;
    }
    this._inFlight = true;
    const { uri, params, resolve, reject } = this._queue.shift();
    const id = 'call' + (++this._callId);
    const timeout = setTimeout(() => {
      this._pending.delete(id);
      this._inFlight = false;
      reject(new Error('SSAP call timeout: ' + uri));
      this._drain();
    }, 8000);
    this._pending.set(id, (msg) => {
      clearTimeout(timeout);
      this._inFlight = false;
      if (msg.payload) resolve(msg.payload);
      else reject(new Error('SSAP bad response: ' + uri));
      this._drain();
    });
    this._sendRaw({
      id,
      method: uri,
      params: Object.assign({}, params),
    });
  }

  // ---- Exposed methods (Section 5.1) ----

  listApps() {
    return this.call('ssap://com.webos.applicationManager/listLaunchPoints', {});
  }

  launchApp(appId, params) {
    const p = Object.assign({ id: appId }, params || {});
    return this.call('ssap://system.launcher/launch', p);
  }

  openUrl(url) {
    return this.call('ssap://system.launcher/open', { target: url });
  }

  getMute() {
    return this.call('ssap://audio/getMute', {});
  }

  setMute(mute) {
    return this.call('ssap://audio/setMute', { mute: !!mute });
  }

  setVolume(level) {
    return this.call('ssap://audio/setVolume', { volume: Math.round(level) });
  }

  getVolume() {
    return this.call('ssap://audio/getVolume', {});
  }

  switchInput(inputId) {
    return this.call('ssap://tv/switchInput', { inputId });
  }

  isConnected() {
    return this._connected && this._ws && this._ws.readyState === WebSocket.OPEN;
  }
}

window.voxaSsap = new SsapClient();
