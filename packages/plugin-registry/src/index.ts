/**
 * Private plugin registry: publisher identities, hashed API keys, Ed25519
 * release signatures, review approval, and the yank kill switch.
 *
 * Access model: this package is used by the app Worker's admin router and the
 * plugin kernel. A self-hosted deployment treats store admins as registry
 * operators; a public multi-publisher registry needs a separate platform role,
 * which is intentionally out of scope here.
 */
export const PLUGIN_REGISTRY_VERSION = 1;

export * from "./publishers";
export * from "./releases";
export * from "./signatures";
