/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Absolute WebSocket URL for the signaling server, e.g.
   * `wss://signal.example.com/ws`. Normally left unset — the client derives it
   * from the page origin, and the Vite dev server proxies /ws to the backend.
   * Set it only when the client is served from a different origin.
   */
  readonly VITE_SIGNALING_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
