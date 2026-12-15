import { readJsonWithIdempotencyWithSchema } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
  createGiftCardSchema,
  extendGiftCardExpirySchema,
} from "@edgecart/api-schemas";
import {
  CommerceError,
  createGiftCardForStore,
  disableGiftCardForStore,
  enableGiftCardForStore,
  entityResponse,
  extendGiftCardExpiryForStore,
  getGiftCardForStore,
  listGiftCardsForStore,
  listResponse,
  parseGiftCardPreviousKeys,
  parseListParams,
  regenerateGiftCardCodeForStore,
  revealGiftCardCodeForStore,
} from "@edgecart/commerce";
import type { GiftCardStatus } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readStatus(value: string | undefined): GiftCardStatus | undefined {
  if (!value) {
    return undefined;
  }
  if (value !== "active" && value !== "disabled") {
    throw new CommerceError(
      "invalid_data",
      "status must be one of: active, disabled"
    );
  }
  return value;
}

function encryptionOptions(c: { env: Env }): {
  encryptionKey?: string;
  previousEncryptionKeys: string[];
} {
  return {
    encryptionKey: c.env.GIFT_CARD_ENCRYPTION_KEY || undefined,
    previousEncryptionKeys: parseGiftCardPreviousKeys(
      c.env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
    ),
  };
}

/** Code-bearing responses must never be cached by a shared proxy. */
function noStore(c: { header: (name: string, value: string) => void }): void {
  c.header("Cache-Control", "no-store");
}

router.get(
  "/gift-cards",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const params = parseListParams(c.req.query(), {
      defaultLimit: 20,
      allowedOrder: ["created_at", "updated_at"],
      defaultOrder: { field: "created_at", direction: "desc" },
    });
    const result = await listGiftCardsForStore(
      c.get("db"),
      c.get("storeId")!,
      params,
      {
        status: readStatus(c.req.query("status")),
        customerId: c.req.query("customerId") || undefined,
        orderId: c.req.query("orderId") || undefined,
      },
      encryptionOptions(c)
    );
    return c.json(
      listResponse("giftCards", result.giftCards, result.count, params)
    );
  }
);

router.post(
  "/gift-cards",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    noStore(c);
    const body = await readJsonWithIdempotencyWithSchema(
      c,
      createGiftCardSchema
    );
    const issued = await createGiftCardForStore(
      c.get("db"),
      c.get("storeId")!,
      body,
      encryptionOptions(c)
    );
    return c.json(issued, 201);
  }
);

router.get(
  "/gift-cards/:id",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const giftCard = await getGiftCardForStore(
      c.get("db"),
      c.get("storeId")!,
      c.req.param("id"),
      encryptionOptions(c)
    );
    return c.json(entityResponse("giftCard", giftCard));
  }
);

router.post(
  "/gift-cards/:id/disable",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const giftCard = await disableGiftCardForStore(
      c.get("db"),
      c.get("storeId")!,
      c.req.param("id"),
      encryptionOptions(c)
    );
    return c.json(entityResponse("giftCard", giftCard));
  }
);

router.post(
  "/gift-cards/:id/enable",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const giftCard = await enableGiftCardForStore(
      c.get("db"),
      c.get("storeId")!,
      c.req.param("id"),
      {
        ...encryptionOptions(c),
        actorId: c.get("session")?.user.id ?? null,
      }
    );
    return c.json(entityResponse("giftCard", giftCard));
  }
);

router.post(
  "/gift-cards/:id/extend-expiry",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const body = await readJsonWithIdempotencyWithSchema(
      c,
      extendGiftCardExpirySchema
    );
    const giftCard = await extendGiftCardExpiryForStore(
      c.get("db"),
      c.get("storeId")!,
      c.req.param("id"),
      body,
      {
        ...encryptionOptions(c),
        actorId: c.get("session")?.user.id ?? null,
      }
    );
    return c.json(entityResponse("giftCard", giftCard));
  }
);

router.post(
  "/gift-cards/:id/regenerate-code",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    noStore(c);
    const issued = await regenerateGiftCardCodeForStore(
      c.get("db"),
      c.get("storeId")!,
      c.req.param("id"),
      {
        ...encryptionOptions(c),
        actorId: c.get("session")?.user.id ?? null,
      }
    );
    return c.json(issued);
  }
);

router.post(
  "/gift-cards/:id/reveal",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    noStore(c);
    const revealed = await revealGiftCardCodeForStore(
      c.get("db"),
      c.get("storeId")!,
      c.req.param("id"),
      {
        ...encryptionOptions(c),
        actorId: c.get("session")?.user.id ?? null,
      }
    );
    return c.json(revealed);
  }
);

export { router };
