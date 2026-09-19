import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Repo, Org } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { RelativeTime } from "@/components/relative-time";

export const Route = createFileRoute("/_authenticated/")({
  component: Dashboard,
});

function Dashboard() {
  const { data: repos, isError: reposError } = useQuery({
    queryKey: ["repos"],
    queryFn: () => api.get<Repo[]>("/user/repos"),
  });

  const { data: orgs, isError: orgsError } = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api.get<Org[]>("/orgs"),
  });

  return (
    <>
      <PageHeader title="Your repositories" />
      <div className="p-3.5 space-y-6">
        {reposError ? (
          <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded">
            Failed to load repositories
          </div>
        ) : repos && repos.length > 0 ? (
          <div className="space-y-px border border-[var(--bd)] rounded-sm overflow-hidden">
            {repos.map((repo) => (
              <a
                key={repo.id}
                href={`/${repo.owner}/${repo.name}`}
                className="flex items-center justify-between px-3 py-2 hover:bg-[var(--hd)] border-b border-[var(--bd)] last:border-b-0 text-xs transition-colors text-inherit no-underline"
              >
                <div>
                  <div className="text-[var(--tx)] font-semibold">{repo.full_name}</div>
                  {repo.description && <div className="text-[var(--mu)] mt-1">{repo.description}</div>}
                </div>
                <div className="text-[var(--mu)] text-xs whitespace-nowrap ml-4">
                  <RelativeTime date={repo.created_at} />
                </div>
              </a>
            ))}
          </div>
        ) : (
          <EmptyState
            title="No repositories yet"
            description="Create a repository to get started"
            action={<Link to="/new" className="text-xs text-[var(--ac)] hover:underline font-semibold">New repository</Link>}
          />
        )}

        {orgs && orgs.length > 0 && (
          <>
            <div className="border-t border-[var(--bd)] pt-6">
              <h2 className="text-xs font-semibold text-[var(--tx)] uppercase mb-3">Your organizations</h2>
              {orgsError ? (
                <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded">
                  Failed to load organizations
                </div>
              ) : (
                <div className="space-y-px border border-[var(--bd)] rounded-sm overflow-hidden">
                  {orgs.map((org) => (
                    <a
                      key={org.id}
                      href={`/${org.name}`}
                      className="flex items-center justify-between px-3 py-2 hover:bg-[var(--hd)] border-b border-[var(--bd)] last:border-b-0 text-xs transition-colors text-inherit no-underline"
                    >
                      <div className="text-[var(--tx)] font-semibold">{org.name}</div>
                      <div className="text-[var(--mu)] text-xs">
                        <RelativeTime date={org.created_at} />
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
