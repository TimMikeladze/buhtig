import { logCommits } from "../git/browse.ts";
import { git } from "../git/exec.ts";
import type { AppContext } from "../server.ts";
import { events } from "./events.ts";
import { repoDir, type Repo } from "./repos.ts";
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

/**
 * Loose objects and stale reflogs pile up as a repo is pushed to; nothing else would ever repack it.
 * `gc --auto` does nothing until git's own thresholds are crossed, so this is cheap on almost every push.
 */
async function maintain(ctx: AppContext, repo: Repo): Promise<void> {
  const res = await git(["gc", "--auto", "--quiet"], { cwd: repoDir(ctx.dataDir, repo) }).catch((err: Error) => ({ code: 1, stderr: err.message, stdout: "" }));
  if (res.code !== 0) console.error(`git gc --auto failed for ${repo.owner}/${repo.name}: ${res.stderr.trim()}`);
}

/** Subscribes to successful pushes (pull requests, webhooks). Returns an unsubscribe function. */
export function onPush(listener: PushListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const MAX_EVENT_COMMITS = 20;

/** Emits one `push` event per updated ref on the bus (webhooks listen there). */
async function emitPushEvents(ctx: AppContext, event: PushEvent): Promise<void> {
  const dir = repoDir(ctx.dataDir, event.repo);
  for (const u of event.updates) {
    let commits: { id: string; message: string; author: { name: string; email: string }; timestamp: string }[] = [];
    if (u.new) {
      try {
        const found = await logCommits(dir, { rev: u.old ? `${u.old}..${u.new}` : u.new, limit: MAX_EVENT_COMMITS });
        commits = found.map((c) => ({ id: c.sha, message: c.message, author: { name: c.author.name, email: c.author.email }, timestamp: c.author.date }));
      } catch {
        // history is best-effort context; the ref change itself is what matters
      }
    }
    events.emit({
      type: "push",
      action: "pushed",
      repo: event.repo,
      sender: event.pusher,
      payload: { ref: u.ref, before: u.old, after: u.new, created: u.old === null, deleted: u.new === null, commits },
    });
  }
}

/**
 * Called once per successful push, after git has applied the ref updates.
 * A failing listener is logged and never affects the push, which has already happened.
 */
export async function recordPush(ctx: AppContext, event: PushEvent): Promise<void> {
  if (event.updates.length === 0) return;
  await emitPushEvents(ctx, event).catch((err) => console.error("push event failed:", err));
  void maintain(ctx, event.repo);
  for (const listener of listeners) {
    try {
      await listener(ctx, event);
    } catch (err) {
      console.error("push listener failed:", err);
    }
  }
}
