import type { IframeBlock } from "@edgecart/plugin-blocks";

/**
 * Plugin HTML runs in an isolated origin. `allow-same-origin` is deliberately
 * absent, so a framed document can never reach the storefront's DOM, cookies
 * or storage even if it is served from the same host by mistake.
 */
export function PluginIframe({ block }: { block: IframeBlock }) {
  return (
    <iframe
      src={block.src}
      title={block.title}
      height={block.height ?? 480}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      loading="lazy"
      className="w-full rounded-lg border bg-background"
    />
  );
}
