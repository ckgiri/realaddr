# Changelog

All notable changes to this package are documented here. This project follows [Semantic Versioning](https://semver.org/).

## 1.0.0 - 2026-11-28

First release.

- `getClientIp(request, options?)` returns the client IP address, or `undefined` when it cannot be known safely. Accepts a Web `Request`, Next.js `NextRequest`, `Headers`, a Node.js or Express request, and a Hono `Context`.
- Secure by default: with no `trust` setting, forwarding headers are ignored and the peer (socket) address is used.
- `trust` option: a number of hops (`trust: 1`), IPs and CIDR ranges (`['10.0.0.0/8']`), the keywords `'loopback'`, `'private'` and `'linklocal'`, or a function `(ip, hopIndex) => boolean`.
- Platform presets: `'cloudflare'` (`CF-Connecting-IP`), `'vercel'` (`X-Real-IP`, then the right-most `X-Forwarded-For` entry), `'fly'` (`Fly-Client-IP`), `'netlify'` (`X-NF-Client-Connection-IP`), `'akamai'` (`True-Client-IP`) and `'fastly'` (`Fastly-Client-IP`).
- `trust: 'all'` for request-ip compatible behaviour during migration (unsafe, documented as such).
- Walks `X-Forwarded-For` from the right. `header: 'forwarded'` walks the standard `Forwarded` header (RFC 7239) instead, with quoted IPv6, ports and hidden names (`_hidden`, `unknown`).
- `remoteAddress` option for Bun (`server.requestIP(req)`) and Deno (`info.remoteAddr`). Hono's `c.env` is read on Node.js, Bun, Deno, Netlify and AWS Lambda.
- `getClientIpDetails()` returns `{ ip, source, chain }` for debugging.
- Results are always valid, normalised addresses: ports and brackets removed, `::ffff:192.0.2.1` turned into `192.0.2.1`, IPv6 in short lower-case form.
- IP helpers: `isIP`, `isIPv4`, `isIPv6`, `normalizeIp`, `inRange`, `parseCidr`, `isPrivate`, `isLoopback`, `isLinkLocal`.
- Middleware: `expressClientIp()` from `realaddr/express` sets `req.clientIp`; `honoClientIp()` from `realaddr/hono` sets `c.get('clientIp')`.
- Runs in Node.js 20+, Bun, Deno and edge runtimes. ESM + CommonJS, TypeScript types, zero dependencies.
