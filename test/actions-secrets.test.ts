import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { openDb } from "../src/db/index.ts";
import { migrations } from "../src/db/migrations.ts";
import { aeadEncrypt, deriveKey, hchacha20, open, poly1305, seal } from "../src/services/crypto.ts";
import { listSecrets, listVariables, orgScope, repoScope, secretsFor, setSecret, setVariable } from "../src/services/secrets.ts";
import type { Repo } from "../src/services/repos.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const bytes = (text: string) => new Uint8Array(Buffer.from(text, "hex"));

/** RFC 8439 §2.8.2 and draft-irtf-cfrg-xchacha §A.3 use the same key, aad and plaintext. */
const KEY = new Uint8Array(Array.from({ length: 32 }, (_, i) => 0x80 + i));
const AAD = bytes("50515253c0c1c2c3c4c5c6c7");
const PLAINTEXT = new TextEncoder().encode(
  "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
);

describe("XChaCha20-Poly1305", () => {
  test("ChaCha20-Poly1305 matches the RFC 8439 vector", () => {
    const { ciphertext, tag } = aeadEncrypt(KEY, bytes("070000004041424344454647"), PLAINTEXT, AAD);
    expect(hex(ciphertext).slice(0, 32)).toBe("d31a8d34648e60db7b86afbc53ef7ec2");
    expect(hex(tag)).toBe("1ae10b594f09e26a7e902ecbd0600691");
  });

  test("HChaCha20 and the XChaCha20 AEAD match the draft vector", () => {
    const nonce = bytes("404142434445464748494a4b4c4d4e4f5051525354555657");
    const subkey = hchacha20(KEY, nonce.subarray(0, 16));
    const nonce12 = new Uint8Array(12);
    nonce12.set(nonce.subarray(16, 24), 4);
    const { ciphertext, tag } = aeadEncrypt(subkey, nonce12, PLAINTEXT, AAD);
    expect(hex(ciphertext).slice(0, 32)).toBe("bd6d179d3e83d43b9576579493c0e939");
    expect(hex(tag)).toBe("c0875924c1c7987947deafd8780acf49");
  });

  test("Poly1305 matches its own RFC vector", () => {
    const key = bytes("85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b");
    expect(hex(poly1305(key, new TextEncoder().encode("Cryptographic Forum Research Group")))).toBe("a8061dc1305136c6c22b8baf0c0127a9");
  });

  test("a sealed box round-trips, and a changed byte, nonce, key or aad does not open", () => {
    const aad = new TextEncoder().encode("repo:1:API_KEY");
    const { nonce, box } = seal(KEY, new TextEncoder().encode("hunter2"), aad);
    expect(new TextDecoder().decode(open(KEY, nonce, box, aad)!)).toBe("hunter2");

    const tampered = new Uint8Array(box);
    tampered[0] = (tampered[0] ?? 0) ^ 1;
    expect(open(KEY, nonce, tampered, aad)).toBeNull();
    expect(open(KEY, new Uint8Array(24), box, aad)).toBeNull();
    expect(open(deriveKey("another key"), nonce, box, aad)).toBeNull();
    expect(open(KEY, nonce, box, new TextEncoder().encode("repo:2:API_KEY"))).toBeNull();
  });

  test("a key may be hex, base64 or a passphrase, and is always 32 bytes", () => {
    expect(deriveKey(hex(KEY))).toEqual(KEY);
    expect(deriveKey(Buffer.from(KEY).toString("base64"))).toEqual(KEY);
    const stretched = deriveKey("correct horse battery staple");
    expect(stretched.length).toBe(32);
    expect(deriveKey("correct horse battery staple")).toEqual(stretched);
  });
});

/** Only the tables these services touch: identity lives in Better Auth's, which is not the subject here. */
const ACTIONS_MIGRATIONS = migrations.filter((m) => m.id === 1 || m.id === 12);

function fixture(): { db: Database; repo: Repo } {
  const db = openDb(":memory:", ACTIONS_MIGRATIONS);
  const repo = { id: 1, owner: "acme", owner_type: "org", owner_user_id: null, owner_org_id: "org1", name: "widgets" } as Repo;
  return { db, repo };
}

describe("secrets and variables", () => {
  test("a repo secret shadows the org's, and a stored secret never comes back as a value", () => {
    const { db, repo } = fixture();
    setSecret(db, orgScope("org1"), "shared", "org-value");
    setSecret(db, orgScope("org1"), "only_org", "org-only");
    setSecret(db, repoScope(repo), "shared", "repo-value");

    expect(secretsFor(db, repo)).toEqual({ SHARED: "repo-value", ONLY_ORG: "org-only" });
    expect(listSecrets(db, repoScope(repo)).map((s) => s.name)).toEqual(["SHARED"]);
    expect(JSON.stringify(listSecrets(db, repoScope(repo)))).not.toContain("repo-value");
    // On disk it is a ciphertext, not the value.
    const row = db.query<{ ciphertext: string }, []>("SELECT ciphertext FROM actions_secrets WHERE name = 'SHARED' AND scope_type = 'repo'").get()!;
    expect(Buffer.from(row.ciphertext, "base64").toString("utf8")).not.toContain("repo-value");
  });

  test("variables follow the same precedence and are readable", () => {
    const { db, repo } = fixture();
    setVariable(db, orgScope("org1"), "region", "eu");
    setVariable(db, repoScope(repo), "region", "us");
    setVariable(db, orgScope("org1"), "tier", "free");
    expect(listVariables(db, repo)).toEqual({ REGION: "us", TIER: "free" });
  });

  test("names are validated and GITHUB_ is reserved", () => {
    const { db, repo } = fixture();
    for (const bad of ["1abc", "has space", "has-dash", "GITHUB_TOKEN", ""]) {
      expect(() => setSecret(db, repoScope(repo), bad, "x")).toThrow();
    }
    expect(setSecret(db, repoScope(repo), "ok_name2", "x").name).toBe("OK_NAME2");
  });

  test("a secret written under one key does not open under another", () => {
    const { db, repo } = fixture();
    setSecret(db, repoScope(repo), "API_KEY", "value");
    const moved = openDb(":memory:", ACTIONS_MIGRATIONS);
    const row = db.query<{ ciphertext: string; nonce: string }, []>("SELECT ciphertext, nonce FROM actions_secrets").get()!;
    moved.query("INSERT INTO actions_secrets (scope_type, scope_id, name, ciphertext, nonce) VALUES ('repo', '1', 'API_KEY', ?, ?)").run(
      row.ciphertext,
      row.nonce,
    );
    // Different database, different generated key: the row is inert rather than readable.
    expect(secretsFor(moved, { id: 1, owner_org_id: null } as Repo)).toEqual({});
  });
});
