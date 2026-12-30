import "server-only";
import { publicEnv } from "./env";

/**
 * Server-only secrets. The `server-only` import above turns any accidental
 * client import into a build error — that's the entire point of splitting
 * this file out from env.ts.
 */

function required(name: string, value: string | undefined): string {
  if (!value || value === "") throw new Error(`Missing required env var: ${name}`);
  return value;
}

function optional(value: string | undefined, fallback: string): string {
  return value && value !== "" ? value : fallback;
}

export const serverEnv = {
  // 32+ bytes of entropy. We hard-require it in prod; in dev we tolerate an
  // ephemeral fallback so `npm run dev` works with no setup, but warn so it
  // never sneaks into a real deployment.
  jwtSecret: (() => {
    const v = process.env.JWT_SECRET;
    if (v && v.length >= 32) return v;
    if (process.env.NODE_ENV === "production") {
      throw new Error("JWT_SECRET must be set (>=32 chars) in production");
    }
    console.warn(
      "[stakeport] JWT_SECRET unset — using an ephemeral dev secret. Sessions invalidate on restart."
    );
    return "dev-only-secret-do-not-use-in-prod-" + "x".repeat(32);
  })(),
  aiEngineUrl: optional(process.env.AI_ENGINE_URL, "http://127.0.0.1:8000"),
  // Shared secret for the AI engine; must equal INTERNAL_API_KEY on Render.
  // Optional here so a missing key only disables AI features, not the whole app.
  internalApiKey: optional(process.env.INTERNAL_API_KEY, "").trim(),
  pinataJwt: required("PINATA_JWT", process.env.PINATA_JWT),
  // Optional, comma-separated. See isOurDomain() in siwe.server.ts.
  siweDomains: optional(process.env.SIWE_DOMAINS, "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean),
  // Convenience: re-export the chain bits so server code doesn't need two
  // imports for env access.
  chainId: publicEnv.chainId,
  rpcUrl: publicEnv.rpcUrl,
  mockUsdcAddress: publicEnv.mockUsdcAddress,
  assetFactoryAddress: publicEnv.assetFactoryAddress,
};
