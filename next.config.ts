import type { NextConfig } from "next";
import { version } from "./package.json";

const config: NextConfig = {
  // Ship only the files used by the production server, not the build/test toolchain.
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  turbopack: { root: process.cwd() },
  // Shown under About and Settings, and nowhere else.
  env: { APP_VERSION: version },
  poweredByHeader: false,
  // Every picture is shown at the size it was made, so the resizer and its address are not needed.
  images: { unoptimized: true },
  // Native and server-only packages stay out of the bundle.
  serverExternalPackages: ["pg", "exceljs", "pdfkit"],
  // The build otherwise starts one worker per processor core, each a Node process of its own; on an 8 GB
  // computer that alone can use the free memory up. Two is enough for the few pages built ahead of time.
  experimental: { cpus: 2 },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          // Nothing here may be shown, read or held open by another website.
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          { key: "X-DNS-Prefetch-Control", value: "off" },
        ],
      },
      {
        // Nothing but the build's own fingerprinted files may be kept by a browser or proxy: pages and data can show
        // one person's records, and a shared computer must not show them to the next person.
        source: "/((?!_next/static).*)",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};

export default config;
