import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import { container } from "@/components/repo/repo-bar";
import { pickActive, type ToolbarEntry as Entry } from "@/lib/toolbar";
import { cn } from "@/lib/utils";

/*
 * Scroll-collapsing headers. A page header wraps itself in <CollapsibleHeader compact={…}>; once the header has
 * scrolled out of view, its `compact` form shows in one sticky toolbar pinned under the top bar. Headers nest
 * (repo header, then the PR header inside it): the deepest one that is off screen wins, so the toolbar always
 * says where you are at the most specific level. The compact node renders through a portal from the header's
 * own component, so it keeps the router, query and closure state of the page that owns it.
 */


interface ToolbarContext {
  scrollRef: RefObject<HTMLElement | null>;
  slot: HTMLElement | null;
  activeId: string | null;
  update: (id: string, entry: Entry | null) => void;
}

const Ctx = createContext<ToolbarContext | null>(null);
const DepthCtx = createContext(0);
const InCompactCtx = createContext(false);

/** True inside a compact bar, so shared pieces (tabs) can render their small form. */
export const useInCompactBar = () => useContext(InCompactCtx);

/** Wraps the scrolling element. `scrollRef` must point at it (the app's <main>). */
export function StickyToolbarProvider({ scrollRef, children }: { scrollRef: RefObject<HTMLElement | null>; children: ReactNode }) {
  const entries = useRef(new Map<string, Entry>());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  const update = useCallback((id: string, entry: Entry | null) => {
    if (entry) entries.current.set(id, entry);
    else entries.current.delete(id);
    setActiveId(pickActive(entries.current));
  }, []);

  const value = useMemo(() => ({ scrollRef, slot, activeId, update }), [scrollRef, slot, activeId, update]);
  return (
    <Ctx.Provider value={value}>
      <SlotSetter onSlot={setSlot} visible={activeId !== null} />
      {children}
    </Ctx.Provider>
  );
}

/** Rendered by the provider; must be the first child of the scrolling element so `sticky top-0` pins it. */
function SlotSetter({ onSlot, visible }: { onSlot: (el: HTMLElement | null) => void; visible: boolean }) {
  return (
    // Zero-height sticky anchor: the bar overlays content instead of pushing it, so nothing jumps when it appears.
    <div className="pointer-events-none sticky top-0 z-30 h-0">
      <div
        aria-hidden={!visible}
        inert={!visible}
        className={cn(
          "absolute inset-x-0 top-0 border-b border-[var(--bd)] bg-[color-mix(in_srgb,var(--pn)_92%,transparent)] shadow-[0_6px_16px_-12px_rgb(0_0_0/0.35)] backdrop-blur-md transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none",
          visible ? "pointer-events-auto translate-y-0 opacity-100" : "-translate-y-full opacity-0",
        )}
      >
        <div ref={onSlot} className={cn(container, "flex h-12 min-w-0 items-center gap-3")} />
      </div>
    </div>
  );
}

/**
 * A header that turns into the sticky toolbar's content once scrolled away. `compact` should be one line:
 * identity on the left (icon, name, state), the most used navigation or action on the right.
 */
export function CollapsibleHeader({ compact, children, className }: { compact: ReactNode; children: ReactNode; className?: string }) {
  const ctx = useContext(Ctx);
  const depth = useContext(DepthCtx);
  const id = useId();
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = sentinel.current;
    const root = ctx?.scrollRef.current;
    if (!ctx || !el || !root) return;
    ctx.update(id, { depth, offscreen: false });
    // Off screen = the header's bottom edge has passed under where the toolbar sits.
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e) return;
        ctx.update(id, { depth, offscreen: !e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0) });
      },
      { root, rootMargin: "-48px 0px 0px 0px", threshold: 0 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      ctx.update(id, null);
    };
    // `update` and `scrollRef` are stable, so this runs once per mounted header.
  }, [id, depth, ctx?.scrollRef, ctx?.update]);

  return (
    <DepthCtx.Provider value={depth + 1}>
      <div className={className}>
        {children}
        <div ref={sentinel} aria-hidden className="h-px" />
      </div>
      {ctx?.slot && ctx.activeId === id && createPortal(<InCompactCtx.Provider value>{compact}</InCompactCtx.Provider>, ctx.slot)}
    </DepthCtx.Provider>
  );
}

/** Standard compact layout: identity on the left (truncates), actions on the right. */
export function CompactBar({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2 text-[14px]">{children}</div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </>
  );
}

/** The compact bar's title: clicking it scrolls back to the full header. */
export function CompactTitle({ children, className }: { children: ReactNode; className?: string }) {
  const ctx = useContext(Ctx);
  return (
    <button
      type="button"
      title="Back to top"
      onClick={() => ctx?.scrollRef.current?.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}
      className={cn("min-w-0 cursor-pointer truncate text-left font-semibold text-[var(--tx)] hover:text-[var(--lk)]", className)}
    >
      {children}
    </button>
  );
}
