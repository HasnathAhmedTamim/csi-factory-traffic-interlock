import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The end-to-end tests build into their own folder (NEXT_DIST_DIR=.next-e2e) with their own API URL,
  // so they never overwrite the normal build or interfere with a running dev server.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Do not generate AGENTS.md / AI-agent instruction files in the repository.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
