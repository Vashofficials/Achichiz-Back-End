import { describe, expect, it } from 'vitest';
import type { Request } from 'express';
import { clientKey } from '../src/middleware/rate-limit.js';

const req = (over: Partial<Request> & { headers?: Record<string, string> }): Request =>
  ({ headers: {}, socket: { remoteAddress: '10.0.0.9' }, ...over }) as unknown as Request;

describe('rate-limit client key', () => {
  it('ignores a client-supplied X-Forwarded-For and uses the trusted req.ip', () => {
    const a = clientKey(req({ ip: '203.0.113.5', headers: { 'x-forwarded-for': '1.1.1.1' } }), false);
    const b = clientKey(req({ ip: '203.0.113.5', headers: { 'x-forwarded-for': '2.2.2.2' } }), false);
    expect(a).toBe('ip:203.0.113.5');
    expect(b).toBe(a);
  });

  it('falls back to the socket address when req.ip is missing', () => {
    expect(clientKey(req({}), false)).toBe('ip:10.0.0.9');
  });

  it('keys signed-in customers by account when asked', () => {
    const r = req({ ip: '203.0.113.5' });
    (r as unknown as { auth: unknown }).auth = { kind: 'customer', customerId: 'cus_1' };
    expect(clientKey(r, true)).toBe('c:cus_1');
  });
});
