export async function sha256Hex(
  input: ArrayBuffer | Uint8Array
): Promise<string> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
