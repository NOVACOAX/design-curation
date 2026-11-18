import { describe, expect, test } from 'vitest';
import {
  MEDIA_LINK_TTL_S, SESSION_COOKIE, mediaLink, sessionValue, signMediaPath, tokensEqual, verifyMediaSignature,
} from '../../src/server/auth.ts';

describe('auth helpers', () => {
  test('tokensEqual is true only for equal strings', () => {
    expect(tokensEqual('secret', 'secret')).toBe(true);
    expect(tokensEqual('secret', 'Secret')).toBe(false);
    expect(tokensEqual('secret', 'secret ')).toBe(false);
    expect(tokensEqual('secret', 'sec')).toBe(false);
    expect(tokensEqual('', 'secret')).toBe(false);
  });

  test('session value is a stable hex HMAC of the token', () => {
    expect(SESSION_COOKIE).toBe('dc_session');
    expect(sessionValue('k')).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionValue('k')).toBe(sessionValue('k'));
    expect(sessionValue('k')).not.toBe(sessionValue('other'));
  });

  test('signature is bound to the path', () => {
    const sig = signMediaPath('0001-a/capture/x.png', 1000, 'k');
    expect(verifyMediaSignature('0001-a/capture/x.png', '1000', sig, 'k', 500)).toBe('ok');
    expect(verifyMediaSignature('0002-b/capture/x.png', '1000', sig, 'k', 500)).toBe('invalid');
    expect(verifyMediaSignature('0001-a/capture/x.png', '1000', sig, 'other-key', 500)).toBe('invalid');
    expect(verifyMediaSignature('0001-a/capture/x.png', '1001', sig, 'k', 500)).toBe('invalid');
  });

  test('missing or malformed parts are invalid', () => {
    const sig = signMediaPath('a/b.png', 1000, 'k');
    expect(verifyMediaSignature('a/b.png', undefined, sig, 'k', 0)).toBe('invalid');
    expect(verifyMediaSignature('a/b.png', '1000', undefined, 'k', 0)).toBe('invalid');
    expect(verifyMediaSignature('a/b.png', 'soon', sig, 'k', 0)).toBe('invalid');
    expect(verifyMediaSignature('a/b.png', '1000', 'zz', 'k', 0)).toBe('invalid');
  });

  test('expired signature is reported as expired', () => {
    const sig = signMediaPath('a/b.png', 1000, 'k');
    expect(verifyMediaSignature('a/b.png', '1000', sig, 'k', 1000)).toBe('ok');
    expect(verifyMediaSignature('a/b.png', '1000', sig, 'k', 1001)).toBe('expired');
    // A tampered signature on an expired link stays invalid, not expired.
    expect(verifyMediaSignature('a/b.png', '1000', 'f'.repeat(64), 'k', 1001)).toBe('invalid');
  });

  test('mediaLink encodes segments', () => {
    expect(MEDIA_LINK_TTL_S).toBe(604800);
    const link = mediaLink('http://h:1', '0001-a b/source/ü.png', 'k', 0);
    expect(link.startsWith('http://h:1/media/0001-a%20b/source/%C3%BC.png?exp=604800&sig=')).toBe(true);
    const sig = link.split('sig=')[1];
    expect(verifyMediaSignature('0001-a b/source/ü.png', '604800', sig, 'k', 0)).toBe('ok');
  });

  test('mediaLink without a key is unsigned', () => {
    expect(mediaLink('http://h:1', '0001-a/x.png', null)).toBe('http://h:1/media/0001-a/x.png');
  });
});
