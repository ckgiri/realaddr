import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { Hono } from 'hono';
import { NextRequest } from 'next/server';
import { getClientIp, getClientIpDetails } from '../src/index';
import { expressClientIp } from '../src/express';
import { honoClientIp } from '../src/hono';

function listen(server: Server, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const { port } = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function text(url: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await fetch(url, { headers });
  return res.text();
}

describe('real node:http server', () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const mode = url.searchParams.get('trust');
    const trust = mode === null ? undefined : /^\d+$/.test(mode) ? Number(mode) : mode;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(getClientIpDetails(req, { trust })));
  });
  let base = '';
  beforeAll(async () => {
    base = await listen(server, '127.0.0.1');
  });
  afterAll(() => close(server));

  it('returns the socket address and ignores a spoofed X-Forwarded-For', async () => {
    const body = JSON.parse(await text(`${base}/`, { 'x-forwarded-for': '192.0.2.66', 'x-real-ip': '192.0.2.66' }));
    expect(body).toEqual({ ip: '127.0.0.1', source: 'socket', chain: ['127.0.0.1'] });
  });

  it('reads X-Forwarded-For when the loopback proxy is trusted', async () => {
    const body = JSON.parse(await text(`${base}/?trust=loopback`, { 'x-forwarded-for': '192.0.2.66, 203.0.113.7' }));
    expect(body).toEqual({ ip: '203.0.113.7', source: 'x-forwarded-for', chain: ['192.0.2.66', '203.0.113.7', '127.0.0.1'] });
  });

  it('counts hops', async () => {
    const body = JSON.parse(await text(`${base}/?trust=2`, { 'x-forwarded-for': '203.0.113.7, 10.0.0.2' }));
    expect(body.ip).toBe('203.0.113.7');
  });

  it('ignores a fake CF-Connecting-IP without the preset', async () => {
    const body = JSON.parse(await text(`${base}/?trust=1`, { 'cf-connecting-ip': '192.0.2.66' }));
    expect(body.ip).toBe('127.0.0.1');
  });
});

describe('real node:http server on a dual-stack socket', () => {
  it('turns ::ffff:127.0.0.1 into 127.0.0.1', async () => {
    const server = createServer((req, res) => {
      res.end(JSON.stringify({ raw: req.socket.remoteAddress, ip: getClientIp(req) }));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '::', () => resolve());
      });
    } catch {
      return; // IPv6 is not available here
    }
    const { port } = server.address() as AddressInfo;
    const body = JSON.parse(await text(`http://127.0.0.1:${port}/`));
    await close(server);
    expect(body.ip).toBe('127.0.0.1');
    if (body.raw !== '127.0.0.1') expect(body.raw).toBe('::ffff:127.0.0.1');
  });
});

describe('real Express 5 app', () => {
  const app = express();
  app.get('/direct', (req, res) => {
    res.send(getClientIp(req) ?? 'none');
  });
  app.get('/behind-proxy', (req, res) => {
    res.send(getClientIp(req, { trust: 'loopback' }) ?? 'none');
  });
  const mw = express.Router();
  mw.use(expressClientIp({ trust: 1 }));
  mw.get('/', (req, res) => {
    res.send(req.clientIp ?? 'none');
  });
  app.use('/mw', mw);
  app.get('/custom', expressClientIp({ property: 'realIp' }), (req, res) => {
    res.send((req as unknown as { realIp: string }).realIp);
  });
  let server: Server;
  let base = '';
  beforeAll(async () => {
    server = createServer(app);
    base = await listen(server, '127.0.0.1');
  });
  afterAll(() => close(server));

  it('ignores spoofed headers by default', async () => {
    expect(await text(`${base}/direct`, { 'x-forwarded-for': '192.0.2.66', 'x-client-ip': '192.0.2.66' })).toBe('127.0.0.1');
  });

  it('reads X-Forwarded-For behind a trusted proxy', async () => {
    expect(await text(`${base}/behind-proxy`, { 'x-forwarded-for': '192.0.2.66, 203.0.113.7' })).toBe('203.0.113.7');
  });

  it('agrees with Express req.ip for the same trust setting', async () => {
    const check = express();
    check.set('trust proxy', 1);
    check.get('/', (req, res) => {
      res.json({ express: req.ip, realaddr: getClientIp(req, { trust: 1 }) });
    });
    const s = createServer(check);
    const url = await listen(s, '127.0.0.1');
    const body = JSON.parse(await text(url, { 'x-forwarded-for': '192.0.2.66, 203.0.113.7' }));
    await close(s);
    expect(body).toEqual({ express: '203.0.113.7', realaddr: '203.0.113.7' });
  });

  it('expressClientIp() sets req.clientIp', async () => {
    expect(await text(`${base}/mw`, { 'x-forwarded-for': '203.0.113.7' })).toBe('203.0.113.7');
  });

  it('expressClientIp() can use another property name', async () => {
    expect(await text(`${base}/custom`)).toBe('127.0.0.1');
  });

  it('expressClientIp() throws for an invalid option when created', () => {
    expect(() => expressClientIp({ trust: 'cloudfare' })).toThrow(TypeError);
  });
});

describe('real Hono app', () => {
  type Env = { Variables: { clientIp: string | undefined } };

  it('reads CF-Connecting-IP with the cloudflare preset', async () => {
    const app = new Hono();
    app.get('/', (c) => c.text(getClientIp(c, { trust: 'cloudflare' }) ?? 'none'));
    const res = await app.request('/', { headers: { 'cf-connecting-ip': '203.0.113.7' } });
    expect(await res.text()).toBe('203.0.113.7');
  });

  it('ignores headers by default (no peer address in app.request)', async () => {
    const app = new Hono();
    app.get('/', (c) => c.text(getClientIp(c) ?? 'none'));
    const res = await app.request('/', { headers: { 'x-forwarded-for': '192.0.2.66', 'cf-connecting-ip': '192.0.2.66' } });
    expect(await res.text()).toBe('none');
  });

  it('honoClientIp() sets c.get("clientIp")', async () => {
    const app = new Hono<Env>();
    app.use(honoClientIp({ trust: 'cloudflare' }));
    app.get('/', (c) => c.text(c.get('clientIp') ?? 'none'));
    const res = await app.request('/', { headers: { 'cf-connecting-ip': '2001:DB8::7' } });
    expect(await res.text()).toBe('2001:db8::7');
  });

  it('honoClientIp() reads the peer from env, like @hono/node-server', async () => {
    const app = new Hono<Env>();
    app.use(honoClientIp({ trust: 'private' }));
    app.get('/', (c) => c.text(c.get('clientIp') ?? 'none'));
    const env = { incoming: { socket: { remoteAddress: '::ffff:10.0.0.1' } } };
    const res = await app.request('/', { headers: { 'x-forwarded-for': '192.0.2.66, 203.0.113.7' } }, env);
    expect(await res.text()).toBe('203.0.113.7');
  });

  it('honoClientIp() can use another key', async () => {
    const app = new Hono<{ Variables: { ip: string | undefined } }>();
    app.use(honoClientIp({ key: 'ip', remoteAddress: '198.51.100.1' }));
    app.get('/', (c) => c.text(c.get('ip') ?? 'none'));
    expect(await (await app.request('/')).text()).toBe('198.51.100.1');
  });
});

describe('real Next.js NextRequest', () => {
  it('reads x-real-ip with the vercel preset', () => {
    const request = new NextRequest('https://example.com/api', {
      headers: { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '203.0.113.7' },
    });
    expect(getClientIpDetails(request, { trust: 'vercel' })).toEqual({ ip: '203.0.113.7', source: 'x-real-ip', chain: ['203.0.113.7'] });
  });

  it('returns undefined without a trust setting', () => {
    const request = new NextRequest('https://example.com/api', { headers: { 'x-forwarded-for': '192.0.2.66' } });
    expect(getClientIp(request)).toBeUndefined();
  });

  it('walks X-Forwarded-For behind one self-hosted proxy', () => {
    const request = new NextRequest('https://example.com/api', { headers: { 'x-forwarded-for': '192.0.2.66, 203.0.113.7' } });
    expect(getClientIp(request, { trust: 1 })).toBe('203.0.113.7');
  });
});
