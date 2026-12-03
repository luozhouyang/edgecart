import { expect, test } from "vitest";

import { createStripePaymentProvider } from "../../apps/edgecart/src/server/payment-providers/stripe.ts";

const WEBHOOK_SECRET = "whsec_test_secret";

/**
 * Builds a Stripe-style signature header over `t.payload`. The provider
 * verifies it with `constructEventAsync`, so tests do not need the Stripe SDK.
 */
async function signPayload(
  payload: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000)
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`)
  );
  const digest = [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `t=${timestamp},v1=${digest}`;
}

function eventPayload(): string {
  return JSON.stringify({
    id: "evt_test",
    object: "event",
    type: "payment_intent.amount_capturable_updated",
    data: {
      object: {
        id: "pi_test",
        object: "payment_intent",
        status: "requires_capture",
        metadata: {
          store_id: "str_test",
          payment_session_id: "payses_test",
          payment_collection_id: "paycol_test",
        },
      },
    },
  });
}

/**
 * The provider logs every signature failure; capture those lines so the test
 * output stays readable and callers can assert the underlying Stripe reason.
 */
async function captureErrors<T>(
  run: () => Promise<T>
): Promise<{ error: Error | null; errors: string[] }> {
  const errors: string[] = [];
  const originalError = console.error;

  console.error = (...args: (string | Error)[]) => {
    errors.push(args.map((arg) => String(arg)).join(" "));
  };

  try {
    await run();
    return { error: null, errors };
  } catch (error) {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
      errors,
    };
  } finally {
    console.error = originalError;
  }
}

test("stripe provider advertises single-capture external semantics", () => {
  const provider = createStripePaymentProvider("sk_test_dummy");

  expect(provider.id).toBe("stripe");
  expect(provider.external).toBe(true);
  expect(provider.supportsMultipleCaptures).toBe(false);
  expect(provider.verifyWebhook).toBeUndefined();
});

test("stripe webhook verification accepts a valid signature", async () => {
  const payload = eventPayload();
  const signature = await signPayload(payload, WEBHOOK_SECRET);
  const provider = createStripePaymentProvider(
    "sk_test_dummy",
    WEBHOOK_SECRET
  );

  const event = await provider.verifyWebhook!({
    rawBody: payload,
    headers: new Headers({ "stripe-signature": signature }),
  });

  expect(event.id).toBe("evt_test");
  expect(event.type).toBe("payment_intent.amount_capturable_updated");
  expect(event.data.object.id).toBe("pi_test");
});

test("stripe webhook verification rejects missing or invalid signatures", async () => {
  const provider = createStripePaymentProvider(
    "sk_test_dummy",
    WEBHOOK_SECRET
  );
  const payload = eventPayload();

  const missing = await captureErrors(() =>
    provider.verifyWebhook!({
      rawBody: payload,
      headers: new Headers(),
    })
  );
  expect(missing.error).toMatchObject({
    message: "Missing Stripe-Signature header",
  });

  const invalid = await captureErrors(() =>
    provider.verifyWebhook!({
      rawBody: payload,
      headers: new Headers({ "stripe-signature": "t=1,v1=deadbeef" }),
    })
  );
  expect(invalid.error).toMatchObject({
    message: "Invalid Stripe webhook signature",
  });
  // The signature itself does not match, so Stripe never reaches the
  // timestamp check.
  expect(invalid.errors.join("\n")).not.toMatch(/tolerance zone/);
});

test("stripe webhook verification rejects a stale timestamp signature", async () => {
  const payload = eventPayload();
  const provider = createStripePaymentProvider(
    "sk_test_dummy",
    WEBHOOK_SECRET
  );

  // Stripe's default tolerance is 300 seconds (5 minutes); sign as if the
  // webhook was delivered 10 minutes ago. The signature over `t.payload` is
  // valid, so only the timestamp check can reject it.
  const staleTimestamp = Math.floor(Date.now() / 1000) - 600;
  const signature = await signPayload(
    payload,
    WEBHOOK_SECRET,
    staleTimestamp
  );

  const { error, errors } = await captureErrors(() =>
    provider.verifyWebhook!({
      rawBody: payload,
      headers: new Headers({ "stripe-signature": signature }),
    })
  );

  expect(error).toMatchObject({
    message: "Invalid Stripe webhook signature",
  });
  // The generic CommerceError hides the reason; the worker log keeps it, and
  // asserting on it proves the rejection came from the tolerance window
  // rather than a mismatched HMAC.
  expect(errors.join("\n")).toMatch(/Timestamp outside the tolerance zone/);
});
