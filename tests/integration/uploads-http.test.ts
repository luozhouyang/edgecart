import { beforeEach, describe, expect, test } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const EMAIL = "uploads@example.com";
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0ZkAAAAASUVORK5CYII=";

let cookie = "";
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  storeId = seeded.storeId;
  cookie = await signUpAndSignIn(EMAIL);
  await addStoreMember(storeId, EMAIL);
});

function pngBytes(): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));
}

function uploadInit(body: BodyInit, contentType: string): RequestInit {
  return {
    method: "POST",
    headers: {
      cookie,
      "x-store-id": storeId,
      "content-type": contentType,
    },
    body,
  };
}

describe("product image uploads", () => {
  test("stores an image in R2 and serves it back", async () => {
    const bytes = pngBytes();
    const res = await app.request(
      "http://localhost/api/uploads",
      uploadInit(bytes, "image/png")
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      upload: { url: string; content_type: string; size: number };
    };
    expect(body.upload.content_type).toBe("image/png");
    expect(body.upload.size).toBe(bytes.byteLength);

    const image = await app.request(`http://localhost${body.upload.url}`);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toContain("immutable");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes);
  });

  test("rejects unsupported types and spoofed content", async () => {
    const html = await app.request(
      "http://localhost/api/uploads",
      uploadInit("<script>alert(1)</script>", "text/html")
    );
    expect(html.status).toBe(400);

    const spoofed = await app.request(
      "http://localhost/api/uploads",
      uploadInit("<script>alert(1)</script>", "image/png")
    );
    expect(spoofed.status).toBe(400);
  });

  test("requires an authenticated store admin", async () => {
    const anonymous = await app.request("http://localhost/api/uploads", {
      method: "POST",
      headers: { "x-store-id": storeId, "content-type": "image/png" },
      body: pngBytes(),
    });
    expect(anonymous.status).toBe(401);
  });
});
