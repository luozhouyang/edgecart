import type {
  ThemeManifest,
  ThemeTemplate as ThemeTemplateType,
} from "@edgecart/theme-sdk";
import type { CSSProperties, ReactNode } from "react";
import { ThemeTemplate } from "./ThemeTemplate";
import { resolveThemeCssVars } from "./tokens";
import type { ThemePageContext, ThemeSectionRegistry } from "./types";

export interface ThemeDocumentProps {
  manifest: ThemeManifest;
  settings: Record<string, unknown>;
  layout: ThemeTemplateType | null;
  registry: ThemeSectionRegistry;
  context: ThemePageContext;
  children: ReactNode;
  renderSlot: (slot: string) => ReactNode;
  assetUrl: (path: string) => string;
  themeCssHref?: string | null;
}

export function ThemeDocument(props: ThemeDocumentProps): ReactNode {
  const vars = resolveThemeCssVars(props.manifest.settings, props.settings);
  const style = Object.fromEntries(
    Object.entries(vars)
  ) as CSSProperties;
  const layoutSections = props.layout?.sections ?? [];
  const headerSections = layoutSections.filter(
    (section) => (section.zone ?? "header") === "header"
  );
  const mainSections = layoutSections.filter(
    (section) => section.zone === "main"
  );
  const footerSections = layoutSections.filter(
    (section) => section.zone === "footer"
  );
  const sectionProps = {
    registry: props.registry,
    context: props.context,
    renderSlot: props.renderSlot,
    assetUrl: props.assetUrl,
  };
  return (
    <div
      className="ec-theme"
      style={style}
      data-theme-id={props.manifest.id}
      data-theme-version={props.manifest.version}
    >
      {props.themeCssHref ? (
        <link rel="stylesheet" href={props.themeCssHref} />
      ) : null}
      {props.layout && headerSections.length > 0 ? (
        <ThemeTemplate
          template={{ ...props.layout, sections: headerSections }}
          {...sectionProps}
        />
      ) : null}
      <main className="ec-theme-main">
        {props.layout && mainSections.length > 0 ? (
          <>
            <ThemeTemplate
              template={{ ...props.layout, sections: mainSections }}
              {...sectionProps}
            />
            {props.children}
          </>
        ) : (
          props.children
        )}
      </main>
      {props.layout && footerSections.length > 0 ? (
        <ThemeTemplate
          template={{ ...props.layout, sections: footerSections }}
          {...sectionProps}
        />
      ) : null}
    </div>
  );
}
