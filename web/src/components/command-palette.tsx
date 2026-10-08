import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowRight,
  BookMarked,
  Building2,
  CircleDot,
  CornerDownLeft,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  KeyRound,
  LayoutDashboard,
  Lock,
  Mail,
  Package,
  PlayCircle,
  Plus,
  Search,
  Settings,
  Shield,
  SquarePen,
  Tag,
  User as UserIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { jumpTarget, rank, repoFromPath } from "@/lib/palette";
import type { Repo, User } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Item {
  id: string;
  group: string;
  label: string;
  /** Extra text the query also matches, e.g. a repo's description. */
  keywords?: string;
  hint?: string;
  icon: LucideIcon;
  href: string;
}

const seg = encodeURIComponent;

function repoItems(owner: string, repo: string, defaultBranch?: string): Item[] {
  const base = `/${seg(owner)}/${seg(repo)}`;
  const group = `${owner}/${repo}`;
  return [
    { id: "r:code", group, label: "Code", icon: BookMarked, href: base },
    { id: "r:issues", group, label: "Issues", icon: CircleDot, href: `${base}/issues` },
    { id: "r:new-issue", group, label: "New issue", icon: SquarePen, href: `${base}/issues/new` },
    { id: "r:pulls", group, label: "Pull requests", icon: GitPullRequest, href: `${base}/pulls` },
    { id: "r:compare", group, label: "New pull request", keywords: "compare", icon: GitPullRequest, href: `${base}/compare` },
    { id: "r:actions", group, label: "Actions", keywords: "workflows runs ci", icon: PlayCircle, href: `${base}/actions` },
    { id: "r:commits", group, label: "Commits", keywords: "history log", icon: GitCommitHorizontal, href: `${base}/commits/${seg(defaultBranch ?? "HEAD")}` },
    { id: "r:branches", group, label: "Branches", icon: GitBranch, href: `${base}/branches` },
    { id: "r:tags", group, label: "Tags", icon: Tag, href: `${base}/tags` },
    { id: "r:releases", group, label: "Releases", icon: Package, href: `${base}/releases` },
    { id: "r:settings", group, label: "Repository settings", icon: Settings, href: `${base}/settings` },
  ];
}

function pageItems(user: User): Item[] {
  const group = "Pages";
  const items: Item[] = [
    { id: "p:dash", group, label: "Dashboard", keywords: "home", icon: LayoutDashboard, href: "/" },
    { id: "p:profile", group, label: "Your repositories", keywords: "profile", icon: UserIcon, href: `/${seg(user.username)}` },
    { id: "p:new", group, label: "New repository", keywords: "create", icon: Plus, href: "/new" },
    { id: "p:org", group, label: "New organization", keywords: "create", icon: Building2, href: "/orgs/new" },
    { id: "p:search", group, label: "Search", icon: Search, href: "/search" },
    { id: "p:account", group, label: "Account and sessions", keywords: "password settings", icon: Settings, href: "/settings/account" },
    { id: "p:tokens", group, label: "Personal access tokens", keywords: "pat api", icon: KeyRound, href: "/settings/tokens" },
    { id: "p:inv", group, label: "Invitations", icon: Mail, href: "/invitations" },
  ];
  if (user.is_admin) items.push({ id: "p:admin", group, label: "Admin: users", icon: Shield, href: "/admin/users" });
  return items;
}

/** ⌘K / Ctrl-K (and `/` outside inputs) palette: jump to repos, this repo's pages, app pages, or search. */
export function CommandPalette({ user, open, onOpenChange }: { user: User; open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const repos = useQuery({ queryKey: ["repos"], queryFn: () => api.get<Repo[]>("/user/repos"), enabled: open, staleTime: 60_000 });
  const here = repoFromPath(pathname);
  const hereRepo = here ? repos.data?.find((r) => r.owner === here.owner && r.name === here.repo) : undefined;

  const items = useMemo(() => {
    const q = query.trim();
    const out: Item[] = [];
    const jump = jumpTarget(q);
    const known = (repos.data ?? []).some((r) => `/${seg(r.owner)}/${seg(r.name)}` === jump);
    // `owner/repo` typed out is almost certainly a jump; a bare word is more likely a filter, so its jump goes last.
    const jumpItem: Item | null =
      jump && !known ? { id: "jump", group: "Go to", label: q.replace(/^\/+|\/+$/g, ""), icon: ArrowRight, href: jump, hint: jump.includes("/", 1) ? "repository" : "user or organization" } : null;
    if (jumpItem && jump!.includes("/", 1)) out.push(jumpItem);
    const repoList: Item[] = (repos.data ?? []).map((r) => ({
      id: `repo:${r.id}`,
      group: "Repositories",
      label: r.full_name,
      keywords: r.description ?? "",
      hint: r.description ?? undefined,
      icon: r.visibility === "private" ? Lock : BookMarked,
      href: `/${seg(r.owner)}/${seg(r.name)}`,
    }));
    const text = (i: Item) => `${i.label} ${i.keywords ?? ""}`;
    if (here) {
      const all = repoItems(here.owner, here.repo, hereRepo?.default_branch).filter((i) => i.id !== "r:settings" || hereRepo?.raw_permission === "admin");
      // Empty query: the four screens people actually jump between, so repositories and pages stay in view.
      out.push(...(q ? rank(all, q, text) : all.filter((i) => ["r:code", "r:issues", "r:pulls", "r:actions"].includes(i.id))));
    }
    out.push(...rank(repoList, q, text).slice(0, q ? 8 : 6));
    out.push(...rank(pageItems(user), q, text));
    if (jumpItem && !jump!.includes("/", 1)) out.push(jumpItem);
    if (q) out.push({ id: "search", group: "Search", label: `Search for “${q}”`, icon: Search, href: `/search?q=${seg(q)}` });
    return out;
  }, [query, repos.data, here?.owner, here?.repo, hereRepo?.default_branch, user]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (item: Item | undefined) => {
    if (!item) return;
    onOpenChange(false);
    const [path, qs] = item.href.split("?");
    void navigate({ to: path as "/", ...(qs && { search: Object.fromEntries(new URLSearchParams(qs)) as never }) });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, items.length - 1));
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(items[active]);
    }
  };

  let lastGroup = "";
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onKeyDown={onKeyDown}
          className="fixed top-[12vh] left-1/2 z-50 flex max-h-[min(560px,76vh)] w-[min(640px,calc(100vw-24px))] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-[var(--bd2)] bg-[var(--pn)] shadow-[var(--shadow-pop)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]"
        >
          <DialogPrimitive.Title className="sr-only">Command palette</DialogPrimitive.Title>
          <div className="flex items-center gap-2.5 border-b border-[var(--bd)] px-4">
            <Search size={16} className="shrink-0 text-[var(--mu)]" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Jump to a repo, page, or search…"
              aria-label="Command"
              role="combobox"
              aria-expanded
              aria-controls="palette-list"
              aria-activedescendant={items[active] ? `palette-${items[active].id}` : undefined}
              className="h-12 min-w-0 flex-1 bg-transparent text-[15px] text-[var(--tx)] outline-none placeholder:text-[var(--mu)]"
            />
            <kbd>esc</kbd>
          </div>
          <div ref={listRef} id="palette-list" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {items.length === 0 && <p className="px-3 py-6 text-center text-[var(--mu)]">{repos.isPending ? "Loading…" : "Nothing matches."}</p>}
            {items.map((item, i) => {
              const header = item.group !== lastGroup ? item.group : null;
              lastGroup = item.group;
              const Icon = item.icon;
              return (
                <div key={item.id}>
                  {header && <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-[var(--mu)]">{header}</div>}
                  <div
                    id={`palette-${item.id}`}
                    role="option"
                    aria-selected={i === active}
                    data-index={i}
                    onMouseMove={() => setActive(i)}
                    onClick={() => go(item)}
                    className={cn(
                      "flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13px] text-[var(--tx)]",
                      i === active && "bg-[var(--hv)]",
                    )}
                  >
                    <Icon size={15} strokeWidth={1.75} className="shrink-0 text-[var(--mu)]" />
                    <span className="shrink-0 truncate font-medium">{item.label}</span>
                    {item.hint && <span className="min-w-0 truncate text-[var(--mu)]">{item.hint}</span>}
                    {i === active && <CornerDownLeft size={13} className="ml-auto shrink-0 text-[var(--mu)]" />}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-3 border-t border-[var(--bd)] bg-[var(--hd)] px-4 py-2 text-[11px] text-[var(--mu)]">
            <span className="inline-flex items-center gap-1">
              <kbd>↑</kbd>
              <kbd>↓</kbd> move
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd>↵</kbd> open
            </span>
            <span className="ml-auto hidden sm:inline">
              Type <code>owner/repo</code> to jump anywhere
            </span>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Global shortcuts: ⌘K / Ctrl-K toggles, `/` opens when not typing. */
export function usePaletteShortcut(setOpen: (fn: (open: boolean) => boolean) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
        return;
      }
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      e.preventDefault();
      setOpen(() => true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);
}
