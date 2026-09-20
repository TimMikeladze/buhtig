import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isHashedAsset, loadDistDir } from "../src/web/assets.ts";
import { getEmbeddedAssets } from "../src/web/embedded.ts";
import { makeTempDir, startTestServer, type TestServer } from "./helpers.ts";

const HTML = "text/html";

/** A stand-in for web/dist so these tests don't depend on a local build. */
async function makeFixtureDist(): Promise<string> {
  const dir = await makeTempDir("buhtig-dist-");
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "index.html"), '<!doctype html><div id="root"></div><script src="/theme-init.js"></script>');
  await writeFile(join(dir, "theme-init.js"), "document.documentElement.className = 'dark';");
  await writeFile(join(dir, "assets/x-abc123.js"), "export const x = 1;");
  await writeFile(join(dir, "assets/app-Ab_c-9Zq.css"), "body{margin:0}");
  await writeFile(join(dir, "assets/logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  return dir;
}

function expectUiHeaders(res: Response): void {
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  const csp = res.headers.get("content-security-policy") ?? "";
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(res.headers.get("referrer-policy")).toBe("same-origin");
  expect(res.headers.get("x-frame-options")).toBe("DENY");
}

describe("web serving", () => {
  let srv: TestServer;
  let dist: string;

  beforeAll(async () => {
    dist = await makeFixtureDist();
    srv = await startTestServer({ web: loadDistDir(dist) });
  });

  afterAll(async () => {
    await srv.cleanup();
    await rm(dist, { recursive: true, force: true });
  });

  test("hashed assets are immutable, with the right type and security headers", async () => {
    const js = await srv.fetch("/assets/x-abc123.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expectUiHeaders(js);
    expect(await js.text()).toBe("export const x = 1;");

    const css = await srv.fetch("/assets/app-Ab_c-9Zq.css");
    expect(css.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
  });

  test("unhashed files are not cached as immutable", async () => {
    for (const path of ["/theme-init.js", "/assets/logo.svg", "/index.html"]) {
      const res = await srv.fetch(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expectUiHeaders(res);
    }
  });

  test("index.html requested directly carries the CSP and frame protections", async () => {
    const res = await srv.fetch("/index.html");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expectUiHeaders(res);
  });

  test("navigations to any other path get index.html, uncached", async () => {
    for (const path of ["/", "/login", "/acme/hello", "/acme/hello/pulls/2/files", "/acme/hello/blob/feature/greeting/src/main.ts"]) {
      const res = await srv.fetch(path, { headers: { accept: `${HTML},application/xhtml+xml;q=0.9,*/*;q=0.8` } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expectUiHeaders(res);
      expect(await res.text()).toContain('<div id="root">');
    }
  });

  test("a plain GET without an Accept header also gets the app", async () => {
    const res = await fetch(srv.url + "/acme", { headers: { accept: "" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain(HTML);
  });

  test("HEAD returns the headers without a body", async () => {
    const res = await srv.fetch("/acme/hello", { method: "HEAD", headers: { accept: HTML } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBeTruthy();
    expect(await res.text()).toBe("");
  });

  test("clients asking for JSON or images get a 404, not the app", async () => {
    for (const accept of ["application/json", "image/png"]) {
      const res = await srv.fetch("/acme/hello", { headers: { accept } });
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
    }
  });

  test("writes are never answered with the app", async () => {
    const res = await srv.fetch("/acme/hello", { method: "POST", headers: { accept: HTML } });
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  test("a missing /assets/ file is a 404, not the app", async () => {
    const res = await srv.fetch("/assets/missing-abc123.js", { headers: { accept: HTML } });
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  test("/api paths keep their JSON 404s", async () => {
    for (const path of ["/api", "/api/", "/api/v1/nope", "/api/v1/repos/acme/nope/x"]) {
      const res = await srv.fetch(path, { headers: { accept: HTML } });
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
    }
  });

  test("/internal is never the app", async () => {
    for (const path of ["/internal", "/internal/nope"]) {
      const res = await srv.fetch(path, { headers: { accept: HTML } });
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
    }
  });

  test("/healthz stays the health check", async () => {
    const res = await srv.fetch("/healthz", { headers: { accept: HTML } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", version: expect.any(String) });
  });

  test("git smart HTTP paths behave as before, never index.html", async () => {
    for (const path of ["/acme/hello.git/info/refs?service=git-upload-pack", "/acme/hello.git/HEAD", "/acme/hello.git", "/acme/hello.git/git-receive-pack", "/acme/hello/info/refs?service=git-upload-pack", "/acme/hello/git-upload-pack"]) {
      const res = await srv.fetch(path, { headers: { accept: HTML } });
      expect(res.status).not.toBe(200);
      expect(await res.text()).not.toContain('<div id="root">');
    }
  });
});

describe("without a built UI", () => {
  let srv: TestServer;

  beforeAll(async () => {
    srv = await startTestServer({ web: new Map() });
  });
  afterAll(() => srv.cleanup());

  test("navigations get a page saying to build it, and the API is unaffected", async () => {
    const res = await srv.fetch("/", { headers: { accept: HTML } });
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("bun run build:web");
    expectUiHeaders(res);
    expect((await srv.fetch("/api/v1/nope")).status).toBe(404);
    expect((await srv.fetch("/healthz")).status).toBe(200);
  });
});

describe("embedded assets", () => {
  test("the committed stub has nothing embedded", async () => {
    expect((await getEmbeddedAssets()).size).toBe(0);
  });
});

describe("isHashedAsset", () => {
  test("matches Vite's name-hash.ext output", () => {
    for (const p of ["/assets/index-XJYc5cPW.js", "/assets/rolldown-runtime-CbXtAM7H.js", "/assets/index-CVAQ85ro.css", "/assets/a-b_c-9Zq_-x1.js", "/assets/x-abc123.js", "/assets/index-XJYc5cPW.js.map"]) {
      expect(isHashedAsset(p)).toBe(true);
    }
  });

  test("rejects unhashed names and other directories", () => {
    for (const p of ["/theme-init.js", "/index.html", "/assets/logo.svg", "/assets/my-logo.svg", "/x/assets/index-XJYc5cPW.js", "/assets/sub/index-XJYc5cPW.js"]) {
      expect(isHashedAsset(p)).toBe(false);
    }
  });
});
