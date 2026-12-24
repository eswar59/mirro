import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthForm } from "../../src/accounts/AuthForm";
import { currentUser } from "../../src/server/pages";
import { safeNext } from "../../src/server/session";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  if (await currentUser()) redirect(next);
  return (
    <main className="message">
      <h1>Log in</h1>
      <AuthForm mode="login" next={next} />
      <p>
        <Link href={`/signup?next=${encodeURIComponent(next)}`}>No account yet? Sign up</Link>
      </p>
    </main>
  );
}
