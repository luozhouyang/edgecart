import type { ComponentType, ReactNode } from "react";
import type {
  ThemeBlockInstance,
  ThemePageType,
  ThemeSectionInstance,
} from "@edgecart/theme-sdk";

export interface ThemePageContext {
  store: {
    id: string;
    name: string;
    logoUrl: string | null;
    description: string | null;
  };
  pageType: ThemePageType;
  locale: string | null;
  currencyCode: string;
  route: { params: Record<string, string> };
  theme: {
    id: string;
    version: string;
    settings: Record<string, unknown>;
    assetBaseUrl: string;
  };
}

export interface ThemeSectionProps<
  TSettings = Record<string, unknown>,
> {
  section: ThemeSectionInstance;
  settings: TSettings;
  blocks: ThemeBlockInstance[];
  context: ThemePageContext;
  renderSlot: (slot: string) => ReactNode;
  assetUrl: (path: string) => string;
}

export type ThemeSectionComponent = ComponentType<
  ThemeSectionProps<any>
>;

export interface ThemeSectionDefinition {
  type: string;
  name: string;
  allowedPageTypes: ThemePageType[] | "*";
  component: ThemeSectionComponent;
}

export type ThemeSectionRegistry = Readonly<
  Record<string, ThemeSectionDefinition>
>;
