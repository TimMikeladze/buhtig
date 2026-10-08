import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { CalendarDays, Package, Plus, Send, Tag, Trash2, Upload, X } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { btn, btnGhost, btnPrimary, btnSm, btnSmDanger, input, textarea } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { Markdown } from "@/components/markdown";
import { RelativeTime } from "@/components/relative-time";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { repoKey, useRepo, useReleases } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canTriage } from "@/lib/issues";
import type { Release } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/releases")({
  component: ReleasesPage,
});

function ReleasesPage() {
  const { owner, repo: name } = Route.useParams();
  const { data: repo } = useRepo(owner, name);
  const list = useReleases(owner, name);
  const canEdit = canTriage(repo?.permission);
  const [showNew, setShowNew] = useState(false);

  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  return (
    <>
      <RepoBar>
        <h1 className="text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">Releases</h1>
        <span className="ml-auto" />
        <AppLink href={`${base}/tags`} className={btnGhost}>
          <Tag /> Tags
        </AppLink>
        {canEdit && (
          <button type="button" className={btnPrimary} onClick={() => setShowNew((s) => !s)}>
            <Plus /> New release
          </button>
        )}
      </RepoBar>
      <RepoBody>
        {showNew && canEdit && <NewRelease owner={owner} repo={name} onDone={() => setShowNew(false)} />}
        <Box>
          <BoxHeader>
            <b className="font-semibold text-[var(--tx)]">
              {list.data?.length ?? "…"} {list.data?.length === 1 ? "release" : "releases"}
            </b>
          </BoxHeader>
          {list.error ? (
            <p className="px-4 py-3 text-[var(--er)]">{list.error.message}</p>
          ) : !list.data ? (
            <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
          ) : list.data.length === 0 ? (
            <EmptyState icon={Package} title="No releases yet" description="Releases package a tag with notes and downloadable assets." />
          ) : (
            list.data.map((r) => <ReleaseRow key={r.id} owner={owner} repo={name} release={r} canEdit={canEdit} />)
          )}
        </Box>
      </RepoBody>
    </>
  );
}

function ReleaseRow({ owner, repo, release, canEdit }: { owner: string; repo: string; release: Release; canEdit: boolean }) {
  const qc = useQueryClient();
  const path = repoPath(owner, repo, `/releases/${release.id}`);
  const invalidate = () => qc.invalidateQueries({ queryKey: [...repoKey(owner, repo), "releases"] });
  const del = useMutation({ mutationFn: () => api.delete(path), onSuccess: invalidate });
  const publish = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.patch<Release>(path, patch),
    onSuccess: invalidate,
  });
  const [uploading, setUploading] = useState(false);

  return (
    <div className="flex flex-col gap-3 border-b border-[var(--bd)] px-4 py-4 last:border-b-0 md:flex-row md:gap-6">
      <div className="flex shrink-0 flex-row flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--mu)] md:w-[160px] md:flex-col md:items-start">
        <span className="inline-flex items-center gap-1.5">
          <CalendarDays size={13} />
          <RelativeTime date={release.published_at ?? release.created_at} />
        </span>
        <span className="mono inline-flex items-center gap-1.5 text-[var(--tx)]">
          <Tag size={13} className="text-[var(--mu)]" />
          {release.tag_name}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Avatar username={release.creator ?? "ghost"} size={16} />
          {release.creator ?? "ghost"}
        </span>
      </div>
      <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--tx)]">{release.name || release.tag_name}</h2>
        {release.draft && <Pill className="border-[var(--wn)] text-[var(--wn)]">Draft</Pill>}
        {release.prerelease && <Pill className="border-[var(--ac)] text-[var(--ac)]">Pre-release</Pill>}
        {canEdit && (
          <span className="ml-auto flex gap-1.5">
            {release.draft && (
              <button type="button" className={btnSm} disabled={publish.isPending} onClick={() => publish.mutate({ draft: false })}>
                <Send /> Publish
              </button>
            )}
            <label className={`${btnSm} cursor-pointer`}>
              <Upload /> {uploading ? "Uploading…" : "Upload asset"}
              <input
                type="file"
                className="hidden"
                disabled={uploading}
                onChange={e => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setUploading(true);
                  file.arrayBuffer()
                    .then((buf) =>
                      api.post(repoPath(owner, repo, `/releases/${release.id}/assets?name=${encodeURIComponent(file.name)}`), new Uint8Array(buf), {
                        contentType: file.type || "application/octet-stream",
                      }),
                    )
                    .then(invalidate)
                    .catch(() => undefined)
                    .finally(() => setUploading(false));
                  e.target.value = "";
                }}
              />
            </label>
            <button
              type="button"
              className={btnSmDanger}
              aria-label="Delete release"
              disabled={del.isPending}
              onClick={() => {
                if (confirm(`Delete release ${release.tag_name}? (The git tag stays.)`)) del.mutate();
              }}
            >
              <Trash2 />
            </button>
          </span>
        )}
      </div>
      {release.body && <Markdown content={release.body} className="prose-md mt-2" />}
      {release.assets.length > 0 && (
        <ul className="mt-3 overflow-hidden rounded-md border border-[var(--bd)]">
          {release.assets.map((a) => (
            <li key={a.id} className="flex h-9 items-center gap-2 border-b border-[var(--bd)] px-3 text-[13px] last:border-b-0 hover:bg-[var(--hd)]">
              <Package size={14} className="shrink-0 text-[var(--mu)]" />
              <a href={`/api/v1${repoPath(owner, repo, `/releases/assets/${a.id}`)}`} className="mono min-w-0 truncate text-xs text-[var(--lk)] hover:underline" download={a.name}>
                {a.name}
              </a>
              <span className="mono ml-auto text-[11px] text-[var(--mu)]">{formatSize(a.size)}</span>
              {canEdit && (
                <button
                  type="button"
                  aria-label={`Delete ${a.name}`}
                  className="inline-flex size-6 items-center justify-center rounded-md text-[var(--mu)] hover:bg-[var(--hv)] hover:text-[var(--er)]"
                  onClick={() => void api.delete(repoPath(owner, repo, `/releases/assets/${a.id}`)).then(invalidate).catch(() => undefined)}
                >
                  <X size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      </div>
    </div>
  );
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function NewRelease({ owner, repo, onDone }: { owner: string; repo: string; onDone: () => void }) {
  const qc = useQueryClient();
  const [tag, setTag] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [target, setTarget] = useState("");
  const [draft, setDraft] = useState(false);
  const [prerelease, setPrerelease] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      api.post(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`, {
        tag_name: tag.trim(),
        name: title.trim() || undefined,
        body,
        target_commitish: target.trim() || undefined,
        draft,
        prerelease,
      }),
    onSuccess: async () => {
      setTag("");
      setTitle("");
      setBody("");
      setDraft(false);
      setPrerelease(false);
      onDone();
      await qc.invalidateQueries({ queryKey: [...repoKey(owner, repo), "releases"] });
    },
  });

  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">New release</b>
      </BoxHeader>
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (tag.trim()) create.mutate();
        }}
      >
        <div className="flex flex-wrap gap-3">
          <label className="w-[160px]">
            <span className="mb-1 block text-xs font-medium text-[var(--tx)]">Tag *</span>
            <input className={input} value={tag} maxLength={200} onChange={(e) => setTag(e.target.value)} placeholder="v1.0.0" />
          </label>
          <label className="w-[160px]">
            <span className="mb-1 block text-xs font-medium text-[var(--tx)]">Target</span>
            <input className={input} value={target} maxLength={200} onChange={(e) => setTarget(e.target.value)} placeholder="default branch" />
          </label>
          <label className="min-w-[160px] flex-1">
            <span className="mb-1 block text-xs font-medium text-[var(--tx)]">Title</span>
            <input className={input} value={title} maxLength={256} onChange={(e) => setTitle(e.target.value)} placeholder="Release title" />
          </label>
        </div>
        <label>
          <span className="mb-1 block text-xs font-medium text-[var(--tx)]">Notes</span>
          <textarea className={textarea} rows={4} maxLength={65536} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What changed?" />
        </label>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--mu)]">
            <input type="checkbox" className="size-3.5 accent-[var(--ac)]" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Draft (not published, not "latest")
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--mu)]">
            <input type="checkbox" className="size-3.5 accent-[var(--ac)]" checked={prerelease} onChange={(e) => setPrerelease(e.target.checked)} /> Pre-release
          </label>
          <span className="ml-auto flex gap-1.5">
            <button type="button" className={btn} onClick={onDone}>
              Cancel
            </button>
            <button type="submit" className={btnPrimary} disabled={create.isPending || !tag.trim()}>
              Create release
            </button>
          </span>
        </div>
        {create.error && <p className="text-[var(--er)]">{create.error.message}</p>}
      </form>
    </Box>
  );
}
