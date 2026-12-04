import type { ThemeSectionInstance } from "@edgecart/theme-sdk";
import type { ReactNode } from "react";
import { ThemeSectionErrorBoundary } from "./error-boundary";
import type { ThemePageContext, ThemeSectionRegistry } from "./types";

export interface SectionRendererProps {
  section: ThemeSectionInstance;
  registry: ThemeSectionRegistry;
  context: ThemePageContext;
  renderSlot: (slot: string) => ReactNode;
  assetUrl: (path: string) => string;
}

export function SectionRenderer(props: SectionRendererProps): ReactNode {
  const definition = props.registry[props.section.type];
  if (!definition) return null;
  if (
    definition.allowedPageTypes !== "*" &&
    !definition.allowedPageTypes.includes(props.context.pageType)
  ) {
    return null;
  }
  const Component = definition.component;
  return (
    <ThemeSectionErrorBoundary
      sectionId={props.section.id}
      sectionType={props.section.type}
    >
      <Component
        section={props.section}
        settings={props.section.settings ?? {}}
        blocks={props.section.blocks ?? []}
        context={props.context}
        renderSlot={props.renderSlot}
        assetUrl={props.assetUrl}
      />
    </ThemeSectionErrorBoundary>
  );
}
