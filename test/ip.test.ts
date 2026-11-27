import { describe, expect, it } from 'vitest';
import {
  isIP, isIPv4, isIPv6, normalizeIp, isPrivate, isLoopback, isLinkLocal, inRange, parseCidr,
} from '../src/index';

describe('isIP', () => {
  it.each([
    ['192.0.2.1', 4],
    ['0.0.0.0', 4],
    ['255.255.255.255', 4],
    ['198.51.100.0', 4],
    ['::', 6],
    ['::1', 6],
    ['2001:db8::', 6],
    ['2001:db8::1', 6],
    ['2001:DB8::1', 6],
    ['2001:0db8:0000:0000:0000:0000:0000:0001', 6],
    ['2001:db8:1:2:3:4:5:6', 6],
    ['1::', 6],
    ['::ffff:192.0.2.1', 6],
    ['::192.0.2.1', 6],
    ['64:ff9b::192.0.2.33', 6],
    ['2001:db8:1:2:3:4:192.0.2.1', 6],
    ['fe80::1%eth0', 6],
    ['fe80::1%12', 6],
  ] as const)('%s => %s', (value, expected) => {
    expect(isIP(value)).toBe(expected);
  });

  it.each([
    '',
    ' ',
    'example.com',
    'localhost',
    '256.0.0.1',
    '192.0.2',
    '192.0.2.1.5',
    '192.0.2.01',
    '01.0.2.1',
    '192.0.2.-1',
    '192.0.2.1 ',
    ' 192.0.2.1',
    '192.0.2.1:80',
    '[2001:db8::1]',
    '[2001:db8::1]:443',
    ':::',
    '1:::2',
    '2001:db8::1::2',
    '2001:db8:1:2:3:4:5:6:7',
    '2001:db8:1:2:3:4:5',
    '1:2:3:4:5:6:7::8',
    ':1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:',
    '2001:db8::g',
    '2001:db8::12345',
    '::ffff:192.0.2.256',
    '::ffff:192.0.2',
    'fe80::1%',
    'fe80::1%eth 0',
    'unknown',
    '_hidden',
    '1e3',
    '0x7f.0.0.1',
  ])('rejects %j', (value) => {
    expect(isIP(value)).toBe(0);
  });

  it('rejects values that are not strings', () => {
    for (const value of [undefined, null, 123, {}, [], ['192.0.2.1'], true]) {
      expect(isIP(value)).toBe(0);
    }
  });

  it('isIPv4 and isIPv6', () => {
    expect(isIPv4('192.0.2.1')).toBe(true);
    expect(isIPv4('::1')).toBe(false);
    expect(isIPv6('::1')).toBe(true);
    expect(isIPv6('192.0.2.1')).toBe(false);
    expect(isIPv6('nope')).toBe(false);
  });
});

describe('normalizeIp', () => {
  it.each([
    ['192.0.2.1', '192.0.2.1'],
    ['  192.0.2.1  ', '192.0.2.1'],
    ['192.0.2.1:8080', '192.0.2.1'],
    ['[2001:db8::1]', '2001:db8::1'],
    ['[2001:db8::1]:4711', '2001:db8::1'],
    ['2001:DB8::ABCD', '2001:db8::abcd'],
    ['2001:0db8:0000:0000:0000:0000:0000:0001', '2001:db8::1'],
    ['2001:db8:0:0:1:0:0:1', '2001:db8::1:0:0:1'],
    ['2001:db8:0:1:1:1:1:1', '2001:db8:0:1:1:1:1:1'],
    ['0:0:0:0:0:0:0:0', '::'],
    ['0:0:0:0:0:0:0:1', '::1'],
    ['::', '::'],
    ['2001:db8::', '2001:db8::'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::FFFF:203.0.113.7', '203.0.113.7'],
    ['::ffff:cb00:7107', '203.0.113.7'],
    ['[::ffff:203.0.113.7]:80', '203.0.113.7'],
    ['::ffff:127.0.0.1', '127.0.0.1'],
    ['::192.0.2.1', '::c000:201'],
    ['fe80::1%eth0', 'fe80::1'],
    ['[fe80::1%25eth0]:80', 'fe80::1'],
  ])('%j => %j', (value, expected) => {
    expect(normalizeIp(value)).toBe(expected);
  });

  it.each([
    '',
    'garbage',
    '192.0.2.1:',
    '192.0.2.1:http',
    '192.0.2.1:123456',
    '[2001:db8::1',
    '[2001:db8::1]x',
    '[2001:db8::1]:',
    '[192.0.2.1]',
    '2001:db8::1:80:90:100:200:300',
    'unknown',
  ])('rejects %j', (value) => {
    expect(normalizeIp(value)).toBeUndefined();
  });

  it('rejects values that are not strings', () => {
    expect(normalizeIp(undefined)).toBeUndefined();
    expect(normalizeIp(42)).toBeUndefined();
    expect(normalizeIp('x'.repeat(500))).toBeUndefined();
  });

  it('never returns a string that is not an IP', () => {
    const samples = ['192.0.2.1', '[::1]:1', 'a', '::ffff:1.2.3.4', '1.2.3.4:5', ':::1', 'fe80::1%x'];
    for (const s of samples) {
      const out = normalizeIp(s);
      if (out !== undefined) expect(isIP(out)).not.toBe(0);
    }
  });
});

describe('parseCidr', () => {
  it.each([
    ['10.0.0.0/8', { address: '10.0.0.0', prefix: 8, version: 4 }],
    ['10.1.2.3/8', { address: '10.0.0.0', prefix: 8, version: 4 }],
    ['192.0.2.1', { address: '192.0.2.1', prefix: 32, version: 4 }],
    ['0.0.0.0/0', { address: '0.0.0.0', prefix: 0, version: 4 }],
    ['2001:db8::/32', { address: '2001:db8::', prefix: 32, version: 6 }],
    ['2001:db8:abcd::1/48', { address: '2001:db8:abcd::', prefix: 48, version: 6 }],
    ['::1', { address: '::1', prefix: 128, version: 6 }],
    ['fe80::/10', { address: 'fe80::', prefix: 10, version: 6 }],
    ['::ffff:10.0.0.0/104', { address: '10.0.0.0', prefix: 8, version: 4 }],
    ['173.245.48.0/20', { address: '173.245.48.0', prefix: 20, version: 4 }],
  ] as const)('%s', (value, expected) => {
    expect(parseCidr(value)).toEqual(expected);
  });

  it.each(['', '10.0.0.0/33', '2001:db8::/129', '10.0.0.0/', '10.0.0.0/08', '10.0.0.0/-1', '10.0.0.0/8/8', 'fe80::1%eth0/64', 'abc/8', '/8'])(
    'rejects %j',
    (value) => {
      expect(parseCidr(value)).toBeUndefined();
    },
  );
});

describe('inRange', () => {
  it('matches IPv4 ranges', () => {
    expect(inRange('192.0.2.77', '192.0.2.0/24')).toBe(true);
    expect(inRange('192.0.3.1', '192.0.2.0/24')).toBe(false);
    expect(inRange('173.245.63.255', '173.245.48.0/20')).toBe(true);
    expect(inRange('173.245.64.0', '173.245.48.0/20')).toBe(false);
    expect(inRange('203.0.113.7', '0.0.0.0/0')).toBe(true);
    expect(inRange('203.0.113.7', '203.0.113.7')).toBe(true);
    expect(inRange('203.0.113.8', '203.0.113.7')).toBe(false);
    expect(inRange('10.255.255.255', '10.0.0.0/8')).toBe(true);
    expect(inRange('11.0.0.0', '10.0.0.0/8')).toBe(false);
    expect(inRange('192.0.2.129', '192.0.2.128/25')).toBe(true);
    expect(inRange('192.0.2.127', '192.0.2.128/25')).toBe(false);
  });

  it('matches IPv6 ranges, including prefixes that do not fall on a group boundary', () => {
    expect(inRange('2001:db8::1', '2001:db8::/32')).toBe(true);
    expect(inRange('2001:db9::1', '2001:db8::/32')).toBe(false);
    expect(inRange('2001:db8:ffff::1', '2001:db8:8000::/33')).toBe(true);
    expect(inRange('2001:db8:7fff::1', '2001:db8:8000::/33')).toBe(false);
    expect(inRange('fd12:3456::1', 'fc00::/7')).toBe(true);
    expect(inRange('fe00::1', 'fc00::/7')).toBe(false);
    expect(inRange('::1', '::/0')).toBe(true);
  });

  it('matches IPv4-mapped IPv6 addresses against IPv4 ranges', () => {
    expect(inRange('::ffff:10.1.2.3', '10.0.0.0/8')).toBe(true);
    expect(inRange('[::ffff:10.1.2.3]:80', '10.0.0.0/8')).toBe(true);
  });

  it('never mixes IPv4 and IPv6', () => {
    expect(inRange('192.0.2.1', '::/0')).toBe(false);
    expect(inRange('2001:db8::1', '0.0.0.0/0')).toBe(false);
  });

  it('accepts lists and keywords', () => {
    expect(inRange('2001:db8::1', ['10.0.0.0/8', '2001:db8::/32'])).toBe(true);
    expect(inRange('198.51.100.1', ['10.0.0.0/8', '2001:db8::/32'])).toBe(false);
    expect(inRange('127.0.0.1', 'loopback')).toBe(true);
    expect(inRange('192.168.1.1', ['loopback', 'private'])).toBe(true);
    expect(inRange('169.254.1.1', 'linklocal')).toBe(true);
    expect(inRange('192.0.2.1', [])).toBe(false);
  });

  it('returns false for an invalid address', () => {
    expect(inRange('not-an-ip', '0.0.0.0/0')).toBe(false);
    expect(inRange('', '::/0')).toBe(false);
  });

  it('throws for an invalid range so typos are found early', () => {
    expect(() => inRange('192.0.2.1', '192.0.2.0/33')).toThrow(TypeError);
    expect(() => inRange('192.0.2.1', ['10.0.0.0/8', 'oops'])).toThrow(/"oops" is not a valid/);
  });
});

describe('isPrivate, isLoopback, isLinkLocal', () => {
  it.each([
    ['10.0.0.1', true],
    ['172.16.0.1', true],
    ['172.31.255.255', true],
    ['172.32.0.1', false],
    ['172.15.255.255', false],
    ['192.168.0.1', true],
    ['192.169.0.1', false],
    ['fc00::1', true],
    ['fd00::1', true],
    ['fe80::1', false],
    ['::ffff:10.0.0.1', true],
    ['127.0.0.1', false],
    ['203.0.113.7', false],
    ['2001:db8::1', false],
    ['nope', false],
  ] as const)('isPrivate(%s) => %s', (ip, expected) => {
    expect(isPrivate(ip)).toBe(expected);
  });

  it('isLoopback', () => {
    expect(isLoopback('127.0.0.1')).toBe(true);
    expect(isLoopback('127.255.0.9')).toBe(true);
    expect(isLoopback('::1')).toBe(true);
    expect(isLoopback('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopback('::')).toBe(false);
    expect(isLoopback('128.0.0.1')).toBe(false);
  });

  it('isLinkLocal', () => {
    expect(isLinkLocal('169.254.10.1')).toBe(true);
    expect(isLinkLocal('fe80::1')).toBe(true);
    expect(isLinkLocal('fe80::1%eth0')).toBe(true);
    expect(isLinkLocal('febf::1')).toBe(true);
    expect(isLinkLocal('fec0::1')).toBe(false);
    expect(isLinkLocal('169.253.0.1')).toBe(false);
  });
});
