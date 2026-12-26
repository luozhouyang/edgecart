export function RootNotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-md rounded-xl border bg-card p-8 text-center">
        <h1 className="text-lg font-semibold">Page not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you are looking for does not exist or has moved.
        </p>
        <a
          href="/"
          className="mt-4 inline-block text-sm font-medium underline underline-offset-4"
        >
          Back to the store
        </a>
      </div>
    </main>
  );
}
