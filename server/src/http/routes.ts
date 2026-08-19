/**
 * HTTP surface. Intentionally tiny: a health probe, the ICE configuration
 * endpoint, and (optionally) the built client.
 */

import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { ROOM_ID_REGEX } from '../../../shared/protocol.js';
import { buildIceConfig } from '../ice/iceConfig.js';
import type { AppConfig } from '../config.js';
import type { RoomManager } from '../rooms/RoomManager.js';
import { createLogger, describeError } from '../logger.js';

const log = createLogger('http');
const moduleDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Locate client/dist from either the tsx source layout (server/src/http) or the
 * compiled layout (server/dist/server/src/http).
 */
function resolveClientDist(): string | null {
  const candidates = [
    path.resolve(moduleDir, '../../../client/dist'),
    path.resolve(moduleDir, '../../../../../client/dist'),
    path.resolve(process.cwd(), '../client/dist'),
    path.resolve(process.cwd(), 'client/dist'),
  ];
  return candidates.find((candidate) => existsSync(path.join(candidate, 'index.html'))) ?? null;
}

export interface RouteDeps {
  config: AppConfig;
  rooms: RoomManager;
  startedAt: number;
}

export function createApp({ config, rooms, startedAt }: RouteDeps): Express {
  const app = express();

  // Behind a reverse proxy this makes req.protocol / req.ip reflect the
  // original request rather than the proxy hop.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    cors({
      origin(origin, callback) {
        // Same-origin requests and non-browser clients send no Origin header.
        if (!origin) return callback(null, true);
        if (config.allowedOrigins.includes(origin)) return callback(null, true);
        if (!config.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      methods: ['GET', 'POST'],
      maxAge: 600,
    }),
  );

  // The API responses are all small JSON; there is no request body to parse
  // beyond a hard cap for safety.
  app.use(express.json({ limit: '16kb' }));

  app.use((_req, res, next) => {
    // A few cheap, uncontroversial headers. No CSP here because in the
    // SERVE_CLIENT case the Vite bundle's exact hashes would need to be known;
    // deployments fronted by a proxy should add one there.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      rooms: rooms.roomCount,
      participants: rooms.participantCount,
    });
  });

  /**
   * ICE configuration for the browser.
   *
   * `no-store` matters: when TURN_SECRET is configured this response contains a
   * freshly minted, time-limited credential. Caching it in a shared proxy would
   * hand one visitor's credential to another and extend its useful life.
   */
  app.get('/api/ice-config', (_req: Request, res: Response) => {
    try {
      const payload = buildIceConfig(config);
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    } catch (error) {
      log.error(`failed to build ICE config: ${describeError(error)}`);
      res.status(500).json({ error: 'Unable to build ICE configuration.' });
    }
  });

  /** Existence check so the join form can fail fast with a clear message. */
  app.get('/api/rooms/:roomId', (req: Request, res: Response) => {
    const roomId = String(req.params.roomId ?? '').toUpperCase();
    if (!ROOM_ID_REGEX.test(roomId)) {
      res.status(400).json({ error: 'INVALID_ROOM_ID' });
      return;
    }
    const room = rooms.getRoom(roomId);
    if (!room) {
      res.status(404).json({ error: 'ROOM_NOT_FOUND' });
      return;
    }
    // Occupancy only. Nothing identifying about the occupants is exposed.
    res.setHeader('Cache-Control', 'no-store');
    res.json({ roomId, participants: room.participants.size, full: room.participants.size >= 2 });
  });

  if (config.serveClient) {
    const clientDist = resolveClientDist();
    if (!clientDist) {
      log.warn('SERVE_CLIENT is enabled but client/dist was not found — run `npm run build:client` first.');
    } else {
      log.info(`serving client bundle from ${clientDist}`);

      // Fingerprinted assets can be cached hard; index.html must not be.
      app.use(
        express.static(clientDist, {
          index: false,
          maxAge: '1y',
          setHeaders(res, filePath) {
            if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
          },
        }),
      );

      // SPA fallback so a deep link like /room/AB3F7K loads the app shell.
      // Scoped to GET and to non-/api paths so a bad API route still 404s.
      app.get('*', (req: Request, res: Response, next: NextFunction) => {
        if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(path.join(clientDist, 'index.html'));
      });
    }
  }

  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found', path: req.path });
  });

  // Terminal error handler. Without this, Express's default handler would echo
  // a stack trace to the client in non-production environments.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log.error(`unhandled request error: ${describeError(error)}`);
    if (res.headersSent) return;
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
