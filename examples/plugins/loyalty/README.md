# Loyalty discount example plugin

A minimal sandboxed plugin that proposes an order discount using the
merchant-configured `percent` setting.

1. Validate the manifest and inspect the trust hash:

   ```bash
   node --experimental-strip-types packages/plugin-cli/bin/edgecart-plugin.mjs validate examples/plugins/loyalty/manifest.json
   ```

2. Register a publisher key in **Admin → Plugin registry**, then generate a
   signing key (the private key stays local):

   ```bash
   node --experimental-strip-types packages/plugin-cli/bin/edgecart-plugin.mjs keygen --out loyalty-key.json
   ```

   Paste the public key when creating the publisher. Create a publisher API key
   and copy it once.

3. Publish the bundle to the kernel endpoint (the Worker origin or a custom
   route):

   ```bash
   node --experimental-strip-types packages/plugin-cli/bin/edgecart-plugin.mjs publish \
     examples/plugins/loyalty/manifest.json \
     examples/plugins/loyalty/backend.js \
     --endpoint https://edgecart-plugins.example.com \
     --api-key ec_sk_... \
     --private-key "$(jq -r .private_key loyalty-key.json)"
   ```

4. Approve the pending release in **Admin → Plugin registry**, then install it
   from **Admin → Plugins**. Configure the percent on the installed plugin.

The plugin receives its installation settings as `invocation.config`; it never
receives a trusted total. It can return a malformed adjustment, in which case
the host rejects the cart hook and records an invocation error.
