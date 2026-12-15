import type {
  Metadata,
  ProductCategoryDTO,
  ProductCollectionDTO,
  ProductDTO,
} from "@edgecart/contract";
import { createContext, useContext, type ReactNode } from "react";

export interface ThemeIndexPageData {
  pageType: "index";
  title: string;
  description: string | null;
  products: ProductDTO[];
  productCount: number;
  categories: ProductCategoryDTO[];
  collections: ProductCollectionDTO[];
  pageSize: number;
}

export interface ThemeProductPageData {
  pageType: "product";
  title: string;
  product: ProductDTO;
}

export interface ThemeTaxonomyPageData {
  pageType: "collection" | "category";
  title: string;
  description: string | null;
  handle: string;
  taxonomyId: string;
  /** Public metafields of the collection or category. */
  metafields: Metadata;
  products: ProductDTO[];
  productCount: number;
  pageSize: number;
}

export type ThemePageData =
  | ThemeIndexPageData
  | ThemeProductPageData
  | ThemeTaxonomyPageData;

const ThemePageDataContext = createContext<ThemePageData | null>(null);

export function ThemePageDataProvider({
  value,
  children,
}: {
  value: ThemePageData;
  children: ReactNode;
}) {
  return (
    <ThemePageDataContext.Provider value={value}>
      {children}
    </ThemePageDataContext.Provider>
  );
}

export function useThemePageData(): ThemePageData | null {
  return useContext(ThemePageDataContext);
}
