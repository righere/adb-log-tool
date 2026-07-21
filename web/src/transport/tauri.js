import { CLIENT_MSG } from "../protocol.js";

/**
 * Tauri transport. Control frames go out as `invoke` calls; server messages
 * arrive on the `server-message` event (same `ServerMessage` shape the sidecar
 * sends over WebSocket), so `onMessage` sees identical payloads on both
 * platforms.
 *
 * @param {{ invoke: Function, listen: Function }} tauri
 */
export function createTauriTransport(tauri) {
  const { invoke, listen } = tauri;
  let unlisten = null;

  return {
    isTauri: true,

    async connect({ onMessage, onOpen }) {
      if (!unlisten) {
        unlisten = await listen("server-message", (ev) => onMessage(ev.payload));
      }
      if (onOpen) onOpen();
    },

    async send(action, payload = {}) {
      if (action === CLIENT_MSG.START) return invoke("start_source", payload);
      if (action === CLIENT_MSG.STOP) return invoke("stop_source");
      return invoke("send_" + action, payload);
    },

    async disconnect() {
      try {
        await invoke("stop_source");
      } catch (_) {}
      if (unlisten) {
        try {
          await unlisten();
        } catch (_) {}
        unlisten = null;
      }
    },
  };
}
