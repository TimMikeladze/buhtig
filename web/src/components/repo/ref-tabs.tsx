import { GitBranch, Tag } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { segment, segmented } from "@/components/controls";

/** Branches | Tags toggle at the top of either list. */
export function RefTabs({ owner, repo, active }: { owner: string; repo: string; active: "branches" | "tags" }) {
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  return (
    <div className={segmented} role="group" aria-label="Branches or tags">
      <AppLink href={`${base}/branches`} aria-pressed={active === "branches"} className={segment}>
        <GitBranch size={13} /> Branches
      </AppLink>
      <AppLink href={`${base}/tags`} aria-pressed={active === "tags"} className={segment}>
        <Tag size={13} /> Tags
      </AppLink>
    </div>
  );
}
