import { expect, test } from "bun:test";
import { join } from "node:path";
import { LogShipper } from "../src/runner-logs.ts";

test("shutdown yields to an in-flight log request and drains the next batch", async () => {
  const fixture = `import { LogShipper } from ${JSON.stringify(join(import.meta.dir, "../src/runner-logs.ts"))};
    const received: string[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const body = await req.json() as { lines: {line:string}[] };
      await Bun.sleep(30);
      received.push(...body.lines.map(line => line.line));
      return new Response("{}");
    } });
    const shipper = new LogShipper("http://127.0.0.1:" + server.port, "runner", "attempt");
    shipper.add("first", "stdout");
    void shipper.flush();
    shipper.add("second", "stdout");
    await shipper.stop();
    console.log(JSON.stringify(received));
    await server.stop(true);`;
  const child = Bun.spawn(["bun", "--eval", fixture], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill("SIGKILL"), 1500);
  try {
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(JSON.parse(stdout)).toEqual(["first", "second"]);
  } finally { clearTimeout(timer); child.kill(); }
}, 3000);

test("large escaped Unicode logs are split into requests below the JSON body limit", async () => {
  const sizes: number[] = [];
  const credentials: (string | null)[] = [];
  let received = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const text = await req.text();
    sizes.push(Buffer.byteLength(text));
    received += (JSON.parse(text) as { lines: unknown[] }).lines.length;
    credentials.push(req.headers.get("x-buhtig-job-token"));
    return new Response("{}");
  } });
  try {
    const shipper = new LogShipper(`http://127.0.0.1:${server.port}`, "runner", "attempt");
    for (let n = 0; n < 100; n++) shipper.add("😀\u0000".repeat(1500), "stdout");
    await shipper.stop();
    expect(received).toBe(100);
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.every((size) => size < 1024 * 1024)).toBe(true);
    expect(credentials.every((token) => token === "attempt")).toBe(true);
  } finally { await server.stop(true); }
});

test("a server error retries the retained batch and a permanent failure rejects shutdown", async () => {
  let requests = 0;
  const received: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    requests++;
    if (requests === 1) return new Response("busy", { status: 503 });
    const body = await req.json() as { lines: { line: string }[] };
    received.push(...body.lines.map((line) => line.line));
    return new Response("{}");
  } });
  try {
    const shipper = new LogShipper(`http://127.0.0.1:${server.port}`, "runner", "attempt", { retryDelayMs: 1 });
    shipper.add("retained", "stdout");
    await shipper.stop();
    expect(received).toEqual(["retained"]);
    await server.stop(true);
    const rejecting = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("expired", { status: 404 }) });
    try {
      const failed = new LogShipper(`http://127.0.0.1:${rejecting.port}`, "runner", "attempt", { onError: () => {} });
      failed.add("cannot disappear", "stdout");
      await expect(failed.stop()).rejects.toThrow("404");
    } finally { await rejecting.stop(true); }
  } finally { await server.stop(true); }
});

test("a stalled request times out and rapid output fails within a bounded queue", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() { await Bun.sleep(500); return new Response("{}"); } });
  try {
    const shipper = new LogShipper(`http://127.0.0.1:${server.port}`, "runner", "attempt", { requestTimeoutMs: 20, retryDelayMs: 1, onError: () => {} });
    shipper.add("timeout", "stdout");
    await expect(shipper.stop()).rejects.toThrow();
    const bounded = new LogShipper(`http://127.0.0.1:${server.port}`, "runner", "attempt", { maxQueueBytes: 1024, maxQueueLines: 5, onError: () => {} });
    for (let n = 0; n < 100; n++) bounded.add("x".repeat(1000), "stdout");
    await expect(bounded.stop()).rejects.toThrow("queue");
  } finally { await server.stop(true); }
});

test("shutdown drains lines added immediately after an empty timer flush", async () => {
  const received: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const body = await request.json() as { lines: { line: string }[] };
    received.push(...body.lines.map((entry) => entry.line));
    return Response.json({ ok: true });
  } });
  try {
    const shipper = new LogShipper(`http://127.0.0.1:${server.port}`, "runner", "attempt");
    void shipper.flush();
    shipper.add("after idle", "stdout");
    await shipper.stop();
    expect(received).toEqual(["after idle"]);
  } finally { await server.stop(true); }
});
