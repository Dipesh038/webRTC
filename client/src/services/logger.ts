/**
 * Client logger with a ring buffer.
 *
 * The buffer backs the debug panel's event log, which is what makes a failed
 * ICE negotiation diagnosable after the fact instead of only while the console
 * happens to be open.
 *
 * SDP bodies and full ICE candidate strings are never stored — they describe
 * the user's network, including private addresses.
 */

import { Emitter } from './emitter';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  scope: string;
  message: string;
}

const MAX_ENTRIES = 300;

const buffer: LogEntry[] = [];
let nextId = 1;

export const logEvents = new Emitter<{ entry: LogEntry; cleared: void }>();

/** Verbose logging is on in dev, or with ?debug=1 in any build. */
export const debugEnabled: boolean =
  import.meta.env.DEV ||
  (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1');

function record(level: LogLevel, scope: string, message: string): void {
  const entry: LogEntry = { id: nextId++, ts: Date.now(), level, scope, message };
  buffer.push(entry);
  if (buffer.length > MAX_ENTRIES) buffer.shift();
  logEvents.emit('entry', entry);

  if (level === 'debug' && !debugEnabled) return;
  const text = `[${scope}] ${message}`;
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else if (debugEnabled) console.log(text);
}

export interface Logger {
  error(message: string): void;
  warn(message: string): void;
  info(message: string): void;
  debug(message: string): void;
}

export function createLogger(scope: string): Logger {
  return {
    error: (message) => record('error', scope, message),
    warn: (message) => record('warn', scope, message),
    info: (message) => record('info', scope, message),
    debug: (message) => record('debug', scope, message),
  };
}

export function getLogEntries(): LogEntry[] {
  return [...buffer];
}

export function clearLog(): void {
  buffer.length = 0;
  logEvents.emit('cleared', undefined);
}

/** Collapse anything thrown into a single safe line. */
export function describeError(error: unknown): string {
  if (error instanceof DOMException) return `${error.name}: ${error.message}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
