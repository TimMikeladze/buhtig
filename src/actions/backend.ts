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
import { evaluateToken, type Contexts, type Json } from "./expr.ts";
import type { PlannedJob } from "./plan.ts";
import { readConfinedBytes, snapshotConfinedTree } from "./files.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

export type BackendChoice = "host" | "docker";

export interface SpawnOptions {
  cwd: string;
  env: Record<string, string>;
}

export interface Backend {
  readonly kind: BackendChoice;
  /** The docker network services and docker actions share, when there is one. */
  readonly network?: string;
  /** Owner label used to clean up sibling Docker actions after cancellation. */
  readonly actionOwner?: string;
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

async function docker(args: string[], stdin?: string | Uint8Array): Promise<{ code: number; stdout: string; stderr: string }> {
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

const DOCKER_VALUE_OPTIONS = new Set([
  "--cpus", "--cpu-shares", "--memory", "--memory-reservation", "--memory-swap", "--pids-limit", "--shm-size",
  "--health-cmd", "--health-interval", "--health-timeout", "--health-start-period", "--health-start-interval", "--health-retries",
]);

function optionWords(value: string): string[] {
  const words: string[] = [];
  let word = "", quote = "", escaped = false, started = false;
  for (const char of value) {
    if (escaped) { word += char; escaped = false; started = true; }
    else if (char === "\\" && quote !== "'") escaped = true;
    else if (quote) { if (char === quote) quote = ""; else word += char; }
    else if (char === "'" || char === '"') { quote = char; started = true; }
    else if (/\s/.test(char)) { if (started) { words.push(word); word = ""; started = false; } }
    else { word += char; started = true; }
  }
  if (escaped || quote) throw new Error("Unterminated Docker option quote or escape");
  if (started) words.push(word);
  return words;
}

interface ResourceLimits { cpus: number; memory: number; pids: number }

function resourceLimits(): ResourceLimits {
  const read = (key: string, fallback: number, integer = false): number => {
    const raw = Bun.env[key];
    const value = raw === undefined ? fallback : Number(raw);
    if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isSafeInteger(value))) throw new Error(`${key} must be a positive ${integer ? "integer" : "number"}`);
    return value;
  };
  return { cpus: read("BUHTIG_RUNNER_MAX_CPUS", 2), memory: read("BUHTIG_RUNNER_MAX_MEMORY_BYTES", 2 * 1024 ** 3, true), pids: read("BUHTIG_RUNNER_MAX_PIDS", 256, true) };
}

function memoryBytes(raw: string): number {
  const match = /^(\d+(?:\.\d+)?)([bkmgt]?)(?:b)?$/i.exec(raw.replace(/ /g, ""));
  if (!match) return NaN;
  const unit = (match[2] ?? "").toLowerCase();
  return Number(match[1]) * 1024 ** (unit ? "bkmgt".indexOf(unit) : 0);
}

function isolationArgs(limits: ResourceLimits): string[] {
  return ["--cap-drop", "ALL", "--cap-add", "DAC_OVERRIDE", "--security-opt", "no-new-privileges", "--cpus", String(limits.cpus), "--memory", String(limits.memory), "--memory-swap", String(limits.memory), "--pids-limit", String(limits.pids)];
}

function assertImageReference(image: string): void {
  const component = "[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*";
  const registry = "(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\\[[A-Fa-f0-9:]+\\])(?::[0-9]+)?";
  const reference = new RegExp(`^(?:${registry}/)?${component}(?:/${component})*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@[A-Za-z][A-Za-z0-9+._-]*:[A-Fa-f0-9]{32,})?$`);
  if (image.length > 1024 || !reference.test(image)) throw new Error("Invalid Docker image reference");
}

function safeOptions(options: string[], limits = resourceLimits()): string[] {
  for (let i = 0; i < options.length; i++) {
    const option = options[i]!;
    if (option === "--no-healthcheck") continue;
    const equals = option.indexOf("=");
    const name = equals < 0 ? option : option.slice(0, equals);
    if (!DOCKER_VALUE_OPTIONS.has(name)) throw new Error(`Unsupported Docker option: ${name}`);
    const value = equals < 0 ? options[++i] : option.slice(equals + 1);
    if (!value || value.startsWith("--")) throw new Error(`Docker option ${name} requires a value`);
    let resource: number | undefined, ceiling: number | undefined;
    if (name === "--cpus") { resource = Number(value); ceiling = limits.cpus; }
    else if (name === "--pids-limit") { resource = /^\d+$/.test(value) ? Number(value) : NaN; ceiling = limits.pids; }
    else if (name === "--cpu-shares") { resource = /^\d+$/.test(value) ? Number(value) : NaN; ceiling = 262144; }
    else if (["--memory", "--memory-reservation", "--memory-swap", "--shm-size"].includes(name)) { resource = memoryBytes(value); ceiling = limits.memory; }
    if (resource !== undefined && (!Number.isFinite(resource) || resource <= 0 || resource > ceiling!)) throw new Error(`Docker resource ${name} must be positive and within the runner ceiling (${ceiling})`);
  }
  return options;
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
  readonly actionOwner = crypto.randomUUID();
  private container?: string;
  private serviceIds = new Map<string, string>();
  private paths?: JobPaths;
  private limits: ResourceLimits;
  private networkCreated = false;
  private stopping?: Promise<void>;

  constructor(private opts: DockerOptions) {
    this.limits = resourceLimits();
    assertImageReference(opts.image);
    safeOptions(opts.options ?? [], this.limits);
    for (const service of opts.services ?? []) {
      assertImageReference(service.image);
      safeOptions(service.options, this.limits);
    }
    this.network = `${opts.name}-net`;
  }

  async prepare(paths: JobPaths): Promise<void> {
    try { await this.prepareContainers(paths); }
    catch (error) { await this.stop(); throw error; }
  }

  private async prepareContainers(paths: JobPaths): Promise<void> {
    this.paths = paths;
    const log = this.opts.onLog ?? (() => {});
    const network = await docker(["network", "create", this.network]);
    if (network.code !== 0) throw new Error(`creating the job network failed: ${network.stderr.trim()}`);
    this.networkCreated = true;
    for (const service of this.opts.services ?? []) {
      const args = ["run", "-d", ...isolationArgs(this.limits), "--cap-add", "CHOWN", "--cap-add", "SETUID", "--cap-add", "SETGID", "--network", this.network, "--network-alias", service.id, "--name", `${this.opts.name}-${service.id}`, "--label", `buhtig.action-owner=${this.actionOwner}`];
      for (const [key, value] of Object.entries(service.env)) args.push("-e", `${key}=${value}`);
      for (const port of service.ports) args.push("-p", port);
      args.push(...service.options, "--", service.image);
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
      "--label",
      `buhtig.action-owner=${this.actionOwner}`,
      "--network",
      this.network,
      ...isolationArgs(this.limits),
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
    args.push("--", this.opts.image, "-f", "/dev/null");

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
    if (this.stopping) return this.stopping;
    this.stopping = this.stopContainers();
    try { await this.stopping; } finally { this.stopping = undefined; }
  }

  private async stopContainers(): Promise<void> {
    const actions = await docker(["ps", "-aq", "--filter", `label=buhtig.action-owner=${this.actionOwner}`]);
    const actionIds = actions.stdout.trim().split(/\s+/).filter(Boolean);
    if (actionIds.length) await docker(["rm", "-f", ...actionIds]);
    if (this.container) await docker(["rm", "-f", this.container]);
    for (const id of this.serviceIds.values()) await docker(["rm", "-f", id]);
    this.container = undefined;
    this.serviceIds.clear();
    if (this.networkCreated) await docker(["network", "rm", this.network]);
    this.networkCreated = false;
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
  assertImageReference(spec.image);
  const args = [
    "create",
    "--rm",
    ...isolationArgs(resourceLimits()),
    "-v",
    `${spec.workspace}:${CONTAINER_WORKSPACE}`,
    "-v",
    `${spec.tempDir}:${CONTAINER_TEMP}`,
    "-w",
    CONTAINER_WORKSPACE,
  ];
  if (backend.network) args.push("--network", backend.network);
  if (backend.actionOwner) args.push("--label", `buhtig.action-owner=${backend.actionOwner}`);
  for (const [key, value] of Object.entries(spec.env)) args.push("-e", `${key}=${value}`);
  if (spec.entrypoint) args.push("--entrypoint", spec.entrypoint);
  args.push("--", spec.image, ...(spec.args ?? []));
  // Creation finishes before cancellation can remove the container, so a pending daemon
  // create request cannot publish a sibling after the cleanup scan has already finished.
  const created = await docker(args);
  if (created.code !== 0) throw new Error(`creating the Docker action failed: ${created.stderr.trim()}`);
  return Bun.spawn(["docker", "start", "--attach", created.stdout.trim()], { stdout: "pipe", stderr: "pipe" });
}

/** Builds an action's `image: Dockerfile` and returns the tag. */
export async function buildActionImage(source: { fileRoot: string; relativeDir: string }, dockerfile: string, tag: string): Promise<string> {
  const relativeFile = dockerfile.replace(/^(?:\.\/)+/, "");
  const path = source.relativeDir ? `${source.relativeDir}/${relativeFile}` : relativeFile;
  const contents = await readConfinedBytes(source.fileRoot, path, 1024 * 1024);
  const snapshot = await mkdtemp(join(tmpdir(), "buhtig-build-context-"));
  try {
    await snapshotConfinedTree(source.fileRoot, source.relativeDir, snapshot);
    const res = await docker(["build", "-t", tag, "--file", "-", "--", snapshot], contents);
    if (res.code !== 0) throw new Error(`building the action image: ${res.stderr.trim().slice(0, 2000)}`);
    return tag;
  } finally { await rm(snapshot, { recursive: true, force: true }); }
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
      options: safeOptions(optionWords(String(spec.options ?? ""))),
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
  return { image: String(spec.image ?? ""), env: stringMap(spec.env ?? null), options: safeOptions(optionWords(String(spec.options ?? ""))) };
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
