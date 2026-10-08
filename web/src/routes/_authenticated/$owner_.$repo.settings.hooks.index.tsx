import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink, repoHref } from "@/components/app-link";
import { ChevronRight, Plus, Webhook as WebhookIcon } from "lucide-react";
import { btnPrimary } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { Dot, Pill } from "@/components/repo/bits";
import { HookForm, type HookDraft } from "@/components/settings/hook-form";
import { hooksKey } from "@/components/settings/hooks-key";
import { ErrorLine, SettingsSectionCard } from "@/components/settings/settings-layout";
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
        <SettingsSectionCard title="New webhook" description="buhtig sends a signed POST to the URL when a selected event happens.">
          <HookForm submitLabel="Create webhook" busy={create.isPending} error={create.error} onSubmit={(d) => create.mutate(d)} onCancel={() => setCreating(false)} />
        </SettingsSectionCard>
      )}
      <SettingsSectionCard
        title="Webhooks"
        description="Notify other services when something happens in this repository."
        actions={
          !creating && (
            <button type="button" className={btnPrimary} onClick={() => { create.reset(); setCreating(true); }}>
              <Plus /> Add webhook
            </button>
          )
        }
      >
        {list.error ? (
          <ErrorLine error={list.error} />
        ) : !list.data ? (
          <p className="px-5 py-4 text-[var(--mu)]">Loading…</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={WebhookIcon} title="No webhooks yet" description="buhtig sends a signed POST to the URL when a selected event happens." />
        ) : (
          rows.map((h) => (
            <AppLink key={h.id} href={`${base}/${h.id}`} className="flex items-center gap-3 border-b border-[var(--bd)] px-5 py-3 text-[var(--tx)] transition-colors last:border-b-0 hover:bg-[var(--hd)]">
              <Dot tone={h.active ? "ok" : "warn"} className="size-2" />
              <span className="min-w-0 flex-1">
                <span className="mono block truncate text-[13px] text-[var(--tx)]">{h.url}</span>
                <span className="block truncate text-xs text-[var(--mu)]">{h.events.join(", ")}</span>
              </span>
              {!h.active && <Pill>Inactive</Pill>}
              <ChevronRight size={15} className="shrink-0 text-[var(--mu)]" />
            </AppLink>
          ))
        )}
      </SettingsSectionCard>
    </>
  );
}
