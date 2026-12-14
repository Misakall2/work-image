import type { NextConfig } from "next";

const apiInternalUrl = (process.env.API_INTERNAL_URL ?? "http://localhost:4000").replace(
  /\/+$/,
  "",
);

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@work-image/shared"],
  async rewrites() {
    // Fallback ensures Next.js's own `/api/health` route takes precedence while
    // every backend `/api/*` endpoint proxies cleanly to Fastify in local dev.
    return {
      beforeFiles: [],
      afterFiles: [],
      fallback: [
        {
          source: "/api/:path*",
          destination: `${apiInternalUrl}/api/:path*`,
        },
      ],
    };
  },
};

export default nextConfig;
