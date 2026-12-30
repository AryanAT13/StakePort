import "server-only";
import type { NextRequest } from "next/server";
import { serverEnv } from "./env.server";

/** How long a sign-in request stays valid. */
export const NONCE_TTL_MS = 10 * 60_000;

export const nonceCutoff = () => new Date(Date.now() - NONCE_TTL_MS);

/**
 * Is this the site the user was looking at when they signed? Without this check a
 * phishing page could have a visitor sign its own message and replay it here.
 *
 * Defaults to the request's Host. That is safe on Vercel, which only routes
 * requests whose Host is one of our domains, and it keeps preview deployments
 * working. Behind a server that accepts any Host, set SIWE_DOMAINS.
 */
export function isOurDomain(domain: string, req: NextRequest): boolean {
  const allowed = serverEnv.siweDomains.length ? serverEnv.siweDomains : [req.headers.get("host")];
  return allowed.includes(domain);
}
