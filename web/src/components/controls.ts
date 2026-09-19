// Shared class strings for the design system's small controls (22px buttons and inputs).

const base = "inline-flex h-[22px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border px-2 disabled:pointer-events-none disabled:opacity-50";

/** Secondary button: panel fill, 1px border. */
export const btn = `${base} border-[var(--bd)] bg-[var(--pn)] text-[var(--tx)] hover:bg-[var(--hd)]`;

/** Primary button: amber fill, weight 700. */
export const btnPrimary = `${base} border-[var(--ac)] bg-[var(--ac)] font-bold text-[var(--bg)] hover:opacity-90 disabled:opacity-60`;

export const input = "h-[22px] w-full min-w-0 rounded-[3px] border border-[var(--bd)] bg-[var(--bg)] px-2 text-[var(--tx)] outline-none placeholder:text-[var(--mu)] focus:border-[var(--ac)]";

export const textarea = "block w-full min-h-[84px] resize-y rounded-[3px] border border-[var(--bd)] bg-[var(--bg)] px-2 py-1 text-[var(--tx)] outline-none placeholder:text-[var(--mu)] focus:border-[var(--ac)]";

const small = "inline-flex h-[18px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[11px] disabled:pointer-events-none disabled:opacity-50";

/** Compact secondary action for box headers and list rows. */
export const btnSm = `${small} border-[var(--bd)] bg-[var(--pn)] text-[var(--mu)] hover:bg-[var(--hd)] hover:text-[var(--tx)]`;

/** Compact destructive action: turns red on hover. */
export const btnSmDanger = `${small} border-[var(--bd)] bg-[var(--pn)] text-[var(--mu)] hover:border-[var(--er)] hover:text-[var(--er)]`;

/** Compact primary action for box headers. */
export const btnSmPrimary = `${small} border-[var(--ac)] bg-[var(--ac)] font-bold text-[var(--bg)] hover:opacity-90`;
