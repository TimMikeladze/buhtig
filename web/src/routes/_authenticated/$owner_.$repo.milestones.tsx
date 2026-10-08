import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { ArrowLeft, CalendarDays, CircleCheck, Milestone as MilestoneIcon, Pencil, Plus, Trash2 } from "lucide-react";
import { btn, btnPrimary, btnSm, btnSmDanger, input, segment, segmented, textarea } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { useMilestoneWrites, useMilestones } from "@/components/milestones/use-milestones";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canTriage } from "@/lib/issues";
import type { Milestone } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/milestones")({
  component: MilestonesPage,
});

function MilestonesPage() {
  const { owner, repo: name } = Route.useParams();
  const { data: repo } = useRepo(owner, name);
  const [tab, setTab] = useState<"open" | "closed">("open");
  const list = useMilestones(owner, name, tab);
  const canEdit = canTriage(repo?.permission);

  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  return (
    <>
      <RepoBar className="items-end">
        <div>
          <AppLink href={`${base}/issues`} className="inline-flex items-center gap-1 text-xs text-[var(--mu)] hover:text-[var(--lk)]">
            <ArrowLeft size={12} /> Issues
          </AppLink>
          <h1 className="mt-0.5 text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">Milestones</h1>
        </div>
      </RepoBar>
      <RepoBody>
        <Box>
          <BoxHeader>
            <span className={segmented} role="group" aria-label="Milestone state">
              {(["open", "closed"] as const).map((t) => (
                <button key={t} type="button" aria-pressed={tab === t} className={segment} onClick={() => setTab(t)}>
                  {t === "open" ? <MilestoneIcon size={14} /> : <CircleCheck size={14} />}
                  {t[0]!.toUpperCase() + t.slice(1)}
                </button>
              ))}
            </span>
          </BoxHeader>
          {list.error ? (
            <p className="px-4 py-3 text-[var(--er)]">{list.error.message}</p>
          ) : !list.data ? (
            <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
          ) : list.data.length === 0 ? (
            <EmptyState icon={MilestoneIcon} title={`No ${tab} milestones`} description={tab === "open" ? "Milestones track progress on groups of issues toward a date or release." : undefined} />
          ) : (
            list.data.map((m) => <MilestoneRow key={m.number} owner={owner} repo={name} milestone={m} canEdit={canEdit} />)
          )}
        </Box>
        {canEdit && <NewMilestone owner={owner} repo={name} />}
      </RepoBody>
    </>
  );
}

function Progress({ open, closed }: { open: number; closed: number }) {
  const total = open + closed;
  const pct = total === 0 ? 0 : Math.round((closed / total) * 100);
  return (
    <span className="flex w-full flex-col gap-1.5 sm:w-[240px]" title={`${pct}% complete`}>
      <span className="h-2 w-full overflow-hidden rounded-full bg-[var(--hv)]">
        <span className="block h-full rounded-full bg-[var(--ok)]" style={{ width: `${pct}%` }} />
      </span>
      <span className="flex gap-3 whitespace-nowrap text-xs text-[var(--mu)]">
        <b className="font-semibold text-[var(--tx)]">{pct}%</b> complete
        <span className="ml-auto">{open} open</span>
        <span>{closed} closed</span>
      </span>
    </span>
  );
}

function MilestoneRow({ owner, repo, milestone, canEdit }: { owner: string; repo: string; milestone: Milestone; canEdit: boolean }) {
  const writes = useMilestoneWrites(owner, repo);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(milestone.title);
  const [description, setDescription] = useState(milestone.description);
  const [due, setDue] = useState(milestone.due_on ?? "");

  const save = () =>
    void writes
      .mutateAsync(() => apiPatch(owner, repo, milestone.number, { title: title.trim(), description, due_on: due || null }))
      .then(() => setEditing(false))
      .catch(() => undefined);
  const setState = (state: "open" | "closed") => void writes.mutateAsync(() => apiPatch(owner, repo, milestone.number, { state })).catch(() => undefined);

  return (
    <div className="border-b border-[var(--bd)] px-4 py-3.5 last:border-b-0">
      {editing ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) save();
          }}
        >
          <input aria-label="Milestone title" className={`${input} max-w-[280px]`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={256} />
          <input aria-label="Due date" type="date" className={input + " max-w-[150px]"} value={due} onChange={(e) => setDue(e.target.value)} />
          <input aria-label="Description" className={`${input} min-w-[160px] flex-1`} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description (optional)" maxLength={65536} />
          <button type="submit" className={btnPrimary} disabled={writes.isPending || !title.trim()}>
            Save
          </button>
          <button type="button" className={btn} onClick={() => setEditing(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 basis-[260px]">
            <div className="flex items-center gap-2">
              <AppLink
                href={`/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?milestone=${milestone.number}&state=all`}
                className="min-w-0 truncate text-[15px] font-semibold text-[var(--tx)] hover:text-[var(--lk)]"
              >
                {milestone.title}
              </AppLink>
              {milestone.state === "closed" && <Pill>Closed</Pill>}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[var(--mu)]">
              {milestone.due_on && (
                <span className="inline-flex items-center gap-1">
                  <CalendarDays size={12} /> Due {milestone.due_on.slice(0, 10)}
                </span>
              )}
              <span>by {milestone.creator ?? "ghost"}</span>
            </div>
            {milestone.description && <p className="mt-1.5 text-[13px] text-[var(--mu)]">{milestone.description}</p>}
          </div>
          <Progress open={milestone.open_issues} closed={milestone.closed_issues} />
          {canEdit && (
            <span className="flex gap-1.5">
              <button type="button" className={btnSm} onClick={() => setEditing(true)}>
                <Pencil /> Edit
              </button>
              <button type="button" className={btnSm} disabled={writes.isPending} onClick={() => setState(milestone.state === "open" ? "closed" : "open")}>
                {milestone.state === "open" ? "Close" : "Reopen"}
              </button>
              <button
                type="button"
                className={btnSmDanger}
                aria-label="Delete milestone"
                disabled={writes.isPending}
                onClick={() => {
                  if (confirm(`Delete milestone "${milestone.title}"? Its issues will be left without a milestone.`)) {
                    void writes.mutateAsync(() => apiDelete(owner, repo, milestone.number)).catch(() => undefined);
                  }
                }}
              >
                <Trash2 />
              </button>
            </span>
          )}
        </div>
      )}
      {writes.error && <p className="mt-1.5 text-xs text-[var(--er)]">{writes.error.message}</p>}
    </div>
  );
}

function NewMilestone({ owner, repo }: { owner: string; repo: string }) {
  const writes = useMilestoneWrites(owner, repo);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [due, setDue] = useState("");

  if (!open) {
    return (
      <div>
        <button type="button" className={btn} onClick={() => setOpen(true)}>
          <Plus /> New milestone
        </button>
      </div>
    );
  }
  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">New milestone</b>
      </BoxHeader>
      <form
        className="flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          void writes
            .mutateAsync(() =>
              api.post(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/milestones`, {
                title: title.trim(),
                description,
                due_on: due || null,
              }),
            )
            .then(() => {
              setTitle("");
              setDescription("");
              setDue("");
              setOpen(false);
            })
            .catch(() => undefined);
        }}
      >
        <label className="w-full sm:w-[220px]">
          <span className="mb-1 block text-xs font-medium text-[var(--tx)]">Title</span>
          <input className={input} value={title} maxLength={256} onChange={(e) => setTitle(e.target.value)} placeholder="v1.0" />
        </label>
        <label className="w-full sm:w-[160px]">
          <span className="mb-1 block text-xs font-medium text-[var(--tx)]">Due date (optional)</span>
          <input type="date" className={input} value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label className="min-w-0 flex-1 basis-[200px]">
          <span className="mb-1 block text-xs font-medium text-[var(--tx)]">Description (optional)</span>
          <textarea className={textarea + " min-h-[28px]"} rows={2} value={description} maxLength={65536} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <button type="submit" className={btnPrimary} disabled={writes.isPending || !title.trim()}>
          Create milestone
        </button>
        <button type="button" className={btn} onClick={() => setOpen(false)}>
          Cancel
        </button>
        {writes.error && <p className="w-full text-[var(--er)]">{writes.error.message}</p>}
      </form>
    </Box>
  );
}

// Small typed wrappers so the row components stay terse.
function apiPatch(owner: string, repo: string, number: number, body: Record<string, unknown>) {
  return api.patch<Milestone>(repoPath(owner, repo, `/milestones/${number}`), body);
}
function apiDelete(owner: string, repo: string, number: number) {
  return api.delete(repoPath(owner, repo, `/milestones/${number}`));
}
