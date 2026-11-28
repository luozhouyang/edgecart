/**
 * Runtime limits shared by the dispatcher and installation validation.
 *
 * A hook may invoke at most this many synchronous plugins. Install/upgrade/
 * enable/reinstate refuses a plugin that would exceed the budget for any hook
 * it declares, so a plugin is never silently skipped on a cart or checkout
 * request.
 */
export { MAX_SYNC_PLUGINS_PER_HOOK } from "@edgecart/plugin-sdk";
