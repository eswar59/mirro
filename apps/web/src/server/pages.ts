import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { accounts } from "./context";
import { SESSION_COOKIE } from "./session";

/** The logged-in user, from the session cookie, or null. For server components. */
export async function currentUser() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? accounts().userFromToken(token) : null;
}

/** Like currentUser, but sends visitors to the login page and back here afterwards. */
export async function requireUser(here: string) {
  const user = await currentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(here)}`);
  return user;
}
