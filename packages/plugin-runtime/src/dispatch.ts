import {
  CommerceError,
  ID_PREFIX,
  newId,
  pluginInvocation,
  pluginUsage,
  type CommerceDatabase,
  type PluginReleaseRow,
} from "@edgecart/commerce-core";
import { sql } from "drizzle-orm";
import {
  PLUGIN_HOOK_DEFINITIONS,
  type Adjustment,
  type HookInvocation,
  type HookResponse,
  type PluginHook,
  type PluginManifest,
} from "@edgecart/plugin-sdk";
import {
  getActivePluginInstallationsForHook,
  type ActivePluginInstallation,
} from "./installations";
import {
  signInvocationToken,
  tokenTtlMs,
  type InvocationSubject,
} from "./token";

export interface PluginRunnerInput {
  release: PluginReleaseRow;
  manifest: PluginManifest;
  invocation: HookInvocation;
  limits: { cpuMs: number; subRequests: number };
}

export interface PluginRunner {
  run(input: PluginRunnerInput): Promise<HookResponse>;
}

export interface InvokePluginHookOptions {
  db: CommerceDatabase;
  storeId: string;
  hook: PluginHook;
  payload: unknown;
  context: {
    requestId: string;
    locale?: string;
    currency?: string;
    actor?: { type: "admin" | "customer" | "system"; id?: string };
  };
  runner: PluginRunner;
  tokenSecret: string;
  subject?: InvocationSubject;
  /** Restricts the hook to one installation (used by action delivery). */
  installId?: string;
  now?: Date;
  maxPlugins?: number;
}

export interface PluginCallResult {
  installId: string;
  pluginId: string;
  pluginVersion: string;
  ok: boolean;
  value?: unknown;
  error?: { code: string; message?: string };
  durationMs: number;
}

export interface PluginHookResult {
  hook: PluginHook;
  results: PluginCallResult[];
  value?: unknown;
  errors: PluginCallResult[];
}

const MAX_SYNC_PLUGINS = 3;
const MAX_ADJUSTMENTS = 100;
const MAX_ADJUSTMENT_CODE = 100;
const MAX_ADJUSTMENT_MESSAGE = 500;
const DEFAULT_CPU_MS = 50;
const DEFAULT_SUBREQUESTS = 20;
const DEFAULT_WALL_MS = 2_000;

class PluginTimeoutError extends Error {
  constructor() {
    super("Plugin invocation timed out");
    this.name = "PluginTimeoutError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateAdjustments(
  value: unknown,
  currency: string | undefined
): Adjustment[] {
  if (!isRecord(value) || !Array.isArray(value.adjustments)) {
    throw new CommerceError(
      "invalid_data",
      "cart:calculate must return { adjustments: [] }"
    );
  }
  if (value.adjustments.length > MAX_ADJUSTMENTS) {
    throw new CommerceError(
      "invalid_data",
      `cart:calculate returned more than ${MAX_ADJUSTMENTS} adjustments`
    );
  }
  const adjustments: Adjustment[] = [];
  for (const raw of value.adjustments) {
    if (!isRecord(raw)) {
      throw new CommerceError("invalid_data", "Invalid adjustment");
    }
    const kind = raw.kind;
    if (
      kind !== "line_discount" &&
      kind !== "order_discount" &&
      kind !== "shipping_discount"
    ) {
      throw new CommerceError("invalid_data", "Invalid adjustment kind");
    }
    const amount = raw.amount;
    if (!isRecord(amount)) {
      throw new CommerceError("invalid_data", "Adjustment amount is missing");
    }
    if (
      typeof amount.currency !== "string" ||
      typeof amount.minorUnits !== "number" ||
      !Number.isInteger(amount.minorUnits) ||
      amount.minorUnits < 0
    ) {
      throw new CommerceError(
        "invalid_data",
        "Adjustment amount must be non-negative integer minor units"
      );
    }
    if (currency && amount.currency !== currency) {
      throw new CommerceError(
        "invalid_data",
        "Adjustment currency does not match the cart"
      );
    }
    if (raw.targetId !== undefined && typeof raw.targetId !== "string") {
      throw new CommerceError("invalid_data", "Invalid adjustment target");
    }
    if (raw.code !== undefined && typeof raw.code !== "string") {
      throw new CommerceError("invalid_data", "Invalid adjustment code");
    }
    if (raw.message !== undefined && typeof raw.message !== "string") {
      throw new CommerceError("invalid_data", "Invalid adjustment message");
    }
    if (typeof raw.targetId === "string" && raw.targetId.length > 128) {
      throw new CommerceError("invalid_data", "Adjustment target is too long");
    }
    if (typeof raw.code === "string" && raw.code.length > MAX_ADJUSTMENT_CODE) {
      throw new CommerceError("invalid_data", "Adjustment code is too long");
    }
    if (
      typeof raw.message === "string" &&
      raw.message.length > MAX_ADJUSTMENT_MESSAGE
    ) {
      throw new CommerceError("invalid_data", "Adjustment message is too long");
    }
    adjustments.push({
      kind,
      ...(typeof raw.targetId === "string" ? { targetId: raw.targetId } : {}),
      ...(typeof raw.code === "string" ? { code: raw.code } : {}),
      amount: {
        currency: amount.currency,
        minorUnits: amount.minorUnits,
      },
      ...(typeof raw.message === "string" ? { message: raw.message } : {}),
    });
  }
  return adjustments;
}

function validatePolicyDecision(value: unknown): {
  allow: boolean;
  reason?: string;
} {
  if (!isRecord(value) || typeof value.allow !== "boolean") {
    throw new CommerceError(
      "invalid_data",
      "Policy hook must return { allow: boolean }"
    );
  }
  if (
    value.reason !== undefined &&
    (typeof value.reason !== "string" || value.reason.length > 500)
  ) {
    throw new CommerceError("invalid_data", "Invalid policy reason");
  }
  return {
    allow: value.allow,
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
  };
}

function validateHookValue(
  hook: PluginHook,
  value: unknown,
  currency: string | undefined
): unknown {
  switch (hook) {
    case "cart:calculate":
      return { adjustments: validateAdjustments(value, currency) };
    case "checkout:validate":
    case "checkout:beforeComplete":
    case "discount:validate":
      return validatePolicyDecision(value);
    default:
      return value;
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  wallMs: number
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new PluginTimeoutError()), wallMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** UTC month key (`YYYY-MM`) used by `plugin_usage`. */
function usagePeriod(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

async function recordInvocation(
  db: CommerceDatabase,
  input: {
    invocationId: string;
    requestId: string;
    storeId: string;
    installation: ActivePluginInstallation;
    hook: PluginHook;
    status: "ok" | "error" | "timeout" | "rejected";
    durationMs: number;
    errorCode?: string;
  }
): Promise<void> {
  try {
    await db.insert(pluginInvocation).values({
      id: input.invocationId,
      requestId: input.requestId,
      storeId: input.storeId,
      installId: input.installation.installation.id,
      pluginId: input.installation.installation.pluginId,
      pluginVersion: input.installation.installation.version,
      hook: input.hook,
      status: input.status,
      durationMs: input.durationMs,
      errorCode: input.errorCode ?? null,
    });
  } catch (error) {
    console.error("Failed to record plugin invocation", error);
  }

  // Metering is best-effort and never changes the invocation outcome. The
  // counter is one row per installation and UTC month.
  try {
    const failed = input.status === "ok" ? 0 : 1;
    await db
      .insert(pluginUsage)
      .values({
        installId: input.installation.installation.id,
        storeId: input.storeId,
        period: usagePeriod(),
        invocations: 1,
        errors: failed,
      })
      .onConflictDoUpdate({
        target: [pluginUsage.installId, pluginUsage.period],
        set: {
          invocations: sql`${pluginUsage.invocations} + 1`,
          errors: sql`${pluginUsage.errors} + ${failed}`,
          updatedAt: new Date(),
        },
      });
  } catch (error) {
    console.error("Failed to record plugin usage", error);
  }
}

async function invokeOne(
  options: InvokePluginHookOptions,
  installation: ActivePluginInstallation,
  now: Date
): Promise<PluginCallResult> {
  const { manifest } = installation;
  const definition = PLUGIN_HOOK_DEFINITIONS[options.hook];
  const invocationId = newId(ID_PREFIX.pluginInvocation);
  const limits = {
    cpuMs: manifest.limits?.cpuMs ?? DEFAULT_CPU_MS,
    subRequests: manifest.limits?.subRequests ?? DEFAULT_SUBREQUESTS,
  };
  const token = await signInvocationToken(options.tokenSecret, {
    v: 1,
    installId: installation.installation.id,
    storeId: options.storeId,
    pluginId: installation.installation.pluginId,
    capabilities: installation.installation.grantedCapabilities,
    requestId: options.context.requestId,
    ...(options.subject ? { subject: options.subject } : {}),
    exp:
      now.getTime() +
      tokenTtlMs(
        definition.kind === "action"
          ? "action"
          : definition.kind === "lifecycle"
            ? "long"
            : "sync"
      ),
  });

  const invocation: HookInvocation = {
    v: 1,
    invocationId,
    hook: options.hook,
    storeId: options.storeId,
    installId: installation.installation.id,
    pluginId: installation.installation.pluginId,
    pluginVersion: installation.installation.version,
    payload: options.payload,
    config: installation.installation.settings,
    context: {
      requestId: options.context.requestId,
      now: now.toISOString(),
      ...(options.context.locale ? { locale: options.context.locale } : {}),
      ...(options.context.currency
        ? { currency: options.context.currency }
        : {}),
      ...(options.context.actor ? { actor: options.context.actor } : {}),
    },
    token,
  };

  const startedAt = Date.now();
  try {
    const response = await withTimeout(
      options.runner.run({
        release: installation.release,
        manifest,
        invocation,
        limits,
      }),
      manifest.limits?.wallMs ?? DEFAULT_WALL_MS
    );
    const durationMs = Date.now() - startedAt;
    if (!response.ok) {
      await recordInvocation(options.db, {
        invocationId,
        requestId: options.context.requestId,
        storeId: options.storeId,
        installation,
        hook: options.hook,
        status: "error",
        durationMs,
        errorCode: response.error.code,
      });
      return {
        installId: installation.installation.id,
        pluginId: installation.installation.pluginId,
        pluginVersion: installation.installation.version,
        ok: false,
        error: response.error,
        durationMs,
      };
    }

    let value: unknown;
    try {
      value = validateHookValue(options.hook, response.value, options.context.currency);
    } catch (error) {
      await recordInvocation(options.db, {
        invocationId,
        requestId: options.context.requestId,
        storeId: options.storeId,
        installation,
        hook: options.hook,
        status: "error",
        durationMs,
        errorCode: "INVALID_RESPONSE",
      });
      return {
        installId: installation.installation.id,
        pluginId: installation.installation.pluginId,
        pluginVersion: installation.installation.version,
        ok: false,
        error: {
          code: "INVALID_RESPONSE",
          message: error instanceof Error ? error.message : String(error),
        },
        durationMs,
      };
    }

    await recordInvocation(options.db, {
      invocationId,
      requestId: options.context.requestId,
      storeId: options.storeId,
      installation,
      hook: options.hook,
      status: "ok",
      durationMs,
    });
    return {
      installId: installation.installation.id,
      pluginId: installation.installation.pluginId,
      pluginVersion: installation.installation.version,
      ok: true,
      value,
      durationMs,
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const timeout = error instanceof PluginTimeoutError;
    await recordInvocation(options.db, {
      invocationId,
      requestId: options.context.requestId,
      storeId: options.storeId,
      installation,
      hook: options.hook,
      status: timeout ? "timeout" : "error",
      durationMs,
      errorCode: timeout ? "HOOK_TIMEOUT" : "PLUGIN_ERROR",
    });
    return {
      installId: installation.installation.id,
      pluginId: installation.installation.pluginId,
      pluginVersion: installation.installation.version,
      ok: false,
      error: {
        code: timeout ? "HOOK_TIMEOUT" : "PLUGIN_ERROR",
        message: error instanceof Error ? error.message : String(error),
      },
      durationMs,
    };
  }
}

export async function invokePluginHook(
  options: InvokePluginHookOptions
): Promise<PluginHookResult> {
  const installations = (
    await getActivePluginInstallationsForHook(
      options.db,
      options.storeId,
      options.hook
    )
  ).filter(
    (installation) =>
      !options.installId ||
      installation.installation.id === options.installId
  ).slice(0, options.maxPlugins ?? MAX_SYNC_PLUGINS);

  // A misconfigured kernel must not break stores that have no plugins for
  // this hook; with an installation present, signing must fail closed.
  if (installations.length > 0 && !options.tokenSecret) {
    throw new CommerceError(
      "not_allowed",
      "Plugin token secret is not configured"
    );
  }

  const now = options.now ?? new Date();
  const results: PluginCallResult[] = [];
  for (const installation of installations) {
    results.push(await invokeOne(options, installation, now));
  }

  const errors = results.filter((result) => !result.ok);
  const definition = PLUGIN_HOOK_DEFINITIONS[options.hook];

  if (definition.failure === "closed" && errors.length > 0) {
    throw new CommerceError(
      "conflict",
      `Plugin hook ${options.hook} failed`,
      "plugin_hook_failed"
    );
  }

  let value: unknown;
  if (options.hook === "cart:calculate") {
    value = {
      adjustments: results.flatMap((result) => {
        if (!result.ok) return [];
        const resultValue = result.value as { adjustments?: Adjustment[] };
        return resultValue.adjustments ?? [];
      }),
    };
  } else if (
    options.hook === "checkout:validate" ||
    options.hook === "checkout:beforeComplete" ||
    options.hook === "discount:validate"
  ) {
    const decisions = results
      .filter((result) => result.ok)
      .map((result) => result.value as { allow: boolean; reason?: string });
    value = {
      allow: decisions.every((decision) => decision.allow),
      ...(decisions.find((decision) => !decision.allow)?.reason
        ? {
            reason: decisions.find((decision) => !decision.allow)!.reason,
          }
        : {}),
    };
  } else {
    value = results
      .filter((result) => result.ok)
      .map((result) => result.value)
      .filter((entry) => entry !== undefined);
  }

  return {
    hook: options.hook,
    results,
    value,
    errors,
  };
}
