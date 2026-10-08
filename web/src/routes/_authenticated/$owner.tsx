import { createFileRoute } from "@tanstack/react-router";
import { BookMarked, Search } from "lucide-react";
import { useState } from "react";
import { input } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { NotFound } from "@/components/not-found";
import { Header, OrgBody, OrgHeader, Tab } from "@/components/org/org-header";
import { RepoCard } from "@/components/org/repo-card";
import { useOrgRepos, useOwner, useUserRepos } from "@/components/org/use-org";
import { container } from "@/components/repo/repo-bar";
import { ApiError } from "@/lib/api";
import type { Repo } from "@/lib/types";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/$owner")({
  component: OwnerPage,
});

/** `/:owner`: a user or an org, with the repositories the caller can read. */
function OwnerPage() {
  const { owner: name } = Route.useParams();
  const { user: me } = Route.useRouteContext();
  const owner = useOwner(name);

  if (owner.error instanceof ApiError && owner.error.isNotFound) return <NotFound />;
  if (owner.error) return <p className={cn(container, "py-6 text-[var(--er)]")}>{owner.error.message}</p>;
  if (!owner.data) return <p className={cn(container, "py-6 text-[var(--mu)]")}>Loading…</p>;

  if (owner.data.kind === "org") {
    const org = owner.data.org;
    return (
      <>
        <OrgHeader org={org.name} description={org.description} active="repos" me={me.username} />
        <OrgBody>
          <OrgRepos org={org.name} />
        </OrgBody>
      </>
    );
  }
  const user = owner.data.user;
  return (
    <>
      <Header title={user.username} kind="user" avatar={user.username}>
        <Tab href={`/${encodeURIComponent(user.username)}`} on icon={BookMarked}>
          Repositories
        </Tab>
      </Header>
      <OrgBody>
        <UserRepos name={user.username} />
      </OrgBody>
    </>
  );
}

function OrgRepos({ org }: { org: string }) {
  const repos = useOrgRepos(org);
  return <RepoGrid repos={repos.data} error={repos.error?.message} />;
}

function UserRepos({ name }: { name: string }) {
  const repos = useUserRepos(name);
  return <RepoGrid repos={repos.data} error={repos.error?.message} />;
}

/** The owner's repositories as cards, with a name filter. */
function RepoGrid({ repos, error }: { repos: Repo[] | undefined; error?: string }) {
  const [filter, setFilter] = useState("");
  if (error) return <p className="text-[var(--er)]">{error}</p>;
  if (!repos) return <p className="text-[var(--mu)]">Loading…</p>;
  if (repos.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-[var(--bd2)]">
        <EmptyState icon={BookMarked} title="No repositories" description="There are no repositories here that you can see." />
      </div>
    );
  }
  const q = filter.trim().toLowerCase();
  const shown = repos.filter((r) => !q || r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[var(--mu)]" />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a repository…" aria-label="Find a repository" className={cn(input, "pl-8")} />
        </div>
        <span className="ml-auto text-[13px] text-[var(--mu)]">
          {shown.length} {shown.length === 1 ? "repository" : "repositories"}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="py-8 text-center text-[var(--mu)]">No repositories match “{filter}”.</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {shown.map((r) => (
            <RepoCard key={r.id} repo={r} />
          ))}
        </div>
      )}
    </>
  );
}
