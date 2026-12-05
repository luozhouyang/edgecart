export function StorefrontPageError({
  reset,
}: {
  error?: unknown;
  reset?: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive"
    >
      <p>This page could not be loaded. Please try again.</p>
      {reset && (
        <button
          type="button"
          onClick={reset}
          className="mt-3 rounded-md border border-destructive/40 px-3 py-1.5 font-medium"
        >
          Try again
        </button>
      )}
    </div>
  );
}
