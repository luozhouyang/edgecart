import { resolveThemeImageUrl, sanitizeThemeUrl } from "@/lib/theme/url";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";

export function Hero({
  settings,
  assetUrl,
}: ThemeSectionProps<{
  heading?: string;
  subheading?: string;
  ctaLabel?: string;
  ctaHref?: string;
  image?: string;
}>) {
  const { heading, subheading, ctaLabel, ctaHref, image } = settings;
  const safeImage = image ? resolveThemeImageUrl(image, assetUrl) : null;
  const safeHref = ctaHref ? sanitizeThemeUrl(ctaHref) : null;

  return (
    <section className="relative overflow-hidden rounded-2xl border bg-gradient-to-br from-muted via-background to-muted">
      {safeImage && (
        <img
          src={safeImage}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
      <div
        className={
          safeImage
            ? "relative space-y-3 bg-black/40 px-6 py-16 text-white sm:px-10"
            : "relative space-y-3 px-6 py-16 sm:px-10"
        }
      >
        {heading && (
          <h1 className="max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">
            {heading}
          </h1>
        )}
        {subheading && (
          <p className="max-w-xl text-muted-foreground sm:text-lg">
            {subheading}
          </p>
        )}
        {ctaLabel &&
          (safeHref ? (
            <a
              href={safeHref}
              className="inline-flex h-10 items-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              {ctaLabel}
            </a>
          ) : (
            <span className="inline-flex h-10 items-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground">
              {ctaLabel}
            </span>
          ))}
      </div>
    </section>
  );
}
