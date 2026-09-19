import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink, repoHref } from "@/components/app-link";
import { btnSmPrimary } from "@/components/controls";
import { Box, BoxHeader, Dot, Pill } from "@/components/repo/bits";
import { HookForm, type HookDraft } from "@/components/settings/hook-form";
import { hooksKey } from "@/components/settings/hooks-key";
import { ErrorLine } from "@/components/settings/settings-layout";
import { api, repoPath } from "@/lib/api";
import type { Webhook } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/settings/hooks/")({
  component: HooksPage,
});

function HooksPage() {
  const { owner, repo: name } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const list = useQuery({ queryKey: hooksKey(owner, name), queryFn: () => api.get<Webhook[]>(repoPath(owner, name, "/hooks")) });
  const [creating, setCreating] = useState(false);
  const base = `${repoHref(owner, name)}/settings/hooks`;

  const create = useMutation({
    mutationFn: (d: HookDraft) => api.post<Webhook>(repoPath(owner, name, "/hooks"), d),
    onSuccess: async (hook) => {
      await qc.invalidateQueries({ queryKey: hooksKey(owner, name) });
      void navigate({ to: `${base}/${hook.id}` });
    },
  });
  const rows = list.data ?? [];

  return (
    <>
      {creating && (
        <Box>
          <BoxHeader>
            <b className="font-semibold text-[var(--tx)]">New webhook</b>
          </BoxHeader>
          <HookForm submitLabel="Create webhook" busy={create.isPending} error={create.error} onSubmit={(d) => create.mutate(d)} onCancel={() => setCreating(false)} />
        </Box>
      )}
      <Box>
        <BoxHeader>
          <b className="font-semibold text-[var(--tx)]">Webhooks</b>
          {list.data && <Pill>{rows.length}</Pill>}
          {!creating && (
            <button type="button" className={`${btnSmPrimary} ml-auto`} onClick={() => { create.reset(); setCreating(true); }}>
              Add webhook
            </button>
          )}
        </BoxHeader>
        {list.error ? (
          <ErrorLine error={list.error} />
        ) : !list.data ? (
          <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="px-2.5 py-3 text-[var(--mu)]">No webhooks yet. buhtig sends a signed POST to the URL when a selected event happens.</p>
        ) : (
          rows.map((h) => (
            <AppLink key={h.id} href={`${base}/${h.id}`} className="flex min-h-[26px] items-center gap-2 border-b border-[var(--bd)] px-2.5 py-[3px] text-[var(--tx)] last:border-b-0 hover:bg-[var(--hd)]">
              <Dot tone={h.active ? "ok" : "warn"} />
              <span className="min-w-0 flex-1 truncate text-[var(--lk)]">{h.url}</span>
              <span className="hidden truncate text-[11px] text-[var(--mu)] sm:block">{h.events.join(", ")}</span>
              {!h.active && <Pill>inactive</Pill>}
            </AppLink>
          ))
        )}
      </Box>
    </>
  );
}
