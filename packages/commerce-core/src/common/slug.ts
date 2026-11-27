export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    // Drop combining marks / non-ASCII after NFKD; callers fall back to "store".
    .replace(/[^\x00-\x7F]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}
