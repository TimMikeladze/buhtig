import { useState } from "react";
import { btn, btnPrimary, input } from "@/components/controls";
import { ErrorLine, Field } from "@/components/settings/settings-layout";
import type { EventType, Webhook } from "@/lib/types";

export const EVENTS: { id: EventType; label: string }[] = [
  { id: "push", label: "Pushes" },
  { id: "issues", label: "Issues" },
  { id: "issue_comment", label: "Issue comments" },
  { id: "pull_request", label: "Pull requests" },
  { id: "pull_request_review", label: "PR reviews" },
];

export interface HookDraft {
  url: string;
  events: EventType[];
  active: boolean;
  /** Only sent when set: `undefined` keeps the stored secret, `""` clears it. */
  secret?: string;
}

interface Props {
  hook?: Webhook;
  submitLabel: string;
  busy: boolean;
  error: Error | null;
  onSubmit: (d: HookDraft) => void;
  onCancel?: () => void;
}

/** URL, secret (write-only: never filled in, only replaced or cleared), events and active. */
export function HookForm({ hook, submitLabel, busy, error, onSubmit, onCancel }: Props) {
  const [url, setUrl] = useState(hook?.url ?? "");
  const [secret, setSecret] = useState("");
  const [clear, setClear] = useState(false);
  const [events, setEvents] = useState<EventType[]>(hook?.events ?? ["push"]);
  const [active, setActive] = useState(hook?.active ?? true);
  const valid = /^https?:\/\/\S+$/i.test(url.trim());
  const toggle = (id: EventType) => setEvents((cur) => (cur.includes(id) ? cur.filter((e) => e !== id) : [...cur, id]));

  return (
    <form
      className="flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onSubmit({ url: url.trim(), events, active, secret: clear ? "" : secret !== "" ? secret : undefined });
        setSecret("");
        setClear(false);
      }}
    >
      <Field id="hook-url" label="Payload URL">
        <input id="hook-url" className={`${input} mono`} type="url" inputMode="url" autoComplete="off" value={url} maxLength={2000} placeholder="https://example.com/hook" onChange={(e) => setUrl(e.target.value)} />
      </Field>
      <Field id="hook-secret" label="Secret" hint={hook?.has_secret ? "A secret is set. Type to replace it; it is never shown." : "Signs each delivery with HMAC-SHA256. Never shown after saving."}>
        <div className="flex flex-wrap items-center gap-3">
          <input id="hook-secret" className={`${input} max-w-[280px]`} type="password" autoComplete="new-password" value={secret} maxLength={200} disabled={clear} placeholder={hook?.has_secret ? "unchanged" : "optional"} onChange={(e) => setSecret(e.target.value)} />
          {hook?.has_secret && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--mu)]">
              <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} className="size-3.5 accent-[var(--ac)]" />
              clear secret
            </label>
          )}
        </div>
      </Field>
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-[13px] font-semibold text-[var(--tx)]">Events</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {EVENTS.map((ev) => (
            <label key={ev.id} className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={events.includes(ev.id)} onChange={() => toggle(ev.id)} className="size-3.5 accent-[var(--ac)]" />
              {ev.label}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="flex cursor-pointer items-start gap-2">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="mt-0.5 size-3.5 accent-[var(--ac)]" />
        <span>
          <span className="block font-semibold text-[var(--tx)]">Active</span>
          <span className="block text-xs text-[var(--mu)]">Deliver events to this URL. Turn off to pause without deleting.</span>
        </span>
      </label>
      <div className="flex items-center gap-2">
        {onCancel && (
          <button type="button" className={btn} onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className={btnPrimary} disabled={!valid || busy}>
          {submitLabel}
        </button>
      </div>
      <ErrorLine error={error} className="px-0" />
    </form>
  );
}
