import { errorBody } from "@edgecart/commerce";
import type { MiddlewareHandler } from "hono";
import type { HonoRuntimeContext } from "@/types/hono-runtime";

/**
 * Platform-level registry access is separate from store membership.
 *
 * `PLATFORM_ADMIN_EMAILS` is a comma-separated allow-list of Better Auth user
 * emails. When it is unset the registry API fails closed; a self-hosted
 * deployment must explicitly name its operator(s). This prevents any store
 * admin on a multi-tenant deployment from approving or yanking releases used
 * by every other store.
 */
export const requirePlatformAdmin: MiddlewareHandler<HonoRuntimeContext> =
  async (c, next) => {
    const email = c.get("session")?.user.email?.trim().toLowerCase();
    const allowed = (c.env.PLATFORM_ADMIN_EMAILS ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean);
    if (!email || allowed.length === 0 || !allowed.includes(email)) {
      // 403 rather than the generic not_allowed 400: the session is valid,
      // it just lacks the platform role.
      return c.json(
        errorBody(
          "not_allowed",
          "Platform administrator access required",
          "platform_admin_required"
        ),
        403
      );
    }
    await next();
  };
