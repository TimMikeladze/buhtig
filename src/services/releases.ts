import type { Database } from "bun:sqlite";
import * as gb from "../git/browse.ts";
import { git } from "../git/exec.ts";
import { ServiceError } from "./errors.ts";
import { atLeast } from "../perm.ts";
import { permissionFor, repoDir, type Repo } from "./repos.ts";
import type { User } from "./users.ts";

export interface ReleaseAsset {
  id: number;
  release_id: number;
  name: string;
  size: number;
  content_type: string;
  created_at: string;
  download_url: string;
}

export interface Release {
  id: number;
  tag_name: string;
  target_commitish: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  created_at: string;
  published_at: string | null;
  creator: string | null;
  assets: ReleaseAsset[];
}

interface ReleaseRow {
  id: number;
  repo_id: number;
  tag_name: string;
  target_commitish: string;
  name: string;
  body: string;
  draft: number;
  prerelease: number;
  creator_id: string | null;
  created_at: string;
  published_at: string | null;
}

const MAX_BODY = 65536;
export const MAX_ASSET_BYTES = 64 * 1024 * 1024;

function toRelease(db: Database, row: ReleaseRow, fullName: string): Release {
  const creator = row.creator_id ? (db.query<{ username: string }, [string]>("SELECT displayUsername AS username FROM user WHERE id = ?").get(row.creator_id)?.username ?? null) : null;
  const assets = db
    .query<Omit<ReleaseAsset, "download_url">, [number]>("SELECT id, release_id, name, size, content_type, created_at FROM release_assets WHERE release_id = ? ORDER BY name")
    .all(row.id)
    .map((a) => ({ ...a, download_url: `/api/v1/repos/${fullName}/releases/assets/${a.id}` }));
  return {
    id: row.id,
    tag_name: row.tag_name,
    target_commitish: row.target_commitish,
    name: row.name || row.tag_name,
    body: row.body,
    draft: row.draft === 1,
    prerelease: row.prerelease === 1,
    created_at: row.created_at,
    published_at: row.published_at,
    creator,
    assets,
  };
}

function rowFor(db: Database, repo: Repo, id: number): ReleaseRow {
  const row = db.query<ReleaseRow, [number, number]>("SELECT * FROM releases WHERE repo_id = ? AND id = ?").get(repo.id, id);
  if (!row) throw new ServiceError("not_found", "Release not found");
  return row;
}

function checkTag(tag: string): string {
  if (!/^[\w.\-/]{1,200}$/.test(tag) || tag.startsWith("-") || tag.includes("..") || tag.endsWith(".lock")) throw new ServiceError("invalid", "invalid tag name");
  return tag;
}

function canReadDrafts(db: Database, repo: Repo, user: User | null): boolean {
  return user !== null && atLeast(permissionFor(db, user, repo, true), "write");
}

export function listReleases(db: Database, repo: Repo, user: User | null = null): Release[] {
  const fullName = `${repo.owner}/${repo.name}`;
  return db
    .query<ReleaseRow, [number, boolean]>("SELECT * FROM releases WHERE repo_id = ? AND (draft = 0 OR ?) ORDER BY created_at DESC, id DESC")
    .all(repo.id, canReadDrafts(db, repo, user))
    .map((r) => toRelease(db, r, fullName));
}

export function getRelease(db: Database, repo: Repo, id: number, user: User | null = null): Release | null {
  const row = db.query<ReleaseRow, [number, number, boolean]>("SELECT * FROM releases WHERE repo_id = ? AND id = ? AND (draft = 0 OR ?)").get(repo.id, id, canReadDrafts(db, repo, user));
  return row ? toRelease(db, row, `${repo.owner}/${repo.name}`) : null;
}

/** The newest published (non-draft) release. */
export function latestRelease(db: Database, repo: Repo): Release | null {
  const row = db.query<ReleaseRow, [number]>("SELECT * FROM releases WHERE repo_id = ? AND draft = 0 AND published_at IS NOT NULL ORDER BY published_at DESC, id DESC LIMIT 1").get(repo.id);
  return row ? toRelease(db, row, `${repo.owner}/${repo.name}`) : null;
}

export function releaseByTag(db: Database, repo: Repo, tag: string, user: User | null = null): Release | null {
  const row = db.query<ReleaseRow, [number, string, boolean]>("SELECT * FROM releases WHERE repo_id = ? AND tag_name = ? AND (draft = 0 OR ?)").get(repo.id, tag, canReadDrafts(db, repo, user));
  return row ? toRelease(db, row, `${repo.owner}/${repo.name}`) : null;
}

export interface NewRelease {
  tag_name: string;
  /** Branch or sha the tag points at (or will be created at). Defaults to the default branch. */
  target_commitish?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
}

/**
 * Creates a release. A missing tag is created as a lightweight tag at `target_commitish`
 * (GitHub does the same, annotated). Needs write; `published_at` is set unless it is a draft.
 */
export async function createRelease(db: Database, dataDir: string, repo: Repo, actor: User, input: NewRelease): Promise<Release> {
  const tag = checkTag(input.tag_name);
  if (db.query("SELECT 1 FROM releases WHERE repo_id = ? AND tag_name = ?").get(repo.id, tag)) throw new ServiceError("conflict", `a release for ${tag} already exists`);
  if ((input.body ?? "").length > MAX_BODY) throw new ServiceError("invalid", "body must be at most 65536 characters");
  const dir = repoDir(dataDir, repo);
  let sha = await gb.resolveCommit(dir, `refs/tags/${tag}`);
  if (!sha) {
    const target = input.target_commitish || repo.default_branch;
    sha =
      (await gb.resolveCommit(dir, `refs/heads/${target}`)) ??
      (await gb.resolveCommit(dir, target));
    if (!sha) throw new ServiceError("invalid", `${target} is not a branch or commit in this repository`);
    const res = await git(["update-ref", `refs/tags/${tag}`, sha], { cwd: dir });
    if (res.code !== 0) throw new ServiceError("invalid", `creating tag ${tag} failed: ${res.stderr.trim()}`);
  }
  const row = db
    .query<ReleaseRow, [number, string, string, string, string, number, number, string]>(
      `INSERT INTO releases (repo_id, tag_name, target_commitish, name, body, draft, prerelease, creator_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    )
    .get(repo.id, tag, input.target_commitish ?? repo.default_branch, input.name ?? "", input.body ?? "", input.draft ? 1 : 0, input.prerelease ? 1 : 0, actor.id) as ReleaseRow;
  if (!row.draft) db.query(`UPDATE releases SET published_at = ${"strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"} WHERE id = ?`).run(row.id);
  return toRelease(db, rowFor(db, repo, row.id), `${repo.owner}/${repo.name}`);
}

export interface ReleaseUpdate {
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  /** Publishing a draft. */
  make_latest?: boolean;
}

export function updateRelease(db: Database, repo: Repo, id: number, input: ReleaseUpdate): Release {
  const row = rowFor(db, repo, id);
  if ((input.body ?? row.body).length > MAX_BODY) throw new ServiceError("invalid", "body must be at most 65536 characters");
  const draft = input.draft === undefined ? row.draft : input.draft ? 1 : 0;
  db.query(
    `UPDATE releases SET name = ?, body = ?, draft = ?, prerelease = ?,
      published_at = CASE WHEN ? = 0 AND published_at IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE published_at END
     WHERE id = ?`,
  ).run(input.name ?? row.name, input.body ?? row.body, draft, input.prerelease === undefined ? row.prerelease : input.prerelease ? 1 : 0, draft, row.id);
  return toRelease(db, rowFor(db, repo, id), `${repo.owner}/${repo.name}`);
}

export function deleteRelease(db: Database, repo: Repo, id: number): void {
  db.query("DELETE FROM releases WHERE id = ?").run(rowFor(db, repo, id).id);
}

// ---- assets ----

export function uploadAsset(db: Database, repo: Repo, releaseId: number, actor: User, name: string, contentType: string, bytes: Uint8Array): ReleaseAsset {
  rowFor(db, repo, releaseId);
  const clean = name.trim().replace(/[/\\]/g, "-");
  if (!clean || clean.length > 200) throw new ServiceError("invalid", "invalid asset name");
  if (bytes.byteLength === 0) throw new ServiceError("invalid", "asset is empty");
  if (bytes.byteLength > MAX_ASSET_BYTES) throw new ServiceError("invalid", "assets are at most 64 MiB");
  if (db.query("SELECT 1 FROM release_assets WHERE release_id = ? AND name = ?").get(releaseId, clean)) throw new ServiceError("conflict", `asset ${clean} already exists`);
  const row = db
    .query<{ id: number }, [number, string, number, string, Uint8Array, string]>(
      "INSERT INTO release_assets (release_id, name, size, content_type, data, creator_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .get(releaseId, clean, bytes.byteLength, contentType || "application/octet-stream", bytes, actor.id) as { id: number };
  const asset = db.query<Omit<ReleaseAsset, "download_url">, [number]>("SELECT id, release_id, name, size, content_type, created_at FROM release_assets WHERE id = ?").get(row.id);
  return { ...(asset as Omit<ReleaseAsset, "download_url">), download_url: `/api/v1/repos/${repo.owner}/${repo.name}/releases/assets/${row.id}` };
}

export interface AssetBytes {
  name: string;
  content_type: string;
  data: Uint8Array;
}

export function assetBytes(db: Database, repo: Repo, assetId: number, user: User | null = null): AssetBytes | null {
  const row = db.query<{ name: string; content_type: string; data: Uint8Array }, [number, number, boolean]>(
    "SELECT a.name, a.content_type, a.data FROM release_assets a JOIN releases r ON r.id = a.release_id WHERE r.repo_id = ? AND a.id = ? AND (r.draft = 0 OR ?)",
  ).get(repo.id, assetId, canReadDrafts(db, repo, user));
  return row ? { name: row.name, content_type: row.content_type, data: row.data } : null;
}

export function deleteAsset(db: Database, repo: Repo, assetId: number): void {
  const res = db.query("DELETE FROM release_assets WHERE id = ? AND release_id IN (SELECT id FROM releases WHERE repo_id = ?)").run(assetId, repo.id);
  if (res.changes === 0) throw new ServiceError("not_found", "Asset not found");
}
