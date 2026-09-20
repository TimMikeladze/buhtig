/**
 * Deciding whether an event runs a workflow: GitHub's `on:` filters over branches, tags, paths and
 * activity types, including its filter-pattern dialect (`*`, `**`, `?`, `+`, `[]`, `!`).
 *
 * The schema has already rejected the illegal combinations (`branches` with `branches-ignore`), so
 * this only has to decide, never to complain.
 */
import type { EventsConfig, WorkflowTemplate } from "@actions/workflow-parser/model/workflow-template";

export interface TriggerEvent {
  /** `push`, `pull_request`, `workflow_dispatch`, `schedule`, … */
  name: string;
  /** Full ref of the branch the event is on: `refs/heads/main`. Pull requests use the base branch. */
  ref?: string;
  /** Full ref of the tag, for a tag push: `refs/tags/v1`. */
  tagRef?: string;
  /** Repo-relative paths the event changed, for `paths` / `paths-ignore`. */
  paths?: string[];
  /** Activity type, for `types`: `opened`, `synchronize`, `closed`, … */
  action?: string;
  /** For `schedule`: the cron line that fired. */
  cron?: string;
}

/**
 * Translates one GitHub filter pattern to a regular expression.
 *
 * `*` stops at a path separator and `**` crosses it; `?` and `+` are quantifiers on the character
 * before them, not wildcards, which is the part of the dialect that surprises people.
 */
export function filterPatternToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === "\\") {
      const next = pattern[++i];
      out += next === undefined ? "\\\\" : escapeLiteral(next);
      continue;
    }
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        i++;
        out += ".*";
      } else {
        out += "[^/]*";
      }
      continue;
    }
    if (char === "?" || char === "+") {
      // A quantifier on whatever was just emitted; a leading one has nothing to quantify.
      out += out.length === 0 ? "" : char === "?" ? "?" : "+";
      continue;
    }
    if (char === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close > i) {
        out += pattern.slice(i, close + 1);
        i = close;
        continue;
      }
      out += "\\[";
      continue;
    }
    out += escapeLiteral(char);
  }
  return new RegExp(`^${out}$`);
}

function escapeLiteral(char: string): string {
  return /[.^$|()\]{}]/.test(char) ? `\\${char}` : char;
}

/**
 * Applies a filter list to a value. Patterns are evaluated in order and the last one to match wins,
 * so `["releases/**", "!releases/**-alpha"]` includes the first and drops the second.
 */
export function matchesFilters(value: string, patterns: string[]): boolean {
  let matched = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    const body = negated ? pattern.slice(1) : pattern;
    if (filterPatternToRegExp(body).test(value)) matched = !negated;
  }
  return matched;
}

function branchName(ref: string | undefined): string | undefined {
  return ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : undefined;
}

function tagName(ref: string | undefined): string | undefined {
  return ref?.startsWith("refs/tags/") ? ref.slice("refs/tags/".length) : undefined;
}

type Filters = {
  branches?: string[];
  "branches-ignore"?: string[];
  tags?: string[];
  "tags-ignore"?: string[];
  paths?: string[];
  "paths-ignore"?: string[];
  types?: string[];
};

function passesRefFilters(config: Filters, event: TriggerEvent): boolean {
  const branch = branchName(event.ref);
  const tag = tagName(event.tagRef ?? event.ref);
  const hasBranchFilter = Boolean(config.branches || config["branches-ignore"]);
  const hasTagFilter = Boolean(config.tags || config["tags-ignore"]);
  if (!hasBranchFilter && !hasTagFilter) return true;

  // With only branch filters, a tag push never runs — and the other way round.
  if (tag !== undefined && branch === undefined) {
    if (!hasTagFilter) return false;
    if (config.tags) return matchesFilters(tag, config.tags);
    return !matchesFilters(tag, config["tags-ignore"] ?? []);
  }
  if (branch === undefined) return false;
  if (!hasBranchFilter) return false;
  if (config.branches) return matchesFilters(branch, config.branches);
  return !matchesFilters(branch, config["branches-ignore"] ?? []);
}

function passesPathFilters(config: Filters, event: TriggerEvent): boolean {
  if (config.paths) return (event.paths ?? []).some((path) => matchesFilters(path, config.paths!));
  if (config["paths-ignore"]) {
    const paths = event.paths ?? [];
    // Runs when at least one changed path is not ignored; an event with no paths still runs.
    return paths.length === 0 || paths.some((path) => !matchesFilters(path, config["paths-ignore"]!));
  }
  return true;
}

/** Default activity types per event, applied when the workflow does not list `types`. */
const DEFAULT_TYPES: Record<string, string[]> = {
  pull_request: ["opened", "synchronize", "reopened"],
  pull_request_target: ["opened", "synchronize", "reopened"],
  issues: ["opened", "edited", "deleted", "transferred", "pinned", "unpinned", "closed", "reopened", "assigned", "unassigned", "labeled", "unlabeled", "locked", "unlocked", "milestoned", "demilestoned"],
  issue_comment: ["created", "edited", "deleted"],
  release: ["published", "unpublished", "created", "edited", "deleted", "prereleased", "released"],
};

function passesTypeFilters(name: string, config: Filters, event: TriggerEvent): boolean {
  if (!event.action) return true;
  const types = config.types ?? DEFAULT_TYPES[name];
  return !types || types.includes(event.action);
}

/** True when `event` should start a run of `template`. */
export function matchesTrigger(template: WorkflowTemplate, event: TriggerEvent): boolean {
  const events = template.events as EventsConfig & Record<string, unknown>;
  if (!(event.name in events)) return false;
  const raw = events[event.name];

  if (event.name === "schedule") {
    const schedules = (raw ?? []) as { cron: string }[];
    return !event.cron || schedules.some((s) => s.cron === event.cron);
  }
  // `on: push` with no filters parses to an empty config; everything then matches.
  const config = (raw ?? {}) as Filters;
  if (!passesTypeFilters(event.name, config, event)) return false;
  if (!passesRefFilters(config, event)) return false;
  return passesPathFilters(config, event);
}

/** The workflows in a set that this event starts, skipping any that failed to parse. */
export function triggeredWorkflows<T extends { template?: WorkflowTemplate }>(workflows: T[], event: TriggerEvent): T[] {
  return workflows.filter((w) => w.template && matchesTrigger(w.template, event));
}
