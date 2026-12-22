import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound(): ReactNode {
  return (
    <main id="main" className="notice">
      <h1 className="type-display">Page not found</h1>
      <p className="type-body">There is nothing at this address.</p>
      <Link className="notice__link type-label" href="/">
        Go to the home page
      </Link>
    </main>
  );
}
