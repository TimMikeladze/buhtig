import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Org } from "@/lib/types";
import { PageHeader } from "@/components/page-header";

export const Route = createFileRoute("/_authenticated/orgs/new")({
  component: NewOrgPage,
});

function NewOrgPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  const createMutation = useMutation({
    mutationFn: () =>
      api.post<Org>("/orgs", {
        name,
        description: description || undefined,
      }),
    onSuccess: (org) => {
      queryClient.invalidateQueries({ queryKey: ["orgs"] });
      void navigate({ to: `/${org.name}` });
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
    return "Failed to create organization";
  };

  return (
    <>
      <PageHeader title="New organization" />
      <div className="max-w-2xl mx-auto p-3.5">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="name" className="block text-xs font-semibold text-[var(--tx)] mb-1">
              Organization name
            </label>
            <input
              id="name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="acme"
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
              placeholder="A brief description of the organization"
              disabled={createMutation.isPending}
              rows={3}
              className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
            />
          </div>

          {createMutation.isError && (
            <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded" role="alert">
              {getErrorMessage()}
            </div>
          )}

          <div className="flex gap-2 pt-4">
            <button
              type="submit"
              disabled={createMutation.isPending || !name}
              className="px-4 py-2 text-xs font-semibold bg-[var(--ac)] text-[var(--bg)] rounded hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              {createMutation.isPending ? "Creating..." : "Create organization"}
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
