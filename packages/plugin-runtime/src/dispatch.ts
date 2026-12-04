import { CommerceError, ID_PREFIX, newId, pluginInvocation, pluginUsage, type CommerceDatabase, type PluginReleaseRow } from "@edgecart/commerce-core";
import type { PluginSettings } from "@edgecart/contract";
import { sql } from "drizzle-orm";
import {
  PLUGIN_HOOK_DEFINITIONS,
  type Adjustment,
  type HookInvocation,
  type HookResponse,
  type PluginHook,
  type PluginHookPayload,
  type PluginHookPayloadValue,
  type PluginHookResultValue,
  type PluginManifest,
  type PolicyDecision,
} from "@edgecart/plugin-sdk";
import {
  parseAdminConfig,
  settingsForPlugin,
} from "@edgecart/plugin-blocks";
import { MAX_SYNC_PLUGINS_PER_HOOK } from "./limits";
import {
  getActivePluginInstallationsForHook,
  type ActivePluginInstallation,
} from "./installations";
import {
  signInvocationToken,
  tokenTtlMs,
  type InvocationSubject,
} from "./token";
import { PluginRunnerError } from "./errors";

export interface PluginRunnerInput {
  release: PluginReleaseRow;
  manifest: PluginManifest;
  invocation: HookInvocation<PluginHookPayload>;
  limits: { cpuMs: number; subRequests: number };
  /** Aborted when the per-plugin wall budget expires. */
  signal?: AbortSignal;
}

export interface PluginRunner {
  run(input: PluginRunnerInput): Promise<HookResponse>;
}

export interface InvokePluginHookOptions {
  db: CommerceDatabase;
  storeId: string;
  hook: PluginHook;
  payload: PluginHookPayload;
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
  value?: PluginHookResultValue;
  error?: { code: string; message?: string };
  durationMs: number;
}

export interface PluginHookResult {
  hook: PluginHook;
  results: PluginCallResult[];
  value?: PluginHookResultValue;
  errors: PluginCallResult[];
}

const MAX_ADJUSTMENTS = 100;
const MAX_ADJUSTMENT_CODE = 100;
const MAX_ADJUSTMENT_MESSAGE = 500;
const DEFAULT_CPU_MS = 50;
const DEFAULT_SUBREQUESTS = 20;
const DEFAULT_WALL_MS = 2_000;
const MAX_INVOCATION_BYTES = 512 * 1024;

class PluginTimeoutError extends Error {
  constructor() {
    super("Plugin invocation timed out");
    this.name = "PluginTimeoutError";
  }
}

function isPayloadRecord(
  value: PluginHookPayloadValue
): value is PluginHookPayload {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Removes cart fields the installation did not consent to read. Cart pricing
 * hooks only need prices; a customer id or merchant line metadata would
 * otherwise be disclosed to every discount plugin regardless of its granted
 * capabilities.
 */
function payloadForInstallation(
  hook: PluginHook,
  capabilities: string[],
  payload: PluginHookPayload
): PluginHookPayload {
  if (
    hook !== "cart:calculate" &&
    hook !== "checkout:validate" &&
    hook !== "checkout:beforeComplete" &&
    hook !== "discount:validate"
  ) {
    return payload;
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return payload;
  }
  const filtered: PluginHookPayload = { ...payload };
  if (!capabilities.includes("customers:read")) {
    delete filtered.customer_id;
  }
  if (
    !capabilities.includes("catalog:read") &&
    Array.isArray(filtered.items)
  ) {
    filtered.items = filtered.items.map((item) => {
      if (!isPayloadRecord(item)) return item;
      const copy = { ...item };
      delete copy.metadata;
      return copy;
    });
  }
  return filtered;
}

/**
 * Removes the customer identity from the invocation context unless the
 * installation consented to read customer data. Hook payload filtering alone
 * would still leak the id through `context.actor`.
 */
function actorForInstallation(
  actor: { type: "admin" | "customer" | "system"; id?: string } | undefined,
  capabilities: string[]
): { type: "admin" | "customer" | "system"; id?: string } | undefined {
  if (!actor) return undefined;
  if (
    actor.type === "customer" &&
    "id" in actor &&
    !capabilities.includes("customers:read")
  ) {
    return { type: actor.type };
  }
  return actor;
}

/** The token is readable by the plugin, so it carries the same subject filter. */
function tokenSubjectForInstallation(
  subject: InvocationSubject | undefined,
  capabilities: string[]
): InvocationSubject | undefined {
  if (!subject) return undefined;
  const filtered: InvocationSubject = {
    ...(subject.cartId ? { cartId: subject.cartId } : {}),
    ...(subject.orderId ? { orderId: subject.orderId } : {}),
  };
  if (subject.customerId && capabilities.includes("customers:read")) {
    filtered.customerId = subject.customerId;
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

function invocationByteLength(invocation: HookInvocation): number {
  return new TextEncoder().encode(JSON.stringify(invocation)).byteLength;
}

/**
 * Settings serialized into the invocation. Secret fields never leave the
 * host: a sandboxed plugin can persist or re-emit anything it observes, and
 * public hook output would turn that into an exfiltration channel. Host-side
 * egress injection is the supported use of secret settings.
 */
function invocationSettings(
  manifest: PluginManifest,
  settings: PluginSettings
): PluginSettings {
  try {
    return settingsForPlugin(
      parseAdminConfig(manifest.admin).settings,
      settings
    );
  } catch (error) {
    console.error("Withholding plugin settings for an invalid admin config", error);
    return {};
  }
}

export function validateAdjustments(
  value: PluginHookResultValue | undefined,
  currency: string | undefined
): Adjustment[] {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !Array.isArray(value.adjustments)
  ) {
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
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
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
    if (typeof amount !== "object" || amount === null || Array.isArray(amount)) {
      throw new CommerceError("invalid_data", "Adjustment amount is missing");
    }
    if (
      typeof amount.currency !== "string" ||
      typeof amount.minorUnits !== "number" ||
      !Number.isInteger(amount.minorUnits) ||
      amount.minorUnits <= 0
    ) {
      throw new CommerceError(
        "invalid_data",
        "Adjustment amount must be a positive integer in minor units"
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

function validatePolicyDecision(
  value: PluginHookResultValue | undefined
): PolicyDecision {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    typeof value.allow !== "boolean"
  ) {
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
  value: PluginHookResultValue | undefined,
  currency: string | undefined
): PluginHookResultValue | undefined {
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

export function isPolicyDecisionValue(
  value: PluginHookResultValue | undefined
): value is PolicyDecision {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.allow === "boolean"
  );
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
  // One D1 round trip for the audit row and the monthly counter. Failure is
  // logged and never changes the plugin invocation outcome.
  const failed = input.status === "ok" ? 0 : 1;
  try {
    await db.batch([
      db.insert(pluginInvocation).values({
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
      }),
      db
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
        }),
    ] as never);
  } catch (error) {
    console.error("Failed to record plugin invocation and usage", error);
  }
}

async function invokeOne(
  options: InvokePluginHookOptions,
  installation: ActivePluginInstallation,
  now: Date
): Promise<PluginCallResult> {
  const { manifest } = installation;
  const definition = PLUGIN_HOOK_DEFINITIONS[options.hook];
  const hookBudget =
    "budgetMs" in definition ? definition.budgetMs : undefined;
  const wallMs =
    hookBudget !== undefined
      ? Math.min(manifest.limits?.wallMs ?? hookBudget, hookBudget)
      : manifest.limits?.wallMs ?? DEFAULT_WALL_MS;
  const invocationId = newId(ID_PREFIX.pluginInvocation);
  const limits = {
    // A publisher can lower its own limits but cannot use them to exceed the
    // hook's declared latency budget.
    cpuMs:
      hookBudget !== undefined
        ? Math.min(
            manifest.limits?.cpuMs ?? Math.min(DEFAULT_CPU_MS, hookBudget),
            hookBudget
          )
        : manifest.limits?.cpuMs ?? DEFAULT_CPU_MS,
    subRequests: manifest.limits?.subRequests ?? DEFAULT_SUBREQUESTS,
  };
  const capabilities = installation.installation.grantedCapabilities;
  const subject = tokenSubjectForInstallation(options.subject, capabilities);
  const token = await signInvocationToken(options.tokenSecret, {
    v: 1,
    installId: installation.installation.id,
    storeId: options.storeId,
    pluginId: installation.installation.pluginId,
    capabilities,
    requestId: options.context.requestId,
    ...(subject ? { subject } : {}),
    exp:
      now.getTime() +
      Math.min(
        tokenTtlMs(
          definition.kind === "action"
            ? "action"
            : definition.kind === "lifecycle"
              ? "long"
              : "sync"
        ),
        wallMs + 1_000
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
    payload: payloadForInstallation(
      options.hook,
      capabilities,
      options.payload
    ),
    config: invocationSettings(manifest, installation.installation.settings),
    context: {
      requestId: options.context.requestId,
      now: now.toISOString(),
      ...(options.context.locale ? { locale: options.context.locale } : {}),
      ...(options.context.currency
        ? { currency: options.context.currency }
        : {}),
      ...(options.context.actor
        ? { actor: actorForInstallation(options.context.actor, capabilities) }
        : {}),
    },
    token,
  };

  let invocationBytes: number;
  try {
    invocationBytes = invocationByteLength(invocation);
  } catch {
    invocationBytes = Number.POSITIVE_INFINITY;
  }
  if (invocationBytes > MAX_INVOCATION_BYTES) {
    await recordInvocation(options.db, {
      invocationId,
      requestId: options.context.requestId,
      storeId: options.storeId,
      installation,
      hook: options.hook,
      status: "rejected",
      durationMs: 0,
      errorCode: "INVOCATION_TOO_LARGE",
    });
    return {
      installId: installation.installation.id,
      pluginId: installation.installation.pluginId,
      pluginVersion: installation.installation.version,
      ok: false,
      error: {
        code: "INVOCATION_TOO_LARGE",
        message: `Plugin invocation exceeds ${MAX_INVOCATION_BYTES} bytes`,
      },
      durationMs: 0,
    };
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), wallMs);
  try {
    const response = await withTimeout(
      options.runner.run({
        release: installation.release,
        manifest,
        invocation,
        limits,
        signal: controller.signal,
      }),
      wallMs
    );
    const durationMs = Date.now() - startedAt;
    if (!response.ok) {
      const error =
        response.error &&
        typeof response.error.code === "string" &&
        response.error.code.length > 0
          ? response.error
          : {
              code: "INVALID_RESPONSE",
              message: "Invalid hook error response",
            };
      await recordInvocation(options.db, {
        invocationId,
        requestId: options.context.requestId,
        storeId: options.storeId,
        installation,
        hook: options.hook,
        status: "error",
        durationMs,
        errorCode: error.code,
      });
      return {
        installId: installation.installation.id,
        pluginId: installation.installation.pluginId,
        pluginVersion: installation.installation.version,
        ok: false,
        error,
        durationMs,
      };
    }

    let value: PluginHookResultValue | undefined;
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
    const timeout =
      error instanceof PluginTimeoutError || controller.signal.aborted;
    if (error instanceof PluginRunnerError && !timeout) {
      await recordInvocation(options.db, {
        invocationId,
        requestId: options.context.requestId,
        storeId: options.storeId,
        installation,
        hook: options.hook,
        status: "error",
        durationMs,
        errorCode: error.code,
      });
      // Runner/infrastructure failures are not plugin failures. Rethrowing
      // lets the action outbox retry without consuming a delivery attempt.
      throw error;
    }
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
  } finally {
    clearTimeout(abortTimer);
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
  );

  const maxPlugins = options.maxPlugins ?? MAX_SYNC_PLUGINS_PER_HOOK;
  if (installations.length > maxPlugins) {
    throw new CommerceError(
      "conflict",
      `More than ${maxPlugins} plugins are enabled for ${options.hook}`,
      "plugin_capacity_exceeded"
    );
  }

  // A misconfigured kernel must not break stores that have no plugins for
  // this hook; with an installation present, signing must fail closed.
  if (installations.length > 0 && !options.tokenSecret) {
    throw new CommerceError(
      "not_allowed",
      "Plugin token secret is not configured"
    );
  }

  const now = options.now ?? new Date();
  // Synchronous plugins are independent filters/policies; run them in
  // parallel under their own per-plugin wall budgets. Promise.all preserves
  // declaration order, so adjustment stacking stays deterministic.
  const results = await Promise.all(
    installations.map((installation) => invokeOne(options, installation, now))
  );

  const errors = results.filter((result) => !result.ok);
  const definition = PLUGIN_HOOK_DEFINITIONS[options.hook];

  if (definition.failure === "closed" && errors.length > 0) {
    throw new CommerceError(
      "conflict",
      `Plugin hook ${options.hook} failed`,
      "plugin_hook_failed"
    );
  }

  let value: PluginHookResultValue;
  if (options.hook === "cart:calculate") {
    value = {
      adjustments: results.flatMap((result) => {
        if (!result.ok) return [];
        const resultValue = result.value;
        if (
          typeof resultValue !== "object" ||
          resultValue === null ||
          Array.isArray(resultValue)
        ) {
          return [];
        }
        // validateHookValue already checked every adjustment; re-running the
        // reader keeps the aggregate typed without an assertion.
        return validateAdjustments(resultValue, options.context.currency);
      }),
    };
  } else if (
    options.hook === "checkout:validate" ||
    options.hook === "checkout:beforeComplete" ||
    options.hook === "discount:validate"
  ) {
    const decisions = results
      .filter((result) => result.ok)
      .map((result) => result.value)
      .filter(isPolicyDecisionValue);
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
      .filter(
        (entry): entry is PluginHookResultValue => entry !== undefined
      );
  }

  return {
    hook: options.hook,
    results,
    value,
    errors,
  };
}
