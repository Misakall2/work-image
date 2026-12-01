import type { NextConfig } from "next";

const apiInternalUrl = (process.env.API_INTERNAL_URL ?? "http://localhost:4000").replace(
  /\/+$/,
  "",
);

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@work-image/shared"],
  async rewrites() {
    return [
      {
        source: "/api/auth/:path*",
        destination: `${apiInternalUrl}/api/auth/:path*`,
      },
      {
        source: "/api/accounts",
        destination: `${apiInternalUrl}/api/accounts`,
      },
      {
        source: "/api/accounts/:path*",
        destination: `${apiInternalUrl}/api/accounts/:path*`,
      },
      {
        source: "/api/reference-posts",
        destination: `${apiInternalUrl}/api/reference-posts`,
      },
      {
        source: "/api/reference-posts/:path*",
        destination: `${apiInternalUrl}/api/reference-posts/:path*`,
      },
      {
        source: "/api/tasks",
        destination: `${apiInternalUrl}/api/tasks`,
      },
      {
        source: "/api/tasks/:path*",
        destination: `${apiInternalUrl}/api/tasks/:path*`,
      },
      {
        source: "/api/templates",
        destination: `${apiInternalUrl}/api/templates`,
      },
      {
        source: "/api/templates/:path*",
        destination: `${apiInternalUrl}/api/templates/:path*`,
      },
      {
        source: "/api/risk-word-rules",
        destination: `${apiInternalUrl}/api/risk-word-rules`,
      },
      {
        source: "/api/risk-word-rules/:path*",
        destination: `${apiInternalUrl}/api/risk-word-rules/:path*`,
      },
    ];
  },
};

export default nextConfig;
