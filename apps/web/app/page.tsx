import Link from "next/link";
import { redirect } from "next/navigation";
import { settings } from "../src/server/context";
import { currentUser } from "../src/server/pages";
import { DemoButton } from "./DemoButton";

export default async function Home() {
  if (await currentUser()) redirect("/boards");
  return (
    <main className="message">
      <h1>Mirro</h1>
      <p>A whiteboard that many people can edit at the same time.</p>
      <p className="actions">
        <Link className="button primary" href="/signup">
          Sign up
        </Link>
        <Link className="button" href="/login">
          Log in
        </Link>
      </p>
      {settings().ENABLE_EVAL_HOOKS && (
        <>
          <h2>Or try it without an account</h2>
          <DemoButton />
        </>
      )}
    </main>
  );
}
