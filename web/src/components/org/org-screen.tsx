import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { NotFound } from "@/components/not-found";
import { container } from "@/components/repo/repo-bar";
import { ApiError } from "@/lib/api";
import type { Org } from "@/lib/types";
import { cn } from "@/lib/utils";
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
  if (error) return <p className={cn(container, "py-6 text-[var(--er)]")}>{error.message}</p>;
  if (!data) return <p className={cn(container, "py-6 text-[var(--mu)]")}>Loading…</p>;
  return (
    <>
      <OrgHeader org={data.name} description={data.description} active={active} me={me} />
      <OrgBody>{children(data)}</OrgBody>
    </>
  );
}

/** Shown where the server said 403: the caller isn't allowed this screen. */
export function Denied({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-[var(--bd)] bg-[var(--pn)] px-4 py-4 text-[var(--mu)]">
      <Lock size={16} className="shrink-0" />
      <p>{children}</p>
    </div>
  );
}
