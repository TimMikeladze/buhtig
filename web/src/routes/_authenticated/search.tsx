import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { BookMarked, CircleDot, FileCode2, Lock, Search, SearchX, Star, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { input, btnPrimary } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { GithubMark } from "@/components/github-mark";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { container } from "@/components/repo/repo-bar";
import { StateIcon } from "@/components/state-icon";
import { api } from "@/lib/api";
import type { Repo } from "@/lib/types";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/search")({
  validateSearch: (s: Record<string, unknown>) => ({ q: typeof s.q === "string" ? s.q : "" }),
  component: SearchPage,
});

interface UniversalResult {
  q: string;
  total_count: number;
  repositories: (Repo & { source: string })[];
  issues: { repo: string; number: number; kind: "issue" | "pull"; title: string; state: string }[];
  code: { repository: string; path: string; language: string; fragment: string }[];
  users: { name: string; kind: "user" | "org" }[];
  remote: {
    available?: boolean;
    limited?: boolean;
    error?: string;
    note?: string;
    repositories?: { full_name: string; description: string; html_url: string; stars: number; visibility: string }[];
    issues?: { repo: string; number: number; title: string; state: string; html_url: string }[];
    code?: { repository: string; path: string; html_url: string; fragment: string }[];
    users?: { name: string; kind: "user" | "org"; html_url: string }[];
  };
}

function useUniversal(q: string) {
  return useQuery({
    queryKey: ["search", "universal", q],
    queryFn: () => api.get<UniversalResult>("/search", { query: { q } }),
    enabled: q.trim().length > 0,
  });
}

function SearchPage() {
  const { q } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <>
      <div className="border-b border-[var(--bd)] bg-[var(--pn)]">
        <div className={cn(container, "max-w-[960px] py-6")}>
          <h1 className="text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">Search</h1>
          <form
            className="mt-3 flex gap-2"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get("q");
              void navigate({ to: "/search", search: { q: String(value ?? "") } as never });
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--mu)]" />
              <input
                key={q}
                name="q"
                defaultValue={q}
                autoFocus={!q}
                aria-label="Search"
                className={cn(input, "h-10 pl-9 text-[14px]")}
                placeholder='Try "parseConfig", "repo:acme/widgets is:open", or src:github react'
              />
            </div>
            <button type="submit" className={cn(btnPrimary, "h-10 px-4")}>
              Search
            </button>
          </form>
          <p className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--mu)]">
            <span className="mr-0.5">Qualifiers</span>
            {["repo:", "type:", "state:", "is:", "label:", "author:", "path:", "language:", "src:github", "src:here"].map((k) => (
              <code key={k} className="rounded border border-[var(--bd)] bg-[var(--hd)] px-1.5 py-px text-[11px] text-[var(--tx)]">
                {k}
              </code>
            ))}
            <span className="ml-0.5">· code search needs 3+ characters</span>
          </p>
        </div>
      </div>
      <div className={cn(container, "max-w-[960px] py-6")}>
        <Results q={q} />
      </div>
    </>
  );
}

const row = "flex items-center gap-3 border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0 hover:bg-[var(--hd)]";

function Results({ q }: { q: string }) {
  const res = useUniversal(q);
  if (!q.trim()) return <EmptyState icon={Search} title="Search this instance" description={`Repositories, code, issues, pull requests and people${res.data?.remote.available === undefined ? "" : ", plus GitHub.com"}.`} />;
  if (res.error) return <p className="text-[var(--er)]">{res.error.message}</p>;
  if (!res.data) return <p className="text-[var(--mu)]">Searching…</p>;
  const d = res.data;
  const remote = d.remote;
  const counts = {
    repos: d.repositories.length + (remote.repositories?.length ?? 0),
    code: d.code.length + (remote.code?.length ?? 0),
    issues: d.issues.length + (remote.issues?.length ?? 0),
    users: d.users.length + (remote.users?.length ?? 0),
  };
  const none = counts.repos + counts.code + counts.issues + counts.users === 0;

  return (
    <div className="flex flex-col">
      {remote.error && <p className="mb-4 rounded-md border border-[var(--bd)] bg-[var(--hd)] px-3 py-2 text-xs text-[var(--mu)]">{remote.error}</p>}
      {remote.limited && <p className="mb-4 text-xs text-[var(--mu)]">GitHub is rate-limited right now; showing local results.</p>}
      {none && <EmptyState icon={SearchX} title={`Nothing matches “${q}”`} description="Try fewer words, or a qualifier like repo: or type:." />}

      {counts.repos > 0 && (
        <Part title="Repositories" icon={BookMarked} count={counts.repos}>
          {d.repositories.map((r) => (
            <AppLink key={r.id} href={`/${r.owner}/${r.name}`} className={row}>
              {r.visibility === "private" ? <Lock size={16} className="shrink-0 text-[var(--mu)]" /> : <BookMarked size={16} className="shrink-0 text-[var(--mu)]" />}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-semibold text-[var(--lk)]">{r.full_name}</span>
                  <Pill className="capitalize">{r.visibility}</Pill>
                  {r.archived && <Pill>Archived</Pill>}
                </span>
                {r.description && <span className="mt-0.5 block truncate text-xs text-[var(--mu)]">{r.description}</span>}
              </span>
              <Stars n={r.stargazers_count} />
            </AppLink>
          ))}
          {(remote.repositories ?? []).map((r) => (
            <a key={r.full_name} href={r.html_url} target="_blank" rel="noreferrer" className={row}>
              <span className="shrink-0 text-[var(--mu)]"><GithubMark size={16} /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-semibold text-[var(--lk)]">{r.full_name}</span>
                  <Pill>GitHub</Pill>
                </span>
                {r.description && <span className="mt-0.5 block truncate text-xs text-[var(--mu)]">{r.description}</span>}
              </span>
              <Stars n={r.stars} />
            </a>
          ))}
        </Part>
      )}

      {counts.code > 0 && (
        <Part title="Code" icon={FileCode2} count={counts.code}>
          {d.code.map((c, i) => (
            <AppLink key={`${c.repository}-${c.path}-${i}`} href={`/${c.repository}/blob/HEAD/${c.path}`} className="block border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0 hover:bg-[var(--hd)]">
              <span className="flex min-w-0 items-center gap-2 text-[13px]">
                <FileCode2 size={15} className="shrink-0 text-[var(--mu)]" />
                <span className="truncate text-[var(--mu)]">{c.repository}</span>
                <span className="text-[var(--bd2)]">/</span>
                <span className="mono truncate font-medium text-[var(--tx)]">{c.path}</span>
                {c.language && <Pill className="ml-auto shrink-0">{c.language}</Pill>}
              </span>
              {c.fragment && <code className="mt-1.5 block truncate rounded-md border border-[var(--bd)] bg-[var(--hd)] px-2.5 py-1.5 text-xs text-[var(--tx)]">{c.fragment}</code>}
            </AppLink>
          ))}
          {(remote.code ?? []).map((c) => (
            <a key={c.html_url} href={c.html_url} target="_blank" rel="noreferrer" className="block border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0 hover:bg-[var(--hd)]">
              <span className="flex min-w-0 items-center gap-2 text-[13px]">
                <span className="shrink-0 text-[var(--mu)]"><GithubMark size={15} /></span>
                <span className="truncate text-[var(--mu)]">{c.repository}</span>
                <span className="text-[var(--bd2)]">/</span>
                <span className="mono truncate font-medium text-[var(--tx)]">{c.path}</span>
                <Pill className="ml-auto shrink-0">GitHub</Pill>
              </span>
              {c.fragment && <code className="mt-1.5 block truncate rounded-md border border-[var(--bd)] bg-[var(--hd)] px-2.5 py-1.5 text-xs text-[var(--tx)]">{c.fragment}</code>}
            </a>
          ))}
        </Part>
      )}

      {counts.issues > 0 && (
        <Part title="Issues and pull requests" icon={CircleDot} count={counts.issues}>
          {d.issues.map((i) => (
            <AppLink key={`${i.repo}-${i.number}`} href={`/${i.repo}/${i.kind === "pull" ? "pull" : "issues"}/${i.number}`} className={row}>
              <StateIcon kind={i.kind === "pull" ? (i.state === "open" ? "pr-open" : "pr-closed") : i.state === "open" ? "issue-open" : "issue-closed"} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-[var(--tx)]">{i.title}</span>
                <span className="mt-0.5 block truncate text-xs text-[var(--mu)]">
                  {i.repo} <span className="mono">#{i.number}</span>
                </span>
              </span>
            </AppLink>
          ))}
          {(remote.issues ?? []).map((i) => (
            <a key={i.html_url} href={i.html_url} target="_blank" rel="noreferrer" className={row}>
              <StateIcon kind={i.state === "open" ? "issue-open" : "issue-closed"} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-[var(--tx)]">{i.title}</span>
                <span className="mt-0.5 block truncate text-xs text-[var(--mu)]">
                  {i.repo} <span className="mono">#{i.number}</span> · GitHub
                </span>
              </span>
            </a>
          ))}
        </Part>
      )}

      {counts.users > 0 && (
        <Part title="People and organizations" icon={Users} count={counts.users}>
          {d.users.map((o) => (
            <AppLink key={o.name} href={`/${encodeURIComponent(o.name)}`} className={row}>
              <Avatar username={o.name} size={24} square={o.kind === "org"} />
              <span className="font-semibold text-[var(--lk)]">{o.name}</span>
              <span className="text-xs text-[var(--mu)]">{o.kind === "org" ? "Organization" : "User"}</span>
            </AppLink>
          ))}
          {(remote.users ?? []).map((o) => (
            <a key={o.html_url} href={o.html_url} target="_blank" rel="noreferrer" className={row}>
              <Avatar username={o.name} size={24} square={o.kind === "org"} />
              <span className="font-semibold text-[var(--lk)]">{o.name}</span>
              <span className="text-xs text-[var(--mu)]">{o.kind === "org" ? "Organization" : "User"} · GitHub</span>
            </a>
          ))}
        </Part>
      )}
    </div>
  );
}

function Stars({ n }: { n: number }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-[var(--mu)]">
      <Star size={13} /> {n}
    </span>
  );
}

function Part({ title, icon: Icon, count, children }: { title: string; icon: LucideIcon; count: number; children: React.ReactNode }) {
  return (
    <Box>
      <BoxHeader>
        <Icon size={15} />
        <b className="font-semibold text-[var(--tx)]">{title}</b>
        <span className="ml-auto rounded-full bg-[var(--hv)] px-1.5 text-[11px] font-medium leading-[18px]">{count}</span>
      </BoxHeader>
      {children}
    </Box>
  );
}
