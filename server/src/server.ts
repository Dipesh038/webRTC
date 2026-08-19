/**
 * Process entry point: wire config -> HTTP app -> WebSocket signaling, then
 * listen. Shutdown is graceful so in-flight sockets get a clean close frame
 * instead of a reset.
 */

import http from 'node:http';
import { appConfig } from './config.js';
import { configureLogger, createLogger, describeError } from './logger.js';
import { createApp } from './http/routes.js';
import { RoomManager } from './rooms/RoomManager.js';
import { SignalingServer } from './signaling/SignalingServer.js';

configureLogger(appConfig.logLevel);
const log = createLogger('boot');

const startedAt = Date.now();

const rooms = new RoomManager({
  maxRooms: appConfig.maxRooms,
  emptyTtlMs: appConfig.roomEmptyTtlMs,
});
rooms.start();

const app = createApp({ config: appConfig, rooms, startedAt });
const httpServer = http.createServer(app);

const signaling = new SignalingServer(httpServer, {
  rooms,
  allowedOrigins: appConfig.allowedOrigins,
  isProduction: appConfig.isProduction,
  rateLimitBurst: appConfig.rateLimitBurst,
  rateLimitPerSecond: appConfig.rateLimitPerSecond,
});

httpServer.on('error', (error) => {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'EADDRINUSE') {
    log.error(`port ${appConfig.port} is already in use. Set PORT in .env or stop the other process.`);
    process.exit(1);
  }
  log.error(`HTTP server error: ${describeError(error)}`);
});

httpServer.listen(appConfig.port, appConfig.host, () => {
  const turnMode = appConfig.turn.urls.length === 0
    ? 'not configured (STUN only)'
    : appConfig.turn.secret
      ? `${appConfig.turn.urls.length} server(s), ephemeral credentials`
      : `${appConfig.turn.urls.length} server(s), static credentials`;

  log.info('─'.repeat(64));
  log.info(`webrtc-p2p signaling server listening on http://${appConfig.host}:${appConfig.port}`);
  log.info(`  environment    ${appConfig.nodeEnv}`);
  log.info(`  websocket      ws://${appConfig.host}:${appConfig.port}/ws`);
  log.info(`  allowed origin ${appConfig.allowedOrigins.join(', ')}`);
  log.info(`  STUN           ${appConfig.stunServers.join(', ') || 'none'}`);
  log.info(`  TURN           ${turnMode}`);
  if (appConfig.forceTurnRelay) {
    log.warn('  FORCE_TURN_RELAY is on — every call will be relayed. Debug only.');
  }
  log.info(`  serve client   ${appConfig.serveClient}`);
  log.info('─'.repeat(64));
  log.info('This server relays SDP and ICE only. Media and chat never pass through it.');
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`received ${signal}, shutting down`);

  // Stop accepting new work first, then close sockets, then the listener.
  rooms.stop();

  const forceExit = setTimeout(() => {
    log.warn('graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, 8000);
  forceExit.unref?.();

  try {
    await signaling.close();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => (error ? reject(error) : resolve()));
    });
    rooms.clear();
    log.info('shutdown complete');
    clearTimeout(forceExit);
    process.exit(0);
  } catch (error) {
    log.error(`error during shutdown: ${describeError(error)}`);
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

// A signaling server should survive one bad frame, not vanish. These handlers
// log and keep running for non-fatal cases; anything genuinely unrecoverable
// still exits via the process default after logging.
process.on('unhandledRejection', (reason) => {
  log.error(`unhandled promise rejection: ${describeError(reason)}`);
});

process.on('uncaughtException', (error) => {
  log.error(`uncaught exception: ${describeError(error)}`);
  void shutdown('uncaughtException');
});
