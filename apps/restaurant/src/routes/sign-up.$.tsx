import { SignUp } from "@clerk/tanstack-react-start";
import { createFileRoute } from "@tanstack/react-router";

/** Catch-all so Clerk can own its sub-paths with path-based routing. */
export const Route = createFileRoute("/sign-up/$")({ component: SignUpPage });

function SignUpPage() {
  return (
    <div className="flex justify-center py-8">
      <SignUp path="/sign-up" signInUrl="/sign-in" />
    </div>
  );
}
