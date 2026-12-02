import type { NextConfig } from "next";
const config: NextConfig = {
  output: "standalone",
  // No page embeds this app; refuse framing (clickjacking) and limit referrer leakage.
  // /api/ is excluded: the API sets its own headers (e.g. a sandbox CSP on downloads)
  // and a matching key here would override them. HSTS stays with the TLS proxy.
  async headers() {
    return [
      {
        source: "/:path((?!api/).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${process.env.API_ORIGIN || "http://127.0.0.1:8000"}/api/v1/:path*`,
      },
    ];
  },
};
export default config;
