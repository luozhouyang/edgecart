/**
 * Private plugin registry: publisher identities, hashed API keys, Ed25519
 * release signatures, review approval, and the yank kill switch.
 *
 * Access model: the app Worker uses `PLATFORM_ADMIN_EMAILS` to restrict the
 * registry API to named platform operators; store admin membership is not
 * sufficient. The kernel `/v1` publisher API uses publisher API keys.
 */
export const PLUGIN_REGISTRY_VERSION = 1;

export * from "./publishers";
export * from "./rate-limit";
export * from "./releases";
export * from "./signatures";
