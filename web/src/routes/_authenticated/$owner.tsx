import { createFileRoute } from "@tanstack/react-router";
import { AppLink, repoHref } from "@/components/app-link";
import { NotFound } from "@/components/not-found";
import { Header, OrgBody, OrgHeader, Tab } from "@/components/org/org-header";
import { useOrgRepos, useOwner, useUserRepos } from "@/components/org/use-org";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import { ApiError } from "@/lib/api";
import type { Repo } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner")({
  component: OwnerPage,
});

/** `/:owner`: a user or an org, with the repositories the caller can read. */
function OwnerPage() {
  const { owner: name } = Route.useParams();
  const { user: me } = Route.useRouteContext();
  const owner = useOwner(name);

  if (owner.error instanceof ApiError && owner.error.isNotFound) return <NotFound />;
  if (owner.error) return <p className="p-3.5 text-[var(--er)]">{owner.error.message}</p>;
  if (!owner.data) return <p className="p-3.5 text-[var(--mu)]">Loading…</p>;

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
        <Tab href={`/${encodeURIComponent(user.username)}`} on>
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
  return <RepoBox repos={repos.data} error={repos.error?.message} empty="No repositories you can see." />;
}

function UserRepos({ name }: { name: string }) {
  const repos = useUserRepos(name);
  return <RepoBox repos={repos.data} error={repos.error?.message} empty="No repositories you can see." />;
}

function RepoBox({ repos, error, empty }: { repos: Repo[] | undefined; error?: string; empty: string }) {
  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Repositories</b>
        {repos && <Pill>{repos.length}</Pill>}
      </BoxHeader>
      {error ? (
        <p className="px-2.5 py-2 text-[var(--er)]">{error}</p>
      ) : !repos ? (
        <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
      ) : repos.length === 0 ? (
        <p className="px-2.5 py-3 text-[var(--mu)]">{empty}</p>
      ) : (
        repos.map((r) => (
          <AppLink key={r.id} href={repoHref(r.owner, r.name)} className="flex min-h-6 items-center gap-3 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 hover:bg-[var(--hd)]">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold text-[var(--lk)]">{r.name}</span>
              {r.description && <span className="text-[var(--mu)]"> {r.description}</span>}
            </span>
            <Pill className="shrink-0">{r.visibility}</Pill>
            <RelativeTime date={r.created_at} className="hidden w-[90px] text-right text-[11px] text-[var(--mu)] sm:block" />
          </AppLink>
        ))
      )}
    </Box>
  );
}
