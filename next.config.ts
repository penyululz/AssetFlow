import type { NextConfig } from "next";

const config: NextConfig = {
  // Ship only the files used by the production server, not the build/test toolchain.
  output: "standalone",
  poweredByHeader: false,
  // Native and server-only packages stay out of the bundle.
  serverExternalPackages: ["pg", "@node-rs/argon2", "exceljs", "pdfkit"],
  // The build otherwise starts one worker per processor core, each a Node process of its own; on an 8 GB
  // computer that alone can use the free memory up. Two is enough for the few pages built ahead of time.
  experimental: { cpus: 2 },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default config;
