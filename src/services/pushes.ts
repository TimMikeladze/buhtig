import type { AppContext } from "../server.ts";
import type { Repo } from "./repos.ts";
import type { User } from "./users.ts";

/** One ref changed by a push. `old` is null when the ref was created, `new` is null when it was deleted. */
export interface RefUpdate {
  ref: string;
  old: string | null;
  new: string | null;
}

export interface PushEvent {
  repo: Repo;
  pusher: User;
  updates: RefUpdate[];
}

export type PushListener = (ctx: AppContext, event: PushEvent) => void | Promise<void>;

const listeners = new Set<PushListener>();

/** Subscribes to successful pushes (pull requests, webhooks). Returns an unsubscribe function. */
export function onPush(listener: PushListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Called once per successful push, after git has applied the ref updates.
 * A failing listener is logged and never affects the push, which has already happened.
 */
export async function recordPush(ctx: AppContext, event: PushEvent): Promise<void> {
  if (event.updates.length === 0) return;
  for (const listener of listeners) {
    try {
      await listener(ctx, event);
    } catch (err) {
      console.error("push listener failed:", err);
    }
  }
}
