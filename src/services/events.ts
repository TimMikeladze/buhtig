import type { Repo } from "./repos.ts";
import type { User } from "./users.ts";

export type EventType = "push" | "issues" | "issue_comment" | "pull_request" | "pull_request_review";

/** A domain event. The webhook task turns these into deliveries; `payload` is already JSON-safe. */
export interface DomainEvent {
  type: EventType;
  action: string;
  repo: Repo;
  /** Who caused it. */
  sender: User;
  payload: Record<string, unknown>;
}

export type EventHandler = (event: DomainEvent) => void | Promise<void>;

/** A small in-process pub/sub. Handlers run synchronously in order; one failing never affects the emitter or the others. */
export class EventBus {
  private handlers = new Set<EventHandler>();

  /** Returns an unsubscribe function. */
  subscribe(handler: EventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  emit(event: DomainEvent): void {
    for (const handler of [...this.handlers]) {
      try {
        const result = handler(event);
        if (result instanceof Promise) result.catch((err) => console.error(`event handler failed for ${event.type}`, err));
      } catch (err) {
        console.error(`event handler failed for ${event.type}`, err);
      }
    }
  }
}

/** The process-wide bus services emit on. */
export const events = new EventBus();
