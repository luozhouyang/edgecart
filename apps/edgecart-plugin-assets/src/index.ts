export interface PluginAssetsEnv {
  ASSETS: R2Bucket;
  /** Origin embedded in the CSP served with every asset. */
  ASSET_ALLOWED_ORIGIN?: string;
}

/**
 * Serves immutable plugin assets from R2 under a dedicated origin.
 * The implementation is added with the storefront slot work.
 */
export default {
  async fetch(
    _request: Request,
    _env: PluginAssetsEnv
  ): Promise<Response> {
    return Response.json({ status: "ok", service: "edgecart-plugin-assets" });
  },
};
