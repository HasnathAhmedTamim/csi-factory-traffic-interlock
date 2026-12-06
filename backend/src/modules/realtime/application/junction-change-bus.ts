import { EventEmitter } from "node:events";

/**
 * In-process "junction X changed" notifications, published after a change is committed.
 * Subscribers re-read the junction; the notification carries no state, so it can never be stale.
 * Changes made by other backend instances are caught by the stream's version polling instead.
 */
export class JunctionChangeBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0); // one listener per open dashboard stream
  }

  publish(junctionId: string): void {
    this.emitter.emit(junctionId);
  }

  subscribe(junctionId: string, listener: () => void): () => void {
    this.emitter.on(junctionId, listener);
    return () => this.emitter.off(junctionId, listener);
  }
}
