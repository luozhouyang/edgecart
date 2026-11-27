import { CommerceError } from "@edgecart/commerce-core";

// ---------------------------------------------------------------------------
// calculation helpers
// ---------------------------------------------------------------------------

/**
 * Medusa v2 `target_selection_strategy` values for buyget promotions. The
 * Medusa default is `most_expensive_first`; `cheapest_first` opts into
 * discounting the cheapest eligible units instead.
 */
export const TARGET_SELECTION_STRATEGIES = [
  "most_expensive_first",
  "cheapest_first",
] as const;

export type TargetSelectionStrategy =
  (typeof TARGET_SELECTION_STRATEGIES)[number];

export interface BuyGetApplicationMethodInput {
  type: string;
  targetType: string;
  value: number;
  buyRulesMinQuantity?: number | null;
  applyToQuantity?: number | null;
  maxQuantity?: number | null;
  targetSelectionStrategy?: string | null;
}

/**
 * Validates the Medusa buyget contract at promotion creation/update time.
 *
 * Each application reserves `buy_rules_min_quantity` buy units and then
 * discounts `apply_to_quantity` target units, so one complete application
 * consumes `buy_rules_min_quantity + apply_to_quantity` units. It can only
 * target items, and `max_quantity` (when present) caps the total discounted
 * units across complete applications, so it must fit at least one full
 * application.
 */
export function validateBuyGetApplicationMethod(
  method: BuyGetApplicationMethodInput
): void {
  if (method.targetType !== "items") {
    throw new CommerceError(
      "invalid_data",
      "buyget promotions must have target_type items"
    );
  }
  if (
    method.buyRulesMinQuantity === undefined ||
    method.buyRulesMinQuantity === null ||
    !Number.isInteger(method.buyRulesMinQuantity) ||
    method.buyRulesMinQuantity <= 0
  ) {
    throw new CommerceError(
      "invalid_data",
      "buyget promotions require a positive integer buy_rules_min_quantity"
    );
  }
  if (
    method.applyToQuantity === undefined ||
    method.applyToQuantity === null ||
    !Number.isInteger(method.applyToQuantity) ||
    method.applyToQuantity <= 0
  ) {
    throw new CommerceError(
      "invalid_data",
      "buyget promotions require a positive integer apply_to_quantity"
    );
  }
  if (method.type !== "percentage" && method.type !== "fixed") {
    throw new CommerceError(
      "invalid_data",
      "application_method type must be percentage or fixed"
    );
  }
  if (
    method.type === "percentage" &&
    (!Number.isFinite(method.value) ||
      method.value < 0 ||
      method.value > 100)
  ) {
    throw new CommerceError(
      "invalid_data",
      "percentage value must be between 0 and 100"
    );
  }
  if (
    method.type === "fixed" &&
    (!Number.isInteger(method.value) || method.value <= 0)
  ) {
    throw new CommerceError(
      "invalid_data",
      "fixed value must be a positive integer in minor units"
    );
  }
  if (
    method.targetSelectionStrategy !== undefined &&
    method.targetSelectionStrategy !== null &&
    !TARGET_SELECTION_STRATEGIES.includes(
      method.targetSelectionStrategy as TargetSelectionStrategy
    )
  ) {
    throw new CommerceError(
      "invalid_data",
      `target_selection_strategy must be one of: ${TARGET_SELECTION_STRATEGIES.join(", ")}`
    );
  }
  if (method.maxQuantity !== undefined && method.maxQuantity !== null) {
    if (!Number.isInteger(method.maxQuantity) || method.maxQuantity <= 0) {
      throw new CommerceError(
        "invalid_data",
        "max_quantity must be a positive integer"
      );
    }
    if (method.maxQuantity < method.applyToQuantity) {
      throw new CommerceError(
        "invalid_data",
        "max_quantity must be greater than or equal to apply_to_quantity"
      );
    }
  }
}

export interface BuyGetLineInput {
  id: string;
  unitPrice: number;
  quantity: number;
  /** Discountable amount left on the line after previous promotions. */
  remaining: number;
  /** Defaults to true; non-discountable lines never receive a discount. */
  isDiscountable?: boolean;
}

export interface BuyGetDiscountMethod {
  type: string;
  value: number;
  buyRulesMinQuantity?: number | null;
  applyToQuantity?: number | null;
  maxQuantity?: number | null;
  targetSelectionStrategy?: string | null;
}

export interface BuyGetLineDiscount {
  id: string;
  amount: number;
}

interface BuyGetEligibleLine extends BuyGetLineInput {
  /** Input position; stable tie-break for equal unit prices. */
  index: number;
}

/**
 * Computes Medusa-aligned buyget discounts without touching the database.
 *
 * Each application reserves `buy_rules_min_quantity` buy units and then
 * discounts `apply_to_quantity` target units:
 *
 * - Buy units are always the most expensive remaining units (ties keep input
 *   line order), independent of `target_selection_strategy`.
 * - Target units come from the quantities left after the buy reservation and
 *   follow `target_selection_strategy` (`most_expensive_first` by default,
 *   `cheapest_first` when requested).
 * - An application is only valid when the full `apply_to_quantity` remains
 *   available after the buy reservation; quantities consumed by one
 *   application are unavailable for later applications.
 * - `max_quantity`, when set, caps the total discounted target units across
 *   complete applications (null means unlimited). Because every complete
 *   application discounts exactly `apply_to_quantity` units, a cap smaller
 *   than one application yields no discount.
 * - Each discounted unit receives `round(unitPrice * value / 100)` for
 *   percentage promotions or `min(unitPrice, value)` for fixed ones. A line's
 *   remaining discountable amount caps its awarded discount; when a line is
 *   exhausted, the slot moves to the next eligible line instead of being
 *   dropped.
 *
 * The implementation only works with line-level quantities (sort lines, then
 * award counts), so a line's quantity never allocates per-unit objects and the
 * cost stays O(lines log lines) regardless of quantity.
 *
 * Stacking model: applications reserve quantities first, then award money.
 * When a line runs out of discountable amount, its unfilled target slots move
 * to units that the reservation plan did not use (a leftover partial group),
 * without disturbing the buy/target quantities reserved for other
 * applications. This keeps the calculation deterministic and bounded while
 * preserving "continue to the next eligible line" for all units that can
 * still receive a discount.
 *
 * Simplification versus Medusa: Medusa has separate `buy_rules` and
 * `target_rules`; edgecart stores one promotion rule set, so the same
 * qualifying lines fill both roles. Medusa's target-only `is_discountable`
 * filter and its "prefer buy items that cannot be targets" reservation
 * heuristic therefore collapse into a single eligible set.
 */
export function computeBuyGetDiscounts(
  method: BuyGetDiscountMethod,
  lines: BuyGetLineInput[]
): BuyGetLineDiscount[] {
  if (method.type !== "percentage" && method.type !== "fixed") {
    return [];
  }

  const buyMin = method.buyRulesMinQuantity;
  const applyTo = method.applyToQuantity;
  if (
    buyMin === undefined ||
    buyMin === null ||
    !Number.isInteger(buyMin) ||
    buyMin <= 0 ||
    applyTo === undefined ||
    applyTo === null ||
    !Number.isInteger(applyTo) ||
    applyTo <= 0
  ) {
    return [];
  }

  if (!Number.isFinite(method.value) || method.value <= 0) {
    return [];
  }

  const eligible: BuyGetEligibleLine[] = [];
  for (const [index, line] of lines.entries()) {
    if (
      line.isDiscountable !== false &&
      line.unitPrice > 0 &&
      line.quantity > 0 &&
      line.remaining > 0
    ) {
      eligible.push({ ...line, index });
    }
  }
  if (eligible.length === 0) {
    return [];
  }

  const totalQuantity = eligible.reduce(
    (sum, line) => sum + line.quantity,
    0
  );
  const groupSize = buyMin + applyTo;

  // Each complete application consumes buyMin + applyTo units. A leftover
  // partial group cannot form an application, so it is never consumed.
  let applications = Math.floor(totalQuantity / groupSize);
  if (method.maxQuantity !== undefined && method.maxQuantity !== null) {
    applications = Math.min(
      applications,
      Math.floor(method.maxQuantity / applyTo)
    );
  }
  if (applications <= 0) {
    return [];
  }

  const cheapestFirst =
    method.targetSelectionStrategy === "cheapest_first";
  const descending = [...eligible].sort(
    (a, b) => b.unitPrice - a.unitPrice || a.index - b.index
  );
  const targetOrder = cheapestFirst
    ? [...eligible].sort(
        (a, b) => a.unitPrice - b.unitPrice || a.index - b.index
      )
    : descending;

  // Count how many of each line's units play the buy and target roles in the
  // base plan. Buy units always come from the descending (most expensive)
  // side; target units are the next units per application.
  const buyCounts = new Map<string, number>();
  const targetCounts = new Map<string, number>();

  if (cheapestFirst) {
    assignCheapestFirstCounts(
      descending,
      totalQuantity,
      applications,
      buyMin,
      applyTo,
      buyCounts,
      targetCounts
    );
  } else {
    // Both roles consume from the descending stream; application k covers
    // positions [k * groupSize, (k + 1) * groupSize), where the first buyMin
    // positions are buy units and the rest are target units.
    const consumed = applications * groupSize;
    let position = 0;
    for (const line of descending) {
      const start = position;
      const lastConsumed = Math.min(position + line.quantity - 1, consumed - 1);
      const target = countTargetPositions(
        start,
        lastConsumed,
        groupSize,
        buyMin
      );
      targetCounts.set(line.id, target);
      buyCounts.set(
        line.id,
        Math.max(0, lastConsumed - start + 1) - target
      );
      position += line.quantity;
    }
  }

  const remainingByLine = new Map(
    eligible.map((line) => [line.id, line.remaining])
  );
  const totals: BuyGetLineDiscount[] = [];

  // Slots unfilled because a line ran out of discountable amount move to the
  // next line in target order. Only units outside the base plan (leftovers
  // that cannot form another application) can absorb them, so the total
  // number of discounted target units never exceeds the application cap.
  let carry = 0;

  for (const line of targetOrder) {
    const targetCount = targetCounts.get(line.id) ?? 0;
    const freeUnits = Math.max(
      0,
      line.quantity - (buyCounts.get(line.id) ?? 0) - targetCount
    );
    const extra = Math.min(carry, freeUnits);
    carry -= extra;
    const slots = targetCount + extra;
    if (slots <= 0) {
      continue;
    }

    const unitDiscount =
      method.type === "percentage"
        ? Math.round((line.unitPrice * method.value) / 100)
        : Math.min(line.unitPrice, method.value);
    const available = remainingByLine.get(line.id) ?? 0;

    if (available <= 0 || unitDiscount <= 0) {
      carry += slots;
      continue;
    }

    const amount = Math.min(unitDiscount * slots, available);
    const awardedUnits = Math.min(
      slots,
      Math.ceil(amount / unitDiscount)
    );
    if (awardedUnits < slots) {
      carry += slots - awardedUnits;
    }

    remainingByLine.set(line.id, available - amount);
    totals.push({ id: line.id, amount });
  }

  return totals;
}

/**
 * Assigns buy and target unit counts for `cheapest_first`.
 *
 * At the price-group level buy consumes the most expensive units and targets
 * consume the cheapest units left after the buy reservation. When both roles
 * reach the same equal-price group, price alone cannot decide which lines own
 * the units: Medusa processes applications one at a time (buy reservation
 * first, then targets), so same-price units are labelled in application
 * order. This reproduces that chronological labelling with run-length
 * arithmetic instead of per-unit or per-application loops.
 */
function assignCheapestFirstCounts(
  descending: BuyGetEligibleLine[],
  totalQuantity: number,
  applications: number,
  buyMin: number,
  applyTo: number,
  buyCounts: Map<string, number>,
  targetCounts: Map<string, number>
): void {
  // `descending` is stable, so each price group is already in input order.
  const groups: BuyGetEligibleLine[][] = [];
  for (const line of descending) {
    const group = groups[groups.length - 1];
    if (group && group[0].unitPrice === line.unitPrice) {
      group.push(line);
    } else {
      groups.push([line]);
    }
  }

  const quantities = groups.map((group) =>
    group.reduce((sum, line) => sum + line.quantity, 0)
  );
  const buyPerGroup = quantities.map(() => 0);
  const targetPerGroup = quantities.map(() => 0);

  let remaining = applications * buyMin;
  for (let index = 0; index < groups.length && remaining > 0; index += 1) {
    buyPerGroup[index] = Math.min(remaining, quantities[index]);
    remaining -= buyPerGroup[index];
  }

  remaining = applications * applyTo;
  for (
    let index = groups.length - 1;
    index >= 0 && remaining > 0;
    index -= 1
  ) {
    const available = quantities[index] - buyPerGroup[index];
    targetPerGroup[index] = Math.min(remaining, available);
    remaining -= targetPerGroup[index];
  }

  let higherQuantity = 0;
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    const quantity = quantities[index];
    const buy = buyPerGroup[index];
    const target = targetPerGroup[index];

    if (buy > 0 && target > 0) {
      assignBoundaryGroupCounts(
        group,
        buy,
        target,
        higherQuantity,
        totalQuantity - higherQuantity - quantity,
        applications,
        buyMin,
        applyTo,
        buyCounts,
        targetCounts
      );
    } else {
      // A group consumed by one role only is consumed from its input-order
      // start: buy reservations and target selections both walk a price group
      // in input order.
      const counts = buy > 0 ? buyCounts : targetCounts;
      const assignedUnits = buy > 0 ? buy : target;
      let offset = 0;
      for (const line of group) {
        counts.set(
          line.id,
          countRangeOverlap(
            offset,
            offset + line.quantity - 1,
            0,
            assignedUnits - 1
          )
        );
        offset += line.quantity;
      }
    }

    higherQuantity += quantity;
  }
}

/**
 * Labels the units of the one price group that both roles consume.
 *
 * Buy demand covers the first `buyUnits` units of the group and target demand
 * the next `targetUnits` units per application, but the two are interleaved by
 * application: each action reserves its buy units before selecting targets.
 * Actions are grouped into run-length segments so the label sequence can be
 * applied to the group's input-order unit ranges arithmetically.
 */
function assignBoundaryGroupCounts(
  group: BuyGetEligibleLine[],
  buyUnits: number,
  targetUnits: number,
  higherUnits: number,
  lowerUnits: number,
  applications: number,
  buyMin: number,
  applyTo: number,
  buyCounts: Map<string, number>,
  targetCounts: Map<string, number>
): void {
  const buyFirst = Math.floor(higherUnits / buyMin) + 1;
  const buyLast = Math.floor((higherUnits + buyUnits - 1) / buyMin) + 1;
  const targetFirst = Math.floor(lowerUnits / applyTo) + 1;
  const targetLast = Math.floor((lowerUnits + targetUnits - 1) / applyTo) + 1;

  const buyAt = (action: number) =>
    countRangeOverlap(
      (action - 1) * buyMin,
      action * buyMin - 1,
      higherUnits,
      higherUnits + buyUnits - 1
    );
  const targetAt = (action: number) =>
    countRangeOverlap(
      (action - 1) * applyTo,
      action * applyTo - 1,
      lowerUnits,
      lowerUnits + targetUnits - 1
    );

  interface Segment {
    count: number;
    buy: number;
    target: number;
  }

  const specials = Array.from(
    new Set([buyFirst, buyLast, targetFirst, targetLast])
  ).sort((a, b) => a - b);

  const segments: Segment[] = [];
  let previous = 1;

  for (const action of specials) {
    if (action < 1 || action > applications) {
      continue;
    }
    if (action > previous) {
      segments.push({
        count: action - previous,
        buy:
          previous >= buyFirst && action - 1 <= buyLast ? buyMin : 0,
        target:
          previous >= targetFirst && action - 1 <= targetLast
            ? applyTo
            : 0,
      });
    }
    segments.push({
      count: 1,
      buy: buyAt(action),
      target: targetAt(action),
    });
    previous = action + 1;
  }

  if (previous <= applications) {
    segments.push({
      count: applications - previous + 1,
      buy: previous >= buyFirst && applications <= buyLast ? buyMin : 0,
      target:
        previous >= targetFirst && applications <= targetLast
          ? applyTo
          : 0,
    });
  }

  const buyTotals = new Map<string, number>();
  const targetTotals = new Map<string, number>();
  let cursor = 0;

  for (const segment of segments) {
    const period = segment.buy + segment.target;
    if (period === 0) {
      continue;
    }

    const segmentUnits = segment.count * period;
    const segmentStart = cursor;
    const segmentEnd = cursor + segmentUnits - 1;

    let offset = 0;
    for (const line of group) {
      const from = Math.max(offset, segmentStart);
      const to = Math.min(offset + line.quantity - 1, segmentEnd);
      if (from <= to) {
        const localFrom = from - segmentStart;
        const localTo = to - segmentStart;
        const lineBuy = countBuyInPeriodicRange(
          localFrom,
          localTo,
          period,
          segment.buy
        );
        buyTotals.set(line.id, (buyTotals.get(line.id) ?? 0) + lineBuy);
        targetTotals.set(
          line.id,
          (targetTotals.get(line.id) ?? 0) + (to - from + 1 - lineBuy)
        );
      }
      offset += line.quantity;
    }

    cursor += segmentUnits;
  }

  for (const line of group) {
    buyCounts.set(line.id, buyTotals.get(line.id) ?? 0);
    targetCounts.set(line.id, targetTotals.get(line.id) ?? 0);
  }
}

/**
 * Counts "buy" positions in `[start, endInclusive]` for a repeating block of
 * `buyUnits` buy positions followed by target positions up to `period`.
 */
function countBuyInPeriodicRange(
  start: number,
  endInclusive: number,
  period: number,
  buyUnits: number
): number {
  if (endInclusive < start) {
    return 0;
  }
  return (
    countBuyBefore(endInclusive + 1, period, buyUnits) -
    countBuyBefore(start, period, buyUnits)
  );
}

function countBuyBefore(
  positionCount: number,
  period: number,
  buyUnits: number
): number {
  if (positionCount <= 0) {
    return 0;
  }
  return (
    Math.floor(positionCount / period) * buyUnits +
    Math.min(positionCount % period, buyUnits)
  );
}

/**
 * Counts positions in `[start, endInclusive]` whose remainder modulo
 * `groupSize` falls in the target part `[buyMin, groupSize)`.
 */
function countTargetPositions(
  start: number,
  endInclusive: number,
  groupSize: number,
  buyMin: number
): number {
  if (endInclusive < start) {
    return 0;
  }
  return (
    countTargetPositionsBefore(endInclusive + 1, groupSize, buyMin) -
    countTargetPositionsBefore(start, groupSize, buyMin)
  );
}

function countTargetPositionsBefore(
  positionCount: number,
  groupSize: number,
  buyMin: number
): number {
  if (positionCount <= 0) {
    return 0;
  }
  const fullGroups = Math.floor(positionCount / groupSize);
  const remainder = positionCount % groupSize;
  return (
    fullGroups * (groupSize - buyMin) +
    Math.max(0, remainder - buyMin)
  );
}

function countRangeOverlap(
  start: number,
  endInclusive: number,
  rangeStart: number,
  rangeEndInclusive: number
): number {
  const from = Math.max(start, rangeStart);
  const to = Math.min(endInclusive, rangeEndInclusive);
  return to >= from ? to - from + 1 : 0;
}
