import { repoKey } from "@/components/repo/use-repo";

export const hooksKey = (owner: string, repo: string) => [...repoKey(owner, repo), "hooks"] as const;
