import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { signIn, signUp } from "@/lib/auth-client";
import { UserRound } from "lucide-react";
import { useState, type FormEvent } from "react";

export function SignInPanel() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "signin") {
        const result = await signIn.email({ email, password });
        if (result.error) {
          if (
            result.error.message === "EMAIL_NOT_VERIFIED" ||
            result.error.code === "EMAIL_NOT_VERIFIED"
          ) {
            window.location.href = `/verify-email?email=${encodeURIComponent(
              email,
            )}&redirect=/account`;
            return;
          }
          setError(result.error.message || "Sign in failed");
        } else {
          window.location.reload();
        }
      } else {
        const result = await signUp.email({
          email,
          password,
          name,
          callbackURL: "/account",
        });
        if (result.error) {
          setError(result.error.message || "Sign up failed");
        } else {
          setNotice(
            "Check your email to verify the account, then sign in here.",
          );
        }
      }
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md">
      <Card>
        <CardHeader className="space-y-1">
          <div className="flex items-center gap-2">
            <UserRound className="h-5 w-5" />
            <CardTitle>
              <h1 className="text-xl font-semibold">
                {mode === "signin" ? "Sign in" : "Create an account"}
              </h1>
            </CardTitle>
          </div>
          <CardDescription>
            Sign in to see your orders and save addresses.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-3">
            {mode === "signup" && (
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Full name"
                required
                autoComplete="name"
                className="h-9 px-2"
              />
            )}
            <Input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="Email"
              required
              autoComplete="email"
              className="h-9 px-2"
            />
            <Input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Password"
              required
              autoComplete={
                mode === "signin" ? "current-password" : "new-password"
              }
              className="h-9 px-2"
            />
            {error && <p className="text-sm text-destructive">{error}</p>}
            {notice && <p className="text-sm text-emerald-700">{notice}</p>}
            <Button
              type="submit"
              disabled={busy}
              className="h-auto w-full bg-foreground py-2 text-background hover:bg-foreground/90"
            >
              {busy
                ? "Working…"
                : mode === "signin"
                  ? "Sign in"
                  : "Create account"}
            </Button>
          </form>

          <Button
            type="button"
            variant="link"
            onClick={() => {
              setMode((current) =>
                current === "signin" ? "signup" : "signin",
              );
              setError(null);
              setNotice(null);
            }}
            className="mt-4 h-auto w-full px-0 text-center text-sm underline underline-offset-4"
          >
            {mode === "signin"
              ? "No account yet? Create one"
              : "Already have an account? Sign in"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
