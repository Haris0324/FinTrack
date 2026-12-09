/**
 * Plain-language reason why a swap destination address will be rejected, checked from its format only
 * (the full checksum check stays on the server in lib/bitcoin-address.ts). Used both live under the
 * input and in the quote API's 400 response. Returns null when the format looks right.
 */
export function destinationProblem(address: string, symbol: 'BTC' | 'ETH'): string | null {
  const v = address.trim();
  if (!v) return `Enter the ${symbol === 'BTC' ? 'Bitcoin' : 'Ethereum'} address that should receive the ${symbol}.`;
  if (/\s/.test(v)) return 'The address contains spaces. Paste it again without spaces or line breaks.';
  if (symbol === 'BTC') {
    if (/^0x[0-9a-f]{40}$/i.test(v)) return 'This is an Ethereum (0x…) address. You are buying BTC, so enter a Bitcoin mainnet address (bc1…, 1… or 3…), e.g. from UniSat → Receive.';
    if (/^(tb1|bcrt1)/i.test(v) || /^[mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(v)) return 'This is a Bitcoin TESTNET address. THORChain pays out on Bitcoin mainnet only: switch your wallet to mainnet and use a bc1…, 1… or 3… address.';
    if (/^(thor|maya|sthor)1/i.test(v)) return 'This is a THORChain/Maya address. Enter the Bitcoin address that should receive the BTC (bc1…, 1… or 3…).';
    if (!/^(bc1|[13])/i.test(v)) return 'A Bitcoin mainnet address starts with bc1, 1 or 3.';
    if (/^bc1/i.test(v) && v !== v.toLowerCase() && v !== v.toUpperCase()) return 'bc1 addresses must be all lower-case (or all upper-case).';
    if (/^bc1/i.test(v) && (v.length < 42 || v.length > 62)) return 'This bc1 address has the wrong length; copy it again from your wallet.';
    return null;
  }
  if (/^(bc1|tb1|[13])/i.test(v) && !v.startsWith('0x')) return 'This is a Bitcoin address. You are buying ETH, so enter an Ethereum address (0x followed by 40 hex characters), e.g. from MetaMask.';
  if (!v.startsWith('0x')) return 'An Ethereum address starts with 0x.';
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) return `An Ethereum address is 0x plus 40 hex characters; this one has ${v.length - 2}.`;
  return null;
}
