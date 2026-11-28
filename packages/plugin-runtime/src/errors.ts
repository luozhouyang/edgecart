/**
 * Infrastructure failure inside the Dynamic Worker runner (R2, Worker Loader,
 * bundle verification). It is deliberately not a plugin result: the outbox
 * must retry it without consuming the plugin's delivery attempts.
 */
export class PluginRunnerError extends Error {
  constructor(
    readonly code:
      | "BUNDLE_UNAVAILABLE"
      | "BUNDLE_HASH_MISMATCH"
      | "RUNNER_FAILED",
    message: string
  ) {
    super(message);
    this.name = "PluginRunnerError";
  }
}
