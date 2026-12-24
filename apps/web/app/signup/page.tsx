import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthForm } from "../../src/accounts/AuthForm";
import { currentUser } from "../../src/server/pages";
import { safeNext } from "../../src/server/session";

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  if (await currentUser()) redirect(next);
  return (
    <main className="message">
      <h1>Create your account</h1>
      <AuthForm mode="signup" next={next} />
      <p>
        <Link href={`/login?next=${encodeURIComponent(next)}`}>Already have an account? Log in</Link>
      </p>
    </main>
  );
}
