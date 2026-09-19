import type { Database } from "bun:sqlite";
import type { AppContext } from "../server.ts";
import { ServiceError } from "./errors.ts";
import { events, type DomainEvent, type EventType } from "./events.ts";
import { getRepoById, type Repo } from "./repos.ts";

export const WEBHOOK_EVENTS: readonly EventType[] = ["push", "issues", "issue_comment", "pull_request", "pull_request_review"];
export const MAX_HOOKS_PER_REPO = 20;

/** The public shape of a hook. The secret is write-only: only `has_secret` says whether one is set. */
export interface Webhook {
  id: number;
  url: string;
  events: EventType[];
  active: boolean;
  has_secret: boolean;
  created_at: string;
  updated_at: string;
}

export interface NewWebhook {
  url: string;
  secret?: string;
  events?: string[];
  active?: boolean;
}

export type WebhookPatch = Partial<NewWebhook>;

interface HookRow {
  id: number;
  repo_id: number;
  url: string;
  secret: string;
  events: string;
  active: number;
  created_at: string;
  updated_at: string;
}

const toHook = (r: HookRow): Webhook => ({
  id: r.id,
  url: r.url,
  events: JSON.parse(r.events) as EventType[],
  active: r.active === 1,
  has_secret: r.secret !== "",
  created_at: r.created_at,
  updated_at: r.updated_at,
});

function checkUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ServiceError("invalid", "url is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new ServiceError("invalid", "url must be http or https");
  if (url.length > 2000) throw new ServiceError("invalid", "url is too long");
  return parsed.toString();
}

function checkEvents(list: string[]): EventType[] {
  const unknown = list.filter((e) => !(WEBHOOK_EVENTS as readonly string[]).includes(e));
  if (unknown.length) throw new ServiceError("invalid", `unknown events: ${unknown.join(", ")} (known: ${WEBHOOK_EVENTS.join(", ")})`);
  const unique = [...new Set(list)] as EventType[];
  if (unique.length === 0) throw new ServiceError("invalid", "events must not be empty");
  return unique;
}

function hookRow(db: Database, repoId: number, id: number): HookRow {
  const row = db.query<HookRow, [number, number]>("SELECT * FROM webhooks WHERE id = ? AND repo_id = ?").get(id, repoId);
  if (!row) throw new ServiceError("not_found", "Webhook not found");
  return row;
}

export function listWebhooks(db: Database, repoId: number): Webhook[] {
  return db.query<HookRow, [number]>("SELECT * FROM webhooks WHERE repo_id = ? ORDER BY id").all(repoId).map(toHook);
}

export function getWebhook(db: Database, repoId: number, id: number): Webhook {
  return toHook(hookRow(db, repoId, id));
}

export function createWebhook(db: Database, repoId: number, input: NewWebhook): Webhook {
  const url = checkUrl(input.url);
  const list = checkEvents(input.events ?? [...WEBHOOK_EVENTS]);
  const count = db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM webhooks WHERE repo_id = ?").get(repoId)!.n;
  if (count >= MAX_HOOKS_PER_REPO) throw new ServiceError("conflict", `a repository can have at most ${MAX_HOOKS_PER_REPO} webhooks`);
  const row = db
    .query<HookRow, [number, string, string, string, number]>("INSERT INTO webhooks (repo_id, url, secret, events, active) VALUES (?, ?, ?, ?, ?) RETURNING *")
    .get(repoId, url, input.secret ?? "", JSON.stringify(list), input.active === false ? 0 : 1) as HookRow;
  return toHook(row);
}

export function updateWebhook(db: Database, repoId: number, id: number, patch: WebhookPatch): Webhook {
  const cur = hookRow(db, repoId, id);
  const url = patch.url === undefined ? cur.url : checkUrl(patch.url);
  const list = patch.events === undefined ? cur.events : JSON.stringify(checkEvents(patch.events));
  const secret = patch.secret === undefined ? cur.secret : patch.secret;
  const active = patch.active === undefined ? cur.active : patch.active ? 1 : 0;
  db.query("UPDATE webhooks SET url = ?, secret = ?, events = ?, active = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(url, secret, list, active, id);
  return getWebhook(db, repoId, id);
}

export function deleteWebhook(db: Database, repoId: number, id: number): void {
  hookRow(db, repoId, id);
  db.query("DELETE FROM webhooks WHERE id = ?").run(id);
}

// ---- deliveries ----

export type DeliveryStatus = "pending" | "success" | "failed";

export interface Attempt {
  attempt: number;
  request_headers: Record<string, string>;
  status_code: number | null;
  response_snippet: string;
  error: string | null;
  duration_ms: number;
  created_at: string;
}

export interface Delivery {
  id: number;
  guid: string;
  event: string;
  action: string;
  status: DeliveryStatus;
  attempts: number;
  /** Status code of the last attempt, if it got a response. */
  status_code: number | null;
  redelivery_of: number | null;
  created_at: string;
  completed_at: string | null;
}

export interface DeliveryDetail extends Delivery {
  /** The exact JSON body that was (and on redelivery will be) sent. */
  payload: unknown;
  attempt_log: Attempt[];
}

interface DeliveryRow {
  id: number;
  hook_id: number;
  guid: string;
  event: string;
  action: string;
  payload: string;
  status: DeliveryStatus;
  redelivery_of: number | null;
  created_at: string;
  completed_at: string | null;
}

interface AttemptRow {
  attempt: number;
  request_headers: string;
  status_code: number | null;
  response_snippet: string;
  error: string | null;
  duration_ms: number;
  created_at: string;
}

const DELIVERY_SUMMARY = `SELECT d.*,
  (SELECT COUNT(*) FROM webhook_attempts a WHERE a.delivery_id = d.id) AS attempts,
  (SELECT a.status_code FROM webhook_attempts a WHERE a.delivery_id = d.id ORDER BY a.id DESC LIMIT 1) AS status_code
  FROM webhook_deliveries d`;

type SummaryRow = DeliveryRow & { attempts: number; status_code: number | null };

const toDelivery = (r: SummaryRow): Delivery => ({
  id: r.id,
  guid: r.guid,
  event: r.event,
  action: r.action,
  status: r.status,
  attempts: r.attempts,
  status_code: r.status_code,
  redelivery_of: r.redelivery_of,
  created_at: r.created_at,
  completed_at: r.completed_at,
});

/** Newest first. */
export function listDeliveries(db: Database, hookId: number, limit: number, offset: number): Delivery[] {
  return db
    .query<SummaryRow, [number, number, number]>(`${DELIVERY_SUMMARY} WHERE d.hook_id = ? ORDER BY d.id DESC LIMIT ? OFFSET ?`)
    .all(hookId, limit, offset)
    .map(toDelivery);
}

export function getDelivery(db: Database, hookId: number, id: number): DeliveryDetail {
  const row = db.query<SummaryRow, [number, number]>(`${DELIVERY_SUMMARY} WHERE d.hook_id = ? AND d.id = ?`).get(hookId, id);
  if (!row) throw new ServiceError("not_found", "Delivery not found");
  const attempts = db.query<AttemptRow, [number]>("SELECT * FROM webhook_attempts WHERE delivery_id = ? ORDER BY id").all(id);
  return {
    ...toDelivery(row),
    payload: JSON.parse(row.payload),
    attempt_log: attempts.map((a) => ({
      attempt: a.attempt,
      request_headers: JSON.parse(a.request_headers) as Record<string, string>,
      status_code: a.status_code,
      response_snippet: a.response_snippet,
      error: a.error,
      duration_ms: a.duration_ms,
      created_at: a.created_at,
    })),
  };
}

// ---- payloads and signing ----

/** `sha256=<hex>` HMAC-SHA256 of the raw body, as sent in X-Bunhub-Signature-256. */
export function signBody(secret: string, body: string): string {
  return "sha256=" + new Bun.CryptoHasher("sha256", secret).update(body).digest("hex");
}

/** The JSON body for an event: the domain payload plus the repository and sender. */
export function buildPayload(event: DomainEvent): Record<string, unknown> {
  const { repo, sender } = event;
  return {
    ...event.payload,
    action: event.action,
    repository: {
      id: repo.id,
      name: repo.name,
      full_name: `${repo.owner}/${repo.name}`,
      owner: repo.owner,
      visibility: repo.visibility,
      private: repo.visibility === "private",
      default_branch: repo.default_branch,
    },
    sender: { id: sender.id, username: sender.username },
  };
}

// ---- dispatcher ----

export interface DispatcherOptions {
  /** Per-attempt timeout. */
  timeoutMs: number;
  /** Wait before each retry; the length is the number of retries (attempts = length + 1). */
  retryDelaysMs: number[];
  /** How much of a response body is logged. */
  snippetBytes: number;
}

export const DEFAULT_DISPATCHER_OPTIONS: DispatcherOptions = {
  timeoutMs: 10_000,
  retryDelaysMs: [2_000, 15_000, 60_000],
  snippetBytes: 1024,
};

export class WebhookDispatcher {
  readonly options: DispatcherOptions;
  private unsubscribe: (() => void) | null = null;
  private timers = new Set<Timer>();
  private inflight = new Set<Promise<void>>();
  private abort = new AbortController();

  constructor(
    private ctx: AppContext,
    options: Partial<DispatcherOptions> = {},
  ) {
    this.options = { ...DEFAULT_DISPATCHER_OPTIONS, ...options };
  }

  /** Subscribes to the event bus. Deliveries a previous process left pending can't be resumed and are marked failed. */
  start(): void {
    this.ctx.db.query("UPDATE webhook_deliveries SET status = 'failed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE status = 'pending'").run();
    this.unsubscribe = events.subscribe((e) => this.onEvent(e));
  }

  /** Unsubscribes, cancels pending retries and in-flight requests, and waits for them to unwind. */
  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.abort.abort();
    await Promise.allSettled([...this.inflight]);
  }

  private onEvent(event: DomainEvent): void {
    const { db } = this.ctx;
    // The bus is process-wide; only act on repos that are really ours.
    const ours = getRepoById(db, event.repo.id);
    if (!ours || ours.owner !== event.repo.owner || ours.name !== event.repo.name) return;
    const hooks = db.query<HookRow, [number]>("SELECT * FROM webhooks WHERE repo_id = ? AND active = 1").all(ours.id);
    if (hooks.length === 0) return;
    const payload = JSON.stringify(buildPayload({ ...event, repo: ours }));
    for (const hook of hooks) {
      if (!(JSON.parse(hook.events) as string[]).includes(event.type)) continue;
      this.enqueue(hook.id, event.type, event.action, payload, null);
    }
  }

  private enqueue(hookId: number, event: string, action: string, payload: string, redeliveryOf: number | null): Delivery {
    const { db } = this.ctx;
    const row = db
      .query<DeliveryRow, [number, string, string, string, string, number | null]>(
        "INSERT INTO webhook_deliveries (hook_id, guid, event, action, payload, redelivery_of) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
      )
      .get(hookId, crypto.randomUUID(), event, action, payload, redeliveryOf) as DeliveryRow;
    this.run(row.id, 1);
    return toDelivery({ ...row, attempts: 0, status_code: null });
  }

  /** Sends the stored payload of a delivery again as a new delivery (new id and GUID), with the hook's current URL and secret. */
  redeliver(repo: Repo, hookId: number, deliveryId: number): Delivery {
    hookRow(this.ctx.db, repo.id, hookId);
    const d = this.ctx.db.query<DeliveryRow, [number, number]>("SELECT * FROM webhook_deliveries WHERE hook_id = ? AND id = ?").get(hookId, deliveryId);
    if (!d) throw new ServiceError("not_found", "Delivery not found");
    return this.enqueue(hookId, d.event, d.action, d.payload, d.id);
  }

  private run(deliveryId: number, attempt: number): void {
    const p = this.attempt(deliveryId, attempt)
      .catch((err) => console.error(`webhook delivery ${deliveryId} failed:`, err instanceof Error ? err.message : err))
      .finally(() => this.inflight.delete(p));
    this.inflight.add(p);
  }

  private async attempt(deliveryId: number, attempt: number): Promise<void> {
    const { db } = this.ctx;
    if (this.abort.signal.aborted) return;
    const delivery = db.query<DeliveryRow, [number]>("SELECT * FROM webhook_deliveries WHERE id = ?").get(deliveryId);
    const hook = delivery ? db.query<HookRow, [number]>("SELECT * FROM webhooks WHERE id = ?").get(delivery.hook_id) : null;
    if (!delivery || !hook) return; // deleted while waiting to retry

    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "bunhub-webhook",
      "x-bunhub-event": delivery.event,
      "x-bunhub-delivery": delivery.guid,
    };
    if (hook.secret) headers["x-bunhub-signature-256"] = signBody(hook.secret, delivery.payload);

    const started = performance.now();
    let statusCode: number | null = null;
    let snippet = "";
    let error: string | null = null;
    try {
      const res = await fetch(hook.url, {
        method: "POST",
        headers,
        body: delivery.payload,
        redirect: "manual",
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.options.timeoutMs)]),
      });
      statusCode = res.status;
      snippet = await readSnippet(res, this.options.snippetBytes);
    } catch (err) {
      const e = err as Error;
      error = e.name === "TimeoutError" ? `timed out after ${this.options.timeoutMs}ms` : e.name === "AbortError" ? "cancelled" : e.message;
    }
    const duration = Math.round(performance.now() - started);
    if (this.abort.signal.aborted && statusCode === null) return; // shutting down; nothing worth logging

    // Only the secret-derived signature is logged, never the secret itself.
    db.query("INSERT INTO webhook_attempts (delivery_id, attempt, request_headers, status_code, response_snippet, error, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      deliveryId,
      attempt,
      JSON.stringify(headers),
      statusCode,
      snippet,
      error,
      duration,
    );

    const ok = statusCode !== null && statusCode >= 200 && statusCode < 300;
    const delay = this.options.retryDelaysMs[attempt - 1];
    if (ok || delay === undefined) {
      db.query("UPDATE webhook_deliveries SET status = ?, completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(ok ? "success" : "failed", deliveryId);
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.run(deliveryId, attempt + 1);
    }, delay);
    this.timers.add(timer);
  }
}

async function readSnippet(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(bytes.subarray(0, max));
}
