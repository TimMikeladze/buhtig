import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btn, btnPrimary, input, textarea } from "@/components/controls";
import { useMilestoneWrites, useMilestones } from "@/components/milestones/use-milestones";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canTriage } from "@/lib/issues";
import { cn } from "@/lib/utils";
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
      <RepoBar>
        <span className="ml-auto" />
        <AppLink href={`${base}/issues`} className="inline-flex h-[22px] items-center px-1 text-[var(--mu)] hover:text-[var(--tx)]">
          Issues
        </AppLink>
      </RepoBar>
      <RepoBody>
        <Box>
          <BoxHeader className="gap-3.5">
            {(["open", "closed"] as const).map((t) => (
              <button
                key={t}
                type="button"
                className={cn("text-[var(--mu)] hover:text-[var(--tx)]", tab === t && "font-semibold text-[var(--tx)]")}
                onClick={() => setTab(t)}
              >
                {t[0]!.toUpperCase() + t.slice(1)}
              </button>
            ))}
          </BoxHeader>
          {list.error ? (
            <p className="px-2.5 py-2 text-[var(--er)]">{list.error.message}</p>
          ) : !list.data ? (
            <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
          ) : list.data.length === 0 ? (
            <p className="px-2.5 py-3 text-[var(--mu)]">No {tab} milestones.</p>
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
    <span className="flex items-center gap-2" title={`${pct}% complete`}>
      <span className="h-[6px] w-24 overflow-hidden rounded-full border border-[var(--bd)] bg-[var(--bg)]">
        <span className="block h-full bg-[var(--ac)]" style={{ width: `${pct}%` }} />
      </span>
      <span className="whitespace-nowrap text-[11px] text-[var(--mu)]">
        {pct}% · {open} open · {closed} closed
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
    <div className="border-b border-[var(--bd)] px-2.5 py-2 last:border-b-0">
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
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 basis-[240px]">
            <AppLink
              href={`/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?milestone=${milestone.number}&state=all`}
              className="font-semibold text-[var(--tx)] hover:text-[var(--lk)]"
            >
              {milestone.title}
            </AppLink>
            {milestone.state === "closed" && <Pill className="ml-1.5">closed</Pill>}
            {milestone.description && <span className="ml-2 hidden text-[11px] text-[var(--mu)] md:inline">{milestone.description}</span>}
          </span>
          <span className="whitespace-nowrap text-[11px] text-[var(--mu)]">
            {milestone.due_on && <>due {milestone.due_on.slice(0, 10)} · </>}
            by {milestone.creator ?? "ghost"}
          </span>
          <Progress open={milestone.open_issues} closed={milestone.closed_issues} />
          {canEdit && (
            <span className="flex gap-1.5">
              <button type="button" className={btn} onClick={() => setEditing(true)}>
                Edit
              </button>
              <button type="button" className={btn} disabled={writes.isPending} onClick={() => setState(milestone.state === "open" ? "closed" : "open")}>
                {milestone.state === "open" ? "Close" : "Reopen"}
              </button>
              <button
                type="button"
                className={btn}
                disabled={writes.isPending}
                onClick={() => {
                  if (confirm(`Delete milestone "${milestone.title}"? Its issues will be left without a milestone.`)) {
                    void writes.mutateAsync(() => apiDelete(owner, repo, milestone.number)).catch(() => undefined);
                  }
                }}
              >
                Delete
              </button>
            </span>
          )}
        </div>
      )}
      {writes.error && <p className="mt-1 text-[11px] text-[var(--er)]">{writes.error.message}</p>}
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
      <div className="pt-3.5">
        <button type="button" className={btn} onClick={() => setOpen(true)}>
          New milestone
        </button>
      </div>
    );
  }
  return (
    <Box className="mt-3.5">
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">New milestone</b>
      </BoxHeader>
      <form
        className="flex flex-wrap items-end gap-2 p-2.5"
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
          <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Title</span>
          <input className={input} value={title} maxLength={256} onChange={(e) => setTitle(e.target.value)} placeholder="v1.0" />
        </label>
        <label className="w-full sm:w-[160px]">
          <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Due date (optional)</span>
          <input type="date" className={input} value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label className="min-w-0 flex-1 basis-[200px]">
          <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Description (optional)</span>
          <textarea className={textarea + " min-h-[22px]"} rows={2} value={description} maxLength={65536} onChange={(e) => setDescription(e.target.value)} />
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
