export const INVENTORY_PAGE_SIZE = 100;

export interface TabProps {
  onChanged: () => Promise<unknown>;
  onError: (message: string | null) => void;
}
