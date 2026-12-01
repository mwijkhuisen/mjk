import { crc32 } from 'node:zlib';
import { expect } from 'vitest';

// A small reader of our own: the end record, the central directory, then each local header, with CRCs checked.
export function readZip(buf: Buffer): { name: string; data: Buffer }[] {
  const end = buf.length - 22;
  expect(buf.readUInt32LE(end)).toBe(0x06054b50);
  const n = buf.readUInt16LE(end + 10);
  expect(buf.readUInt16LE(end + 8)).toBe(n);
  const cdSize = buf.readUInt32LE(end + 12);
  const cdOffset = buf.readUInt32LE(end + 16);
  expect(cdOffset + cdSize).toBe(end);
  const out: { name: string; data: Buffer }[] = [];
  let at = cdOffset;
  for (let i = 0; i < n; i++) {
    expect(buf.readUInt32LE(at)).toBe(0x02014b50);
    expect(buf.readUInt16LE(at + 10)).toBe(0); // stored
    const crc = buf.readUInt32LE(at + 16);
    const size = buf.readUInt32LE(at + 20);
    expect(buf.readUInt32LE(at + 24)).toBe(size);
    const nameLen = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('ascii');
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    expect(buf.readUInt32LE(local + 14)).toBe(crc);
    expect(buf.readUInt32LE(local + 18)).toBe(size);
    expect(buf.subarray(local + 30, local + 30 + nameLen).toString('ascii')).toBe(name);
    const data = buf.subarray(local + 30 + nameLen, local + 30 + nameLen + size);
    expect(crc32(data)).toBe(crc);
    out.push({ name, data: Buffer.from(data) });
    at += 46 + nameLen;
  }
  expect(at).toBe(end);
  return out;
}
