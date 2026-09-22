import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { input, btnPrimary, btn } from "@/components/controls";
import { StateDot } from "@/components/issues/state-badge";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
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
    <div className="mx-auto max-w-4xl p-3.5">
      <h1 className="text-[15px] font-semibold text-[var(--tx)]">Search</h1>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const value = new FormData(e.currentTarget).get("q");
          void navigate({ to: "/search", search: { q: String(value ?? "") } as never });
        }}
      >
        <input name="q" defaultValue={q} aria-label="Search" className={input} placeholder='Search everything — try "parseConfig", "repo:acme/widgets is:open", or src:github react' />
        <button type="submit" className={btnPrimary}>
          Search
        </button>
      </form>
      <p className="mt-1.5 text-[11px] text-[var(--mu)]">
        Qualifiers: <code>repo:</code> <code>type:</code> <code>state:</code>/<code>is:</code> <code>label:</code> <code>author:</code> <code>path:</code> <code>language:</code>{" "}
        <code>src:github</code>/<code>src:here</code> — code search needs 3+ characters.
      </p>
      <Results q={q} />
    </div>
  );
}

function Results({ q }: { q: string }) {
  const res = useUniversal(q);
  if (!q.trim()) return <p className="mt-3 text-[var(--mu)]">Type something to search this instance{res.data?.remote.available === undefined ? "" : " and GitHub.com"}.</p>;
  if (res.error) return <p className="mt-3 text-[var(--er)]">{res.error.message}</p>;
  if (!res.data) return <p className="mt-3 text-[var(--mu)]">Searching…</p>;
  const d = res.data;
  const remote = d.remote;

  return (
    <div className="mt-3 flex flex-col gap-3.5">
      {remote.error && (
        <p className="rounded-[3px] border border-[var(--bd)] px-2 py-1 text-[11px] text-[var(--mu)]">{remote.error}</p>
      )}
      {remote.limited && <p className="text-[11px] text-[var(--mu)]">GitHub is rate-limited right now; showing local results.</p>}

      <Part title="Repositories" count={d.repositories.length + (remote.repositories?.length ?? 0)}>
        {d.repositories.map((r) => (
          <AppLink key={r.id} href={`/${r.owner}/${r.name}`} className="flex items-baseline gap-2 border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--hd)]">
            <span className="font-semibold text-[var(--lk)]">{r.full_name}</span>
            <Pill>{r.visibility}</Pill>
            {r.archived && <Pill>archived</Pill>}
            <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--mu)]">{r.description}</span>
            <span className="shrink-0 text-[11px] text-[var(--mu)]">★ {r.stargazers_count}</span>
          </AppLink>
        ))}
        {(remote.repositories ?? []).map((r) => (
          <a key={r.full_name} href={r.html_url} target="_blank" rel="noreferrer" className="flex items-baseline gap-2 border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--hd)]">
            <span className="font-semibold text-[var(--lk)]">{r.full_name}</span>
            <Pill>github</Pill>
            <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--mu)]">{r.description}</span>
            <span className="shrink-0 text-[11px] text-[var(--mu)]">★ {r.stars}</span>
          </a>
        ))}
      </Part>

      <Part title="Code" count={d.code.length + (remote.code?.length ?? 0)}>
        {d.code.map((c, i) => (
          <AppLink key={`${c.repository}-${c.path}-${i}`} href={`/${c.repository}/blob/HEAD/${c.path}`} className="block border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--hd)]">
            <span className="font-semibold text-[var(--tx)]">{c.path}</span>{" "}
            <span className="text-[11px] text-[var(--mu)]">
              {c.repository}
              {c.language && ` · ${c.language}`}
            </span>
            {c.fragment && <code className="mt-0.5 block truncate rounded-[3px] bg-[var(--hd)] px-1.5 py-0.5 text-[11px] text-[var(--mu)]">{c.fragment}</code>}
          </AppLink>
        ))}
        {(remote.code ?? []).map((c) => (
          <a key={c.html_url} href={c.html_url} target="_blank" rel="noreferrer" className="block border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--hd)]">
            <span className="font-semibold text-[var(--tx)]">{c.path}</span> <Pill>github</Pill>{" "}
            <span className="text-[11px] text-[var(--mu)]">{c.repository}</span>
            {c.fragment && <code className="mt-0.5 block truncate rounded-[3px] bg-[var(--hd)] px-1.5 py-0.5 text-[11px] text-[var(--mu)]">{c.fragment}</code>}
          </a>
        ))}
      </Part>

      <Part title="Issues and pull requests" count={d.issues.length + (remote.issues?.length ?? 0)}>
        {d.issues.map((i) => (
          <AppLink
            key={`${i.repo}-${i.number}`}
            href={`/${i.repo}/${i.kind === "pull" ? "pull" : "issues"}/${i.number}`}
            className="flex items-center gap-2 border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--hd)]"
          >
            <StateDot state={i.state === "open" ? "open" : "closed"} />
            <span className="min-w-0 truncate">
              <span className="font-semibold text-[var(--tx)]">{i.title}</span>{" "}
              <span className="text-[11px] text-[var(--mu)]">
                {i.repo}#{i.number}
                {i.kind === "pull" ? " (PR)" : ""}
              </span>
            </span>
          </AppLink>
        ))}
        {(remote.issues ?? []).map((i) => (
          <a key={i.html_url} href={i.html_url} target="_blank" rel="noreferrer" className="flex items-center gap-2 border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--hd)]">
            <StateDot state={i.state === "open" ? "open" : "closed"} />
            <span className="min-w-0 truncate">
              <span className="font-semibold text-[var(--tx)]">{i.title}</span> <span className="text-[11px] text-[var(--mu)]">{i.repo}#{i.number} · github</span>
            </span>
          </a>
        ))}
      </Part>

      <Part title="People and organizations" count={d.users.length + (remote.users?.length ?? 0)}>
        {d.users.map((o) => (
          <AppLink
            key={o.name}
            href={o.kind === "org" ? `/orgs/${encodeURIComponent(o.name)}` : `/${encodeURIComponent(o.name)}`}
            className="flex items-center gap-2 border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--hd)]"
          >
            <span className="font-semibold text-[var(--lk)]">{o.name}</span>
            <span className="text-[11px] text-[var(--mu)]">{o.kind}</span>
          </AppLink>
        ))}
        {(remote.users ?? []).map((o) => (
          <a key={o.html_url} href={o.html_url} target="_blank" rel="noreferrer" className="flex items-center gap-2 border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--hd)]">
            <span className="font-semibold text-[var(--lk)]">{o.name}</span>
            <span className="text-[11px] text-[var(--mu)]">{o.kind} · github</span>
          </a>
        ))}
      </Part>
    </div>
  );
}

function Part({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">{title}</b>
        <span className={cn("ml-auto text-[11px]", count === 0 ? "text-[var(--mu)]" : "text-[var(--ac)]")}>{count === 0 ? "no matches" : count}</span>
      </BoxHeader>
      {children}
    </Box>
  );
}
