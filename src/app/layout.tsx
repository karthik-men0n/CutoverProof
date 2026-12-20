import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/manrope";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";

import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://127.0.0.1:3000"),
  title: {
    default: "CutoverProof — Deterministic LLM cutover evidence",
    template: "%s · CutoverProof",
  },
  description: "Replay production LLM traces across Fireworks Nexus open models and Claude, verify parity deterministically, escalate only failing clusters, and export a runnable cutover bundle.",
  applicationName: "CutoverProof",
  keywords: [
    "CutoverProof",
    "Fireworks Nexus",
    "LLM routing",
    "deterministic verification",
    "LLM FinOps",
    "shadow proxy",
  ],
  authors: [{ name: "CutoverProof" }],
  openGraph: {
    type: "website",
    locale: "en_GB",
    url: "/",
    siteName: "CutoverProof",
    title: "CutoverProof — Deterministic LLM cutover evidence",
    description: "Replay real traces across open and closed models. Certify parity. Escalate only what fails.",
  },
  twitter: {
    card: "summary_large_image",
    title: "CutoverProof — Deterministic LLM cutover evidence",
    description: "Replay real traces across open and closed models. Certify parity. Escalate only what fails.",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#09090B",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
