"use client";

import type { ReactNode } from "react";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }): ReactNode {
  return (
    <main id="main" className="notice">
      <h1 className="type-display">Something went wrong</h1>
      <p className="type-body">The page could not be shown. Trying again may fix it.</p>
      <button className="notice__link type-label" type="button" onClick={reset}>
        Try again
      </button>
    </main>
  );
}
