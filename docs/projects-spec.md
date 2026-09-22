# Milestones and Projects — GitHub happy-path port

Goal: close the biggest parity gaps with GitHub — milestones (REST parity) and Projects v2
(custom fields, kanban board + table views) — happy path only, no workflows beyond CRUD + board.

## Milestones

GitHub REST API shape, ported as-is:

- `milestones` table: per-repo `number`, `title`, `description`, `due_on`, `state` (`open`/`closed`), `open_issues`/`closed_issues` counts computed on read.
- `issues.milestone_id` (SET NULL on milestone delete).
- API: `GET|POST /repos/:o/:r/milestones`, `GET|PATCH|DELETE /repos/:o/:r/milestones/:number` (DELETE = GitHub's soft close? No — GitHub DELETE deletes; `state` PATCH closes).
- Issues: `PATCH /repos/:o/:r/issues/:n` accepts `milestone`: number | null. `GET .../issues?milestone=<n|none|*>` filter. Setting/clearing emits `issues` event actions `milestoned` / `demilestoned`.
- UI: Milestones page per repo (progress bars, due dates, open/close/edit/new), milestone filter on the issues list, milestone picker in the issue sidebar.

## Projects (Projects v2, REST)

GitHub exposes Projects v2 only through GraphQL; buhtig is REST, so this is a REST port of the
same domain model, not of the GraphQL schema.

Tables:

- `projects`: `owner_user_id` / `owner_org_id` / `repo_id` (exactly one set), `title`, `short_description`, `readme`, `state` (`open`/`closed`), timestamps.
- `project_fields`: `name`, `type` in `status | text | number | date | single_select | iteration`. `status` is the kanban-driving single select.
- `project_field_options`: `name`, `color`, `position` (for status/single_select; iterations also get `start_date`, `duration_days`).
- `project_items`: references an issue (`issue_id`, cascade) or is a draft (`title`, `body`). `archived` flag, `position` for ordering in views.
- `project_field_values`: `(item_id, field_id)` → `option_id` or `value_text|value_number|value_date`.
- `project_views`: `name`, `layout` (`board`|`table`), `group_by` field id, `visible_fields` JSON array.

Creating a project seeds a `Status` field with `Todo / In Progress / Done` options, a `Board`
view grouped by Status and a `Table` view — the GitHub defaults.

Permissions (happy path): user project = owner; org project = members (write) and owners (admin);
repo project = follows repo permission (read reads, write writes). Anything else is a 404.

API:

| Route | What |
| --- | --- |
| `GET,POST /user/projects`, `/orgs/:org/projects`, `/repos/:o/:r/projects` | list / create |
| `GET,PATCH,DELETE /projects/:id` | read (with fields, views) / edit / delete; `POST /projects/:id/close`, `/reopen` |
| `GET,POST /projects/:id/fields` | fields; `PATCH,DELETE /projects/:id/fields/:fid` |
| `GET,POST /projects/:id/fields/:fid/options` | options (also PATCH, DELETE by `:oid`) |
| `GET,POST /projects/:id/views` | views; `PATCH,DELETE /projects/:id/views/:vid` |
| `GET,POST /projects/:id/items` | items: `{type:"draft", title, body}` or `{type:"issue", owner, repo, number}` (caller needs read on that repo) |
| `PATCH,DELETE /projects/:id/items/:iid` | edit draft / archive / delete |
| `PUT /projects/:id/items/:iid/fields/:fid` | set value: `{option_id|text|number|date|null}` |

UI: org and repo project lists with a new-project form; `/projects/:id` renders views as a
kanban board (HTML5 drag-and-drop between status columns, no new deps) or a table; add draft
items and existing issues; edit custom field values inline; manage fields and options.

Not ported (documented divergence): project workflows/automations, GraphQL node ids, roadmaps,
project-level permissions and collaborators, `projects_v2` webhook events.
