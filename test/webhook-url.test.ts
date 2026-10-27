import { afterEach, describe, expect, test } from "bun:test";
import { createServer, Socket } from "node:net";
import { checkWebhookUrl, deliverPinned, isPrivateAddress, resolveWebhookTarget } from "../src/services/webhook-url.ts";

/** Webhook targets are chosen by repo admins and fetched by the server: the SSRF guard is what keeps that safe. */
const allow = Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS;
afterEach(() => {
  Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = allow;
});

describe("isPrivateAddress", () => {
  test.each(["::ffff:7f00:1", "0:0:0:0:0:ffff:a00:1", "::ffff:a9fe:a9fe", "fe90::1", "febf::1"])("normalizes %s before rejecting private targets", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });
  test.each(["127.0.0.1", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1"])(
    "%s is private",
    (address) => {
      expect(isPrivateAddress(address)).toBe(true);
    },
  );

  test.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "192.169.0.1", "2606:4700::1111"])("%s is public", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });

  // Translation ranges carry an IPv4 address inside an IPv6 one; the embedded address decides.
  test.each(["2001:0:1234:5678::1", "2002:0a00:0001::1", "2002:a9fe:0001::1"])("%s is private", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  test.each(["2002:0808:0808::1", "2001:db8::1"])("%s is public", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});

describe("checkWebhookUrl", () => {
  test("rejects mapped loopback after URL normalization", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "0";
    await expect(checkWebhookUrl("http://[::ffff:127.0.0.1]/hook")).rejects.toThrow(/private or loopback/);
  });
  test("rejects private and loopback targets when the guard is on", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "0";
    for (const url of ["http://127.0.0.1:9000/hook", "http://169.254.169.254/latest/meta-data/", "http://10.0.0.5/x", "http://localhost:8080/x", "http://foo.internal/x"]) {
      await expect(checkWebhookUrl(url)).rejects.toThrow(/private or loopback/);
    }
  });

  test("rejects anything that is not http(s)", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "0";
    await expect(checkWebhookUrl("file:///etc/passwd")).rejects.toThrow(/http or https/);
    await expect(checkWebhookUrl("not a url")).rejects.toThrow(/not a valid URL/);
  });

  test("a hostname that does not resolve is rejected, not fetched", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "0";
    await expect(checkWebhookUrl("http://buhtig-nothing-here.invalid/hook")).rejects.toThrow(/does not resolve/);
  });

  test("BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1 lets a homelab point at its own network", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
    expect(await checkWebhookUrl("http://127.0.0.1:9000/hook")).toBe("http://127.0.0.1:9000/hook");
  });
});

describe("pinned response limits", () => {
  test("counts chunked response bytes without relying on Content-Length", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
    const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(700)); controller.enqueue(new Uint8Array(700)); controller.close(); },
    })) });
    try {
      const target = await resolveWebhookTarget(receiver.url.toString());
      await expect(deliverPinned(target, {}, "{}", { timeoutMs: 1000, maxResponseBytes: 1024 })).rejects.toThrow("response exceeds 1024 bytes");
    } finally { await receiver.stop(true); }
  });

  test.each([{ limit: 1024, explicit: true }, { limit: 1024 * 1024, explicit: false }])("rejects a response over $limit bytes", async ({ limit, explicit }) => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
    const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(new Uint8Array(limit + 1)) });
    try {
      const target = await resolveWebhookTarget(receiver.url.toString());
      await expect(deliverPinned(target, {}, "{}", { timeoutMs: 1000, ...(explicit ? { maxResponseBytes: limit } : {}) }))
        .rejects.toThrow(`response exceeds ${limit} bytes`);
    } finally { await receiver.stop(true); }
  });

  test("returns a response exactly at the byte limit", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
    const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("12345678") });
    try {
      const target = await resolveWebhookTarget(receiver.url.toString());
      const response = await deliverPinned(target, {}, "{}", { timeoutMs: 1000, maxResponseBytes: 8 });
      expect(await response.text()).toBe("12345678");
    } finally { await receiver.stop(true); }
  });
});

describe("pinned request deadlines", () => {
  test("the request timeout also interrupts a stalled TLS handshake", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
    const sockets = new Set<Socket>();
    const receiver = createServer((socket) => { sockets.add(socket); socket.on("error", () => {}); });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    try {
      const address = receiver.address() as { port: number };
      const target = await resolveWebhookTarget(`https://127.0.0.1:${address.port}/hook`);
      await expect(deliverPinned(target, {}, "{}", { timeoutMs: 25 })).rejects.toThrow("timed out after 25ms");
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });

  test("accepts a successful 204 webhook response", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
    const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 204 }) });
    try {
      const target = await resolveWebhookTarget(receiver.url.toString());
      expect((await deliverPinned(target, {}, "{}", { timeoutMs: 1000 })).status).toBe(204);
    } finally { await receiver.stop(true); }
  });

  test("connection establishment is included in the request timeout", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
    const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ready") });
    const socket = new Socket();
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      const target = await resolveWebhookTarget(receiver.url.toString());
      const request = deliverPinned(target, {}, "{}", { timeoutMs: 25, connect: () => socket });
      const deadline = new Promise<never>((_, reject) => { watchdog = setTimeout(() => reject(new Error("fixture watchdog elapsed")), 250); });
      await expect(Promise.race([request, deadline])).rejects.toThrow("timed out after 25ms");
      expect(socket.destroyed).toBe(true);
    } finally { clearTimeout(watchdog); socket.destroy(); await receiver.stop(true); }
  });

  test("abort cancels a connection that has not completed", async () => {
    Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
    const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ready") });
    const socket = new Socket();
    const abort = new AbortController();
    try {
      const target = await resolveWebhookTarget(receiver.url.toString());
      const request = deliverPinned(target, {}, "{}", { timeoutMs: 250, signal: abort.signal, connect: () => socket });
      abort.abort();
      await expect(request).rejects.toThrow("cancelled");
      expect(socket.destroyed).toBe(true);
    } finally { socket.destroy(); await receiver.stop(true); }
  });
});
