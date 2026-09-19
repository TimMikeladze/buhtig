import { createFileRoute } from "@tanstack/react-router";
import { MemberList } from "@/components/org/member-list";
import { Denied, OrgScreen } from "@/components/org/org-screen";
import { useOrgMembers } from "@/components/org/use-org";
import { ApiError } from "@/lib/api";

export const Route = createFileRoute("/_authenticated/orgs/$org/people")({
  component: PeoplePage,
});

function PeoplePage() {
  const { org } = Route.useParams();
  const { user } = Route.useRouteContext();
  return (
    <OrgScreen org={org} me={user.username} active="people">
      {() => <People org={org} me={user.username} />}
    </OrgScreen>
  );
}

function People({ org, me }: { org: string; me: string }) {
  const members = useOrgMembers(org);
  if (members.error instanceof ApiError && members.error.status === 403) return <Denied>Only members of {org} can see its people.</Denied>;
  if (members.error) return <p className="text-[var(--er)]">{members.error.message}</p>;
  if (!members.data) return <p className="text-[var(--mu)]">Loading…</p>;
  return <MemberList org={org} members={members.data} me={me} canManage={false} />;
}
