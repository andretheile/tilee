// The stand-in relay's own certificate (smtp-stand-in.ts). Never a serial of 12 random bytes as they
// come: when the first is 0x00 and the next has its top bit clear, about once in 512 certificates,
// the INTEGER is not in DER's shortest form, and the TLS handshake of whichever mail test draws it
// fails with "illegal padding".

import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { derInteger, makeCertificate } from './smtp-stand-in.ts';

describe("the stand-in relay's certificate", () => {
  it('writes every integer in its shortest form, with the 0x00 a top bit needs and no other', () => {
    const hex = (bytes: number[]) => derInteger(Buffer.from(bytes)).toString('hex');
    expect(hex([0x02])).toBe('020102');
    expect(hex([0x00, 0x01])).toBe('020101');
    expect(hex([0x00, 0x00, 0x7f, 0xff])).toBe('02027fff');
    expect(hex([0x80])).toBe('02020080');
    expect(hex([0x00, 0x80])).toBe('02020080');
    expect(hex([0x00])).toBe('020100');
  });

  it('makes certificates that parse, 2000 of them, each with a serial of 12 bytes that is never 0 at the front', () => {
    const serials = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const x = new X509Certificate(makeCertificate().cert);
      expect(x.serialNumber).toMatch(/^[4-7][0-9A-F]{23}$/);
      serials.add(x.serialNumber);
    }
    expect(serials.size).toBe(2000);
  }, 60_000);
});
