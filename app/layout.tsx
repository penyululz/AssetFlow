import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import "./globals.css";
import "./workspace.css";
import "./flow.css";
import "./feedback.css";

export const metadata: Metadata = {
  title: "AssetFlow",
  description: "Assets, stock, transfers, weekly inspection and reporting",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};

const EARLY_CLICKS = `document.addEventListener("click",function(e){if(!window.__lr3Ready&&e.target&&e.target.closest&&e.target.closest("[data-open-add-item]"))window.__lr3AddItem=true},true);`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en">
      <body>
        {/* A click on Add item that arrives before the page's scripts have loaded is remembered, not lost. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: EARLY_CLICKS }} />
        {children}
      </body>
    </html>
  );
}
