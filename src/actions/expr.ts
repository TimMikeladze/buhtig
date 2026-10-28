/**
 * GitHub Actions expressions (`${{ }}`), evaluated with GitHub's own lexer, parser and evaluator
 * (`@actions/expressions`). We supply the contexts (github, env, matrix, needs, steps, …) and the
 * functions the expression library leaves to the runtime: the status checks and `hashFiles`.
 */
import { Evaluator, Lexer, Parser, data } from "@actions/expressions";
import type { FunctionDefinition } from "@actions/expressions/funcs/info";
import { isBasicExpression, isMapping, isSequence } from "@actions/workflow-parser";
import type { TemplateToken } from "@actions/workflow-parser/templates/tokens/index";
import { HashFilesContext } from "./hash-files.ts";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** The named contexts an expression may read. Anything absent is a parse error, as on GitHub. */
export type Contexts = Record<string, Json>;

/** How the status functions (`success()`, `failure()`, `cancelled()`) answer right now. */
export type RunStatus = "success" | "failure" | "cancelled";

export interface EvalOptions {
  contexts: Contexts;
  /** Defaults to `success`, which is what a job or step sees until something has failed. */
  status?: RunStatus;
  /** Root `hashFiles()` globs resolve against. Without it, `hashFiles()` throws. */
  workspace?: string;
  /** Cancels asynchronous runtime expressions and their file operations. */
  signal?: AbortSignal;
}

export class ExpressionError extends Error {}

export function toData(value: Json): data.ExpressionData {
  if (value === null || value === undefined) return new data.Null();
  if (typeof value === "string") return new data.StringData(value);
  if (typeof value === "number") return new data.NumberData(value);
  if (typeof value === "boolean") return new data.BooleanData(value);
  if (Array.isArray(value)) return new data.Array(...value.map(toData));
  return new data.Dictionary(...Object.entries(value).map(([key, v]) => ({ key, value: toData(v) })));
}

export function fromData(value: data.ExpressionData): Json {
  switch (value.kind) {
    case data.Kind.Null:
      return null;
    case data.Kind.String:
      return (value as data.StringData).value;
    case data.Kind.Number:
      return (value as data.NumberData).value;
    case data.Kind.Boolean:
      return (value as data.BooleanData).value;
    case data.Kind.Array:
      return (value as data.Array).values().map(fromData);
    default: {
      const out: { [key: string]: Json } = {};
      for (const pair of (value as data.Dictionary).pairs()) out[pair.key] = fromData(pair.value);
      return out;
    }
  }
}

function runtimeFunctions(opts: EvalOptions, hash?: (patterns: string[]) => string): Map<string, FunctionDefinition> {
  const status = opts.status ?? "success";
  const bool = (name: string, value: boolean): [string, FunctionDefinition] => [
    name,
    { name, minArgs: 0, maxArgs: 0, call: () => new data.BooleanData(value) },
  ];
  return new Map<string, FunctionDefinition>([
    bool("success", status === "success"),
    bool("failure", status === "failure"),
    bool("cancelled", status === "cancelled"),
    bool("always", true),
    [
      "hashfiles",
      {
        name: "hashFiles",
        minArgs: 1,
        maxArgs: 255,
        call: (...args: data.ExpressionData[]) => {
          if (!opts.workspace) throw new ExpressionError("hashFiles() is not available here: no workspace");
          if (!hash) throw new ExpressionError("hashFiles() requires asynchronous expression evaluation");
          return new data.StringData(hash(args.map((a) => a.coerceString())));
        },
      },
    ],
  ]);
}

const STATUS_FUNCTIONS = [
  { name: "success", minArgs: 0, maxArgs: 0 },
  { name: "failure", minArgs: 0, maxArgs: 0 },
  { name: "cancelled", minArgs: 0, maxArgs: 0 },
  { name: "always", minArgs: 0, maxArgs: 0 },
  { name: "hashFiles", minArgs: 1, maxArgs: 255 },
];

function expressionInputs(expression: string, opts: EvalOptions) {
  const lexed = new Lexer(expression).lex();
  let parsed;
  try {
    parsed = new Parser(lexed.tokens, Object.keys(opts.contexts), STATUS_FUNCTIONS).parse();
  } catch (err) {
    throw new ExpressionError(`${(err as Error).message} in: ${expression}`);
  }
  const context = new data.Dictionary(...Object.entries(opts.contexts).map(([key, value]) => ({ key, value: toData(value) })));
  return { parsed, context };
}

/** Evaluates metadata without performing workspace I/O. */
export function evaluateExpression(expression: string, opts: EvalOptions): Json {
  const { parsed, context } = expressionInputs(expression, opts);
  try {
    return fromData(new Evaluator(parsed, context, runtimeFunctions(opts)).evaluate());
  } catch (err) {
    if (err instanceof ExpressionError) throw err;
    throw new ExpressionError(`${(err as Error).message} in: ${expression}`);
  }
}

/** Resolve reached hash calls asynchronously, replaying the pure evaluator to preserve laziness. */
export async function evaluateExpressionAsync(expression: string, opts: EvalOptions): Promise<Json> {
  opts.signal?.throwIfAborted();
  const { parsed, context } = expressionInputs(expression, opts);
  const hasher = opts.workspace ? new HashFilesContext(opts.workspace, undefined, opts.signal) : undefined;
  const hashes: string[] = [];
  try {
    for (;;) {
      opts.signal?.throwIfAborted();
      let call = 0;
      let pending: string[] | undefined;
      const functions = runtimeFunctions(opts, patterns => {
        const index = call++;
        if (index < hashes.length) return hashes[index]!;
        pending = patterns;
        throw new Error("Pending asynchronous hashFiles call");
      });
      try {
        return fromData(new Evaluator(parsed, context, functions).evaluate());
      } catch (error) {
        // The evaluator wraps errors used as index expressions, so retain the request separately.
        if (pending && hasher) hashes.push(await hasher.hash(pending));
        else if (error instanceof ExpressionError) throw error;
        else throw new ExpressionError(`${(error as Error).message} in: ${expression}`);
      }
    }
  } finally { hasher?.close(); }
}

/**
 * Evaluates a parsed workflow token. The parser has already folded interpolated strings into a
 * single `format(...)` expression, so a token is either a literal, an expression, or a collection
 * of those.
 */
export function evaluateToken(token: TemplateToken | undefined, opts: EvalOptions): Json {
  if (!token) return null;
  if (isBasicExpression(token)) return evaluateExpression(token.expression, opts);
  if (isSequence(token)) {
    const out: Json[] = [];
    for (let i = 0; i < token.count; i++) out.push(evaluateToken(token.get(i), opts));
    return out;
  }
  if (isMapping(token)) {
    const out: { [key: string]: Json } = {};
    for (let i = 0; i < token.count; i++) {
      const pair = token.get(i);
      out[String(evaluateToken(pair.key, opts))] = evaluateToken(pair.value, opts);
    }
    return out;
  }
  const value = (token as { value?: unknown }).value;
  return value === undefined ? null : (value as Json);
}

/** Evaluates a token expected to produce a string (a `run:` body, a `name:`, an env value). */
export function evaluateString(token: TemplateToken | undefined, opts: EvalOptions): string {
  const value = evaluateToken(token, opts);
  if (value === null) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Evaluates an `if:` and applies GitHub's truthiness (non-empty string, non-zero number, true). */
export function evaluateCondition(expression: string, opts: EvalOptions): boolean {
  return conditionValue(evaluateExpression(expression, opts));
}

/** Runtime conditions may read bounded workspace inputs through `hashFiles()`. */
export async function evaluateConditionAsync(expression: string, opts: EvalOptions): Promise<boolean> {
  return conditionValue(await evaluateExpressionAsync(expression, opts));
}

function conditionValue(value: Json): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.length > 0;
  return value !== null;
}

/** Evaluates a mapping of env-style values into strings, skipping nothing: `null` becomes "". */
export function evaluateEnv(token: TemplateToken | undefined, opts: EvalOptions): Record<string, string> {
  const out: Record<string, string> = {};
  if (!token || !isMapping(token)) return out;
  for (let i = 0; i < token.count; i++) {
    const pair = token.get(i);
    out[String(evaluateToken(pair.key, opts))] = evaluateString(pair.value, opts);
  }
  return out;
}
