import { Avatar } from "@/components/avatar";
import { AppLink } from "@/components/app-link";
import type { Label, Milestone, UserRef } from "@/lib/types";
import { LabelChip } from "./label-chip";
import { GearIcon, Picker, SideSection, gearButton } from "./picker";

interface MilestoneSectionProps {
  milestone: Milestone | null;
  all: Milestone[];
  canEdit: boolean;
  /** Set by number, or clear with null. */
  onSet: (number: number | null) => void;
  /** Where the milestone's name links to (its filtered issue list). */
  href?: string;
  manageHref?: string;
}

/** Milestone picker, GitHub style: the current one with due date and progress, or "No milestone". */
export function MilestoneSection({ milestone, all, canEdit, onSet, href, manageHref }: MilestoneSectionProps) {
  const options = [
    { key: "none", label: "No milestone" },
    ...all.map((m) => ({ key: String(m.number), label: m.title, meta: m.state === "closed" ? "closed" : m.due_on ? `due ${m.due_on}` : undefined })),
  ];
  return (
    <SideSection
      title="Milestone"
      action={
        canEdit && (
          <Picker
            triggerLabel="Edit milestone"
            filterLabel="Filter milestones"
            triggerClassName={gearButton}
            align="end"
            options={options}
            selected={milestone ? [String(milestone.number)] : []}
            onSelect={(k) => onSet(k === "none" ? null : Number(k))}
          >
            <GearIcon />
          </Picker>
        )
      }
    >
      {milestone ? (
        <div className="text-[var(--tx)]">
          {href ? (
            <AppLink href={href} className="font-semibold text-[var(--tx)] hover:text-[var(--lk)]">
              {milestone.title}
            </AppLink>
          ) : (
            <b className="font-semibold">{milestone.title}</b>
          )}
          <p className="mt-0.5 font-mono text-[11px] text-[var(--mu)]">
            {milestone.state === "closed" ? "closed" : "open"} · {milestone.open_issues} open · {milestone.closed_issues} closed
            {milestone.due_on && ` · due ${milestone.due_on}`}
          </p>
        </div>
      ) : (
        <p className="font-mono text-[var(--mu)]">
          None yet
          {canEdit && manageHref && (
            <>
              {" · "}
              <AppLink href={manageHref} className="text-[var(--lk)]">
                manage milestones
              </AppLink>
            </>
          )}
        </p>
      )}
    </SideSection>
  );
}

interface LabelsSectionProps {
  labels: Label[];
  all: Label[];
  canEdit: boolean;
  /** Toggle by name; the caller decides add or remove. */
  onToggle: (name: string) => void;
  manageHref?: string;
  /** Where each chip links; omit for plain chips. */
  chipHref?: (label: Label) => string;
}

/** Label picker + chips, for issues and pull requests. */
export function LabelsSection({ labels, all, canEdit, onToggle, manageHref, chipHref }: LabelsSectionProps) {
  return (
    <SideSection
      title="Labels"
      action={
        canEdit && (
          <Picker
            triggerLabel="Edit labels"
            filterLabel="Filter labels"
            triggerClassName={gearButton}
            align="end"
            options={all.map((l) => ({ key: l.name, label: l.name, swatch: `#${l.color.replace("#", "")}`, meta: l.description }))}
            selected={labels.map((l) => l.name)}
            onSelect={onToggle}
          >
            <GearIcon />
          </Picker>
        )
      }
    >
      {labels.length === 0 ? (
        <p className="font-mono text-[var(--mu)]">
          None yet
          {canEdit && manageHref && (
            <>
              {" · "}
              <AppLink href={manageHref} className="text-[var(--lk)]">
                manage labels
              </AppLink>
            </>
          )}
        </p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {labels.map((l) => (
            <LabelChip key={l.id} label={l} href={chipHref?.(l)} />
          ))}
        </div>
      )}
    </SideSection>
  );
}

interface AssigneesSectionProps {
  assignees: UserRef[];
  candidates: UserRef[];
  canEdit: boolean;
  onToggle: (username: string) => void;
  title?: string;
}

/** Assignee picker + list. */
export function AssigneesSection({ assignees, candidates, canEdit, onToggle, title = "Assignees" }: AssigneesSectionProps) {
  return (
    <SideSection
      title={title}
      action={
        canEdit && (
          <Picker
            triggerLabel={`Edit ${title.toLowerCase()}`}
            filterLabel="Filter people"
            triggerClassName={gearButton}
            align="end"
            options={candidates.map((u) => ({ key: u.username, label: u.username }))}
            selected={assignees.map((u) => u.username)}
            onSelect={onToggle}
          >
            <GearIcon />
          </Picker>
        )
      }
    >
      {assignees.length === 0 ? (
        <p className="font-mono text-[var(--mu)]">None yet</p>
      ) : (
        assignees.map((u) => (
          <div key={u.id} className="flex items-center gap-1.5 py-[2px]">
            <Avatar username={u.username} className="size-[14px] text-[9px]" />
            <span className="truncate text-[var(--tx)]">{u.username}</span>
          </div>
        ))
      )}
    </SideSection>
  );
}
