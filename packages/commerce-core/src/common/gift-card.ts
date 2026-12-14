/**
 * Gift cards are sold one card per unit. Two caps keep a single issuance
 * inside the Worker/D1 request budget and stop bulk purchases before payment.
 * The post-payment issuance path keeps the same limits as defense in depth.
 */
export const MAX_GIFT_CARD_UNITS_PER_LINE = 100;
export const MAX_GIFT_CARD_UNITS_PER_ORDER = 250;

/** Upper bound for a single gift card's face value (minor units). */
export const MAX_GIFT_CARD_AMOUNT = 100_000_000;
