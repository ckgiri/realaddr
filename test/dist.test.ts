/**
 * Checks the built package in dist/ (run `npx tsup` first) and the examples
 * from the README against it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { Hono } from 'hono';
import { NextRequest } from 'next/server';

const distDir = fileURLToPath(new URL('../dist/', import.meta.url));
const built = existsSync(`${distDir}index.js`);
const require = createRequire(import.meta.url);

type Main = typeof import('../src/index');
type ExpressEntry = typeof import('../src/express');
type HonoEntry = typeof import('../src/hono');

describe.skipIf(!built)('dist', () => {
  let esm: Main;
  let esmExpress: ExpressEntry;
  let esmHono: HonoEntry;
  beforeAll(async () => {
    esm = await import(`${distDir}index.js`);
    esmExpress = await import(`${distDir}express.js`);
    esmHono = await import(`${distDir}hono.js`);
  });

  it('loads with import and require and exports the same names', () => {
    const cjs = require('../dist/index.cjs') as Main;
    const names = [
      'getClientIp', 'getClientIpDetails', 'isIP', 'isIPv4', 'isIPv6', 'normalizeIp',
      'isPrivate', 'isLoopback', 'isLinkLocal', 'inRange', 'parseCidr',
    ];
    expect(Object.keys(esm).sort()).toEqual([...names].sort());
    expect(Object.keys(cjs).sort()).toEqual([...names].sort());
    expect(cjs.getClientIp({ headers: {}, socket: { remoteAddress: '::ffff:203.0.113.7' } })).toBe('203.0.113.7');
    expect(typeof (require('../dist/express.cjs') as ExpressEntry).expressClientIp).toBe('function');
    expect(typeof (require('../dist/hono.cjs') as HonoEntry).honoClientIp).toBe('function');
    expect(typeof esmExpress.expressClientIp).toBe('function');
    expect(typeof esmHono.honoClientIp).toBe('function');
  });

  it('the main entry imports no Node.js modules (edge-safe)', () => {
    for (const file of ['index.js', 'index.cjs', 'express.js', 'hono.js']) {
      const code = readFileSync(`${distDir}${file}`, 'utf8');
      expect(code).not.toMatch(/node:|require\(["'](?:net|http|os|dns)["']\)/);
    }
  });

  describe('README examples', () => {
    it('Why not just read X-Forwarded-For?', () => {
      const req = { headers: { 'x-forwarded-for': '192.0.2.66, 203.0.113.7' }, socket: { remoteAddress: '10.0.0.2' } };
      expect(esm.getClientIp(req)).toBe('10.0.0.2');
      expect(esm.getClientIp(req, { trust: 1 })).toBe('203.0.113.7');
      expect(esm.getClientIpDetails(req, { trust: 1 })).toEqual({
        ip: '203.0.113.7',
        source: 'x-forwarded-for',
        chain: ['192.0.2.66', '203.0.113.7', '10.0.0.2'],
      });
    });

    it('Choose what to trust: mixed list', () => {
      const req = { headers: { 'x-forwarded-for': '203.0.113.7, 173.245.48.9' }, socket: { remoteAddress: '127.0.0.1' } };
      expect(esm.getClientIp(req, { trust: ['loopback', 'private', '173.245.48.0/20'] })).toBe('203.0.113.7');
      expect(() => esm.getClientIp(req, { trust: 'cloudfare' })).toThrow(TypeError);
      expect(() => esm.getClientIp(req, { trust: ['10.0.0.0/33'] })).toThrow(TypeError);
    });

    it('IP helpers', () => {
      expect(esm.isIP('2001:db8::1')).toBe(6);
      expect(esm.normalizeIp('[2001:DB8:0:0::1]:443')).toBe('2001:db8::1');
      expect(esm.normalizeIp('::ffff:203.0.113.7')).toBe('203.0.113.7');
      expect(esm.inRange('198.51.100.20', '198.51.100.0/24')).toBe(true);
      expect(esm.isPrivate('10.1.2.3')).toBe(true);
      expect(esm.parseCidr('10.0.0.0/8')).toEqual({ address: '10.0.0.0', prefix: 8, version: 4 });
      expect(esm.isIP('fe80::1%eth0')).toBe(6);
      expect(esm.normalizeIp('fe80::1%eth0')).toBe('fe80::1');
      expect(esm.isIP('192.0.2.01')).toBe(0);
      expect(esm.isIP('127.1')).toBe(0);
    });

    it('Next.js route handler, proxy.ts and headers()', () => {
      const request = new NextRequest('https://example.com/api/ip', { headers: { 'x-real-ip': '192.0.2.66' } });
      expect(esm.getClientIp(request, { trust: 'vercel' })).toBe('192.0.2.66');
      expect(esm.getClientIp(request)).toBeUndefined();
      expect(esm.getClientIp(new Headers({ 'x-real-ip': '203.0.113.7' }), { trust: 'vercel' })).toBe('203.0.113.7');
    });

    it('Bun: remoteAddress from server.requestIP()', () => {
      const request = new Request('http://localhost/');
      const server = { requestIP: () => ({ address: '::ffff:203.0.113.7', family: 'IPv6', port: 51234 }) };
      expect(esm.getClientIp(request, { remoteAddress: server.requestIP() })).toBe('203.0.113.7');
      const proxied = new Request('http://localhost/', { headers: { 'x-forwarded-for': '198.51.100.4' } });
      expect(esm.getClientIp(proxied, { trust: 1, remoteAddress: { address: '127.0.0.1' } })).toBe('198.51.100.4');
    });

    it('Cloudflare Workers', () => {
      const request = new Request('https://example.com/', { headers: { 'cf-connecting-ip': '203.0.113.7' } });
      expect(esm.getClientIp(request, { trust: 'cloudflare' })).toBe('203.0.113.7');
    });

    it('Deno: remoteAddress from info.remoteAddr', () => {
      const info = { remoteAddr: { transport: 'tcp' as const, hostname: '2001:db8::7', port: 51234 } };
      expect(esm.getClientIp(new Request('http://localhost/'), { remoteAddress: info.remoteAddr })).toBe('2001:db8::7');
    });

    it('Hono: getClientIp(c) and honoClientIp()', async () => {
      const app = new Hono();
      app.get('/', (c) => c.text(esm.getClientIp(c, { trust: 'cloudflare' }) ?? 'unknown'));
      expect(await (await app.request('/', { headers: { 'cf-connecting-ip': '203.0.113.7' } })).text()).toBe('203.0.113.7');

      const app2 = new Hono<{ Variables: { clientIp: string | undefined } }>();
      app2.use(esmHono.honoClientIp({ trust: 'cloudflare' }));
      app2.get('/', (c) => c.text(c.get('clientIp') ?? 'unknown'));
      expect(await (await app2.request('/')).text()).toBe('unknown');
      expect(await (await app2.request('/', { headers: { 'cf-connecting-ip': '203.0.113.7' } })).text()).toBe('203.0.113.7');
    });

    describe('Express and Node.js http over real sockets', () => {
      let server: Server;
      let base = '';
      beforeAll(async () => {
        const app = express();
        app.get('/', (req, res) => {
          res.send(esm.getClientIp(req));
        });
        app.get('/proxy', (req, res) => {
          res.send(esm.getClientIp(req, { trust: 1 }));
        });
        const mw = express.Router();
        mw.use(esmExpress.expressClientIp({ trust: 1 }));
        mw.get('/', (req, res) => {
          res.send(req.clientIp);
        });
        app.use('/mw', mw);
        // Migration example, with require()
        const { getClientIp } = require('../dist/index.cjs') as Main;
        const { expressClientIp } = require('../dist/express.cjs') as ExpressEntry;
        const migrated = express.Router();
        migrated.use(expressClientIp({ trust: 1 }));
        migrated.get('/', (req, res) => {
          res.send(`${getClientIp(req, { trust: 1 })}|${req.clientIp}`);
        });
        app.use('/migrated', migrated);
        server = createServer(app);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      });
      afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

      const get = async (path: string, headers: Record<string, string> = {}) => (await fetch(base + path, { headers })).text();

      it('Express: direct, behind a proxy, middleware and migration', async () => {
        expect(await get('/', { 'x-forwarded-for': '192.0.2.66' })).toBe('127.0.0.1');
        expect(await get('/proxy', { 'x-forwarded-for': '192.0.2.66, 203.0.113.7' })).toBe('203.0.113.7');
        expect(await get('/mw', { 'x-forwarded-for': '203.0.113.7' })).toBe('203.0.113.7');
        expect(await get('/migrated', { 'x-forwarded-for': '203.0.113.7' })).toBe('203.0.113.7|203.0.113.7');
      });

      it('Node.js http with trust: loopback', async () => {
        const s = createServer((req, res) => {
          const ip = esm.getClientIp(req, { trust: 'loopback' });
          res.end(`Your IP address is ${ip}`);
        });
        await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', () => resolve()));
        const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/`;
        const body = await (await fetch(url, { headers: { 'x-forwarded-for': '203.0.113.7' } })).text();
        await new Promise<void>((resolve) => s.close(() => resolve()));
        expect(body).toBe('Your IP address is 203.0.113.7');
      });
    });

    it("Migrating: trust: 'all' reads request-ip's headers", () => {
      const req = { headers: { 'x-client-ip': '192.0.2.66' }, socket: { remoteAddress: '::ffff:127.0.0.1' } };
      expect(esm.getClientIp(req, { trust: 'all' })).toBe('192.0.2.66');
      expect(esm.getClientIp({ headers: {}, socket: { remoteAddress: '::ffff:127.0.0.1' } }, { trust: 'all' })).toBe('127.0.0.1');
    });
  });
});
