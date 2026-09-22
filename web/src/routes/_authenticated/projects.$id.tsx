import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btn, btnSm, input } from "@/components/controls";
import { NotFound } from "@/components/not-found";
import { FIELD_TYPES, parseIssueRef, setFieldValue, useProject, useProjectWrites } from "@/components/projects/use-projects";
import { RelativeTime } from "@/components/relative-time";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { ApiError, api } from "@/lib/api";
import { labelStyle } from "@/lib/issues";
import { cn } from "@/lib/utils";
import type { ProjectDetail, ProjectField, ProjectFieldType, ProjectItem, ProjectView } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/projects/$id")({
  component: ProjectPage,
});

function ProjectPage() {
  const { id: raw } = Route.useParams();
  const id = Number(raw);
  const project = useProject(id);

  if (Number.isNaN(id)) return <NotFound />;
  if (project.error instanceof ApiError && project.error.isNotFound) return <NotFound />;
  if (project.error) return <p className="p-3.5 text-[var(--er)]">{project.error.message}</p>;
  if (!project.data) return <p className="p-3.5 text-[var(--mu)]">Loading…</p>;

  return <ProjectScreen project={project.data} />;
}

function ProjectScreen({ project }: { project: ProjectDetail }) {
  const writes = useProjectWrites(project.id);
  const [viewId, setViewId] = useState<number | null>(null);
  const view: ProjectView | undefined = project.views.find((v) => v.id === viewId) ?? project.views[0];
  const [showFields, setShowFields] = useState(false);

  const base = project.owner_type === "repo" ? `/${project.repo}` : project.owner_type === "org" ? `/orgs/${encodeURIComponent(project.owner)}` : "";
  const run = (fn: () => Promise<unknown>) => void writes.mutateAsync(fn).catch(() => undefined);

  return (
    <>
      <header className="border-b border-[var(--bd)] px-2.5 py-2 md:px-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="min-w-0 text-sm font-semibold md:text-[15px]">
            {project.title} <span className="font-normal text-[var(--mu)]">· {project.owner_type === "repo" ? project.repo : project.owner}</span>
          </h1>
          {project.state === "closed" && <Pill>closed</Pill>}
          <span className="ml-auto flex items-center gap-1.5">
            <button type="button" className={btn} onClick={() => setShowFields((s) => !s)}>
              Fields
            </button>
            <button
              type="button"
              className={btn}
              onClick={() => run(() => api.post(`/projects/${project.id}/${project.state === "open" ? "close" : "reopen"}`))}
              disabled={writes.isPending}
            >
              {project.state === "open" ? "Close" : "Reopen"}
            </button>
          </span>
        </div>
        {project.short_description && <p className="mt-0.5 text-[11px] text-[var(--mu)]">{project.short_description}</p>}
        <nav aria-label="Project views" className="mt-2 flex gap-1">
          {project.views.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-current={view?.id === v.id ? "page" : undefined}
              onClick={() => setViewId(v.id)}
              className={cn("rounded-t px-2 py-1 text-[var(--mu)] hover:text-[var(--tx)]", view?.id === v.id && "bg-[var(--hd)] font-semibold text-[var(--tx)]")}
            >
              {v.name} ({v.layout})
            </button>
          ))}
        </nav>
        {writes.error && <p className="mt-1 text-[11px] text-[var(--er)]">{writes.error.message}</p>}
      </header>

      <div className="p-2.5 md:p-3.5">
        {showFields && <FieldsManager project={project} run={run} />}
        {view?.layout === "table" ? <TableView project={project} view={view} run={run} /> : view ? <BoardView project={project} view={view} run={run} /> : <p className="text-[var(--mu)]">No views.</p>}
      </div>
      {base && <p className="px-2.5 pb-3 text-[11px] text-[var(--mu)] md:px-3.5">← <AppLink href={base} className="text-[var(--lk)]">{project.owner_type === "repo" ? "repository" : project.owner}</AppLink></p>}
    </>
  );
}

type Run = (fn: () => Promise<unknown>) => void;

function AddItem({ project, run }: { project: ProjectDetail; run: Run }) {
  const [text, setText] = useState("");
  const submit = () => {
    const t = text.trim();
    if (!t) return;
    const ref = parseIssueRef(t, project.repo ?? undefined);
    run(() =>
      api.post(`/projects/${project.id}/items`, ref ? { type: "issue", ...ref } : { type: "draft", title: t }),
    );
    setText("");
  };
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input
        aria-label="Add item"
        className={input + " max-w-[340px]"}
        placeholder={project.repo ? `Draft title, ${project.repo}#12 or owner/repo#12` : "Draft title or owner/repo#12"}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className={btnSm} disabled={!text.trim()}>
        + Add
      </button>
    </form>
  );
}

function optionSwatch(color: string) {
  return <span className="inline-block size-[8px] shrink-0 rounded-full" style={labelStyle(color)} />;
}

function CardIssue({ item }: { item: ProjectItem }) {
  if (!item.issue) return null;
  const [owner, repo] = item.issue.repo.split("/");
  const href = item.issue.kind === "pull" ? `/${owner}/${repo}/pull/${item.issue.number}` : `/${owner}/${repo}/issues/${item.issue.number}`;
  return (
    <span className="block truncate text-[11px]">
      <span aria-hidden>{item.issue.state === "open" ? (item.issue.kind === "pull" ? "⇢" : "○") : "●"}</span>{" "}
      <AppLink href={href} className="text-[var(--lk)] hover:underline">
        {item.issue.repo}#{item.issue.number}
      </AppLink>{" "}
      <span className="text-[var(--mu)]">{item.issue.title}</span>
    </span>
  );
}

function Card({ item, project, onDragStart }: { item: ProjectItem; project: ProjectDetail; onDragStart: () => void }) {
  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", String(item.id));
        e.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      className="cursor-grab rounded-[3px] border border-[var(--bd)] bg-[var(--pn)] p-2 shadow-sm active:cursor-grabbing"
    >
      <p className="text-[13px] leading-snug [overflow-wrap:anywhere]">{item.title}</p>
      <CardIssue item={item} />
      <span className="mt-1 flex flex-wrap gap-2 text-[10px] text-[var(--mu)]">
        <RelativeTime date={item.created_at} />
        {Object.entries(item.values).map(([fid, v]) => {
          const field = project.fields.find((f) => f.id === Number(fid));
          if (!field || v === null) return null;
          if (v.option_id !== undefined) {
            const opt = field.options.find((o) => o.id === v.option_id);
            return opt ? (
              <span key={fid} className="inline-flex items-center gap-1">
                {optionSwatch(opt.color)}
                {opt.name}
              </span>
            ) : null;
          }
          const shown = v.text ?? (v.number !== undefined ? String(v.number) : v.date);
          return shown ? (
            <span key={fid}>
              {field.name}: {shown}
            </span>
          ) : null;
        })}
      </span>
    </div>
  );
}

function BoardView({ project, view, run }: { project: ProjectDetail; view: ProjectView; run: Run }) {
  const writes = useProjectWrites(project.id);
  const groupField = project.fields.find((f) => f.id === view.group_by) ?? project.fields.find((f) => f.type === "status");
  const [dragging, setDragging] = useState<number | null>(null);

  const columns = groupField
    ? [...groupField.options.map((o) => ({ key: o.id, label: o.name, color: o.color, optionId: o.id as number | null })), { key: -1, label: "No " + groupField.name.toLowerCase(), color: "ededed", optionId: null }]
    : [{ key: -1, label: "Items", color: "ededed", optionId: null }];

  const itemsFor = (optionId: number | null) =>
    project.items.filter((i) => {
      if (!groupField) return true;
      const v = i.values[groupField.id];
      return optionId === null ? !v || v.option_id === undefined : v?.option_id === optionId;
    });

  const drop = (optionId: number | null) => (e: React.DragEvent) => {
    e.preventDefault();
    const itemId = Number(e.dataTransfer.getData("text/plain"));
    setDragging(null);
    if (!groupField || !itemId) return;
    void writes.mutateAsync(() => setFieldValue(project.id, itemId, groupField.id, optionId === null ? null : { option_id: optionId })).catch(() => undefined);
  };

  return (
    <>
      <AddItem project={project} run={run} />
      <div className="mt-2.5 flex gap-2.5 overflow-x-auto pb-2">
        {columns.map((col) => {
          const items = itemsFor(col.optionId);
          return (
            <section
              key={col.key}
              onDragOver={(e) => e.preventDefault()}
              onDrop={drop(col.optionId)}
              className={cn("flex w-[260px] shrink-0 flex-col gap-2 rounded-[3px] border p-2", dragging !== null ? "border-[var(--ac)]" : "border-[var(--bd)]")}
              aria-label={col.label}
            >
              <h2 className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--mu)]">
                {optionSwatch(col.color)}
                {col.label}
                <span className="ml-auto">{items.length}</span>
              </h2>
              {items.map((item) => (
                <Card key={item.id} item={item} project={project} onDragStart={() => setDragging(item.id)} />
              ))}
              {items.length === 0 && <p className="text-[11px] text-[var(--mu)]">Empty. Drop cards here.</p>}
            </section>
          );
        })}
      </div>
      {writes.error && <p className="text-[11px] text-[var(--er)]">{writes.error.message}</p>}
    </>
  );
}

function FieldCell({ project, item, field, run }: { project: ProjectDetail; item: ProjectItem; field: ProjectField; run: Run }) {
  const value = item.values[field.id] ?? null;
  const set = (v: Record<string, unknown> | null) => run(() => setFieldValue(project.id, item.id, field.id, v));
  if (field.type === "status" || field.type === "single_select" || field.type === "iteration") {
    return (
      <select
        aria-label={field.name}
        className={input}
        value={value?.option_id ?? ""}
        onChange={(e) => set(e.target.value === "" ? null : { option_id: Number(e.target.value) })}
      >
        <option value="">—</option>
        {field.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    );
  }
  if (field.type === "number") {
    return (
      <input
        aria-label={field.name}
        type="number"
        className={input}
        defaultValue={value?.number ?? ""}
        onBlur={(e) => e.target.value === "" ? set(null) : set({ number: Number(e.target.value) })}
      />
    );
  }
  if (field.type === "date") {
    return <input aria-label={field.name} type="date" className={input} defaultValue={value?.date ?? ""} onChange={(e) => set(e.target.value ? { date: e.target.value } : null)} />;
  }
  return (
    <input
      aria-label={field.name}
      className={input}
      defaultValue={value?.text ?? ""}
      onBlur={(e) => set(e.target.value ? { text: e.target.value } : null)}
      placeholder="—"
    />
  );
}

function TableView({ project, view, run }: { project: ProjectDetail; view: ProjectView; run: Run }) {
  const visible = view.visible_fields.length ? view.visible_fields.map((id) => project.fields.find((f) => f.id === id)).filter(Boolean) : project.fields;
  const items = project.items.filter((i) => !i.archived);
  return (
    <>
      <AddItem project={project} run={run} />
      <Box className="mt-2.5 overflow-x-auto">
        <table className="w-full text-left text-[12px]">
          <thead>
            <tr className="border-b border-[var(--bd)]">
              <th scope="col" className="px-2 py-1.5 font-semibold text-[var(--mu)]">Item</th>
              {visible.map((f) => (
                <th key={f!.id} scope="col" className="px-2 py-1.5 font-semibold text-[var(--mu)]">
                  {f!.name}
                </th>
              ))}
              <th scope="col" className="px-2 py-1.5" />
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-b border-[var(--bd)] last:border-b-0 hover:bg-[var(--hd)]">
                <td className="min-w-[240px] px-2 py-1">
                  <p className="truncate font-medium [overflow-wrap:anywhere]">{item.title}</p>
                  <CardIssue item={item} />
                </td>
                {visible.map((f) => (
                  <td key={f!.id} className="min-w-[120px] px-2 py-1">
                    <FieldCell project={project} item={item} field={f!} run={run} />
                  </td>
                ))}
                <td className="px-2 py-1">
                  <button type="button" className={btnSm} onClick={() => run(() => api.delete(`/projects/${project.id}/items/${item.id}`))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={visible.length + 2} className="px-2 py-3 text-[var(--mu)]">
                  No items yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Box>
    </>
  );
}

function FieldsManager({ project, run }: { project: ProjectDetail; run: Run }) {
  const [name, setName] = useState("");
  const [type, setType] = useState<ProjectFieldType>("text");
  const [optField, setOptField] = useState<number | null>(null);
  const [optName, setOptName] = useState("");

  const selectable = project.fields.filter((f) => f.type === "status" || f.type === "single_select" || f.type === "iteration");

  return (
    <Box className="mb-3.5">
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Fields</b>
      </BoxHeader>
      <div className="flex flex-wrap gap-2 p-2.5">
        {project.fields.map((f) => (
          <span key={f.id} className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--bd)] px-2 py-1 text-[11px]">
            <b className="font-semibold">{f.name}</b>
            <span className="text-[var(--mu)]">{f.type}</span>
            {f.options.length > 0 && <span className="flex items-center gap-1">{f.options.map((o) => (
              <span key={o.id} title={o.name} className="inline-flex items-center gap-0.5">
                {optionSwatch(o.color)}
                {o.name}
              </span>
            ))}</span>}
            {f.name !== "Status" && (
              <button type="button" className="text-[var(--er)]" onClick={() => run(() => api.delete(`/projects/${project.id}/fields/${f.id}`))} aria-label={`Delete field ${f.name}`}>
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      <form
        className="flex flex-wrap items-end gap-2 border-t border-[var(--bd)] p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          run(() => api.post(`/projects/${project.id}/fields`, { name: name.trim(), type }));
          setName("");
        }}
      >
        <input aria-label="Field name" className={input + " max-w-[180px]"} placeholder="Field name" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
        <select aria-label="Field type" className={input + " max-w-[140px]"} value={type} onChange={(e) => setType(e.target.value as ProjectFieldType)}>
          {FIELD_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        <button type="submit" className={btnSm} disabled={!name.trim()}>
          Add field
        </button>
        <span className="flex items-end gap-2 border-l border-[var(--bd)] pl-2">
          <select aria-label="Options of" className={input + " max-w-[140px]"} value={optField ?? ""} onChange={(e) => setOptField(Number(e.target.value) || null)}>
            <option value="">Add option to…</option>
            {selectable.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <input
            aria-label="Option name"
            className={input + " max-w-[140px]"}
            placeholder="Option name"
            value={optName}
            onChange={(e) => setOptName(e.target.value)}
            maxLength={64}
          />
          <button
            type="button"
            className={btnSm}
            disabled={!optField || !optName.trim()}
            onClick={() => {
              if (optField && optName.trim()) {
                run(() => api.post(`/projects/${project.id}/fields/${optField}/options`, { name: optName.trim() }));
                setOptName("");
              }
            }}
          >
            Add option
          </button>
        </span>
      </form>
    </Box>
  );
}
