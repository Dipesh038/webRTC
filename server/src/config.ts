/**
 * Environment parsing, done once at boot so the rest of the server can rely on
 * a fully typed, already-validated config object.
 *
 * Anything sensitive (TURN credentials, TURN shared secret) lives here and
 * *only* here on the server side. It reaches the browser solely as a minted,
 * short-lived ICE server entry from GET /api/ice-config.
 */

import { config as loadEnvFile } from 'dotenv';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { LogLevel } from './logger.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Locate the repo root .env. Under `tsx` this file is server/src/config.ts;
 * once compiled it is server/dist/server/src/config.js. Probe both depths plus
 * the process CWD so `npm run dev` and `npm start` behave identically.
 */
function loadEnvironment(): void {
  const candidates = [
    path.resolve(moduleDir, '../../.env'), // server/src -> repo root
    path.resolve(moduleDir, '../../../../.env'), // dist/server/src -> repo root
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
  ];

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate) || !existsSync(candidate)) continue;
    seen.add(candidate);
    // dotenv does not overwrite variables that are already set, so the first
    // file found wins and real process env always beats a file.
    loadEnvFile({ path: candidate });
  }
}

loadEnvironment();

function readString(key: string, fallback: string): string {
  const raw = process.env[key];
  return raw === undefined || raw.trim() === '' ? fallback : raw.trim();
}

function readOptional(key: string): string | undefined {
  const raw = process.env[key];
  return raw === undefined || raw.trim() === '' ? undefined : raw.trim();
}

function readNumber(key: string, fallback: number, min: number, max: number): number {
  const raw = readOptional(key);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Environment variable ${key} must be a number, got "${raw}"`);
  }
  if (parsed < min || parsed > max) {
    throw new Error(`Environment variable ${key} must be between ${min} and ${max}, got ${parsed}`);
  }
  return parsed;
}

function readBoolean(key: string, fallback: boolean): boolean {
  const raw = readOptional(key)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new Error(`Environment variable ${key} must be a boolean, got "${raw}"`);
}

function readList(key: string, fallback: string[]): string[] {
  const raw = readOptional(key);
  if (raw === undefined) return fallback;
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

function readLogLevel(): LogLevel {
  const raw = readString('LOG_LEVEL', 'info').toLowerCase();
  if (raw === 'error' || raw === 'warn' || raw === 'info' || raw === 'debug') return raw;
  throw new Error(`LOG_LEVEL must be one of error|warn|info|debug, got "${raw}"`);
}

export interface TurnConfig {
  /** Empty when TURN is not configured. */
  urls: string[];
  /** Static long-term credentials, if that mode was chosen. */
  username?: string;
  password?: string;
  /** coturn `static-auth-secret`; when present, ephemeral credentials are minted. */
  secret?: string;
  ttlSeconds: number;
}

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  host: string;
  /** Origins permitted for CORS and for the WebSocket upgrade. */
  allowedOrigins: string[];
  serveClient: boolean;
  logLevel: LogLevel;
  stunServers: string[];
  turn: TurnConfig;
  forceTurnRelay: boolean;
  roomEmptyTtlMs: number;
  maxRooms: number;
  rateLimitBurst: number;
  rateLimitPerSecond: number;
}

function buildConfig(): AppConfig {
  const nodeEnv = readString('NODE_ENV', 'development');
  const isProduction = nodeEnv === 'production';

  const turnUrls = readList('TURN_SERVER', []);
  const turnSecret = readOptional('TURN_SECRET');
  const turnUsername = readOptional('TURN_USERNAME');
  const turnPassword = readOptional('TURN_PASSWORD');

  // Fail loudly at boot rather than shipping a TURN entry the browser will
  // silently fail to authenticate against.
  if (turnUrls.length > 0 && !turnSecret && !(turnUsername && turnPassword)) {
    throw new Error(
      'TURN_SERVER is set but no credentials were supplied. Provide TURN_SECRET ' +
        '(ephemeral credentials, recommended) or both TURN_USERNAME and TURN_PASSWORD.',
    );
  }

  const forceTurnRelay = readBoolean('FORCE_TURN_RELAY', false);
  if (forceTurnRelay && turnUrls.length === 0) {
    throw new Error('FORCE_TURN_RELAY is enabled but TURN_SERVER is empty — no connection could ever succeed.');
  }

  const config: AppConfig = {
    nodeEnv,
    isProduction,
    port: readNumber('PORT', 8080, 1, 65535),
    host: readString('HOST', '0.0.0.0'),
    allowedOrigins: readList('CLIENT_URL', ['http://localhost:5173']),
    serveClient: readBoolean('SERVE_CLIENT', false),
    logLevel: readLogLevel(),
    stunServers: readList('STUN_SERVER', [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
    ]),
    turn: {
      urls: turnUrls,
      ...(turnUsername ? { username: turnUsername } : {}),
      ...(turnPassword ? { password: turnPassword } : {}),
      ...(turnSecret ? { secret: turnSecret } : {}),
      ttlSeconds: readNumber('TURN_CREDENTIAL_TTL', 86_400, 60, 604_800),
    },
    forceTurnRelay,
    roomEmptyTtlMs: readNumber('ROOM_EMPTY_TTL_MS', 60_000, 0, 3_600_000),
    maxRooms: readNumber('MAX_ROOMS', 5000, 1, 1_000_000),
    rateLimitBurst: readNumber('RATE_LIMIT_BURST', 120, 10, 10_000),
    rateLimitPerSecond: readNumber('RATE_LIMIT_PER_SECOND', 25, 1, 10_000),
  };

  if (isProduction && config.allowedOrigins.some((origin) => origin.startsWith('http://'))) {
    // Not fatal — plenty of valid deployments terminate TLS at a proxy — but
    // worth a warning, because getUserMedia only works on secure origins.
    console.warn(
      '[config] CLIENT_URL contains a plain-http origin while NODE_ENV=production. ' +
        'Browsers require HTTPS for camera/microphone access on non-localhost origins.',
    );
  }

  return config;
}

export const appConfig: AppConfig = buildConfig();
