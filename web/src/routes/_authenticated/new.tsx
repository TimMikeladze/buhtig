import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Repo, Org } from "@/lib/types";
import { PageHeader } from "@/components/page-header";

export const Route = createFileRoute("/_authenticated/new")({
  component: NewRepoPage,
});

function NewRepoPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = Route.useRouteContext();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "internal" | "public">("private");
  const [owner, setOwner] = useState<"user" | "org">("user");
  const [orgId, setOrgId] = useState<number>();

  const { data: orgs } = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api.get<Org[]>("/orgs"),
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      if (owner === "org" && !orgId) {
        throw new ApiError(400, "validation_error", "Please select an organization");
      }
      const body = { name, description: description || undefined, visibility };
      if (owner === "org" && orgId) {
        const orgName = orgs?.find((o) => String(o.id) === String(orgId))?.name;
        return api.post<Repo>(`/orgs/${orgName}/repos`, body);
      } else {
        return api.post<Repo>("/user/repos", body);
      }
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

  const getErrorMessage = () => {
    if (createMutation.error instanceof ApiError) {
      return createMutation.error.message;
    }
    return "Failed to create repository";
  };

  return (
    <>
      <PageHeader title="New repository" />
      <div className="max-w-2xl mx-auto p-3.5">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <fieldset>
              <legend className="block text-xs font-semibold text-[var(--tx)] mb-2">Owner</legend>
              <div className="flex gap-3">
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="radio"
                    name="owner"
                    value="user"
                    checked={owner === "user"}
                    onChange={(e) => {
                      setOwner(e.target.value as "user" | "org");
                      setOrgId(undefined);
                    }}
                    disabled={createMutation.isPending}
                  />
                  <span className="text-[var(--tx)]">{user.username}</span>
                </label>
                {orgs && orgs.length > 0 && (
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="radio"
                      name="owner"
                      value="org"
                      checked={owner === "org"}
                      onChange={() => setOwner("org")}
                      disabled={createMutation.isPending}
                    />
                    <span className="text-[var(--tx)]">Organization</span>
                  </label>
                )}
              </div>
            </fieldset>
            {owner === "org" && orgs && orgs.length > 0 && (
              <select
                value={orgId || ""}
                onChange={(e) => setOrgId(Number(e.target.value))}
                disabled={createMutation.isPending}
                className="mt-2 w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
              >
                <option value="">Select an organization</option>
                {orgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div>
            <label htmlFor="name" className="block text-xs font-semibold text-[var(--tx)] mb-1">
              Repository name
            </label>
            <input
              id="name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="hello"
              disabled={createMutation.isPending}
              className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
              required
            />
          </div>

          <div>
            <label htmlFor="description" className="block text-xs font-semibold text-[var(--tx)] mb-1">
              Description
            </label>
            <textarea
              id="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="A brief description of the repository"
              disabled={createMutation.isPending}
              rows={3}
              className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
            />
          </div>

          <div>
            <label htmlFor="visibility" className="block text-xs font-semibold text-[var(--tx)] mb-1">
              Visibility
            </label>
            <select
              id="visibility"
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as "private" | "internal" | "public")}
              disabled={createMutation.isPending}
              className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
            >
              <option value="private">Private</option>
              <option value="internal">Internal</option>
              <option value="public">Public</option>
            </select>
          </div>

          {createMutation.isError && (
            <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded" role="alert">
              {getErrorMessage()}
            </div>
          )}

          <div className="flex gap-2 pt-4">
            <button
              type="submit"
              disabled={createMutation.isPending || !name || (owner === "org" && !orgId)}
              className="px-4 py-2 text-xs font-semibold bg-[var(--ac)] text-[var(--bg)] rounded hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              {createMutation.isPending ? "Creating..." : "Create repository"}
            </button>
            <button
              type="button"
              onClick={() => navigate({ to: "/" })}
              disabled={createMutation.isPending}
              className="px-4 py-2 text-xs font-semibold border border-[var(--bd)] text-[var(--tx)] rounded hover:bg-[var(--hd)] disabled:opacity-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
