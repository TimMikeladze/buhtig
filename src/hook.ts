const ZERO = /^0+$/;

interface Reply {
  allowed: boolean;
  rejections: { ref: string; message: string }[];
}

/** `bunhub hook pre-receive`, run by git: sends the ref updates from stdin to the server, which decides. Exit 1 rejects the push. */
export async function runPreReceive(): Promise<void> {
  const url = Bun.env.BUNHUB_URL;
  const secret = Bun.env.BUNHUB_INTERNAL_SECRET;
  const repoId = Number(Bun.env.BUNHUB_REPO_ID);
  if (!url || !secret || !repoId) {
    console.error("bunhub: this repository only accepts pushes through the bunhub server");
    process.exit(1);
  }
  const updates = (await Bun.stdin.text())
    .split("\n")
    .map((l) => l.trim().split(" "))
    .filter((p) => p.length === 3)
    .map(([old, next, ref]) => ({ ref: ref!, old: ZERO.test(old!) ? null : old!, new: ZERO.test(next!) ? null : next! }));
  if (updates.length === 0) return;

  let reply: Reply;
  try {
    const res = await fetch(`${url}/internal/pre-receive`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bunhub-internal-secret": secret },
      body: JSON.stringify({
        repo_id: repoId,
        pusher: Bun.env.BUNHUB_PUSHER || null,
        updates,
        // During pre-receive the pushed objects are quarantined; the server needs to see them to judge history.
        object_dir: Bun.env.GIT_OBJECT_DIRECTORY ?? null,
        alternate_object_dirs: Bun.env.GIT_ALTERNATE_OBJECT_DIRECTORIES ?? null,
      }),
    });
    if (!res.ok) throw new Error(`server answered ${res.status}`);
    reply = (await res.json()) as Reply;
  } catch (err) {
    console.error(`bunhub: could not check branch protection (${err instanceof Error ? err.message : err}); push rejected`);
    process.exit(1);
  }
  if (reply.allowed) return;
  for (const r of reply.rejections) console.error(`bunhub: ${r.ref}: ${r.message}`);
  process.exit(1);
}
