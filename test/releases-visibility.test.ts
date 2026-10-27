import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};
let draftId: number;
let publishedId: number;
let draftAssetId: number;
let publishedAssetId: number;
const base = "/api/v1/repos/owner/releases";
function request(who: string | null, path: string, init: RequestInit = {}) {
  return srv.fetch(base + path, { ...init, headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...init.headers } });
}

beforeAll(async () => {
  srv = await startTestServer();
  const users = new Map<string, string>();
  for (const username of ["owner", "writer", "reader", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username, email: `${username}@example.com`, password: "testpassword" });
    users.set(username, user.id);
    tokens[username] = createToken(srv.ctx.db, user.id, { name: "test" }).token;
  }
  // The repository itself is public; only draft visibility differs between these callers.
  const repo = await (await srv.fetch("/api/v1/user/repos", { method: "POST", headers: { authorization: `Bearer ${tokens.owner}`, "content-type": "application/json" }, body: JSON.stringify({ name: "releases", visibility: "public" }) })).json() as { id: number };
  for (const [username, permission] of [["writer", "write"], ["reader", "read"]]) {
    await request("owner", `/collaborators/${username}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ permission }) });
  }
  const insert = (tag: string, draft: boolean) => Number(srv.ctx.db.query<{ id: number }, [number, string, string, number, string, string | null]>("INSERT INTO releases (repo_id, tag_name, target_commitish, name, body, draft, prerelease, creator_id, published_at) VALUES (?, ?, 'main', ?, 'private release notes', ?, 0, ?, ?) RETURNING id").get(repo.id, tag, tag, draft ? 1 : 0, users.get("owner")!, draft ? null : new Date().toISOString())?.id);
  draftId = insert("draft-v1", true);
  publishedId = insert("v1", false);
  const insertAsset = (releaseId: number) => Number(srv.ctx.db.query<{ id: number }, [number, Uint8Array, string]>("INSERT INTO release_assets (release_id, name, size, content_type, data, creator_id) VALUES (?, 'asset.bin', 7, 'application/octet-stream', ?, ?) RETURNING id").get(releaseId, new TextEncoder().encode("payload"), users.get("owner")!)?.id);
  draftAssetId = insertAsset(draftId);
  publishedAssetId = insertAsset(publishedId);
});
afterAll(async () => { await srv.cleanup(); });

describe("draft release visibility", () => {
  for (const who of [null, "reader", "outsider"]) {
    test(`${who ?? "anonymous"} sees published releases and cannot discover draft metadata or assets`, async () => {
      const list = await (await request(who, "/releases")).json() as Array<{ id: number }>;
      expect(list.map((r) => r.id)).toEqual([publishedId]);
      for (const path of [`/releases/${draftId}`, "/releases/tags/draft-v1", `/releases/assets/${draftAssetId}`]) {
        expect((await request(who, path)).status).toBe(404);
      }
      for (const path of [`/releases/${publishedId}`, "/releases/tags/v1", "/releases/latest", `/releases/assets/${publishedAssetId}`]) {
        expect((await request(who, path)).status).toBe(200);
      }
    });
  }
  for (const who of ["owner", "writer"]) {
    test(`${who} can read drafts and their assets`, async () => {
      const list = await (await request(who, "/releases")).json() as Array<{ id: number }>;
      expect(list.map((r) => r.id)).toContain(draftId);
      for (const path of [`/releases/${draftId}`, "/releases/tags/draft-v1", `/releases/assets/${draftAssetId}`]) {
        expect((await request(who, path)).status).toBe(200);
      }
    });
  }
  test("removing write permission hides a draft immediately", async () => {
    expect((await request("writer", `/releases/${draftId}`)).status).toBe(200);
    expect((await request("owner", "/collaborators/writer", { method: "DELETE" })).status).toBe(204);
    expect((await request("writer", `/releases/${draftId}`)).status).toBe(404);
    expect((await request("writer", `/releases/assets/${draftAssetId}`)).status).toBe(404);
  });
});

describe("release uploads", () => {
  test("an oversized chunked upload returns 413 and leaves no asset or temporary file", async () => {
    const { readdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 64) controller.enqueue(chunk);
        else { controller.enqueue(new Uint8Array(1)); controller.close(); }
      },
    });
    const response = await request("owner", `/releases/${publishedId}/assets?name=too-large`, { method: "POST", body, headers: { "content-type": "application/octet-stream" } });
    expect(response.status).toBe(413);
    expect(srv.ctx.db.query("SELECT 1 FROM release_assets WHERE release_id = ? AND name = 'too-large'").get(publishedId)).toBeNull();
    expect(await readdir(join(srv.dataDir, "tmp", "release-uploads")).catch(() => [])).toEqual([]);
  });

  test("chunked uploads remain downloadable and leave no temporary file", async () => {
    const { readdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode("chunk one"));
      controller.enqueue(new TextEncoder().encode(" and two"));
      controller.close();
    } });
    const uploaded = await request("owner", `/releases/${publishedId}/assets?name=streamed`, { method: "POST", body });
    expect(uploaded.status).toBe(201);
    const asset = await uploaded.json() as { id: number; size: number };
    expect(asset.size).toBe(17);
    expect(await (await request(null, `/releases/assets/${asset.id}`)).text()).toBe("chunk one and two");
    expect(await readdir(join(srv.dataDir, "tmp", "release-uploads")).catch(() => [])).toEqual([]);
  });

  test("a reader is rejected before the upload body is read", async () => {
    const { createApp } = await import("../src/server.ts");
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(1)); controller.close(); } }, { highWaterMark: 0 });
    const response = await createApp(srv.ctx).fetch(new Request(srv.url + base + `/releases/${publishedId}/assets?name=forbidden`, { method: "POST", headers: { authorization: `Bearer ${tokens.reader}` }, body }));
    expect(response.status).toBe(403);
    expect(pulls).toBe(0);
  });
});
