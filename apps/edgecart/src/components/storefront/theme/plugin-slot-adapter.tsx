import { PluginSlot } from "@/components/storefront/plugin-slot";

/**
 * Bridges the renderer's slot API to the host plugin runtime. The renderer
 * never imports plugin packages; the host injects this renderer instead.
 */
export function createSlotRenderer() {
  return (slot: string) => <PluginSlot slot={slot as never} />;
}
