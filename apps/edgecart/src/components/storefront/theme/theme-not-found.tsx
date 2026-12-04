import { useStorefront } from "@/components/storefront/storefront-provider";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { ThemeTemplate } from "@edgecart/theme-renderer";

export function ThemeNotFound() {
  const { theme, registry } = useTheme();
  const storefront = useStorefront();
  const template = theme.templates["404"];
  if (!template) {
    return (
      <div className="py-16 text-center text-sm text-muted-foreground">
        This page could not be found.
      </div>
    );
  }
  return (
    <ThemeTemplate
      template={template}
      registry={registry}
      context={buildThemeContext(theme, storefront, "404")}
      renderSlot={createSlotRenderer()}
      assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
    />
  );
}
