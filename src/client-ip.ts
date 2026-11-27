import { normalizeIp } from './ip';
import { compileTrust, type CompiledTrust, type TrustOption } from './trust';

/** Anything with a `get(name)` method, like the Web `Headers` class or Next.js `headers()`. */
export interface HeadersLike {
  get(name: string): string | null | undefined;
}

/** A Web `Request`, a Next.js `NextRequest`, or any object with `headers.get()`. */
export interface WebRequestLike {
  headers: HeadersLike;
}

/** A Node.js `IncomingMessage`, an Express or Fastify request: plain `headers` object and a socket. */
export interface NodeRequestLike {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined } | null | undefined;
  connection?: { remoteAddress?: string | undefined } | null | undefined;
}

/** A Hono `Context` (`c`). The peer address is read from `c.env` when the runtime puts it there. */
export interface HonoContextLike {
  req: { raw: WebRequestLike };
  env?: unknown;
}

/** Every kind of request `getClientIp()` accepts. */
export type RequestLike = WebRequestLike | NodeRequestLike | HonoContextLike | HeadersLike;

/**
 * A peer address you pass yourself. A string, Bun's `server.requestIP(req)`
 * result (`{ address }`) or Deno's `info.remoteAddr` (`{ hostname }`).
 */
export type RemoteAddressInput = string | { address?: string | undefined } | { hostname?: string | undefined } | null | undefined;

/** Options for {@link getClientIp} and {@link getClientIpDetails}. */
export interface ClientIpOptions {
  /**
   * Which proxies or platform headers to believe. Not set means no proxy is
   * trusted and the peer address is used. See {@link TrustOption}.
   */
  trust?: TrustOption | undefined;
  /**
   * The address of the computer that connected to your server (the peer).
   * Pass it on runtimes where the request object does not carry it:
   * Bun (`server.requestIP(req)`) and Deno (`info.remoteAddr`).
   * When set, it is used instead of the address found on the request.
   */
  remoteAddress?: RemoteAddressInput;
  /**
   * Which forwarding header to walk when `trust` is a number, a list or a
   * function. `'x-forwarded-for'` (default) or `'forwarded'` (RFC 7239).
   * Pick the one your proxy sets. realaddr never reads both, so a client
   * cannot add the other one to sneak in an address.
   */
  header?: 'x-forwarded-for' | 'forwarded' | undefined;
}

/** Where the returned address came from. `'none'` means no address was found. */
export type IpSource =
  | 'socket'
  | 'x-forwarded-for'
  | 'forwarded'
  | 'cf-connecting-ip'
  | 'x-real-ip'
  | 'fly-client-ip'
  | 'x-nf-client-connection-ip'
  | 'true-client-ip'
  | 'fastly-client-ip'
  | 'x-client-ip'
  | 'x-cluster-client-ip'
  | 'x-forwarded'
  | 'forwarded-for'
  | 'x-appengine-user-ip'
  | 'appengine-user-ip'
  | 'cf-pseudo-ipv4'
  | 'none';

/** The result of {@link getClientIpDetails}. */
export interface ClientIpDetails {
  /** The client address, or `undefined` if it cannot be known safely. */
  ip: string | undefined;
  /** Where `ip` came from. */
  source: IpSource;
  /**
   * Every valid address realaddr looked at, from the client side (left) to
   * your server (right). The peer address, when known, is last.
   */
  chain: string[];
}

interface Source {
  header: (name: string) => string | undefined;
  peer: string | undefined;
}

type AnyRecord = Record<string, unknown>;

function isObject(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null;
}

function hasGet(value: unknown): value is HeadersLike {
  return isObject(value) && typeof value.get === 'function';
}

function fromHeadersLike(headers: HeadersLike): (name: string) => string | undefined {
  return (name) => {
    const v = headers.get(name);
    return typeof v === 'string' ? v : undefined;
  };
}

function fromNodeHeaders(headers: AnyRecord): (name: string) => string | undefined {
  return (name) => {
    let v = headers[name];
    if (v === undefined) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === name) {
          v = headers[key];
          break;
        }
      }
    }
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return v.filter((x) => typeof x === 'string').join(', ');
    return undefined;
  };
}

function addressOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (isObject(value)) {
    if (typeof value.address === 'string') return value.address;
    if (typeof value.hostname === 'string') return value.hostname;
  }
  return undefined;
}

function socketAddress(req: AnyRecord): string | undefined {
  for (const key of ['socket', 'connection']) {
    const s = req[key];
    if (isObject(s) && typeof s.remoteAddress === 'string') return s.remoteAddress;
  }
  return undefined;
}

/** Reads the peer address from Hono's `c.env` on Node.js, Bun, Deno, Netlify and AWS Lambda. */
function honoPeer(env: unknown, raw: unknown): string | undefined {
  if (!isObject(env)) return undefined;
  try {
    // @hono/node-server: env.incoming is the Node.js IncomingMessage
    if (isObject(env.incoming)) {
      const a = socketAddress(env.incoming);
      if (a) return a;
    }
    // Bun: env is the server, or { server }
    const server = isObject(env.server) ? env.server : env;
    if (typeof server.requestIP === 'function') {
      const a = addressOf((server.requestIP as (r: unknown) => unknown)(raw));
      if (a) return a;
    }
    // Deno: env is the ServeHandlerInfo
    if (isObject(env.remoteAddr)) {
      const a = addressOf(env.remoteAddr);
      if (a) return a;
    }
    // Netlify: env.context.ip
    if (isObject(env.context) && typeof env.context.ip === 'string') return env.context.ip;
    // AWS Lambda behind API Gateway
    const rc = env.requestContext;
    if (isObject(rc)) {
      if (isObject(rc.identity) && typeof rc.identity.sourceIp === 'string') return rc.identity.sourceIp;
      if (isObject(rc.http) && typeof rc.http.sourceIp === 'string') return rc.http.sourceIp;
    }
  } catch {
    // A getter or requestIP() that throws must not break the request.
  }
  return undefined;
}

function readSource(request: unknown, remoteAddress: RemoteAddressInput): Source {
  let header: (name: string) => string | undefined = () => undefined;
  let peer: string | undefined;
  if (isObject(request)) {
    const req = request.req;
    if (isObject(req) && isObject(req.raw) && hasGet(req.raw.headers)) {
      // Hono Context
      header = fromHeadersLike(req.raw.headers);
      peer = honoPeer(request.env, req.raw);
    } else if (isObject(request.raw) && hasGet(request.raw.headers)) {
      // Hono's c.req (HonoRequest)
      header = fromHeadersLike(request.raw.headers);
    } else if (hasGet(request.headers)) {
      // Web Request, NextRequest
      header = fromHeadersLike(request.headers);
    } else if (isObject(request.headers)) {
      // Node.js, Express, Fastify
      header = fromNodeHeaders(request.headers);
      peer = socketAddress(request) ?? (isObject(request.raw) ? socketAddress(request.raw) : undefined);
    } else if (hasGet(request)) {
      // A Headers object on its own
      header = fromHeadersLike(request);
    }
  }
  if (remoteAddress !== undefined && remoteAddress !== null) peer = addressOf(remoteAddress);
  return { header, peer: normalizeIp(peer) };
}

/** Valid addresses from an `X-Forwarded-For` style list, left to right. Invalid entries are dropped. */
function parseList(value: string | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (const part of value.split(',')) {
    const ip = normalizeIp(part);
    if (ip) out.push(ip);
  }
  return out;
}

/** Splits on `sep`, but not inside double quotes. */
function splitOutsideQuotes(value: string, sep: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (quoted && ch === '\\' && i + 1 < value.length) {
      current += ch + value[++i];
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (ch === sep && !quoted) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

/**
 * Valid `for=` addresses from an RFC 7239 `Forwarded` header, left to right.
 * Hidden names (`_secret`, `unknown`) and invalid values are left out.
 */
function parseForwarded(value: string | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (const element of splitOutsideQuotes(value, ',')) {
    for (const pair of splitOutsideQuotes(element, ';')) {
      const eq = pair.indexOf('=');
      if (eq === -1 || pair.slice(0, eq).trim().toLowerCase() !== 'for') continue;
      let v = pair.slice(eq + 1).trim();
      if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
      if (v.startsWith('_') || v.toLowerCase() === 'unknown') continue;
      const ip = normalizeIp(v);
      if (ip) out.push(ip);
    }
  }
  return out;
}

function lastOf(list: string[]): string | undefined {
  return list[list.length - 1];
}

function withPeer(chain: string[], peer: string | undefined): string[] {
  return peer === undefined ? chain : [...chain, peer];
}

/** request-ip 3.x header order, used by `trust: 'all'`. */
const LEGACY_HEADERS = [
  'x-client-ip',
  'x-forwarded-for',
  'cf-connecting-ip',
  'fastly-client-ip',
  'true-client-ip',
  'x-real-ip',
  'x-cluster-client-ip',
  'x-forwarded',
  'forwarded-for',
  'forwarded',
  'x-appengine-user-ip',
  'appengine-user-ip',
] as const;

function legacy(src: Source): ClientIpDetails {
  for (const name of LEGACY_HEADERS) {
    const raw = src.header(name);
    if (!raw) continue;
    let list: string[];
    if (name === 'forwarded' && raw.includes('=')) list = parseForwarded(raw);
    else list = parseList(raw);
    if (list[0]) return { ip: list[0], source: name, chain: withPeer(list, src.peer) };
  }
  if (src.peer) return { ip: src.peer, source: 'socket', chain: [src.peer] };
  const pseudo = normalizeIp(src.header('cf-pseudo-ipv4'));
  if (pseudo) return { ip: pseudo, source: 'cf-pseudo-ipv4', chain: [pseudo] };
  return { ip: undefined, source: 'none', chain: [] };
}

function socketOnly(peer: string | undefined): ClientIpDetails {
  return peer ? { ip: peer, source: 'socket', chain: [peer] } : { ip: undefined, source: 'none', chain: [] };
}

function resolve(src: Source, trust: CompiledTrust, headerName: 'x-forwarded-for' | 'forwarded'): ClientIpDetails {
  switch (trust.kind) {
    case 'none':
      return socketOnly(src.peer);
    case 'all':
      return legacy(src);
    case 'preset': {
      const ip = normalizeIp(src.header(trust.header));
      if (ip) return { ip, source: trust.header as IpSource, chain: withPeer([ip], src.peer) };
      if (trust.xffFallback) {
        const list = parseList(src.header('x-forwarded-for'));
        const right = lastOf(list);
        if (right) return { ip: right, source: 'x-forwarded-for', chain: withPeer(list, src.peer) };
      }
      return socketOnly(src.peer);
    }
    case 'proxy': {
      const raw = src.header(headerName);
      const entries = headerName === 'forwarded' ? parseForwarded(raw) : parseList(raw);
      const chain = withPeer(entries, src.peer);
      // Walk from your server towards the client.
      if (src.peer !== undefined && !trust.trusts(src.peer, 0)) {
        return { ip: src.peer, source: 'socket', chain };
      }
      // With no peer address, the unknown peer still counts as hop 0 and is assumed to be your proxy.
      let hop = 1;
      for (let i = entries.length - 1; i >= 0; i--, hop++) {
        const ip = entries[i]!;
        if (!trust.trusts(ip, hop)) return { ip, source: headerName, chain };
      }
      // Every address is trusted: return the one furthest from you, like Express does.
      if (entries[0] !== undefined) return { ip: entries[0], source: headerName, chain };
      return socketOnly(src.peer);
    }
  }
}

/**
 * Finds the client IP address of a request, with full details for debugging.
 *
 * Returns the address, where it came from (`source`) and every address that
 * was looked at (`chain`). Accepts the same requests and options as
 * {@link getClientIp}.
 *
 * @example
 * getClientIpDetails(req, { trust: 1 })
 * // => { ip: '203.0.113.7', source: 'x-forwarded-for', chain: ['203.0.113.7', '10.0.0.2'] }
 */
export function getClientIpDetails(request: RequestLike, options: ClientIpOptions = {}): ClientIpDetails {
  const trust = compileTrust(options.trust);
  const headerName = options.header ?? 'x-forwarded-for';
  if (headerName !== 'x-forwarded-for' && headerName !== 'forwarded') {
    throw new TypeError(`realaddr: header must be 'x-forwarded-for' or 'forwarded', got ${JSON.stringify(headerName)}`);
  }
  return resolve(readSource(request, options.remoteAddress), trust, headerName);
}

/**
 * Finds the client IP address of a request.
 *
 * Secure by default: without a `trust` option it ignores every forwarding
 * header and returns the peer address (the computer that connected to your
 * server). A Web `Request` has no peer address, so the result is `undefined`
 * unless you pass `remoteAddress` or a `trust` setting.
 *
 * Accepts a Web `Request`, a Next.js `NextRequest`, a Node.js or Express
 * request, a Hono `Context`, or a `Headers` object.
 *
 * The result is always a valid, normalised IP address or `undefined`.
 *
 * @example getClientIp(req)                         // Express, Node.js: the socket address
 * @example getClientIp(req, { trust: 1 })           // one proxy in front of you
 * @example getClientIp(request, { trust: 'vercel' }) // Next.js on Vercel
 */
export function getClientIp(request: RequestLike, options?: ClientIpOptions): string | undefined {
  return getClientIpDetails(request, options).ip;
}
