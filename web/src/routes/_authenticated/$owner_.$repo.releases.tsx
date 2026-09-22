import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btn, btnPrimary, input, textarea } from "@/components/controls";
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
        <span className="ml-auto" />
        <AppLink href={`${base}/tags`} className="inline-flex h-[22px] items-center px-1 text-[var(--mu)] hover:text-[var(--tx)]">
          Tags
        </AppLink>
        {canEdit && (
          <button type="button" className={btnPrimary} onClick={() => setShowNew((s) => !s)}>
            New release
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
            <p className="px-2.5 py-2 text-[var(--er)]">{list.error.message}</p>
          ) : !list.data ? (
            <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
          ) : list.data.length === 0 ? (
            <p className="px-2.5 py-3 text-[var(--mu)]">No releases yet.</p>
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
    <div className="border-b border-[var(--bd)] px-2.5 py-2 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <b className="font-semibold text-[var(--tx)]">{release.name}</b>
        <code className="rounded-[3px] border border-[var(--bd)] px-1 text-[11px] text-[var(--mu)]">{release.tag_name}</code>
        {release.draft && <Pill>draft</Pill>}
        {release.prerelease && <Pill>pre-release</Pill>}
        <span className="text-[11px] text-[var(--mu)]">
          {release.creator ?? "ghost"} {release.published_at ? "released" : "created"}{" "}
          <RelativeTime date={release.published_at ?? release.created_at} />
        </span>
        {canEdit && (
          <span className="ml-auto flex gap-1.5">
            {release.draft && (
              <button type="button" className={btn} disabled={publish.isPending} onClick={() => publish.mutate({ draft: false })}>
                Publish
              </button>
            )}
            <label className={btn}>
              {uploading ? "Uploading…" : "Upload asset"}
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
              className={btn}
              disabled={del.isPending}
              onClick={() => {
                if (confirm(`Delete release ${release.tag_name}? (The git tag stays.)`)) del.mutate();
              }}
            >
              Delete
            </button>
          </span>
        )}
      </div>
      {release.body && <p className="mt-1 whitespace-pre-wrap text-[12px] text-[var(--mu)] [overflow-wrap:anywhere]">{release.body}</p>}
      {release.assets.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-2">
          {release.assets.map((a) => (
            <li key={a.id} className="flex items-center gap-1 rounded-[3px] border border-[var(--bd)] px-1.5 py-px text-[11px]">
              <a href={`/api/v1${repoPath(owner, repo, `/releases/assets/${a.id}`)}`} className="text-[var(--lk)] hover:underline" download={a.name}>
                {a.name}
              </a>
              <span className="text-[var(--mu)]">{a.size} B</span>
              {canEdit && (
                <button
                  type="button"
                  aria-label={`Delete ${a.name}`}
                  className="text-[var(--er)]"
                  onClick={() => void api.delete(repoPath(owner, repo, `/releases/assets/${a.id}`)).then(invalidate).catch(() => undefined)}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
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
    <Box className="mb-3.5">
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">New release</b>
      </BoxHeader>
      <form
        className="flex flex-col gap-2.5 p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (tag.trim()) create.mutate();
        }}
      >
        <div className="flex flex-wrap gap-2.5">
          <label className="w-[160px]">
            <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Tag *</span>
            <input className={input} value={tag} maxLength={200} onChange={(e) => setTag(e.target.value)} placeholder="v1.0.0" />
          </label>
          <label className="w-[160px]">
            <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Target</span>
            <input className={input} value={target} maxLength={200} onChange={(e) => setTarget(e.target.value)} placeholder="default branch" />
          </label>
          <label className="min-w-[160px] flex-1">
            <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Title</span>
            <input className={input} value={title} maxLength={256} onChange={(e) => setTitle(e.target.value)} placeholder="Release title" />
          </label>
        </div>
        <label>
          <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Notes</span>
          <textarea className={textarea} rows={4} maxLength={65536} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What changed?" />
        </label>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-1.5 text-[12px] text-[var(--mu)]">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Draft (not published, not "latest")
          </label>
          <label className="flex items-center gap-1.5 text-[12px] text-[var(--mu)]">
            <input type="checkbox" checked={prerelease} onChange={(e) => setPrerelease(e.target.checked)} /> Pre-release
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
