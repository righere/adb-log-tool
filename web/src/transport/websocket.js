/**
 * WebSocket transport to the Rust sidecar (`lognote-server`). Control frames
 * are JSON `{ t: action, ...payload }` objects (the sidecar decodes them as
 * `ClientMessage`); incoming frames are parsed and handed to `onMessage` as
 * `ServerMessage` objects — the same shape the Tauri transport delivers.
 */
export function createWebSocketTransport() {
  let ws = null;

  return {
    isTauri: false,

    connect({ onMessage, onOpen, onClose, onError }) {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const url = `${proto}://${location.host}/`;
      return new Promise((resolve, reject) => {
        try {
          ws = new WebSocket(url);
        } catch (e) {
          if (onError) onError(e);
          reject(e);
          return;
        }
        ws.onopen = () => {
          if (onOpen) onOpen();
          resolve();
        };
        ws.onmessage = (ev) => {
          let m;
          try {
            m = JSON.parse(ev.data);
          } catch (_) {
            return;
          }
          onMessage(m);
        };
        ws.onclose = () => {
          ws = null;
          if (onClose) onClose();
        };
        ws.onerror = (e) => {
          if (onError) onError(e);
        };
      });
    },

    send(action, payload = {}) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(Object.assign({ t: action }, payload)));
      }
    },

    disconnect() {
      if (ws) ws.close();
      ws = null;
    },
  };
}
