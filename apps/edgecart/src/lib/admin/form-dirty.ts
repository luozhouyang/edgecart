/**
 * Pure dirty-state comparison helpers for admin editors. Objects are compared
 * structurally regardless of key order; arrays keep order.
 */
export function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) {
      return false;
    }
    return (
      left.length === right.length &&
      left.every((value, index) => valuesEqual(value, right[index]))
    );
  }
  if (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object"
  ) {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(rightRecord, key) &&
          valuesEqual(leftRecord[key], rightRecord[key])
      )
    );
  }
  return false;
}

/** Returns true when the current form state differs from its initial state. */
export function isFormDirty(initial: unknown, current: unknown): boolean {
  return !valuesEqual(initial, current);
}

/**
 * Decides whether an attempted navigation must be blocked while an editor has
 * unsaved changes. `confirm` follows window.confirm semantics: true discards
 * the changes and leaves, false keeps the editor open.
 */
export function shouldBlockNavigation({
  dirty,
  message,
  confirm,
}: {
  dirty: boolean;
  message: string;
  confirm: (message: string) => boolean;
}): boolean {
  if (!dirty) {
    return false;
  }
  return !confirm(message);
}
