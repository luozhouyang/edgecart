'use client';

import { useState, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { verifyEmail, sendVerificationEmail } from '@/lib/auth-client';
import { Button } from '@/components/ui/button';
import { CheckCircle, XCircle, Loader2, Mail, RefreshCw } from 'lucide-react';
import Link from 'next/link';

export function EmailVerificationUnified() {
  const searchParams = useSearchParams();
  const router = useRouter();
  
  // Get parameters from URL
  const token = searchParams.get('token');
  const email = searchParams.get('email');
  const source = searchParams.get('source');
  
  // State for token verification (when token is present)
  const [verificationStatus, setVerificationStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [verificationError, setVerificationError] = useState('');
  
  // State for email guide (when email/source is present)
  const [hasInitialSend, setHasInitialSend] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState<'success' | 'error' | ''>('');

  // Determine which mode we're in
  const isTokenMode = !!token;
  const isEmailMode = !!email;

  // Token verification effect
  useEffect(() => {
    if (!isTokenMode) return;

    const verifyToken = async () => {
      try {
        const result = await verifyEmail({
          query: {
            token: token,
          },
        });

        if (result.error) {
          setVerificationStatus('error');
          setVerificationError(result.error.message || 'Verification failed');
        } else {
          setVerificationStatus('success');
          // Auto-redirect after successful verification
          setTimeout(() => {
            router.push('/login?message=Email verified successfully. Please log in.');
          }, 3000);
        }
      } catch (err) {
        setVerificationStatus('error');
        setVerificationError('An unexpected error occurred during verification');
      }
    };

    verifyToken();
  }, [token, isTokenMode, router]);

  // Helper functions for email guide mode
  const showMessage = (text: string, type: 'success' | 'error') => {
    setMessage(text);
    setMessageType(type);
    setTimeout(() => {
      setMessage('');
      setMessageType('');
    }, 5000);
  };

  const startCountdown = () => {
    setCountdown(60);
    const timer = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const handleSendEmail = async () => {
    if (!email) {
      showMessage('No email address found', 'error');
      return;
    }

    setIsResending(true);
    try {
      const result = await sendVerificationEmail({
        email: email,
        callbackURL: "/verify-email",
      });

      if (result.error) {
        showMessage(result.error.message || 'Failed to send verification email', 'error');
      } else {
        setHasInitialSend(true);
        startCountdown();
        showMessage('Verification email sent successfully!', 'success');
      }
    } catch (error) {
      showMessage('An error occurred while sending the email', 'error');
    } finally {
      setIsResending(false);
    }
  };

  // Render token verification mode
  if (isTokenMode) {
    if (verificationStatus === 'loading') {
      return (
        <div className="text-center space-y-4">
          <Loader2 className="h-8 w-8 animate-spin mx-auto text-blue-600" />
          <p className="text-sm text-muted-foreground">
            Verifying your email address...
          </p>
        </div>
      );
    }

    if (verificationStatus === 'success') {
      return (
        <div className="text-center space-y-4">
          <CheckCircle className="h-12 w-12 text-green-600 mx-auto" />
          <div className="space-y-2">
            <h3 className="text-lg font-semibold text-green-800">
              Email Verified Successfully!
            </h3>
            <p className="text-sm text-muted-foreground">
              Your email has been verified. You will be redirected to the login page in a few seconds.
            </p>
          </div>
          <Button 
            onClick={() => router.push('/login')}
            className="w-full"
          >
            Continue to Login
          </Button>
        </div>
      );
    }

    if (verificationStatus === 'error') {
      return (
        <div className="text-center space-y-4">
          <XCircle className="h-12 w-12 text-red-600 mx-auto" />
          <div className="space-y-2">
            <h3 className="text-lg font-semibold text-red-800">
              Verification Failed
            </h3>
            <p className="text-sm text-red-600">
              {verificationError}
            </p>
            <p className="text-xs text-muted-foreground">
              The verification link may have expired or is invalid.
            </p>
          </div>
          <div className="flex gap-2">
            <Button 
              variant="outline"
              onClick={() => router.push('/verify-email')}
              className="flex-1"
            >
              Request New Link
            </Button>
            <Button 
              onClick={() => router.push('/login')}
              className="flex-1"
            >
              Back to Login
            </Button>
          </div>
        </div>
      );
    }
  }

  // Render email guide mode
  if (isEmailMode) {
    return (
      <div className="space-y-6">
        {message && (
          <div className={`p-3 rounded-md text-sm ${
            messageType === 'success' 
              ? 'bg-green-50 text-green-700 border border-green-200' 
              : messageType === 'error'
              ? 'bg-red-50 text-red-700 border border-red-200'
              : ''
          }`}>
            {message}
          </div>
        )}

        <div className="text-center space-y-4">
          <Mail className="h-16 w-16 text-blue-600 mx-auto" />
          <div className="space-y-2">
            <h3 className="text-lg font-semibold">
              {source === 'signup' ? 'Welcome! Verify Your Email' : 'Verify Your Email'}
            </h3>
            {!hasInitialSend ? (
              <p className="text-sm text-muted-foreground">
                Click the button below to send a verification email to:
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                We've sent a verification link to:
              </p>
            )}
            <p className="text-sm font-medium text-blue-600 break-all">
              {email}
            </p>
          </div>
        </div>

        {hasInitialSend && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
            <h4 className="text-sm font-medium text-blue-800 mb-2">
              What to do next:
            </h4>
            <ol className="text-sm text-blue-700 space-y-1 list-decimal list-inside">
              <li>Check your email inbox (and spam folder)</li>
              <li>Click the verification link in the email</li>
              <li>You'll be automatically redirected back here</li>
            </ol>
          </div>
        )}

        <div className="space-y-3">
          <Button
            onClick={handleSendEmail}
            disabled={isResending || countdown > 0}
            variant="outline"
            className="w-full"
          >
            {isResending ? (
              <>
                <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                Sending...
              </>
            ) : countdown > 0 ? (
              <>
                <RefreshCw className="h-4 w-4 mr-2" />
                Resend in {countdown}s
              </>
            ) : hasInitialSend ? (
              <>
                <RefreshCw className="h-4 w-4 mr-2" />
                Resend Verification Email
              </>
            ) : (
              <>
                <Mail className="h-4 w-4 mr-2" />
                Send Verification Email
              </>
            )}
          </Button>

          <div className="text-center space-y-2">
            <p className="text-xs text-muted-foreground">
              Didn't receive the email? Check your spam folder or try a different email address.
            </p>
            <div className="flex justify-center space-x-4 text-xs">
              <Link 
                href="/signup" 
                className="text-blue-600 hover:text-blue-800 underline"
              >
                Back to Sign Up
              </Link>
              <Link 
                href="/login" 
                className="text-blue-600 hover:text-blue-800 underline"
              >
                Back to Login
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Fallback if neither token nor email is provided
  return (
    <div className="text-center space-y-4">
      <XCircle className="h-12 w-12 text-red-600 mx-auto" />
      <div className="space-y-2">
        <h3 className="text-lg font-semibold text-red-800">
          Invalid Request
        </h3>
        <p className="text-sm text-red-600">
          Missing required parameters for email verification.
        </p>
      </div>
      <Button 
        onClick={() => router.push('/login')}
        className="w-full"
      >
        Back to Login
      </Button>
    </div>
  );
}