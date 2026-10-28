import { describe, expect, test } from "bun:test";
import { GhClient } from "./client.ts";
import { createGhApp, startGhServer } from "./server.ts";

const ORIGIN = "http://127.0.0.1:47070";
const ISSUE_PATH = "/api/v1/repos/o/r/issues";
const ISSUE = { number: 1, title: "Synthetic issue", state: "open", user: { id: 1, login: "fixture" }, labels: [], assignees: [], comments: 0, created_at: "", updated_at: "" };

function fixture(origin = ORIGIN) {
  const calls: { method: string; path: string; authorization: string | null; body?: RequestInit["body"] }[] = [];
  const fetcher = async (input: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const path = new URL(input).pathname;
    calls.push({ method, path, authorization: new Headers(init?.headers).get("authorization"), body: init?.body });
    if (path === "/user") return Response.json({ id: 1, login: "fixture", created_at: "" });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(ISSUE, { status: method === "POST" ? 201 : 200 });
  };
  const app = createGhApp({ client: new GhClient("synthetic-gh-security-token", "http://upstream.invalid", fetcher), origin });
  return { app, calls, fetcher };
}

describe("gh request boundary", () => {
  const rejected: { name: string; url?: string; method?: string; headers?: Record<string, string>; body?: string; status?: number }[] = [
    { name: "foreign Host on a read", url: "http://attacker.invalid:47070/api/v1/user" },
    { name: "foreign Host header on a local URL", headers: { Host: "attacker.invalid:47070" } },
    { name: "a loopback Host on another port", headers: { Host: "127.0.0.1:47071" } },
    { name: "a localhost suffix domain", headers: { Host: "localhost.attacker.invalid:47070" } },
    { name: "foreign Origin on a read", headers: { Origin: "https://attacker.invalid" } },
    { name: "opaque Origin", headers: { Origin: "null" } },
    { name: "an Origin on another local port", headers: { Origin: "http://127.0.0.1:47071" } },
    { name: "cross-site Fetch Metadata", headers: { "Sec-Fetch-Site": "cross-site" } },
    { name: "same-site Fetch Metadata", headers: { "Sec-Fetch-Site": "same-site" } },
    { name: "forwarded headers that claim a trusted host", headers: { Host: "attacker.invalid:47070", "X-Forwarded-Host": "127.0.0.1:47070", "X-Forwarded-Proto": "http", Forwarded: "host=127.0.0.1:47070;proto=http" } },
    { name: "the cross-site text/plain issue creation", method: "POST", headers: { Origin: "https://attacker.invalid", "Sec-Fetch-Site": "cross-site", "Content-Type": "text/plain" }, body: '{"title":"Cross-site issue"}' },
    { name: "foreign Origin despite JSON and same-origin metadata", method: "POST", headers: { Origin: "https://attacker.invalid", "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" }, body: '{"title":"Cross-site issue"}' },
    { name: "cross-site metadata despite a matching Origin", method: "POST", headers: { Origin: ORIGIN, "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" }, body: '{"title":"Cross-site issue"}' },
    { name: "text/plain JSON without browser headers", method: "POST", headers: { "Content-Type": "text/plain" }, body: '{"title":"Form issue"}', status: 415 },
    { name: "text/plain JSON with a matching Origin", method: "POST", headers: { Origin: ORIGIN, "Content-Type": "text/plain" }, body: '{"title":"Form issue"}', status: 415 },
    { name: "URL-encoded JSON-compatible issue creation", method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: '{"title":"Form issue"}', status: 415 },
    { name: "a bodyless form action without browser provenance", url: `${ORIGIN}${ISSUE_PATH}/1/close`, method: "POST" },
  ];

  for (const scenario of rejected) {
    test(`rejects ${scenario.name} before using the GitHub credential`, async () => {
      const { app, calls } = fixture();
      const res = await app.request(scenario.url ?? `${ORIGIN}${scenario.method ? ISSUE_PATH : "/api/v1/user"}`, {
        method: scenario.method ?? "GET",
        headers: scenario.headers,
        body: scenario.body,
      });
      expect({ status: res.status, upstream: calls }).toEqual({ status: scenario.status ?? 403, upstream: [] });
      const data = await res.json() as { error: { code: string } };
      expect(data.error.code).toBe(scenario.status === 415 ? "unsupported_media_type" : "forbidden");
    });
  }

  for (const authority of ["localhost:47070", "127.0.0.1:47070", "[::1]:47070"]) {
    test(`allows local reads and same-origin JSON writes through ${authority}`, async () => {
      const { app, calls } = fixture();
      const origin = `http://${authority}`;
      const read = await app.request(`${origin}/api/v1/user`);
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ username: "fixture" });
      const write = await app.request(`${origin}${ISSUE_PATH}`, {
        method: "POST",
        headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json; charset=utf-8" },
        body: '{"title":"Synthetic issue"}',
      });
      expect(write.status).toBe(201);
      expect(await write.json()).toMatchObject({ number: 1, title: "Synthetic issue" });
      expect(calls).toMatchObject([
        { method: "GET", path: "/user", authorization: "Bearer synthetic-gh-security-token" },
        { method: "POST", path: "/repos/o/r/issues", authorization: "Bearer synthetic-gh-security-token", body: '{"title":"Synthetic issue"}' },
      ]);
    });
  }

  test("allows no-Origin CLI requests that explicitly send JSON", async () => {
    const { app, calls } = fixture();
    const res = await app.request(`${ORIGIN}${ISSUE_PATH}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"title":"Synthetic issue"}' });
    expect(res.status).toBe(201);
    expect(calls).toHaveLength(1);
  });

  test("a specific remote origin allows only its configured authority", async () => {
    const origin = "http://workstation.invalid:47070";
    const { app, calls } = fixture(origin);
    const accepted = await app.request(`${origin}${ISSUE_PATH}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: '{"title":"Synthetic issue"}' });
    expect(accepted.status).toBe(201);
    calls.length = 0;
    for (const host of ["attacker.invalid:47070", "127.0.0.1:47070"]) {
      const rejected = await app.request(`http://${host}/api/v1/user`);
      expect({ status: rejected.status, upstream: calls }).toEqual({ status: 403, upstream: [] });
    }
  });

  test("allows the UI's bodyless close and delete requests with same-origin provenance", async () => {
    const { app, calls } = fixture();
    const close = await app.request(`${ORIGIN}${ISSUE_PATH}/1/close`, { method: "POST", headers: { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" } });
    expect(close.status).toBe(200);
    const remove = await app.request(`${ORIGIN}${ISSUE_PATH}/1/comments/2`, { method: "DELETE", headers: { Origin: ORIGIN } });
    expect(remove.status).toBe(204);
    expect(calls).toMatchObject([{ method: "PATCH", body: '{"state":"closed"}' }, { method: "DELETE" }]);
  });

  test("does not let a foreign preflight authorize a JSON mutation", async () => {
    const { app, calls } = fixture();
    const res = await app.request(`${ORIGIN}${ISSUE_PATH}`, { method: "OPTIONS", headers: { Origin: "https://attacker.invalid", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
    expect(res.status).toBe(403);
    expect(res.headers.has("Access-Control-Allow-Origin")).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("gh listening authority", () => {
  test("port 0 reports and protects the actual port", async () => {
    const { fetcher, calls } = fixture();
    const server = await startGhServer({ token: "synthetic-gh-security-token", port: 0, fetcher });
    try {
      expect(server.port).toBeGreaterThan(0);
      expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
      calls.length = 0;
      expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
      expect((await fetch(`${server.url}/api/v1/user`, { headers: { Host: `attacker.invalid:${server.port}` } })).status).toBe(403);
      expect(calls).toEqual([]);
      const write = await fetch(`${server.url}${ISSUE_PATH}`, { method: "POST", headers: { Origin: server.url, "Content-Type": "application/json" }, body: '{"title":"Synthetic issue"}' });
      expect(write.status).toBe(201);
      const close = await fetch(`${server.url}${ISSUE_PATH}/1/close`, { method: "POST", headers: { Origin: server.url, "Sec-Fetch-Site": "same-origin" } });
      expect(close.status).toBe(200);
    } finally {
      await server.stop();
    }
  });

  test("an occupied port moves the allowed origin to the next available port", async () => {
    const blocker = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("occupied") });
    const { fetcher } = fixture();
    let server: Awaited<ReturnType<typeof startGhServer>> | undefined;
    try {
      server = await startGhServer({ token: "synthetic-gh-security-token", port: blocker.port, fetcher });
      expect(server.port).toBeGreaterThan(blocker.port!);
      expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
      const res = await fetch(`${server.url}${ISSUE_PATH}`, { method: "POST", headers: { Origin: `http://127.0.0.1:${blocker.port}`, "Content-Type": "application/json" }, body: '{"title":"Wrong-port issue"}' });
      expect(res.status).toBe(403);
    } finally {
      await server?.stop();
      blocker.stop(true);
    }
  });

  test("an IPv6 loopback listener returns a usable bracketed origin", async () => {
    const { fetcher } = fixture();
    const server = await startGhServer({ token: "synthetic-gh-security-token", host: "::1", port: 0, fetcher });
    try {
      expect(server.url).toBe(`http://[::1]:${server.port}`);
      expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
    } finally {
      await server.stop();
    }
  });

  test("an opted-in wildcard bind accepts its configured authority and rejects arbitrary remote hosts", async () => {
    const previous = Bun.env.BUHTIG_UNSAFE_GH_REMOTE;
    Bun.env.BUHTIG_UNSAFE_GH_REMOTE = "1";
    const { fetcher, calls } = fixture();
    let server: Awaited<ReturnType<typeof startGhServer>> | undefined;
    try {
      server = await startGhServer({ token: "synthetic-gh-security-token", host: "0.0.0.0", port: 47070, fetcher });
      calls.length = 0;
      const origin = `http://0.0.0.0:${server.port}`;
      const accepted = await fetch(`${server.url}${ISSUE_PATH}`, { method: "POST", headers: { Host: `0.0.0.0:${server.port}`, Origin: origin, "Content-Type": "application/json" }, body: '{"title":"Synthetic issue"}' });
      expect(accepted.status).toBe(201);
      calls.length = 0;
      const rejected = await fetch(`${server.url}/api/v1/user`, { headers: { Host: `attacker.invalid:${server.port}`, Origin: `http://attacker.invalid:${server.port}` } });
      expect(rejected.status).toBe(403);
      expect(calls).toEqual([]);
    } finally {
      await server?.stop();
      if (previous === undefined) delete Bun.env.BUHTIG_UNSAFE_GH_REMOTE;
      else Bun.env.BUHTIG_UNSAFE_GH_REMOTE = previous;
    }
  });
});
