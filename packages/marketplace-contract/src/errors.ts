export class MarketplaceContractError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "MarketplaceContractError";
    this.code = code;
  }
}

export function contractError(code: string, message: string): never {
  throw new MarketplaceContractError(code, message);
}
