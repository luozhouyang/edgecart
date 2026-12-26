import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export function StorefrontPageError({
  reset,
}: {
  error?: unknown;
  reset?: () => void;
}) {
  return (
    <Alert
      variant="destructive"
      className="rounded-xl border-destructive/30 bg-destructive/5 p-6"
    >
      <p>This page could not be loaded. Please try again.</p>
      {reset && (
        <Button
          type="button"
          variant="outline"
          onClick={reset}
          className="mt-3 w-fit border-destructive/40 font-medium"
        >
          Try again
        </Button>
      )}
    </Alert>
  );
}
