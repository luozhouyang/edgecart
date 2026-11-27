/**
 * Example sandboxed plugin bundle.
 *
 * The kernel posts a HookInvocation and expects `{ ok: true, value }` or
 * `{ ok: false, error }`. The host recomputes every amount, so returning a
 * discount here is a proposal, not a trusted total.
 */
export default {
  async fetch(request) {
    let invocation;
    try {
      invocation = await request.json();
    } catch {
      return Response.json({
        ok: false,
        error: { code: "INVALID_RESPONSE", message: "invalid invocation" },
      });
    }

    if (invocation.hook !== "cart:calculate") {
      return Response.json({
        ok: false,
        error: { code: "HOOK_NOT_IMPLEMENTED" },
      });
    }

    const percent = Number(invocation.config?.percent ?? 5);
    const subtotal = Number(invocation.payload?.subtotal ?? 0);
    const currency = invocation.payload?.currency_code;
    const minorUnits =
      Number.isFinite(percent) && Number.isFinite(subtotal)
        ? Math.floor((subtotal * percent) / 100)
        : 0;

    return Response.json({
      ok: true,
      value: {
        adjustments:
          minorUnits > 0 && typeof currency === "string"
            ? [
                {
                  kind: "order_discount",
                  code: "LOYALTY",
                  amount: { currency, minorUnits },
                },
              ]
            : [],
      },
    });
  },
};
