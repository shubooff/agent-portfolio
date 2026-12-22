import type { ReactNode } from "react";

// The site's mark. Decorative: the text beside it names it.
export function Mark({ className }: { className: string }): ReactNode {
  return (
    <svg className={`mark ${className}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 13.5v-11h11v11H8V8" />
    </svg>
  );
}
