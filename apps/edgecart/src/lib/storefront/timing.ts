type TimingValue = string | number | boolean | null | undefined;

export function logStorefrontTiming(
  scope: string,
  startedAt: number,
  fields: Record<string, TimingValue>
): void {
  const clean: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) clean[key] = value;
  }
  const duration = Math.round(performance.now() - startedAt);
  console.info(`[storefront] ${scope}.ms`, duration, clean);
}
