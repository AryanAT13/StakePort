import type { NextConfig } from "next";
import { IMAGE_HOSTS } from "./src/lib/ipfs";

const nextConfig: NextConfig = {
  // next/image keeps resized copies of the IPFS photos, so visitors do not depend
  // on a public gateway that limits requests.
  images: {
    remotePatterns: IMAGE_HOSTS.map((hostname) => ({ protocol: "https" as const, hostname, port: "", pathname: "/ipfs/**", search: "" })),
    minimumCacheTTL: 31 * 24 * 60 * 60, // IPFS content never changes
    // Few sizes on purpose: each one is a separate first fetch from the gateway.
    imageSizes: [128, 384],
    deviceSizes: [828, 1600],
  },
  // Prisma's query engine is a native binary — Next's tracing sometimes drops
  // it when bundling for serverless. This flag keeps it out of the bundle.
  serverExternalPackages: ["@prisma/client", "prisma"],
};

export default nextConfig;
