import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Asset Management",
  description: "Assets, stock, transfers, weekly inspection and reporting",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};

const EARLY_CLICKS = `document.addEventListener("click",function(e){if(!window.__lr3Ready&&e.target&&e.target.closest&&e.target.closest("[data-open-add-item]"))window.__lr3AddItem=true},true);`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {/* A click on Add item that arrives before the page's scripts have loaded is remembered, not lost. */}
        <script dangerouslySetInnerHTML={{ __html: EARLY_CLICKS }} />
        {children}
      </body>
    </html>
  );
}
