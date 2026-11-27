/**
 * IP address helpers. Plain string work only: no Node.js built-ins, so this
 * file runs in Node.js, Bun, Deno and edge runtimes.
 */

/** A parsed CIDR range, as returned by {@link parseCidr}. */
export interface Cidr {
  /** The network address, normalised. Host bits are cleared: `10.1.2.3/8` gives `10.0.0.0`. */
  address: string;
  /** The prefix length: 0 to 32 for IPv4, 0 to 128 for IPv6. */
  prefix: number;
  /** `4` for an IPv4 range, `6` for an IPv6 range. */
  version: 4 | 6;
}

/** Names you can use in place of a CIDR range in {@link inRange} and in the `trust` option. */
export type RangeKeyword = 'loopback' | 'private' | 'linklocal';

/** An address as 16-bit groups: 2 groups for IPv4, 8 groups for IPv6. */
interface Parsed {
  version: 4 | 6;
  groups: number[];
}

const V4_PART = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const V4_RE = new RegExp(`^${V4_PART}(?:\\.${V4_PART}){3}$`);
const HEX_RE = /^[0-9a-fA-F]{1,4}$/;
const ZONE_RE = /^[0-9A-Za-z_.~-]+$/;
const PORT_RE = /^:\d{1,5}$/;
const PREFIX_RE = /^(?:0|[1-9]\d{0,2})$/;

function parseV4(value: string): number[] | undefined {
  if (!V4_RE.test(value)) return undefined;
  const p = value.split('.').map(Number) as [number, number, number, number];
  return [(p[0] << 8) | p[1], (p[2] << 8) | p[3]];
}

function parseV6(input: string): number[] | undefined {
  let value = input;
  const percent = value.indexOf('%');
  if (percent !== -1) {
    // Zone id, like fe80::1%eth0. Accepted and then dropped.
    if (!ZONE_RE.test(value.slice(percent + 1))) return undefined;
    value = value.slice(0, percent);
  }
  const tail: number[] = [];
  if (value.includes('.')) {
    // Embedded IPv4 in the last 32 bits, like ::ffff:192.0.2.1
    const lastColon = value.lastIndexOf(':');
    if (lastColon === -1) return undefined;
    const v4 = parseV4(value.slice(lastColon + 1));
    if (!v4) return undefined;
    tail.push(...v4);
    // Keep a trailing colon pair intact: '::' + v4 must stay '::'.
    value = value.slice(0, lastColon + 1);
    if (value.endsWith('::')) {
      // fine, '::' is the compression marker
    } else {
      value = value.slice(0, -1);
    }
  }
  const total = 8 - tail.length;
  const doubleColon = value.indexOf('::');
  let groups: string[];
  if (doubleColon !== -1) {
    if (value.indexOf('::', doubleColon + 1) !== -1) return undefined;
    const head = value.slice(0, doubleColon);
    const rest = value.slice(doubleColon + 2);
    const headParts = head === '' ? [] : head.split(':');
    const restParts = rest === '' ? [] : rest.split(':');
    const missing = total - headParts.length - restParts.length;
    if (missing < 1) return undefined;
    groups = [...headParts, ...new Array<string>(missing).fill('0'), ...restParts];
  } else {
    groups = value === '' ? [] : value.split(':');
    if (groups.length !== total) return undefined;
  }
  const out: number[] = [];
  for (const g of groups) {
    if (!HEX_RE.test(g)) return undefined;
    out.push(parseInt(g, 16));
  }
  return [...out, ...tail];
}

function isMapped(groups: number[]): boolean {
  return groups.length === 8 && groups[5] === 0xffff && groups.slice(0, 5).every((g) => g === 0);
}

function parseExact(value: unknown): Parsed | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return undefined;
  const v4 = parseV4(value);
  if (v4) return { version: 4, groups: v4 };
  const v6 = parseV6(value);
  if (v6) return { version: 6, groups: v6 };
  return undefined;
}

function formatParsed(parsed: Parsed): string {
  const g = parsed.groups;
  if (parsed.version === 4) {
    return `${g[0]! >> 8}.${g[0]! & 255}.${g[1]! >> 8}.${g[1]! & 255}`;
  }
  // RFC 5952: compress the longest run of two or more zero groups (the first one on a tie).
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = g.map((n) => n.toString(16));
  if (bestStart === -1) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

/**
 * Parses a lenient address: trims spaces, removes `[` `]` and a port, and
 * turns IPv4-mapped IPv6 into plain IPv4.
 */
function parseLenient(value: unknown): Parsed | undefined {
  if (typeof value !== 'string') return undefined;
  let s = value.trim();
  if (s.length === 0 || s.length > 100) return undefined;
  if (s.startsWith('[')) {
    const close = s.indexOf(']');
    if (close === -1) return undefined;
    const rest = s.slice(close + 1);
    if (rest !== '' && !PORT_RE.test(rest)) return undefined;
    s = s.slice(1, close);
    const parsed = parseV6(s);
    if (!parsed) return undefined;
    return toV4IfMapped({ version: 6, groups: parsed });
  }
  const firstColon = s.indexOf(':');
  if (firstColon !== -1 && firstColon === s.lastIndexOf(':') && s.includes('.')) {
    // IPv4 with a port, like 192.0.2.1:8080
    if (!PORT_RE.test(s.slice(firstColon))) return undefined;
    s = s.slice(0, firstColon);
  }
  const parsed = parseExact(s);
  return parsed && toV4IfMapped(parsed);
}

function toV4IfMapped(parsed: Parsed): Parsed {
  if (parsed.version === 6 && isMapped(parsed.groups)) {
    return { version: 4, groups: parsed.groups.slice(6) };
  }
  return parsed;
}

/**
 * Checks if a string is an IP address.
 *
 * Returns `4` for IPv4, `6` for IPv6 and `0` for anything else. The value
 * must be the address only: no spaces, brackets or port. An IPv6 zone id
 * (`fe80::1%eth0`) is accepted, like Node.js `net.isIP()`.
 *
 * @example isIP('192.0.2.1') // => 4
 * @example isIP('2001:db8::1') // => 6
 * @example isIP('example.com') // => 0
 */
export function isIP(value: unknown): 0 | 4 | 6 {
  const parsed = parseExact(value);
  return parsed ? parsed.version : 0;
}

/**
 * Returns `true` if the value is an IPv4 address like `192.0.2.1`.
 * Parts with leading zeros (`192.0.2.01`) are rejected.
 */
export function isIPv4(value: unknown): boolean {
  return isIP(value) === 4;
}

/**
 * Returns `true` if the value is an IPv6 address like `2001:db8::1`.
 * A zone id (`fe80::1%eth0`) is accepted.
 */
export function isIPv6(value: unknown): boolean {
  return isIP(value) === 6;
}

/**
 * Cleans up an IP address so the same address always gives the same string.
 *
 * - Removes spaces, `[` `]` and a port: `[2001:db8::1]:443` => `2001:db8::1`, `192.0.2.1:80` => `192.0.2.1`.
 * - Turns IPv4-mapped IPv6 into IPv4: `::ffff:192.0.2.1` => `192.0.2.1`.
 * - Writes IPv6 in the short, lower-case form (RFC 5952): `2001:DB8:0:0::1` => `2001:db8::1`.
 * - Drops an IPv6 zone id: `fe80::1%eth0` => `fe80::1`.
 *
 * Returns `undefined` if the value is not a valid IP address.
 */
export function normalizeIp(value: unknown): string | undefined {
  const parsed = parseLenient(value);
  return parsed ? formatParsed(parsed) : undefined;
}

/**
 * Parses a CIDR range like `10.0.0.0/8` or `2001:db8::/32`.
 *
 * A plain address counts as a range of one (`/32` or `/128`). Host bits are
 * cleared, so `10.1.2.3/8` gives `10.0.0.0/8`. An IPv4-mapped IPv6 range
 * with a prefix of 96 or more is turned into the IPv4 range.
 *
 * Returns `undefined` if the value is not a valid range.
 */
export function parseCidr(value: unknown): Cidr | undefined {
  const range = parseRange(value);
  if (!range) return undefined;
  return { address: formatParsed(range.parsed), prefix: range.prefix, version: range.parsed.version };
}

interface Range {
  parsed: Parsed;
  prefix: number;
}

function parseRange(value: unknown): Range | undefined {
  if (typeof value !== 'string') return undefined;
  const s = value.trim();
  const slash = s.indexOf('/');
  const addressPart = slash === -1 ? s : s.slice(0, slash);
  if (addressPart.includes('%')) return undefined;
  let parsed = parseExact(addressPart);
  if (!parsed) return undefined;
  const max = parsed.version === 4 ? 32 : 128;
  let prefix = max;
  if (slash !== -1) {
    const p = s.slice(slash + 1);
    if (!PREFIX_RE.test(p)) return undefined;
    prefix = Number(p);
    if (prefix > max) return undefined;
  }
  if (parsed.version === 6 && isMapped(parsed.groups) && prefix >= 96) {
    parsed = { version: 4, groups: parsed.groups.slice(6) };
    prefix -= 96;
  }
  return { parsed: { version: parsed.version, groups: mask(parsed.groups, prefix) }, prefix };
}

function mask(groups: number[], prefix: number): number[] {
  return groups.map((g, i) => {
    const bits = prefix - i * 16;
    if (bits >= 16) return g;
    if (bits <= 0) return 0;
    return g & ((0xffff << (16 - bits)) & 0xffff);
  });
}

function contains(range: Range, ip: Parsed): boolean {
  if (range.parsed.version !== ip.version) return false;
  const masked = mask(ip.groups, range.prefix);
  return masked.every((g, i) => g === range.parsed.groups[i]);
}

const KEYWORDS: Record<RangeKeyword, string[]> = {
  loopback: ['127.0.0.0/8', '::1/128'],
  private: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
  linklocal: ['169.254.0.0/16', 'fe80::/10'],
};

/** @internal Returns true when the value is one of the range keywords. */
export function isRangeKeyword(value: unknown): value is RangeKeyword {
  return value === 'loopback' || value === 'private' || value === 'linklocal';
}

/**
 * @internal Builds a fast matcher from a list of ranges and keywords.
 * Throws a `TypeError` for a value that is not a valid range or keyword.
 */
export function compileRanges(list: string | readonly string[]): (ip: string) => boolean {
  const items = typeof list === 'string' ? [list] : list;
  if (!Array.isArray(items)) {
    throw new TypeError(`realaddr: expected a CIDR range or a list of ranges, got ${typeof list}`);
  }
  const ranges: Range[] = [];
  for (const item of items) {
    const expanded = isRangeKeyword(item) ? KEYWORDS[item] : [item];
    for (const r of expanded) {
      const range = parseRange(r);
      if (!range) {
        throw new TypeError(
          `realaddr: ${JSON.stringify(item)} is not a valid IP address, CIDR range or keyword ('loopback', 'private', 'linklocal')`,
        );
      }
      ranges.push(range);
    }
  }
  return (ip: string) => {
    const parsed = parseLenient(ip);
    return parsed !== undefined && ranges.some((range) => contains(range, parsed));
  };
}

const keywordMatchers = new Map<RangeKeyword, (ip: string) => boolean>();
function keywordMatcher(keyword: RangeKeyword): (ip: string) => boolean {
  let m = keywordMatchers.get(keyword);
  if (!m) {
    m = compileRanges(keyword);
    keywordMatchers.set(keyword, m);
  }
  return m;
}

/**
 * Checks if an IP address is inside a CIDR range or a list of ranges.
 *
 * Ranges can be CIDRs (`10.0.0.0/8`), single addresses (`192.0.2.1`) or the
 * keywords `'loopback'`, `'private'` and `'linklocal'`. IPv4-mapped IPv6
 * addresses match IPv4 ranges. An invalid `ip` returns `false`.
 *
 * Throws a `TypeError` if a range is not valid, so typos are found early.
 *
 * @example inRange('192.0.2.77', '192.0.2.0/24') // => true
 * @example inRange('2001:db8::1', ['10.0.0.0/8', '2001:db8::/32']) // => true
 */
export function inRange(ip: string, range: string | readonly string[]): boolean {
  return compileRanges(range)(ip);
}

/**
 * Returns `true` for private network addresses: `10.0.0.0/8`,
 * `172.16.0.0/12`, `192.168.0.0/16` (RFC 1918) and IPv6 unique local
 * addresses `fc00::/7`. Loopback and link-local addresses are not included.
 */
export function isPrivate(ip: string): boolean {
  return keywordMatcher('private')(ip);
}

/** Returns `true` for loopback addresses: `127.0.0.0/8` and `::1`. */
export function isLoopback(ip: string): boolean {
  return keywordMatcher('loopback')(ip);
}

/** Returns `true` for link-local addresses: `169.254.0.0/16` and `fe80::/10`. */
export function isLinkLocal(ip: string): boolean {
  return keywordMatcher('linklocal')(ip);
}
