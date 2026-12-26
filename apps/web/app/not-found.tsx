import Link from "next/link";

export default function NotFound() {
  return (
    <main className="message">
      <h1>Page not found</h1>
      <p>This page does not exist, or the link is wrong.</p>
      <p>
        <Link href="/boards">Go to your boards</Link>
      </p>
    </main>
  );
}
