import type { ReactNode } from "react";
import { jsonLdText, type ProfilePage } from "@/lib/content/json-ld";

// The only file allowed to use `dangerouslySetInnerHTML`. `jsonLdText` escapes `<`, so content
// cannot close the script element.
export function JsonLd({ data }: { data: ProfilePage }): ReactNode {
  return (
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />
  );
}
