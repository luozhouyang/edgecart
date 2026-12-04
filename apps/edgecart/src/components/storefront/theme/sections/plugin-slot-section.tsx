import { PluginSlot } from "@/components/storefront/plugin-slot";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";

export function PluginSlotSection({
  settings,
}: ThemeSectionProps<{ slot?: string }>) {
  const slot = settings.slot;
  if (!slot) return null;
  return (
    <PluginSlot
      slot={slot as never}
      className="mx-auto w-full max-w-6xl px-4 py-6"
    />
  );
}
