// Shared class strings for the design system's controls (UI v2: 28px buttons and inputs, 24px small).

const focus = "outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg)]";
const base = `inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-[14px] [&_svg]:shrink-0 ${focus}`;

/** Secondary button: panel fill, 1px border. */
export const btn = `${base} border-[var(--bd2)] bg-[var(--pn)] text-[var(--tx)] shadow-[0_1px_0_rgb(0_0_0/0.03)] hover:bg-[var(--hd)]`;

/** Primary button: amber fill. */
export const btnPrimary = `${base} border-[var(--ac)] bg-[var(--ac)] font-semibold text-[var(--bg)] shadow-[0_1px_0_rgb(0_0_0/0.06)] hover:border-[var(--ach)] hover:bg-[var(--ach)] disabled:border-[var(--bd2)] disabled:bg-[var(--hd)] disabled:text-[var(--mu)] disabled:opacity-100 disabled:shadow-none`;

/** Borderless button for toolbars and secondary actions. */
export const btnGhost = `${base} border-transparent bg-transparent text-[var(--mu)] hover:bg-[var(--hv)] hover:text-[var(--tx)]`;

/** Destructive button: outlined red, fills on hover. */
export const btnDanger = `${base} border-[var(--bd2)] bg-[var(--pn)] text-[var(--er)] hover:border-[var(--er)] hover:bg-[var(--er)] hover:text-white`;

const field = `w-full min-w-0 rounded-md border border-[var(--bd2)] bg-[var(--pn)] px-2.5 text-[13px] text-[var(--tx)] outline-none transition-colors placeholder:text-[var(--mu)] focus:border-[var(--ac)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--ac)_22%,transparent)] disabled:opacity-60`;

export const input = `h-7 ${field}`;

export const textarea = `block min-h-[96px] resize-y py-2 leading-relaxed ${field}`;

const small = `inline-flex h-6 shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3 [&_svg]:shrink-0 ${focus}`;

/** Compact secondary action for box headers and list rows. */
export const btnSm = `${small} border-[var(--bd2)] bg-[var(--pn)] text-[var(--mu)] hover:bg-[var(--hd)] hover:text-[var(--tx)]`;

/** Compact destructive action: turns red on hover. */
export const btnSmDanger = `${small} border-[var(--bd2)] bg-[var(--pn)] text-[var(--mu)] hover:border-[var(--er)] hover:text-[var(--er)]`;

/** Compact primary action for box headers. */
export const btnSmPrimary = `${small} border-[var(--ac)] bg-[var(--ac)] font-semibold text-[var(--bg)] hover:border-[var(--ach)] hover:bg-[var(--ach)]`;

/** Segmented control (Open / Closed, Unified / Split): wrap buttons in `segmented`, mark the active one `aria-pressed`. */
export const segmented = "inline-flex h-7 items-center rounded-md border border-[var(--bd2)] bg-[var(--hd)] p-0.5";
export const segment = "inline-flex h-full cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium text-[var(--mu)] transition-colors hover:text-[var(--tx)] aria-pressed:bg-[var(--pn)] dark:aria-pressed:bg-[var(--bd2)] aria-pressed:text-[var(--tx)] aria-pressed:shadow-[0_1px_2px_rgb(0_0_0/0.08)]";
