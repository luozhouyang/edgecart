import { useCallback, useRef } from "react";
import useSWRInfinite from "swr/infinite";

export interface LoadMoreListPage<T> {
  items: T[];
  count: number;
}

/**
 * Loads a paginated admin list from offset 0 and exposes a loadMore action
 * that appends the next page. Used for selector lists that used to stop at
 * the API's 100-row single-page cap.
 */
export function useLoadMoreList<T>({
  key,
  fetchPage,
  pageSize = 100,
}: {
  key: readonly unknown[] | null;
  fetchPage: (offset: number, limit: number) => Promise<LoadMoreListPage<T>>;
  pageSize?: number;
}) {
  const serializedKey = key ? JSON.stringify(key) : null;
  const fetchPageRef = useRef(fetchPage);
  fetchPageRef.current = fetchPage;

  const { data, error, isLoading, isValidating, size, setSize, mutate } =
    useSWRInfinite<LoadMoreListPage<T>>(
      (index, previousPageData) => {
        if (!serializedKey) return null;
        if (
          index > 0 &&
          previousPageData &&
          previousPageData.items.length < pageSize
        ) {
          return null;
        }
        return [
          "admin-load-more",
          serializedKey,
          pageSize,
          index,
        ] as [string, string, number, number];
      },
      async ([, , , index]) => {
        const pageIndex = index as number;
        return await fetchPageRef.current(pageIndex * pageSize, pageSize);
      },
      {
        revalidateOnFocus: false,
        revalidateOnReconnect: false,
        revalidateFirstPage: false,
        persistSize: false,
      }
    );

  const pages = data ?? [];
  const items = pages.flatMap((page) => page.items);
  const count = pages[0]?.count ?? 0;
  const hasMore = pages.length > 0 && items.length < count;
  const isLoadingMore = isValidating && size > 1;

  const loadMore = useCallback(() => {
    if (!hasMore || isLoadingMore) return;
    void setSize((current) => current + 1);
  }, [hasMore, isLoadingMore, setSize]);

  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);

  return {
    items,
    count,
    hasMore,
    error,
    isLoading,
    isLoadingMore,
    loadMore,
    refresh,
  };
}
