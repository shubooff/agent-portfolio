import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { BootScript } from "@/components/shell/BootScript";
import { NoScriptStyle } from "@/components/shell/NoScriptStyle";
import { siteOrigin } from "@/env";
import { registry } from "@/lib/content/registry";
import { siteMetadata } from "@/lib/content/site-metadata";
import "./globals.css";

// Reading the registry here puts it in every route's module graph, so a bad config or content file
// fails the build. Without a configured origin, Next.js falls back to the deployment's own URL.
export const metadata: Metadata = siteMetadata(registry, siteOrigin());

// The same colour as `--color-bg-canvas`: a meta tag cannot read a custom property.
export const viewport: Viewport = { themeColor: "#090a0c", colorScheme: "dark" };

export default function RootLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <BootScript intro={registry.config.features.intro} />
        <NoScriptStyle />
      </head>
      <body className="min-h-dvh font-sans antialiased">
        <a className="skip-link type-label" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
