/**
 * Minimal leveled logger. Deliberately dependency-free.
 *
 * Room IDs and client IDs are logged because they are operational handles, not
 * secrets. SDP bodies, ICE candidates and chat are never logged: SDP and
 * candidates describe a user's network topology (including private IPs), and
 * chat never reaches this process in the first place.
 */

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const LEVEL_RANK: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

const COLOR: Record<LogLevel, string> = {
  error: '\x1b[31m',
  warn: '\x1b[33m',
  info: '\x1b[36m',
  debug: '\x1b[90m',
};

const RESET = '\x1b[0m';

let threshold: number = LEVEL_RANK.info;
let useColor = process.stdout.isTTY === true;

export function configureLogger(level: LogLevel, colorize = process.stdout.isTTY === true): void {
  threshold = LEVEL_RANK[level];
  useColor = colorize;
}

function emit(level: LogLevel, scope: string, message: string, detail?: unknown): void {
  if (LEVEL_RANK[level] > threshold) return;

  const stamp = new Date().toISOString();
  const tag = level.toUpperCase().padEnd(5);
  const head = useColor
    ? `${COLOR[level]}${tag}${RESET} \x1b[90m${stamp}\x1b[0m [${scope}]`
    : `${tag} ${stamp} [${scope}]`;

  const stream = level === 'error' || level === 'warn' ? console.error : console.log;

  if (detail === undefined) {
    stream(`${head} ${message}`);
  } else {
    stream(`${head} ${message}`, detail);
  }
}

export interface Logger {
  error(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  info(message: string, detail?: unknown): void;
  debug(message: string, detail?: unknown): void;
  child(scope: string): Logger;
}

export function createLogger(scope: string): Logger {
  return {
    error: (message, detail) => emit('error', scope, message, detail),
    warn: (message, detail) => emit('warn', scope, message, detail),
    info: (message, detail) => emit('info', scope, message, detail),
    debug: (message, detail) => emit('debug', scope, message, detail),
    child: (sub) => createLogger(`${scope}:${sub}`),
  };
}

/** Trim anything unexpected down to a safe one-line string for logs. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error).slice(0, 500);
  } catch {
    return String(error);
  }
}
