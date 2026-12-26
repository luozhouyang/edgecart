import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useRef } from "react";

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
  const fetchPageRef = useRef(fetchPage);
  fetchPageRef.current = fetchPage;

  const query = useInfiniteQuery({
    queryKey: ["admin-load-more", key, pageSize] as const,
    queryFn: async ({ pageParam }) =>
      await fetchPageRef.current(pageParam, pageSize),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce(
        (total, page) => total + page.items.length,
        0
      );
      if (lastPage.items.length < pageSize || loaded >= lastPage.count) {
        return undefined;
      }
      return loaded;
    },
    enabled: key !== null,
  });

  const pages = query.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const count = pages[0]?.count ?? 0;
  const hasMore = query.hasNextPage ?? false;
  const isLoadingMore = query.isFetchingNextPage;

  const loadMore = useCallback(() => {
    if (!query.hasNextPage || query.isFetchingNextPage) return;
    void query.fetchNextPage();
  }, [query.hasNextPage, query.isFetchingNextPage, query.fetchNextPage]);

  const refresh = useCallback(async () => {
    await query.refetch();
  }, [query.refetch]);

  return {
    items,
    count,
    hasMore,
    error: query.error,
    isLoading: query.isLoading,
    isLoadingMore,
    loadMore,
    refresh,
  };
}
