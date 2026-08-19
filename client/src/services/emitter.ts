/**
 * A ~40-line typed event emitter.
 *
 * The WebRTC and signaling services are plain classes rather than hooks, so
 * they need some way to push state outward. Node's EventEmitter is not
 * available in the browser and the DOM EventTarget loses payload types, so
 * this fills the gap: `emit` and `on` are checked against one event map.
 */

type Listener<T> = (payload: T) => void;

/**
 * The constraint is written as a mapped type rather than
 * `Record<string, unknown>` so plain `interface` event maps satisfy it —
 * interfaces have no implicit index signature, and the simpler constraint
 * would reject every one of them.
 */
export class Emitter<Events extends Record<keyof Events, unknown>> {
  private readonly listeners = new Map<keyof Events, Set<Listener<never>>>();

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<never>);
    return () => this.off(event, listener);
  }

  off<K extends keyof Events>(event: K, listener: Listener<Events[K]>): void {
    this.listeners.get(event)?.delete(listener as Listener<never>);
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    // Copy before iterating: a listener may unsubscribe itself, and mutating
    // the set mid-iteration would skip the next listener.
    for (const listener of [...set]) {
      try {
        (listener as Listener<Events[K]>)(payload);
      } catch (error) {
        // One misbehaving subscriber must not stop the others, and must never
        // propagate back into a WebRTC event handler.
        console.error('[emitter] listener threw', error);
      }
    }
  }

  removeAll(): void {
    this.listeners.clear();
  }
}
