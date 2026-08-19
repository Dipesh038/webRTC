import { useEffect, useState } from 'react';
import { getLogEntries, logEvents, type LogEntry } from '../services/logger';

/**
 * Subscribe the debug panel to the logger's ring buffer.
 *
 * Batched through rAF because ICE candidate gathering can emit dozens of lines
 * in a few frames, and re-rendering the panel per line would be visible jank
 * during exactly the moment you are trying to observe.
 */
export function useLogEntries(enabled: boolean): LogEntry[] {
  const [entries, setEntries] = useState<LogEntry[]>(() => (enabled ? getLogEntries() : []));

  useEffect(() => {
    if (!enabled) return;

    setEntries(getLogEntries());

    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        setEntries(getLogEntries());
      });
    };

    const offEntry = logEvents.on('entry', schedule);
    const offCleared = logEvents.on('cleared', schedule);

    return () => {
      offEntry();
      offCleared();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [enabled]);

  return entries;
}
