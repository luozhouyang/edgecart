import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";

export const TEST_PASSWORD = "edgecart-test-password";

/**
 * Creates a Better Auth user and returns the signed session cookie. Email
 * verification is marked in the schema row, matching a real click.
 */
export async function signUpAndSignIn(email: string): Promise<string> {
  const signUp = await app.request("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({
      email,
      password: TEST_PASSWORD,
      name: email,
    }),
  });
  if (signUp.status !== 200) {
    throw new Error(`sign-up failed: ${await signUp.text()}`);
  }

  await env.DB.prepare("update user set email_verified = 1 where email = ?")
    .bind(email)
    .run();

  const signIn = await app.request("http://localhost/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ email, password: TEST_PASSWORD }),
  });
  if (signIn.status !== 200) {
    throw new Error(`sign-in failed: ${await signIn.text()}`);
  }
  const setCookie = signIn.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/better-auth\.session_token=[^;]+/);
  if (!match) {
    throw new Error("no session cookie issued");
  }
  return match[0];
}

export async function addStoreMember(
  storeId: string,
  email: string,
  role: "owner" | "admin" | "member" | "viewer" = "owner"
): Promise<void> {
  await env.DB.prepare(
    `insert into store_member (id, store_id, user_id, role)
     values (?, ?, (select id from user where email = ?), ?)`
  )
    .bind(`stmem_${crypto.randomUUID()}`, storeId, email, role)
    .run();
}
