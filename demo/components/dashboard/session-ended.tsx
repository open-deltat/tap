import { Button } from "@open-deltat/examples/components/ui/button";

// A session that is present but cannot be verified. A prompt, not a redirect: a redirect could loop.
export function SessionEnded({ title, returnTo, error }: { title: string; returnTo: string; error?: string }) {
  return (
    <main className="mx-auto flex max-w-md flex-col gap-6 px-6 py-24">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-muted-foreground">Your session ended. Sign in again to continue.</p>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Button asChild className="w-fit">
        <a href={`/auth/login?returnTo=${returnTo}`}>Sign in</a>
      </Button>
    </main>
  );
}
