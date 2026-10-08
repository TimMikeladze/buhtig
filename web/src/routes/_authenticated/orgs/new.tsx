import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Org } from "@/lib/types";
import { Avatar } from "@/components/avatar";
import { btn, btnPrimary, input, textarea } from "@/components/controls";
import { PageHeader } from "@/components/page-header";
import { container } from "@/components/repo/repo-bar";
import { cn } from "@/lib/utils";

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
      <PageHeader title="Create an organization" description="Organizations own repositories together and group people into teams." />
      <div className={cn(container, "py-8")}>
        <form onSubmit={handleSubmit} className="mx-auto max-w-2xl overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]">
          <div className="space-y-6 p-6">
            <div className="flex items-end gap-3">
              <Avatar username={name || "?"} size={44} square />
              <div className="min-w-0 flex-1">
                <label htmlFor="name" className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
                  Organization name <span className="text-[var(--er)]">*</span>
                </label>
                <input id="name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="acme" disabled={createMutation.isPending} className={input} autoFocus required />
              </div>
            </div>
            <p className="-mt-3 text-xs text-[var(--mu)]">
              Part of every repository URL{name && (
                <>
                  : <code className="text-[var(--tx)]">{`${window.location.origin}/${name}/…`}</code>
                </>
              )}
              . It can't be changed later.
            </p>
            <div>
              <label htmlFor="description" className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
                Description <span className="font-normal text-[var(--mu)]">(optional)</span>
              </label>
              <textarea
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="A brief description of the organization"
                disabled={createMutation.isPending}
                rows={2}
                className={cn(textarea, "min-h-[72px]")}
              />
            </div>
            {createMutation.isError && (
              <div className="rounded-md border border-[color-mix(in_srgb,var(--er)_40%,var(--bd))] bg-[color-mix(in_srgb,var(--er)_8%,transparent)] px-3 py-2 text-[13px] text-[var(--er)]" role="alert">
                {getErrorMessage()}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--bd)] bg-[var(--hd)] px-6 py-3">
            <button type="button" onClick={() => navigate({ to: "/" })} disabled={createMutation.isPending} className={btn}>
              Cancel
            </button>
            <button type="submit" disabled={createMutation.isPending || !name} className={btnPrimary}>
              {createMutation.isPending ? "Creating…" : "Create organization"}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
