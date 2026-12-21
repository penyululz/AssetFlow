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
        ],
      },
      {
        // Nothing but the build's own fingerprinted files may be kept by a browser or proxy: pages and data can show
        // one person's records, and a shared computer must not show them to the next person (3.4 Stage 2, spec 5.7).
        source: "/((?!_next/static).*)",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};

export default config;
