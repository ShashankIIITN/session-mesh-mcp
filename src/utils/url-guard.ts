import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * SSRF protection for agent-driven HTTP requests.
 * Only http(s) is allowed and hosts resolving to private, loopback, link-local,
 * transition, or otherwise non-public addresses are rejected.
 * Set ORCHESTRATOR_ALLOW_PRIVATE_FETCH=1 to disable the address check.
 */

const DNS_LOOKUP_TIMEOUT_MS = 10_000;

function isPrivateIPv4Parts(a: number, b: number, c: number, _d: number): boolean {
  return (
    a === 0 || // 0.0.0.0/8 ("this" network)
    a === 10 || // 10.0.0.0/8 (RFC1918)
    a === 127 || // 127.0.0.0/8 (loopback)
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
    (a === 169 && b === 254) || // 169.254.0.0/16 (link-local / cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC1918)
    (a === 192 && b === 168) || // 192.168.0.0/16 (RFC1918)
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0.0/24 & 192.0.2.0/24 (IETF / TEST-NET-1)
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 (benchmarking)
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 (TEST-NET-2)
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 (TEST-NET-3)
    a >= 224 // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  );
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  return isPrivateIPv4Parts(parts[0], parts[1], parts[2], parts[3]);
}

function isPrivateIPv4Int(ipv4: bigint): boolean {
  const a = Number((ipv4 >> 24n) & 0xffn);
  const b = Number((ipv4 >> 16n) & 0xffn);
  const c = Number((ipv4 >> 8n) & 0xffn);
  const d = Number(ipv4 & 0xffn);
  return isPrivateIPv4Parts(a, b, c, d);
}

/**
 * Parse a valid IPv6 address (without zone ID) into a 128-bit unsigned BigInt.
 * Supports `::` zero-compression and trailing dotted-quad IPv4 notation.
 */
function parseIPv6ToBigInt(rawIp: string): bigint | null {
  const ip = rawIp.split('%')[0].toLowerCase();
  if (!ip) return null;

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseHalf = (half: string): number[] | null => {
    if (!half) return [];
    const tokens = half.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) return null;
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = token.split('.').map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null;
        }
        groups.push((octets[0] << 8) | octets[1]);
        groups.push((octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };

  let allGroups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseHalf(doubleColonParts[0]);
    const right = parseHalf(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    allGroups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const groups = parseHalf(ip);
    if (!groups || groups.length !== 8) return null;
    allGroups = groups;
  }

  let result = 0n;
  for (const g of allGroups) {
    result = (result << 16n) | BigInt(g);
  }
  return result;
}

function inCidr(addr: bigint, prefix: bigint, prefixLen: number): boolean {
  const shift = BigInt(128 - prefixLen);
  return (addr >> shift) === (prefix >> shift);
}

function isPrivateIPv6(ip: string): boolean {
  const addr = parseIPv6ToBigInt(ip);
  if (addr === null) return true; // Fail closed

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (addr === 0n || addr === 1n) return true;

  // ::/96 (deprecated IPv4-compatible IPv6)
  if (inCidr(addr, 0n, 96)) {
    return isPrivateIPv4Int(addr & 0xffffffffn);
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6 — handles both hex ::ffff:7f00:1 and dotted ::ffff:127.0.0.1)
  if (inCidr(addr, 0xffff_0000_0000n, 96)) {
    return isPrivateIPv4Int(addr & 0xffffffffn);
  }

  // ::ffff:0:0:0/96 (IPv4-translated SIIT)
  if (inCidr(addr, 0xffff_0000_0000_0000n, 96)) {
    return isPrivateIPv4Int(addr & 0xffffffffn);
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (inCidr(addr, 0x0064_ff9b_0000_0000_0000_0000_0000_0000n, 96)) {
    return isPrivateIPv4Int(addr & 0xffffffffn);
  }

  // 64:ff9b:1::/48 (NAT64 local-use prefix)
  if (inCidr(addr, 0x0064_ff9b_0001_0000_0000_0000_0000_0000n, 48)) {
    return true;
  }

  // 2002::/16 (6to4 — embedded IPv4 in bits 16..47)
  if (inCidr(addr, 0x2002_0000_0000_0000_0000_0000_0000_0000n, 16)) {
    const embeddedV4 = (addr >> 80n) & 0xffffffffn;
    return isPrivateIPv4Int(embeddedV4);
  }

  // 2001::/32 (Teredo)
  if (inCidr(addr, 0x2001_0000_0000_0000_0000_0000_0000_0000n, 32)) return true;

  // 100::/64 (Discard-only)
  if (inCidr(addr, 0x0100_0000_0000_0000_0000_0000_0000_0000n, 64)) return true;

  // 2001:db8::/32 (Documentation)
  if (inCidr(addr, 0x2001_0db8_0000_0000_0000_0000_0000_0000n, 32)) return true;

  // fc00::/7 (Unique local address)
  if (inCidr(addr, 0xfc00_0000_0000_0000_0000_0000_0000_0000n, 7)) return true;

  // fe80::/10 (Link-local)
  if (inCidr(addr, 0xfe80_0000_0000_0000_0000_0000_0000_0000n, 10)) return true;

  // fec0::/10 (Deprecated site-local)
  if (inCidr(addr, 0xfec0_0000_0000_0000_0000_0000_0000_0000n, 10)) return true;

  // ff00::/8 (Multicast)
  if (inCidr(addr, 0xff00_0000_0000_0000_0000_0000_0000_0000n, 8)) return true;

  return false;
}

export function isPrivateAddress(ip: string): boolean {
  const clean = ip.split('%')[0];
  const family = isIP(clean);
  if (family === 4) return isPrivateIPv4(clean);
  if (family === 6) return isPrivateIPv6(clean);
  return true; // unknown format: be conservative
}

export interface SafeResolvedUrl {
  url: URL;
  address: string;
  family: 4 | 6;
}

async function lookupWithTimeout(host: string): Promise<Array<{ address: string; family: number }>> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`DNS lookup timed out for ${host}`)), DNS_LOOKUP_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Validate URL safety, resolve DNS with timeout, verify all returned IPs are public,
 * and return the parsed URL plus a pinned IP address/family to prevent DNS rebinding.
 */
export async function resolveAndAssertSafeUrl(rawUrl: string): Promise<SafeResolvedUrl> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Blocked: only http(s) URLs are allowed (got ${url.protocol})`);
  }

  if (url.username || url.password) {
    throw new Error('Blocked: embedded URL credentials are not allowed');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ipFamily = isIP(host);

  if (process.env.ORCHESTRATOR_ALLOW_PRIVATE_FETCH === '1') {
    if (ipFamily === 4 || ipFamily === 6) {
      return { url, address: host, family: ipFamily };
    }
    const addresses = await lookupWithTimeout(host);
    if (addresses.length === 0) {
      throw new Error(`DNS lookup returned no addresses for ${host}`);
    }
    const first = addresses[0];
    return { url, address: first.address, family: first.family === 6 ? 6 : 4 };
  }

  const addresses =
    ipFamily === 4 || ipFamily === 6
      ? [{ address: host, family: ipFamily }]
      : await lookupWithTimeout(host);

  if (addresses.length === 0) {
    throw new Error(`Blocked: DNS lookup returned no addresses for ${host}`);
  }

  for (const { address } of addresses) {
    if (isPrivateAddress(address)) {
      throw new Error(
        `Blocked: ${host} resolves to a private/internal address (${address}). ` +
          'Set ORCHESTRATOR_ALLOW_PRIVATE_FETCH=1 to allow.',
      );
    }
  }

  const first = addresses[0];
  return {
    url,
    address: first.address,
    family: first.family === 6 ? 6 : 4,
  };
}

/**
 * Throws if the URL is not safe to fetch. Returns the parsed URL.
 */
export async function assertSafeUrl(rawUrl: string): Promise<URL> {
  const resolved = await resolveAndAssertSafeUrl(rawUrl);
  return resolved.url;
}
