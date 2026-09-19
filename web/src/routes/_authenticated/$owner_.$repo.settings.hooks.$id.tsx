import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink, repoHref } from "@/components/app-link";
import { btn, btnSm, btnSmDanger } from "@/components/controls";
import { NotFound } from "@/components/not-found";
import { Box, BoxHeader, Dot, Pill } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import { HookForm, type HookDraft } from "@/components/settings/hook-form";
import { hooksKey } from "@/components/settings/hooks-key";
import { ErrorLine } from "@/components/settings/settings-layout";
import { ApiError, api, repoPath } from "@/lib/api";
import type { Delivery, DeliveryDetail, DeliveryStatus, Webhook } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/settings/hooks/$id")({
  component: HookPage,
});

function HookPage() {
  const { owner, repo, id } = Route.useParams();
  const hook = useQuery({
    queryKey: [...hooksKey(owner, repo), id],
    queryFn: () => api.get<Webhook>(repoPath(owner, repo, `/hooks/${encodeURIComponent(id)}`)),
    retry: false,
  });
  if (hook.error instanceof ApiError && hook.error.isNotFound) return <NotFound />;
  if (hook.error) return <ErrorLine error={hook.error} />;
  if (!hook.data) return <p className="text-[var(--mu)]">Loading…</p>;
  return (
    <>
      <div className="mb-2 text-[11px]">
        <AppLink href={`${repoHref(owner, repo)}/settings/hooks`} className="text-[var(--mu)] hover:text-[var(--tx)]">
          ← Webhooks
        </AppLink>
      </div>
      <EditHook owner={owner} repo={repo} hook={hook.data} />
      <Deliveries owner={owner} repo={repo} hook={hook.data} />
    </>
  );
}

function EditHook({ owner, repo, hook }: { owner: string; repo: string; hook: Webhook }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const save = useMutation({
    mutationFn: (d: HookDraft) => api.patch<Webhook>(repoPath(owner, repo, `/hooks/${hook.id}`), d),
    onSuccess: () => qc.invalidateQueries({ queryKey: hooksKey(owner, repo) }),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(repoPath(owner, repo, `/hooks/${hook.id}`)),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: [...hooksKey(owner, repo), String(hook.id)] });
      await qc.invalidateQueries({ queryKey: hooksKey(owner, repo) });
      void navigate({ to: `${repoHref(owner, repo)}/settings/hooks` });
    },
  });
  return (
    <Box>
      <BoxHeader>
        <b className="min-w-0 truncate font-semibold text-[var(--tx)]">Webhook #{hook.id}</b>
        {!hook.active && <Pill>inactive</Pill>}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px]">
          {confirming ? (
            <>
              <button type="button" className={btnSmDanger} disabled={remove.isPending} onClick={() => remove.mutate()}>
                confirm delete
              </button>
              <button type="button" className={btnSm} onClick={() => setConfirming(false)}>
                cancel
              </button>
            </>
          ) : (
            <button type="button" className={btnSmDanger} onClick={() => { remove.reset(); setConfirming(true); }}>
              delete
            </button>
          )}
        </span>
      </BoxHeader>
      <HookForm key={hook.updated_at} hook={hook} submitLabel="Update webhook" busy={save.isPending} error={save.error} onSubmit={(d) => save.mutate(d)} />
      {save.isSuccess && !save.error && <p className="px-2.5 pb-2 text-[11px] text-[var(--ok)]">Saved.</p>}
      <ErrorLine error={remove.error} className="border-t border-[var(--bd)]" />
    </Box>
  );
}

const TONE: Record<DeliveryStatus, "ok" | "warn" | "error"> = { success: "ok", pending: "warn", failed: "error" };

function Deliveries({ owner, repo, hook }: { owner: string; repo: string; hook: Webhook }) {
  const qc = useQueryClient();
  const key = [...hooksKey(owner, repo), String(hook.id), "deliveries"];
  const [open, setOpen] = useState<number | null>(null);
  const list = useQuery({
    queryKey: key,
    queryFn: () => api.get<Delivery[]>(repoPath(owner, repo, `/hooks/${hook.id}/deliveries`), { query: { per_page: 50 } }),
    // A delivery is sent in the background: keep looking until nothing is pending.
    refetchInterval: (q) => (q.state.data?.some((d) => d.status === "pending") ? 1500 : false),
  });
  const redeliver = useMutation({
    mutationFn: (d: Delivery) => api.post<Delivery>(repoPath(owner, repo, `/hooks/${hook.id}/deliveries/${d.id}/redeliver`)),
    onSuccess: async (fresh) => {
      await qc.invalidateQueries({ queryKey: key });
      setOpen(fresh.id);
    },
  });
  const rows = list.data ?? [];

  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Recent deliveries</b>
        {list.data && <Pill>{rows.length}</Pill>}
      </BoxHeader>
      {list.error ? (
        <ErrorLine error={list.error} />
      ) : !list.data ? (
        <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="px-2.5 py-3 text-[var(--mu)]">No deliveries yet.</p>
      ) : (
        rows.map((d) => (
          <div key={d.id} className="border-b border-[var(--bd)] last:border-b-0">
            <div className="flex min-h-[26px] items-center gap-2 px-2.5 py-[3px] hover:bg-[var(--hd)]">
              <Dot tone={TONE[d.status]} />
              <button type="button" aria-expanded={open === d.id} className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen(open === d.id ? null : d.id)}>
                <span className="shrink-0 font-semibold text-[var(--tx)]">{d.event}{d.action ? `.${d.action}` : ""}</span>
                <span className="min-w-0 truncate text-[11px] text-[var(--mu)]">{d.guid}</span>
              </button>
              {d.redelivery_of !== null && <Pill className="shrink-0">redelivery</Pill>}
              <span className="w-[32px] shrink-0 text-right text-[11px] text-[var(--mu)]">{d.status_code ?? d.status}</span>
              <RelativeTime date={d.created_at} className="hidden w-[64px] shrink-0 text-right text-[11px] text-[var(--mu)] sm:block" />
              <button type="button" className={btn} disabled={redeliver.isPending} onClick={() => redeliver.mutate(d)}>
                Redeliver
              </button>
            </div>
            {open === d.id && <DeliveryView owner={owner} repo={repo} hookId={hook.id} delivery={d} />}
          </div>
        ))
      )}
      <ErrorLine error={redeliver.error} className="border-t border-[var(--bd)]" />
    </Box>
  );
}

function Pre({ children }: { children: string }) {
  return <pre className="max-h-[220px] overflow-auto rounded-[3px] border border-[var(--bd)] bg-[var(--bg)] px-2 py-1.5 text-[11px] leading-[16px]">{children}</pre>;
}

const h = "mb-0.5 mt-2 text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]";

/** One delivery's request (headers and payload) and every attempt's response. */
function DeliveryView({ owner, repo, hookId, delivery }: { owner: string; repo: string; hookId: number; delivery: Delivery }) {
  const detail = useQuery({
    queryKey: [...hooksKey(owner, repo), String(hookId), "deliveries", delivery.id],
    queryFn: () => api.get<DeliveryDetail>(repoPath(owner, repo, `/hooks/${hookId}/deliveries/${delivery.id}`)),
    refetchInterval: (q) => (q.state.data?.status === "pending" ? 1500 : false),
  });
  return (
    <div className="border-t border-[var(--bd)] bg-[var(--hd)] px-2.5 pb-2.5 pt-0.5">
      {detail.error ? (
        <ErrorLine error={detail.error} className="px-0" />
      ) : !detail.data ? (
        <p className="pt-2 text-[var(--mu)]">Loading…</p>
      ) : (
        <>
          <h4 className={h}>Request payload</h4>
          <Pre>{JSON.stringify(detail.data.payload, null, 2)}</Pre>
          {detail.data.attempt_log.length === 0 && <p className="pt-2 text-[var(--mu)]">Not attempted yet.</p>}
          {detail.data.attempt_log.map((a) => (
            <div key={a.attempt}>
              <h4 className={h}>
                Attempt {a.attempt} · {a.status_code ?? "no response"} · {a.duration_ms}ms · <RelativeTime date={a.created_at} />
              </h4>
              <h4 className={h}>Request headers</h4>
              <Pre>{Object.entries(a.request_headers).map(([k, v]) => `${k}: ${v}`).join("\n")}</Pre>
              {a.error && <p className="mt-1 text-[var(--er)]">{a.error}</p>}
              <h4 className={h}>Response</h4>
              <Pre>{a.response_snippet || "(empty)"}</Pre>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
