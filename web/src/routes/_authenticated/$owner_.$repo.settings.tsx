import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { SettingsLayout } from "@/components/settings/settings-layout";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/settings")({
  component: SettingsFrame,
});

function SettingsFrame() {
  const { owner, repo } = Route.useParams();
  const { pathname } = useLocation();
  return (
    <SettingsLayout owner={owner} repo={repo} pathname={pathname}>
      <Outlet />
    </SettingsLayout>
  );
}
