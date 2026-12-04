import type { ThemeSectionProps } from "@edgecart/theme-renderer";

export function AnnouncementBar({
  settings,
}: ThemeSectionProps<{ text?: string }>) {
  if (!settings.text) return null;

  return (
    <div className="border-b bg-foreground px-4 py-2 text-center text-xs font-medium text-background">
      {settings.text}
    </div>
  );
}
