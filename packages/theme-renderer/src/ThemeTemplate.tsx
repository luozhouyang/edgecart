import type { ThemeTemplate as ThemeTemplateType } from "@edgecart/theme-sdk";
import type { ReactNode } from "react";
import { SectionRenderer } from "./SectionRenderer";
import type { ThemePageContext, ThemeSectionRegistry } from "./types";

export interface ThemeTemplateProps {
  template: ThemeTemplateType;
  registry: ThemeSectionRegistry;
  context: ThemePageContext;
  renderSlot: (slot: string) => ReactNode;
  assetUrl: (path: string) => string;
}

export function ThemeTemplate(props: ThemeTemplateProps): ReactNode {
  return (
    <>
      {props.template.sections.map((section) => (
        <SectionRenderer
          key={section.id}
          section={section}
          registry={props.registry}
          context={props.context}
          renderSlot={props.renderSlot}
          assetUrl={props.assetUrl}
        />
      ))}
    </>
  );
}
