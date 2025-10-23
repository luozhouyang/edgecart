import { Suspense } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmailVerificationUnified } from '@/components/auth/email-verification-unified';

export default function VerifyEmailPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md w-full space-y-8">
        <Card>
          <CardHeader className="space-y-1">
            <CardTitle className="text-2xl font-bold text-center">
              Email Verification
            </CardTitle>
            <CardDescription className="text-center">
              Complete your account setup by verifying your email address.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Suspense fallback={<div className="text-center">Loading...</div>}>
              <EmailVerificationUnified />
            </Suspense>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}