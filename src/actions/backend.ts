/**
 * Execution backends: where a step's process actually runs.
 *
 * The host backend spawns processes on this machine and has **no boundary** — it is right for
 * `buhtig actions run` and for a single-tenant runner, and wrong for anything that accepts
 * workflows from people you would not give a shell to. The docker backend puts one container
 * around the whole job: no docker socket, every capability dropped but `DAC_OVERRIDE` (without it
 * a container root cannot read the step script on a bind mount it does not own), no new
 * privileges, a read-only root with tmpfs where a job needs to write, and three bind mounts.
 *
 * | host | container |
 * | --- | --- |
 * | workspace | `/github/workspace` |
 * | job temp | `/github/temp` |
 * | actions cache | `/github/actions` (read-only) |
 *
 * `pathFor` is the seam that makes the executor backend-agnostic: it writes runtime files and step
 * scripts on the host as it always did, and hands the process the path those files have *inside*
 * the job.
 */
import { join } from "node:path";
import { evaluateToken, type Contexts, type Json } from "./expr.ts";
import type { PlannedJob } from "./plan.ts";

export type BackendChoice = "host" | "docker";

export interface SpawnOptions {
  cwd: string;
  env: Record<string, string>;
}

export interface Backend {
  readonly kind: BackendChoice;
  /** The docker network services and docker actions share, when there is one. */
  readonly network?: string;
  /** Called once the job's temp directory exists, before the first step. */
  prepare(paths: JobPaths): Promise<void>;
  spawn(command: string[], opts: SpawnOptions): Bun.Subprocess<"ignore", "pipe", "pipe">;
  /** A host path, as the step's process will see it. */
  pathFor(hostPath: string): string;
  /** The `job.services` context. */
  services(): Json;
  stop(): Promise<void>;
}

export interface JobPaths {
  workspace: string;
  tempDir: string;
  cacheDir: string;
}

export const CONTAINER_WORKSPACE = "/github/workspace";
export const CONTAINER_TEMP = "/github/temp";
export const CONTAINER_ACTIONS = "/github/actions";

/** Steps as processes on this machine. No isolation of any kind; that is the whole point of the name. */
export class HostBackend implements Backend {
  readonly kind = "host" as const;

  async prepare(): Promise<void> {}

  spawn(command: string[], opts: SpawnOptions): Bun.Subprocess<"ignore", "pipe", "pipe"> {
    return Bun.spawn(command, { cwd: opts.cwd, env: opts.env, stdout: "pipe", stderr: "pipe" });
  }

  pathFor(hostPath: string): string {
    return hostPath;
  }

  services(): Json {
    return null;
  }

  async stop(): Promise<void> {}
}

async function docker(args: string[], stdin?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["docker", ...args], { stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  return { code, stdout, stderr };
}

export interface ServiceSpec {
  id: string;
  image: string;
  env: Record<string, string>;
  ports: string[];
  options: string[];
  credentials?: { username?: string; password?: string };
}

export interface DockerOptions {
  image: string;
  name: string;
  /** Extra `docker run` options from `container: { options: … }`. */
  options?: string[];
  env?: Record<string, string>;
  services?: ServiceSpec[];
  /** False keeps the read-only root, which is the default. */
  writableRoot?: boolean;
  onLog?: (line: string, stream?: "stdout" | "stderr") => void;
}

/** One container per job, plus one per `services:` entry on a private network. */
export class DockerBackend implements Backend {
  readonly kind = "docker" as const;
  readonly network: string;
  private container?: string;
  private serviceIds = new Map<string, string>();
  private paths?: JobPaths;

  constructor(private opts: DockerOptions) {
    this.network = `${opts.name}-net`;
  }

  async prepare(paths: JobPaths): Promise<void> {
    this.paths = paths;
    const log = this.opts.onLog ?? (() => {});
    await docker(["network", "create", this.network]);
    for (const service of this.opts.services ?? []) {
      const args = ["run", "-d", "--network", this.network, "--network-alias", service.id, "--name", `${this.opts.name}-${service.id}`];
      for (const [key, value] of Object.entries(service.env)) args.push("-e", `${key}=${value}`);
      for (const port of service.ports) args.push("-p", port);
      args.push(...service.options, service.image);
      const res = await docker(args);
      if (res.code !== 0) throw new Error(`starting service ${service.id} (${service.image}) failed: ${res.stderr.trim()}`);
      this.serviceIds.set(service.id, res.stdout.trim());
      log(`##[group]Service ${service.id}: ${service.image}`);
      log(res.stdout.trim());
      log("##[endgroup]");
    }

    const args = [
      "run",
      "-d",
      "--name",
      this.opts.name,
      "--network",
      this.network,
      "--cap-drop",
      "ALL",
      // The one capability added back: the bind-mounted workspace, temp and cache are owned by the
      // user running the runner, and a container root with no DAC_OVERRIDE cannot read the step
      // script or write `$GITHUB_OUTPUT`. It grants nothing outside this job's own filesystem.
      "--cap-add",
      "DAC_OVERRIDE",
      "--security-opt",
      "no-new-privileges",
      "-v",
      `${paths.workspace}:${CONTAINER_WORKSPACE}`,
      "-v",
      `${paths.tempDir}:${CONTAINER_TEMP}`,
      "-v",
      `${paths.cacheDir}:${CONTAINER_ACTIONS}:ro`,
      "-w",
      CONTAINER_WORKSPACE,
      "--entrypoint",
      "tail",
    ];
    // A read-only root is the default; an action that installs into /usr/local needs --writable-root.
    if (!this.opts.writableRoot) args.splice(args.indexOf("--entrypoint"), 0, "--read-only", "--tmpfs", "/tmp:exec", "--tmpfs", "/home:exec", "--tmpfs", "/var/tmp:exec");
    for (const [key, value] of Object.entries(this.opts.env ?? {})) args.splice(args.indexOf("--entrypoint"), 0, "-e", `${key}=${value}`);
    args.splice(args.indexOf("--entrypoint"), 0, ...(this.opts.options ?? []));
    args.push(this.opts.image, "-f", "/dev/null");

    const res = await docker(args);
    if (res.code !== 0) {
      await this.stop();
      throw new Error(`starting the job container (${this.opts.image}) failed: ${res.stderr.trim()}`);
    }
    this.container = this.opts.name;
    log(`##[group]Job container: ${this.opts.image}`);
    log(res.stdout.trim());
    log("##[endgroup]");
  }

  spawn(command: string[], opts: SpawnOptions): Bun.Subprocess<"ignore", "pipe", "pipe"> {
    if (!this.container) throw new Error("the job container is not running");
    const args = ["exec", "-w", this.pathFor(opts.cwd)];
    for (const [key, value] of Object.entries(opts.env)) args.push("-e", `${key}=${value}`);
    args.push(this.container, ...command);
    return Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
  }

  pathFor(hostPath: string): string {
    const paths = this.paths;
    if (!paths) return hostPath;
    for (const [host, inside] of [
      [paths.workspace, CONTAINER_WORKSPACE],
      [paths.tempDir, CONTAINER_TEMP],
      [paths.cacheDir, CONTAINER_ACTIONS],
    ] as const) {
      if (hostPath === host) return inside;
      if (hostPath.startsWith(`${host}/`)) return inside + hostPath.slice(host.length);
    }
    return hostPath;
  }

  services(): Json {
    if (this.serviceIds.size === 0) return null;
    const out: Record<string, Json> = {};
    for (const [id, containerId] of this.serviceIds) out[id] = { id: containerId, network: this.network, ports: {} };
    return out;
  }

  async stop(): Promise<void> {
    if (this.container) await docker(["rm", "-f", this.container]);
    for (const id of this.serviceIds.values()) await docker(["rm", "-f", id]);
    this.container = undefined;
    this.serviceIds.clear();
    await docker(["network", "rm", this.network]);
  }
}

/**
 * Runs a docker action: `uses: docker://image` or an action whose `runs.using` is `docker`. It is a
 * sibling container on the job's network, never the job container itself, and it exists only with
 * the docker backend — which is why a docker action is an error on the host one.
 */
export async function spawnDockerAction(
  backend: Backend,
  spec: { image: string; args?: string[]; entrypoint?: string; env: Record<string, string>; workspace: string; tempDir: string },
): Promise<Bun.Subprocess<"ignore", "pipe", "pipe">> {
  const args = [
    "run",
    "--rm",
    "--cap-drop",
    "ALL",
    "--cap-add",
    "DAC_OVERRIDE",
    "--security-opt",
    "no-new-privileges",
    "-v",
    `${spec.workspace}:${CONTAINER_WORKSPACE}`,
    "-v",
    `${spec.tempDir}:${CONTAINER_TEMP}`,
    "-w",
    CONTAINER_WORKSPACE,
  ];
  if (backend.network) args.push("--network", backend.network);
  for (const [key, value] of Object.entries(spec.env)) args.push("-e", `${key}=${value}`);
  if (spec.entrypoint) args.push("--entrypoint", spec.entrypoint);
  args.push(spec.image, ...(spec.args ?? []));
  return Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
}

/** Builds an action's `image: Dockerfile` and returns the tag. */
export async function buildActionImage(dir: string, dockerfile: string, tag: string): Promise<string> {
  const res = await docker(["build", "-t", tag, "-f", join(dir, dockerfile), dir]);
  if (res.code !== 0) throw new Error(`building ${dockerfile}: ${res.stderr.trim().slice(0, 2000)}`);
  return tag;
}

function stringMap(value: Json | null): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, item === null ? "" : String(item)]));
}

function stringList(value: Json | null | undefined): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map((item) => String(item));
  return [String(value)];
}

/** `services:` from the job, evaluated. Each becomes a container on the job's network. */
export function serviceSpecs(job: PlannedJob, contexts: Contexts): ServiceSpec[] {
  const value = job.job.services ? evaluateToken(job.job.services, { contexts }) : null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value).map(([id, raw]) => {
    const spec = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : { image: String(raw) }) as Record<string, Json>;
    return {
      id,
      image: String(spec.image ?? ""),
      env: stringMap(spec.env ?? null),
      ports: stringList(spec.ports),
      options: String(spec.options ?? "").split(" ").filter(Boolean),
    };
  });
}

/** `container:` from the job: either a plain image or `{ image, env, options }`. */
export function containerSpec(job: PlannedJob, contexts: Contexts): { image: string; env: Record<string, string>; options: string[] } | null {
  const value = job.job.container ? evaluateToken(job.job.container, { contexts }) : null;
  if (!value) return null;
  if (typeof value === "string") return { image: value, env: {}, options: [] };
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const spec = value as Record<string, Json>;
  return { image: String(spec.image ?? ""), env: stringMap(spec.env ?? null), options: String(spec.options ?? "").split(" ").filter(Boolean) };
}

export interface BackendRequest {
  choice: BackendChoice;
  /** `runs-on` label → image, for the docker backend. */
  images: Record<string, string>;
  writableRoot?: boolean;
  job: PlannedJob;
  contexts: Contexts;
  workspace: string;
  cacheDir: string;
  name: string;
  onLog?: (line: string, stream?: "stdout" | "stderr") => void;
}

/**
 * The backend for one job. With `docker`, the image comes from `container:` if the job set one and
 * otherwise from the runner's label map — `runs-on: ubuntu-latest` means whatever the operator
 * said it means, which is the only honest answer for a self-hosted product.
 */
export async function backendFor(request: BackendRequest): Promise<Backend> {
  if (request.choice === "host") return new HostBackend();
  const container = containerSpec(request.job, request.contexts);
  const label = request.job.labels.map((l) => l.toLowerCase()).find((l) => request.images[l]);
  const image = container?.image || (label ? request.images[label]! : "");
  if (!image) {
    throw new Error(
      `no image for runs-on: ${request.job.labels.join(", ") || "(none)"} — pass --image <label>=<image> to the runner, or set container: on the job`,
    );
  }
  return new DockerBackend({
    image,
    name: request.name,
    options: container?.options,
    env: container?.env,
    services: serviceSpecs(request.job, request.contexts),
    writableRoot: request.writableRoot,
    onLog: request.onLog,
  });
}
