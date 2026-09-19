import type { ReactNode } from "react";
import { NotFound } from "@/components/not-found";
import { ApiError } from "@/lib/api";
import type { Org } from "@/lib/types";
import { OrgBody, OrgHeader, type OrgTab } from "./org-header";
import { useOrg } from "./use-org";

interface OrgScreenProps {
  org: string;
  me: string;
  active: OrgTab;
  children: (org: Org) => ReactNode;
}

/** An org sub-screen: 404 for an unknown org, the org header, then the body. */
export function OrgScreen({ org: name, me, active, children }: OrgScreenProps) {
  const { data, error } = useOrg(name);
  if (error instanceof ApiError && error.isNotFound) return <NotFound />;
  if (error) return <p className="p-3.5 text-[var(--er)]">{error.message}</p>;
  if (!data) return <p className="p-3.5 text-[var(--mu)]">Loading…</p>;
  return (
    <>
      <OrgHeader org={data.name} description={data.description} active={active} me={me} />
      <OrgBody>{children(data)}</OrgBody>
    </>
  );
}

/** Shown where the server said 403: the caller isn't allowed this screen. */
export function Denied({ children }: { children: ReactNode }) {
  return <p className="border border-[var(--bd)] bg-[var(--pn)] px-2.5 py-3 text-[var(--mu)]">{children}</p>;
}
