import { afterEach, describe, expect, it } from 'vitest';
import { assertSafeToStart, authToken, publicUrl, serverHost } from '../../src/core/config.ts';

const KEYS = ['DC_HOST', 'DC_TOKEN', 'DC_PUBLIC_URL'] as const;
const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('config', () => {
  it('serverHost defaults to 127.0.0.1 and reads DC_HOST', () => {
    delete process.env.DC_HOST;
    expect(serverHost()).toBe('127.0.0.1');
    process.env.DC_HOST = '0.0.0.0';
    expect(serverHost()).toBe('0.0.0.0');
  });

  it('authToken trims and treats empty as null', () => {
    process.env.DC_TOKEN = ' abc \n';
    expect(authToken()).toBe('abc');
    process.env.DC_TOKEN = '';
    expect(authToken()).toBeNull();
    delete process.env.DC_TOKEN;
    expect(authToken()).toBeNull();
  });

  it('publicUrl strips a trailing slash', () => {
    delete process.env.DC_PUBLIC_URL;
    expect(publicUrl()).toBeNull();
    process.env.DC_PUBLIC_URL = 'https://dc.example.com/';
    expect(publicUrl()).toBe('https://dc.example.com');
  });

  it('assertSafeToStart throws on 0.0.0.0 without a token', () => {
    expect(() => assertSafeToStart('0.0.0.0', null)).toThrow(/DC_TOKEN/);
  });

  it('assertSafeToStart allows loopback without a token and anything with one', () => {
    expect(() => assertSafeToStart('127.0.0.1', null)).not.toThrow();
    expect(() => assertSafeToStart('localhost', null)).not.toThrow();
    expect(() => assertSafeToStart('::1', null)).not.toThrow();
    expect(() => assertSafeToStart('0.0.0.0', 't')).not.toThrow();
  });
});
