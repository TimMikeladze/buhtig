import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, Globe, Lock, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Repo, Org } from "@/lib/types";
import { Avatar } from "@/components/avatar";
import { btn, btnPrimary, input, textarea } from "@/components/controls";
import { selectClass } from "@/components/org/org-header";
import { PageHeader } from "@/components/page-header";
import { container } from "@/components/repo/repo-bar";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/new")({
  component: NewRepoPage,
});

type Visibility = "private" | "internal" | "public";

const VISIBILITY: { id: Visibility; label: string; icon: LucideIcon; hint: string }[] = [
  { id: "private", label: "Private", icon: Lock, hint: "Only you and people you grant access." },
  { id: "internal", label: "Internal", icon: Users, hint: "Anyone signed in to this instance can read it." },
  { id: "public", label: "Public", icon: Globe, hint: "Anyone, signed in or not, can read and clone it." },
];

const label = "mb-1.5 block text-[13px] font-semibold text-[var(--tx)]";

function NewRepoPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = Route.useRouteContext();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<Visibility>("private");
  /** Empty for yourself, otherwise the org's name. */
  const [orgName, setOrgName] = useState("");

  const { data: orgs } = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api.get<Org[]>("/orgs"),
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const body = { name, description: description || undefined, visibility };
      if (orgName) return api.post<Repo>(`/orgs/${encodeURIComponent(orgName)}/repos`, body);
      return api.post<Repo>("/user/repos", body);
    },
    onSuccess: (repo) => {
      queryClient.invalidateQueries({ queryKey: ["repos"] });
      void navigate({ to: `/${repo.owner}/${repo.name}` });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  const errorMessage = createMutation.error instanceof ApiError ? createMutation.error.message : "Failed to create repository";
  const ownerName = orgName || user.username;

  return (
    <>
      <PageHeader title="Create a new repository" description="A repository holds a project's files and its history. Push to it over HTTP." />
      <div className={cn(container, "py-8")}>
        <form onSubmit={handleSubmit} className="mx-auto max-w-2xl overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]">
          <div className="space-y-6 p-6">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="owner" className={label}>
                  Owner
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2">
                    <Avatar username={ownerName} size={18} square={!!orgName} />
                  </span>
                  <select id="owner" value={orgName} onChange={(e) => setOrgName(e.target.value)} disabled={createMutation.isPending} className={cn(selectClass, "min-w-[180px] pl-8")}>
                    <option value="">{user.username}</option>
                    {(orgs ?? []).map((org) => (
                      <option key={org.id} value={org.name}>
                        {org.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <span className="hidden pb-1 text-xl text-[var(--bd2)] sm:inline">/</span>
              <div className="min-w-0 flex-1 basis-[200px]">
                <label htmlFor="name" className={label}>
                  Repository name <span className="text-[var(--er)]">*</span>
                </label>
                <input
                  id="name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="hello"
                  disabled={createMutation.isPending}
                  className={input}
                  autoFocus
                  required
                />
              </div>
            </div>
            {name && (
              <p className="-mt-3 text-xs text-[var(--mu)]">
                Clone URL: <code className="text-[var(--tx)]">{`${window.location.origin}/${ownerName}/${name}.git`}</code>
              </p>
            )}

            <div>
              <label htmlFor="description" className={label}>
                Description <span className="font-normal text-[var(--mu)]">(optional)</span>
              </label>
              <textarea
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="A brief description of the repository"
                disabled={createMutation.isPending}
                rows={2}
                className={cn(textarea, "min-h-[72px]")}
              />
            </div>

            <fieldset>
              <legend className={label}>Visibility</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {VISIBILITY.map((v) => {
                  const on = visibility === v.id;
                  return (
                    <label
                      key={v.id}
                      className={cn(
                        "flex cursor-pointer flex-col gap-1 rounded-lg border p-3 transition-colors",
                        on ? "border-[var(--ac)] bg-[var(--acb)] ring-1 ring-[var(--ac)]" : "border-[var(--bd2)] hover:bg-[var(--hd)]",
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <input type="radio" name="visibility" value={v.id} checked={on} onChange={() => setVisibility(v.id)} disabled={createMutation.isPending} className="sr-only" />
                        <v.icon size={15} className={on ? "text-[var(--ac)]" : "text-[var(--mu)]"} />
                        <span className="font-semibold text-[var(--tx)]">{v.label}</span>
                      </span>
                      <span className="text-xs text-[var(--mu)]">{v.hint}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {createMutation.isError && (
              <div className="rounded-md border border-[color-mix(in_srgb,var(--er)_40%,var(--bd))] bg-[color-mix(in_srgb,var(--er)_8%,transparent)] px-3 py-2 text-[13px] text-[var(--er)]" role="alert">
                {errorMessage}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--bd)] bg-[var(--hd)] px-6 py-3">
            {orgName && (
              <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-[var(--mu)]">
                <Building2 size={13} /> Owned by {orgName}
              </span>
            )}
            <button type="button" onClick={() => navigate({ to: "/" })} disabled={createMutation.isPending} className={btn}>
              Cancel
            </button>
            <button type="submit" disabled={createMutation.isPending || !name} className={btnPrimary}>
              {createMutation.isPending ? "Creating…" : "Create repository"}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
