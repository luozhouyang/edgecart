# Acme Starter theme

A minimal declarative EdgeCart theme. It has no JavaScript: the storefront
renders the declared sections and the theme ships only CSS.

## Layout

```
theme.json                 manifest (id acme.starter, version 1.0.0)
templates/layout.json      header and footer sections shared by every page
templates/index.json       home page sections: hero, product-catalog, plugin-slot
assets/theme.css           theme styles (relative assets only)
README.md                  this file
```

## Settings

| Name                        | Type     | Default   |
| --------------------------- | -------- | --------- |
| `colors.background`         | color    | `#ffffff` |
| `colors.foreground`         | color    | `#111827` |
| `colors.primary`            | color    | `#2563eb` |
| `layout.width`              | select   | `wide`    |
| `layout.show-announcement`  | checkbox | `true`    |

Each setting can be mapped to a CSS custom property with `cssVar`, then used in
`assets/theme.css`.

## Validate and pack

```bash
# from the repository root
pnpm theme:validate examples/themes/starter
pnpm theme:pack examples/themes/starter -o /tmp/acme-starter.zip
pnpm theme:validate /tmp/acme-starter.zip

# check section and plugin-slot names against a host registry
pnpm theme:validate examples/themes/starter --registry registry.json
```

A registry file lists the host's known names:

```json
{
  "sections": ["hero", "product-catalog", "plugin-slot"],
  "slots": ["theme.home.after"]
}
```

See `docs/theme-package-spec.md` for the full package contract.
