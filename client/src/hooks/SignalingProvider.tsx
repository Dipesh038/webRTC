/**
 * Provides one SignalingClient for the whole app session.
 *
 * The lifetime matters. If the socket were owned by the room page, creating a
 * room on the landing page and then navigating to /room/:id would close the
 * socket mid-flight and the server would tear the just-created room down. One
 * long-lived socket, created above the router, makes create-then-navigate a
 * single continuous session.
 */

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ServerMessage } from '@shared/protocol';
import { SignalingClient } from '../services/signaling';
import { getClientId } from '../services/identity';
import type { SignalingStatus } from '../types';

interface SignalingContextValue {
  client: SignalingClient;
  status: SignalingStatus;
  /** Round-trip time to the signaling server, in ms. Null until first pong. */
  latencyMs: number | null;
  clientId: string;
}

const SignalingContext = createContext<SignalingContextValue | null>(null);

export function SignalingProvider({ children }: { children: ReactNode }) {
  const clientId = useMemo(() => getClientId(), []);
  // useRef rather than useState so the instance is created exactly once and is
  // available synchronously on first render.
  const clientRef = useRef<SignalingClient | null>(null);
  clientRef.current ??= new SignalingClient(clientId);
  const client = clientRef.current;

  const [status, setStatus] = useState<SignalingStatus>(client.currentStatus);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  useEffect(() => {
    const offStatus = client.events.on('status', setStatus);
    const offLatency = client.events.on('latency', setLatencyMs);

    client.connect();

    return () => {
      offStatus();
      offLatency();
      // Deliberately not disposed on unmount: in React StrictMode this effect
      // runs twice in development, and disposing would kill the socket the
      // second run then has to rebuild. The client lives as long as the page,
      // and the browser closes the socket when the page goes away.
    };
  }, [client]);

  const value = useMemo<SignalingContextValue>(
    () => ({ client, status, latencyMs, clientId }),
    [client, status, latencyMs, clientId],
  );

  return <SignalingContext.Provider value={value}>{children}</SignalingContext.Provider>;
}

export function useSignaling(): SignalingContextValue {
  const context = useContext(SignalingContext);
  if (!context) throw new Error('useSignaling must be used inside a <SignalingProvider>');
  return context;
}

/**
 * Subscribe to server messages for the lifetime of a component.
 *
 * The handler is held in a ref so callers can pass an inline closure without
 * re-subscribing on every render.
 */
export function useSignalingMessages(handler: (message: ServerMessage) => void): void {
  const { client } = useSignaling();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    return client.events.on('message', (message) => handlerRef.current(message));
  }, [client]);
}
