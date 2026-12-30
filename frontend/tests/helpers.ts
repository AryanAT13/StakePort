import { NextRequest } from 'next/server';

export const ALICE = '0x00000000000000000000000000000000000a11ce';
export const BOB = '0x0000000000000000000000000000000000000b0b';
export const ALICE_SESSION = { sub: 'user-alice', addr: ALICE };

export function request(
  body: unknown,
  { wallet = ALICE, method = 'POST', headers = {} }: { wallet?: string | null; method?: string; headers?: Record<string, string> } = {}
) {
  return new NextRequest('https://stakeport.test/api', {
    method,
    body: body instanceof FormData ? body : JSON.stringify(body),
    headers: { host: 'stakeport.test', ...(wallet ? { 'x-wallet-address': wallet } : {}), ...headers },
  });
}
