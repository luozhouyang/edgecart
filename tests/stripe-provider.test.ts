import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { createStripePaymentProvider } from "../apps/edgecart/src/server/payment-providers/stripe.ts";

const require = createRequire(
  new URL("../apps/edgecart/package.json", import.meta.url)
);
const Stripe = require("stripe");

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

test("stripe provider advertises single-capture external semantics", () => {
  const provider = createStripePaymentProvider("sk_test_dummy");

  assert.equal(provider.id, "stripe");
  assert.equal(provider.external, true);
  assert.equal(provider.supportsMultipleCaptures, false);
  assert.equal(provider.verifyWebhook, undefined);
});

test("stripe webhook verification accepts a valid signature", async () => {
  const secret = "whsec_test_secret";
  const payload = eventPayload();
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret,
  });
  const provider = createStripePaymentProvider("sk_test_dummy", secret);

  const event = await provider.verifyWebhook!({
    rawBody: payload,
    headers: new Headers({ "stripe-signature": signature }),
  });

  assert.equal(event.id, "evt_test");
  assert.equal(event.type, "payment_intent.amount_capturable_updated");
  assert.equal(event.data.object.id, "pi_test");
});

test("stripe webhook verification rejects missing or invalid signatures", async () => {
  const provider = createStripePaymentProvider(
    "sk_test_dummy",
    "whsec_test_secret"
  );
  const payload = eventPayload();

  await assert.rejects(
    () =>
      provider.verifyWebhook!({
        rawBody: payload,
        headers: new Headers(),
      }),
    /Missing Stripe-Signature/
  );

  await assert.rejects(
    () =>
      provider.verifyWebhook!({
        rawBody: payload,
        headers: new Headers({ "stripe-signature": "t=1,v1=deadbeef" }),
      }),
    /Invalid Stripe webhook signature/
  );
});
