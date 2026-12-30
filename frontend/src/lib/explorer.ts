import { publicEnv } from './env';

/** Block-explorer link for a transaction, or null on chains without one. */
export function explorerTxUrl(hash: string): string | null {
  if (!publicEnv.blockExplorer) return null;
  return `${publicEnv.blockExplorer.replace(/\/$/, '')}/tx/${hash}`;
}
