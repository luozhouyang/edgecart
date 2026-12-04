export interface ResourceLimits {
  cpuMs?: number;
  subRequests?: number;
  wallMs?: number;
}

export interface ResourceLimitBounds {
  cpuMs: [min: number, max: number];
  subRequests: [min: number, max: number];
  wallMs: [min: number, max: number];
}

export function parseResourceLimits(
  value: unknown,
  bounds: ResourceLimitBounds
): ResourceLimits {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("limits must be an object");
  }
  const limits: ResourceLimits = {};
  for (const key of ["cpuMs", "subRequests", "wallMs"] as const) {
    const raw = (value as Record<string, unknown>)[key];
    if (raw === undefined) continue;
    if (typeof raw !== "number" || !Number.isInteger(raw)) {
      throw new Error(`limits.${key} must be an integer`);
    }
    const [min, max] = bounds[key];
    if (raw < min || raw > max) {
      throw new Error(`limits.${key} must be between ${min} and ${max}`);
    }
    limits[key] = raw;
  }
  return limits;
}
