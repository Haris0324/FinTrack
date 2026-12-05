import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Use Next.js default ".next" output directory so Vercel finds ".next/routes-manifest.json".
  // Only set turbopack.root locally so it doesn't conflict with Vercel's outputFileTracingRoot.
  ...(process.env.VERCEL ? {} : { turbopack: { root: __dirname } }),
};

export default nextConfig;
