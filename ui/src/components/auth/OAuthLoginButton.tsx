import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from "@/components/ui/button";

type OAuthLoginButtonProps = {
  provider: string;
  icon?: ReactNode;
  className?: string;
};

const OAuthLoginButton = ({ provider }: OAuthLoginButtonProps) => {
  const loginWithOAuth = async () => {
    try {
      // Store current location for redirect after login
      localStorage.setItem('returnTo', window.location.pathname);

      // Redirect to OAuth endpoint
      window.location.href = `/auth/${provider}/cookie`;
    } catch (error) {
      toast.error(`Failed to initialize ${provider} login`);
    }
  };

  return (
    <Button
      variant="outline"
      onClick={() => loginWithOAuth()}
    >
      <img src="static/google.svg" alt="Google" className="w-5 h-5" />
      Sign in with Google
    </Button>
  );
};

export default OAuthLoginButton;
