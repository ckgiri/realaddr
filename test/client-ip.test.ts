import { describe, expect, it } from 'vitest';
import { getClientIp, getClientIpDetails, type ClientIpOptions } from '../src/index';

/** A Node.js / Express style request. */
function node(headers: Record<string, string | string[]>, remoteAddress?: string) {
  return { headers, socket: { remoteAddress } };
}

/** A Web Request (no peer address). */
function web(headers: Record<string, string>) {
  return new Request('https://example.com/', { headers });
}

describe('default: no proxy trusted', () => {
  it('returns the socket address of a Node.js request', () => {
    expect(getClientIp(node({}, '203.0.113.7'))).toBe('203.0.113.7');
  });

  it('normalises the socket address', () => {
    expect(getClientIp(node({}, '::ffff:203.0.113.7'))).toBe('203.0.113.7');
    expect(getClientIp(node({}, '2001:DB8:0:0::1'))).toBe('2001:db8::1');
  });

  it('reads req.connection when req.socket is missing', () => {
    expect(getClientIp({ headers: {}, connection: { remoteAddress: '198.51.100.4' } })).toBe('198.51.100.4');
  });

  it('returns undefined for a Web Request, which has no peer address', () => {
    expect(getClientIp(web({ 'x-forwarded-for': '203.0.113.7' }))).toBeUndefined();
    expect(getClientIpDetails(web({}))).toEqual({ ip: undefined, source: 'none', chain: [] });
  });

  it('uses options.remoteAddress for a Web Request (Bun, Deno)', () => {
    expect(getClientIp(web({}), { remoteAddress: '203.0.113.7' })).toBe('203.0.113.7');
    // Bun: server.requestIP(req)
    expect(getClientIp(web({}), { remoteAddress: { address: '::ffff:203.0.113.7', family: 'IPv6', port: 1 } as { address: string } })).toBe(
      '203.0.113.7',
    );
    // Deno: info.remoteAddr
    expect(getClientIp(web({}), { remoteAddress: { hostname: '2001:db8::5', port: 1, transport: 'tcp' } as { hostname: string } })).toBe(
      '2001:db8::5',
    );
    expect(getClientIp(web({}), { remoteAddress: null })).toBeUndefined();
  });

  it('options.remoteAddress replaces the socket address', () => {
    expect(getClientIp(node({}, '10.0.0.1'), { remoteAddress: '203.0.113.9' })).toBe('203.0.113.9');
  });

  it('returns undefined for an invalid socket address', () => {
    expect(getClientIp(node({}, 'garbage'))).toBeUndefined();
    expect(getClientIp(web({}), { remoteAddress: 'not an ip' })).toBeUndefined();
  });

  it('accepts a Headers object on its own', () => {
    const headers = new Headers({ 'cf-connecting-ip': '203.0.113.7' });
    expect(getClientIp(headers, { trust: 'cloudflare' })).toBe('203.0.113.7');
    expect(getClientIp(headers)).toBeUndefined();
  });

  it('handles odd input without throwing', () => {
    expect(getClientIp({} as never)).toBeUndefined();
    expect(getClientIp(null as never)).toBeUndefined();
    expect(getClientIp('x' as never)).toBeUndefined();
  });
});

describe('spoofing: headers are ignored unless you trust them', () => {
  const fakeHeaders = {
    'x-forwarded-for': '192.0.2.66',
    forwarded: 'for=192.0.2.66',
    'x-real-ip': '192.0.2.66',
    'x-client-ip': '192.0.2.66',
    'cf-connecting-ip': '192.0.2.66',
    'true-client-ip': '192.0.2.66',
    'fastly-client-ip': '192.0.2.66',
    'fly-client-ip': '192.0.2.66',
    'x-nf-client-connection-ip': '192.0.2.66',
    'x-cluster-client-ip': '192.0.2.66',
  };

  it('Node.js request: returns the real socket address', () => {
    expect(getClientIpDetails(node(fakeHeaders, '203.0.113.7'))).toEqual({
      ip: '203.0.113.7',
      source: 'socket',
      chain: ['203.0.113.7'],
    });
  });

  it('Web Request: returns undefined instead of a fake address', () => {
    expect(getClientIp(web(fakeHeaders))).toBeUndefined();
  });

  it('a client cannot add entries to the right of the trusted proxy', () => {
    // The client sent "X-Forwarded-For: 192.0.2.66", the proxy appended the real client.
    const req = node({ 'x-forwarded-for': '192.0.2.66, 203.0.113.7' }, '10.0.0.2');
    expect(getClientIp(req, { trust: 1 })).toBe('203.0.113.7');
    expect(getClientIp(req, { trust: ['10.0.0.0/8'] })).toBe('203.0.113.7');
  });

  it('a client that connects directly is not trusted by a CIDR list', () => {
    const req = node({ 'x-forwarded-for': '192.0.2.66' }, '203.0.113.7');
    expect(getClientIp(req, { trust: ['10.0.0.0/8', 'loopback'] })).toBe('203.0.113.7');
  });

  it('a fake CF-Connecting-IP is ignored with trust: 1', () => {
    const req = node({ 'cf-connecting-ip': '192.0.2.66', 'x-forwarded-for': '203.0.113.7' }, '10.0.0.2');
    expect(getClientIp(req, { trust: 1 })).toBe('203.0.113.7');
  });

  it('a fake Forwarded header is ignored when walking X-Forwarded-For', () => {
    const req = node({ forwarded: 'for=192.0.2.66', 'x-forwarded-for': '203.0.113.7' }, '10.0.0.2');
    expect(getClientIpDetails(req, { trust: 1 })).toMatchObject({ ip: '203.0.113.7', source: 'x-forwarded-for' });
  });

  it('a fake X-Forwarded-For is ignored when walking Forwarded', () => {
    const req = node({ forwarded: 'for=203.0.113.7', 'x-forwarded-for': '192.0.2.66' }, '10.0.0.2');
    expect(getClientIpDetails(req, { trust: 1, header: 'forwarded' })).toMatchObject({ ip: '203.0.113.7', source: 'forwarded' });
  });

  it('a platform header is only read with its own preset', () => {
    const req = node({ 'cf-connecting-ip': '192.0.2.66', 'x-real-ip': '203.0.113.7' }, '10.0.0.2');
    expect(getClientIp(req, { trust: 'vercel' })).toBe('203.0.113.7');
    expect(getClientIp(req, { trust: 'fly' })).toBe('10.0.0.2');
  });
});

describe('X-Forwarded-For, walked from the right', () => {
  const xff = '198.51.100.1, 203.0.113.7, 10.0.0.3, 10.0.0.2';
  const req = node({ 'x-forwarded-for': xff }, '10.0.0.1');

  it.each([
    [1, '10.0.0.2'],
    [2, '10.0.0.3'],
    [3, '203.0.113.7'],
    [4, '198.51.100.1'],
    [5, '198.51.100.1'],
    [99, '198.51.100.1'],
  ])('trust: %i => %s', (hops, expected) => {
    expect(getClientIp(req, { trust: hops })).toBe(expected);
  });

  it('trust: 0 is the same as no trust', () => {
    expect(getClientIp(req, { trust: 0 })).toBe('10.0.0.1');
  });

  it('a CIDR list skips every trusted proxy', () => {
    expect(getClientIp(req, { trust: ['10.0.0.0/8'] })).toBe('203.0.113.7');
    expect(getClientIp(req, { trust: 'private' })).toBe('203.0.113.7');
    expect(getClientIp(req, { trust: ['10.0.0.1', '10.0.0.2'] })).toBe('10.0.0.3');
    expect(getClientIp(req, { trust: '10.0.0.0/8' })).toBe('203.0.113.7');
  });

  it('returns details with the whole chain', () => {
    expect(getClientIpDetails(req, { trust: ['10.0.0.0/8'] })).toEqual({
      ip: '203.0.113.7',
      source: 'x-forwarded-for',
      chain: ['198.51.100.1', '203.0.113.7', '10.0.0.3', '10.0.0.2', '10.0.0.1'],
    });
  });

  it('returns the peer when the peer is not trusted', () => {
    expect(getClientIpDetails(req, { trust: ['192.0.2.0/24'] })).toMatchObject({ ip: '10.0.0.1', source: 'socket' });
  });

  it('calls a trust function with each address and its hop index', () => {
    const calls: [string, number][] = [];
    const ip = getClientIp(req, {
      trust: (addr, hop) => {
        calls.push([addr, hop]);
        return addr.startsWith('10.');
      },
    });
    expect(ip).toBe('203.0.113.7');
    expect(calls).toEqual([
      ['10.0.0.1', 0],
      ['10.0.0.2', 1],
      ['10.0.0.3', 2],
      ['203.0.113.7', 3],
    ]);
  });

  it('only a strict true from the trust function counts', () => {
    expect(getClientIp(req, { trust: (() => 1) as never })).toBe('10.0.0.1');
  });

  it('handles IPv6, ports, brackets and mapped addresses in the list', () => {
    const r = node({ 'x-forwarded-for': '[2001:DB8::7]:4711, ::ffff:10.0.0.9, 10.0.0.8:8080' }, '::ffff:10.0.0.1');
    expect(getClientIpDetails(r, { trust: 'private' })).toEqual({
      ip: '2001:db8::7',
      source: 'x-forwarded-for',
      chain: ['2001:db8::7', '10.0.0.9', '10.0.0.8', '10.0.0.1'],
    });
  });

  it('drops empty and invalid entries and never returns them', () => {
    const r = node({ 'x-forwarded-for': 'evil<script>, , unknown,203.0.113.7 ,  ' }, '10.0.0.1');
    expect(getClientIp(r, { trust: 1 })).toBe('203.0.113.7');
    expect(getClientIp(node({ 'x-forwarded-for': 'garbage' }, '10.0.0.1'), { trust: 1 })).toBe('10.0.0.1');
    expect(getClientIp(node({ 'x-forwarded-for': 'garbage' }, '10.0.0.1'), { trust: 5 })).toBe('10.0.0.1');
  });

  it('joins repeated headers given as an array', () => {
    const r = node({ 'x-forwarded-for': ['203.0.113.7', '10.0.0.2'] }, '10.0.0.1');
    expect(getClientIp(r, { trust: 'private' })).toBe('203.0.113.7');
  });

  it('reads header names in any case on plain objects', () => {
    const r = node({ 'X-Forwarded-For': '203.0.113.7' }, '10.0.0.1');
    expect(getClientIp(r, { trust: 1 })).toBe('203.0.113.7');
  });

  it('with no header and a trusted peer, returns the peer', () => {
    expect(getClientIpDetails(node({}, '10.0.0.1'), { trust: 1 })).toEqual({ ip: '10.0.0.1', source: 'socket', chain: ['10.0.0.1'] });
  });

  it('with a Web Request, the unknown peer counts as hop 0', () => {
    const r = web({ 'x-forwarded-for': '198.51.100.1, 203.0.113.7, 10.0.0.2' });
    expect(getClientIp(r, { trust: 1 })).toBe('10.0.0.2');
    expect(getClientIp(r, { trust: 2 })).toBe('203.0.113.7');
    expect(getClientIp(r, { trust: 'private' })).toBe('203.0.113.7');
    expect(getClientIpDetails(r, { trust: 1 }).chain).toEqual(['198.51.100.1', '203.0.113.7', '10.0.0.2']);
    expect(getClientIp(web({}), { trust: 1 })).toBeUndefined();
  });

  it('remoteAddress lets a Web Request check the peer', () => {
    const r = web({ 'x-forwarded-for': '192.0.2.66' });
    expect(getClientIp(r, { trust: 'private', remoteAddress: '203.0.113.7' })).toBe('203.0.113.7');
    expect(getClientIp(r, { trust: 'private', remoteAddress: '10.0.0.1' })).toBe('192.0.2.66');
  });
});

describe('Forwarded header (RFC 7239)', () => {
  const opts = (trust: ClientIpOptions['trust']): ClientIpOptions => ({ trust, header: 'forwarded' });

  it('reads for= and walks from the right', () => {
    const r = node({ forwarded: 'for=198.51.100.1;proto=https, for=203.0.113.7;by=10.0.0.1' }, '10.0.0.1');
    expect(getClientIpDetails(r, opts(1))).toEqual({
      ip: '203.0.113.7',
      source: 'forwarded',
      chain: ['198.51.100.1', '203.0.113.7', '10.0.0.1'],
    });
    expect(getClientIp(r, opts(2))).toBe('198.51.100.1');
  });

  it('reads quoted IPv6 with a port', () => {
    const r = node({ forwarded: 'for="[2001:DB8:CAFE::17]:4711"' }, '10.0.0.1');
    expect(getClientIp(r, opts(1))).toBe('2001:db8:cafe::17');
  });

  it('reads quoted IPv4 with a port, upper-case names and spaces', () => {
    const r = node({ forwarded: 'Proto=https; For="203.0.113.7:8080" ; Host=example.com' }, '10.0.0.1');
    expect(getClientIp(r, opts(1))).toBe('203.0.113.7');
  });

  it('skips hidden names like _hidden and unknown', () => {
    const r = node({ forwarded: 'for=203.0.113.7, for=_hidden, for=unknown, for="_SEVKISEK"' }, '10.0.0.1');
    expect(getClientIpDetails(r, opts(1))).toEqual({ ip: '203.0.113.7', source: 'forwarded', chain: ['203.0.113.7', '10.0.0.1'] });
  });

  it('ignores elements without for= and invalid values', () => {
    const r = node({ forwarded: 'proto=https, for=203.0.113.7, by=10.0.0.5, for=not-an-ip, for="[2001:db8::1"' }, '10.0.0.1');
    expect(getClientIp(r, opts(1))).toBe('203.0.113.7');
  });

  it('keeps commas and semicolons inside quotes', () => {
    const r = node({ forwarded: 'for=203.0.113.7;ext="a,b;c=d", for=198.51.100.2' }, '10.0.0.1');
    expect(getClientIpDetails(r, opts(1)).chain).toEqual(['203.0.113.7', '198.51.100.2', '10.0.0.1']);
  });

  it('returns the peer when the header is missing', () => {
    expect(getClientIp(node({}, '10.0.0.1'), opts(1))).toBe('10.0.0.1');
  });

  it('works with a Web Request', () => {
    expect(getClientIp(web({ forwarded: 'for=203.0.113.7' }), opts(1))).toBe('203.0.113.7');
  });
});

describe('presets', () => {
  const cases = [
    ['cloudflare', 'cf-connecting-ip'],
    ['fly', 'fly-client-ip'],
    ['netlify', 'x-nf-client-connection-ip'],
    ['akamai', 'true-client-ip'],
    ['fastly', 'fastly-client-ip'],
    ['vercel', 'x-real-ip'],
  ] as const;

  it.each(cases)('%s reads %s', (preset, header) => {
    const r = web({ [header]: '203.0.113.7', 'x-forwarded-for': '192.0.2.66' });
    expect(getClientIpDetails(r, { trust: preset })).toEqual({ ip: '203.0.113.7', source: header, chain: ['203.0.113.7'] });
    const n = node({ [header]: '2001:DB8::7' }, '10.0.0.1');
    expect(getClientIpDetails(n, { trust: preset })).toEqual({ ip: '2001:db8::7', source: header, chain: ['2001:db8::7', '10.0.0.1'] });
  });

  it.each(cases)('%s falls back to the peer when the header is missing or invalid', (preset, header) => {
    expect(getClientIpDetails(node({}, '10.0.0.1'), { trust: preset })).toEqual({ ip: '10.0.0.1', source: 'socket', chain: ['10.0.0.1'] });
    expect(getClientIp(node({ [header]: 'garbage' }, '10.0.0.1'), { trust: preset })).toBe('10.0.0.1');
    expect(getClientIp(web({}), { trust: preset })).toBeUndefined();
  });

  it('vercel falls back to the right-most X-Forwarded-For entry', () => {
    expect(getClientIpDetails(web({ 'x-forwarded-for': '192.0.2.66, 203.0.113.7' }), { trust: 'vercel' })).toEqual({
      ip: '203.0.113.7',
      source: 'x-forwarded-for',
      chain: ['192.0.2.66', '203.0.113.7'],
    });
  });

  it('presets do not read headers from other platforms', () => {
    const r = web({ 'true-client-ip': '192.0.2.66', 'x-real-ip': '192.0.2.66', 'x-forwarded-for': '192.0.2.66' });
    expect(getClientIp(r, { trust: 'cloudflare' })).toBeUndefined();
  });
});

describe('trust option validation', () => {
  it.each([
    ['cloudfare', /unknown trust value "cloudfare"/],
    [-1, /whole number/],
    [1.5, /whole number/],
    ['10.0.0.0/33', /not a valid/],
    [['10.0.0.0/8', 'cloudflare'], /cannot be used inside a list/],
    [['all'], /cannot be used inside a list/],
    [true, /invalid trust option/],
    [{}, /invalid trust option/],
  ])('throws a TypeError for %j', (trust, message) => {
    expect(() => getClientIp(node({}, '10.0.0.1'), { trust: trust as never })).toThrow(message);
  });

  it('throws for an unknown header option', () => {
    expect(() => getClientIp(node({}, '10.0.0.1'), { header: 'x-real-ip' as never })).toThrow(/header must be/);
  });

  it('accepts none, null and false as no trust', () => {
    const r = node({ 'x-forwarded-for': '192.0.2.66' }, '203.0.113.7');
    for (const trust of ['none', null, false]) {
      expect(getClientIp(r, { trust: trust as never })).toBe('203.0.113.7');
    }
  });
});

describe("trust: 'all' (request-ip compatible, unsafe)", () => {
  /**
   * request-ip 3.3.0 header order, written from its README ("How It Works"):
   * X-Client-IP, X-Forwarded-For (first entry), CF-Connecting-IP, Fastly-Client-Ip,
   * True-Client-Ip, X-Real-IP, X-Cluster-Client-IP, X-Forwarded, Forwarded-For,
   * Forwarded, appengine-user-ip, then the socket address, then Cf-Pseudo-IPv4.
   * request-ip itself is not installed. Its published code reads the App Engine
   * header as x-appengine-user-ip, so realaddr checks both names.
   */
  const order = [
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
  ];

  it('follows the request-ip header order', () => {
    for (let i = 0; i < order.length; i++) {
      const headers: Record<string, string> = {};
      // Give every header from position i onwards its own address.
      for (let j = i; j < order.length; j++) headers[order[j]!] = `198.51.100.${j + 1}`;
      const details = getClientIpDetails(node(headers, '10.0.0.1'), { trust: 'all' });
      expect(details.source).toBe(order[i]);
      expect(details.ip).toBe(`198.51.100.${i + 1}`);
    }
  });

  it('takes the first (left-most) valid X-Forwarded-For entry, like request-ip', () => {
    expect(getClientIp(node({ 'x-forwarded-for': 'unknown, 192.0.2.66:1234, 203.0.113.7' }, '10.0.0.1'), { trust: 'all' })).toBe('192.0.2.66');
  });

  it('skips invalid header values', () => {
    expect(getClientIp(node({ 'x-client-ip': 'nope', 'x-real-ip': '203.0.113.7' }, '10.0.0.1'), { trust: 'all' })).toBe('203.0.113.7');
  });

  it('reads Forwarded as a plain address or as RFC 7239', () => {
    expect(getClientIp(node({ forwarded: '203.0.113.7' }), { trust: 'all' })).toBe('203.0.113.7');
    expect(getClientIp(node({ forwarded: 'for="[2001:db8::1]:80", for=10.0.0.1' }), { trust: 'all' })).toBe('2001:db8::1');
  });

  it('falls back to the socket address, then Cf-Pseudo-IPv4', () => {
    expect(getClientIpDetails(node({}, '::ffff:10.0.0.1'), { trust: 'all' })).toEqual({ ip: '10.0.0.1', source: 'socket', chain: ['10.0.0.1'] });
    expect(getClientIpDetails(web({ 'cf-pseudo-ipv4': '198.51.100.9' }), { trust: 'all' })).toMatchObject({
      ip: '198.51.100.9',
      source: 'cf-pseudo-ipv4',
    });
    expect(getClientIpDetails(web({}), { trust: 'all' })).toEqual({ ip: undefined, source: 'none', chain: [] });
  });

  it('is spoofable, which is why it is not the default', () => {
    expect(getClientIp(node({ 'x-client-ip': '192.0.2.66' }, '203.0.113.7'), { trust: 'all' })).toBe('192.0.2.66');
  });
});

describe('Hono context and request shapes', () => {
  const raw = () => web({ 'x-forwarded-for': '203.0.113.7' });

  it('reads the peer from @hono/node-server (env.incoming)', () => {
    const c = { req: { raw: raw() }, env: { incoming: { socket: { remoteAddress: '::ffff:10.0.0.1' } } } };
    expect(getClientIpDetails(c)).toEqual({ ip: '10.0.0.1', source: 'socket', chain: ['10.0.0.1'] });
    expect(getClientIp(c, { trust: 1 })).toBe('203.0.113.7');
  });

  it('reads the peer from Bun (env.requestIP or env.server.requestIP)', () => {
    const request = raw();
    const server = { requestIP: (r: Request) => (r === request ? { address: '198.51.100.3', family: 'IPv4', port: 1 } : null) };
    expect(getClientIp({ req: { raw: request }, env: server })).toBe('198.51.100.3');
    expect(getClientIp({ req: { raw: request }, env: { server } })).toBe('198.51.100.3');
  });

  it('reads the peer from Deno (env.remoteAddr)', () => {
    const c = { req: { raw: raw() }, env: { remoteAddr: { transport: 'tcp', hostname: '2001:db8::9', port: 1 } } };
    expect(getClientIp(c)).toBe('2001:db8::9');
  });

  it('reads the peer from Netlify and AWS Lambda env', () => {
    expect(getClientIp({ req: { raw: raw() }, env: { context: { ip: '198.51.100.5' } } })).toBe('198.51.100.5');
    expect(getClientIp({ req: { raw: raw() }, env: { requestContext: { identity: { sourceIp: '198.51.100.6' } } } })).toBe('198.51.100.6');
    expect(getClientIp({ req: { raw: raw() }, env: { requestContext: { http: { sourceIp: '198.51.100.7' } } } })).toBe('198.51.100.7');
  });

  it('has no peer on Cloudflare Workers (env holds bindings)', () => {
    const c = { req: { raw: web({ 'cf-connecting-ip': '203.0.113.7' }) }, env: { MY_KV: {} } };
    expect(getClientIp(c)).toBeUndefined();
    expect(getClientIp(c, { trust: 'cloudflare' })).toBe('203.0.113.7');
  });

  it('survives a requestIP() that throws', () => {
    const c = { req: { raw: raw() }, env: { requestIP: () => { throw new Error('boom'); } } };
    expect(getClientIp(c)).toBeUndefined();
  });

  it('accepts c.req (HonoRequest) with a raw Request', () => {
    expect(getClientIp({ raw: raw() } as never, { trust: 1 })).toBe('203.0.113.7');
  });

  it('reads a Fastify-style request.raw socket', () => {
    expect(getClientIp({ headers: {}, raw: { headers: {}, socket: { remoteAddress: '198.51.100.8' } } } as never)).toBe('198.51.100.8');
  });
});
