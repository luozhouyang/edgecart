import { EmailVerificationUnified } from "@/components/auth/email-verification-unified";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { createFileRoute } from "@tanstack/react-router";

function VerifyEmailPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 px-4 py-12">
      <div className="w-full max-w-md space-y-8">
        <Card>
          <CardHeader className="space-y-1">
            <CardTitle className="text-center text-2xl">
              Email Verification
            </CardTitle>
            <CardDescription className="text-center">
              Complete your account setup by verifying your email address.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <EmailVerificationUnified />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/verify-email")({
  head: () => ({ meta: [{ title: "Verify email — EdgeCart" }] }),
  component: VerifyEmailPage,
});
