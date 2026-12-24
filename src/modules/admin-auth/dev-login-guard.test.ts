import { describe, expect, it } from 'vitest';
import { devLoginAllowed } from './dev-login-guard.js';

const LOCAL = 'postgres://u@127.0.0.1:5432/app';
const REMOTE = 'postgres://u:p@prod.abc.ap-south-1.rds.amazonaws.com:5432/postgres';

describe('devLoginAllowed [ACH-P1-003]', () => {
  it('allows only development + explicit flag + local database', () => {
    expect(devLoginAllowed({ nodeEnv: 'development', flag: 'enabled', databaseUrl: LOCAL })).toBe(true);
    expect(devLoginAllowed({ nodeEnv: 'development', flag: 'enabled', databaseUrl: 'postgres://u@localhost/app' })).toBe(true);
  });
  it('refuses a remote database even in development with the flag', () => {
    expect(devLoginAllowed({ nodeEnv: 'development', flag: 'enabled', databaseUrl: REMOTE })).toBe(false);
  });
  it('refuses without the explicit flag', () => {
    expect(devLoginAllowed({ nodeEnv: 'development', flag: undefined, databaseUrl: LOCAL })).toBe(false);
    expect(devLoginAllowed({ nodeEnv: 'development', flag: 'true', databaseUrl: LOCAL })).toBe(false);
  });
  it('refuses production and test', () => {
    expect(devLoginAllowed({ nodeEnv: 'production', flag: 'enabled', databaseUrl: LOCAL })).toBe(false);
    expect(devLoginAllowed({ nodeEnv: 'test', flag: 'enabled', databaseUrl: LOCAL })).toBe(false);
  });
  it('is not fooled by a local-looking hostname inside a remote URL', () => {
    expect(devLoginAllowed({ nodeEnv: 'development', flag: 'enabled', databaseUrl: 'postgres://localhost:x@evil.example.com/db' })).toBe(false);
  });
});
