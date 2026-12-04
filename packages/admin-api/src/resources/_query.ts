export type QueryValue = string | number | boolean | undefined;

/** Appends defined query parameters, skipping empty strings. */
export function withQuery(
  path: string,
  query: Record<string, QueryValue>
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === "") {
      continue;
    }
    search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `${path}?${serialized}` : path;
}

export function segment(value: string): string {
  return encodeURIComponent(value);
}
