import { afterEach, describe, expect, test } from "bun:test";
import { checkWebhookUrl, isPrivateAddress } from "../src/services/webhook-url.ts";

/** Webhook targets are chosen by repo admins and fetched by the server: the SSRF guard is what keeps that safe. */
const allow = Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS;
afterEach(() => {
  Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = allow;
});

describe("isPrivateAddress", () => {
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
