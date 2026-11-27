import { compileRanges, isRangeKeyword, type RangeKeyword } from './ip';

/**
 * Hosting platforms that put the client address in their own header.
 *
 * | Preset | Header |
 * |---|---|
 * | `'cloudflare'` | `CF-Connecting-IP` |
 * | `'vercel'` | `X-Real-IP`, then the right-most `X-Forwarded-For` entry |
 * | `'fly'` | `Fly-Client-IP` |
 * | `'netlify'` | `X-NF-Client-Connection-IP` |
 * | `'akamai'` | `True-Client-IP` |
 * | `'fastly'` | `Fastly-Client-IP` |
 *
 * Only use a preset when every request reaches your app through that platform.
 */
export type TrustPreset = 'cloudflare' | 'vercel' | 'fly' | 'netlify' | 'akamai' | 'fastly';

/**
 * Decides if one proxy address is trusted.
 *
 * `ip` is the normalised address. `hopIndex` counts from your server: `0` is
 * the peer address (the computer that connected to you), `1` is the right-most
 * `X-Forwarded-For` entry, and so on.
 */
export type TrustFunction = (ip: string, hopIndex: number) => boolean;

/**
 * What realaddr may believe. See the README section "Choose what to trust".
 *
 * - not set: trust no proxy, use the peer address.
 * - a {@link TrustPreset}: read that platform's header.
 * - a number: how many proxies are in front of your app.
 * - an IP, CIDR range, keyword (`'loopback'`, `'private'`, `'linklocal'`) or a list of them: the addresses of your proxies.
 * - a {@link TrustFunction}: your own rule.
 * - `'all'`: unsafe, request-ip style. Only for migration.
 */
export type TrustOption =
  | TrustPreset
  | RangeKeyword
  | 'all'
  | number
  | readonly string[]
  | TrustFunction
  | (string & {});

/** @internal */
export type CompiledTrust =
  | { kind: 'none' }
  | { kind: 'all' }
  | { kind: 'preset'; preset: TrustPreset; header: string; xffFallback: boolean }
  | { kind: 'proxy'; trusts: TrustFunction };

const PRESETS: Record<TrustPreset, { header: string; xffFallback: boolean }> = {
  cloudflare: { header: 'cf-connecting-ip', xffFallback: false },
  vercel: { header: 'x-real-ip', xffFallback: true },
  fly: { header: 'fly-client-ip', xffFallback: false },
  netlify: { header: 'x-nf-client-connection-ip', xffFallback: false },
  akamai: { header: 'true-client-ip', xffFallback: false },
  fastly: { header: 'fastly-client-ip', xffFallback: false },
};

/** @internal Returns true for a preset name. */
export function isPreset(value: unknown): value is TrustPreset {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, value);
}

const NONE: CompiledTrust = { kind: 'none' };
const ALL: CompiledTrust = { kind: 'all' };
const objectCache = new WeakMap<object, CompiledTrust>();
const primitiveCache = new Map<string | number, CompiledTrust>();

/** @internal Turns the `trust` option into a ready-to-use rule. Throws a `TypeError` for invalid values. */
export function compileTrust(trust: unknown): CompiledTrust {
  if (trust === undefined || trust === null || trust === false || trust === 0 || trust === 'none') return NONE;
  if (trust === 'all') return ALL;
  if (typeof trust === 'function' || Array.isArray(trust)) {
    let compiled = objectCache.get(trust);
    if (!compiled) {
      compiled = build(trust);
      objectCache.set(trust, compiled);
    }
    return compiled;
  }
  if (typeof trust === 'string' || typeof trust === 'number') {
    let compiled = primitiveCache.get(trust);
    if (!compiled) {
      compiled = build(trust);
      if (primitiveCache.size > 200) primitiveCache.clear();
      primitiveCache.set(trust, compiled);
    }
    return compiled;
  }
  throw new TypeError(
    `realaddr: invalid trust option (${typeof trust}). Use a preset, a number of proxies, IP or CIDR ranges, or a function.`,
  );
}

function build(trust: unknown): CompiledTrust {
  if (typeof trust === 'function') {
    const fn = trust as TrustFunction;
    return { kind: 'proxy', trusts: (ip, hop) => fn(ip, hop) === true };
  }
  if (typeof trust === 'number') {
    if (!Number.isInteger(trust) || trust < 0) {
      throw new TypeError(`realaddr: trust must be a whole number of proxies (0 or more), got ${trust}`);
    }
    const hops = trust;
    return { kind: 'proxy', trusts: (_ip, hop) => hop < hops };
  }
  if (typeof trust === 'string') {
    if (isPreset(trust)) return { kind: 'preset', preset: trust, ...PRESETS[trust] };
    if (!isRangeKeyword(trust) && !/[.:]/.test(trust)) {
      throw new TypeError(
        `realaddr: unknown trust value ${JSON.stringify(trust)}. Presets are: ${Object.keys(PRESETS).join(', ')}. ` +
          `Keywords are: loopback, private, linklocal. Or pass an IP address or CIDR range.`,
      );
    }
  }
  if (Array.isArray(trust)) {
    for (const item of trust) {
      if (item === 'all' || isPreset(item)) {
        throw new TypeError(`realaddr: ${JSON.stringify(item)} cannot be used inside a list. Pass it on its own: { trust: '${item}' }`);
      }
    }
  }
  const matches = compileRanges(trust as string | string[]);
  return { kind: 'proxy', trusts: (ip) => matches(ip) };
}
