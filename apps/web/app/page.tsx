import { connection } from "next/server";
import { settings } from "../src/server/context";
import { DemoButton } from "./DemoButton";

export default async function Home() {
  await connection(); // read the settings on each request, not during the build
  return (
    <main className="message">
      <h1>Mirro</h1>
      <p>A whiteboard that many people can edit at the same time.</p>
      {settings().ENABLE_EVAL_HOOKS ? <DemoButton /> : <p>Accounts are coming soon.</p>}
    </main>
  );
}
