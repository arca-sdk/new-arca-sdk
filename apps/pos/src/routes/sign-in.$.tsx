import { SignIn } from "@clerk/tanstack-react-start";
import { createFileRoute } from "@tanstack/react-router";

/**
 * Catch-all so Clerk can own its sub-paths (`/sign-in/factor-one`,
 * `/sign-in/sso-callback`, …) with path-based routing.
 */
export const Route = createFileRoute("/sign-in/$")({ component: SignInPage });

function SignInPage() {
  return (
    <div className="flex justify-center py-8">
      <SignIn path="/sign-in" signUpUrl="/sign-up" />
    </div>
  );
}
