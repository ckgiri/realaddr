/**
 * realaddr: get the real client IP address of a request, safely.
 *
 * This entry has no Node.js imports, so it runs in Node.js, Bun, Deno and
 * edge runtimes such as Cloudflare Workers and the Vercel Edge Runtime.
 */
export {
  getClientIp,
  getClientIpDetails,
  type ClientIpOptions,
  type ClientIpDetails,
  type IpSource,
  type RequestLike,
  type WebRequestLike,
  type NodeRequestLike,
  type HonoContextLike,
  type HeadersLike,
  type RemoteAddressInput,
} from './client-ip';
export { type TrustOption, type TrustPreset, type TrustFunction } from './trust';
export {
  isIP,
  isIPv4,
  isIPv6,
  normalizeIp,
  isPrivate,
  isLoopback,
  isLinkLocal,
  inRange,
  parseCidr,
  type Cidr,
  type RangeKeyword,
} from './ip';
