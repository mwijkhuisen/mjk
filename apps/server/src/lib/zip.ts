import { open } from 'node:fs/promises';
import { crc32 } from 'node:zlib';

// A stored-only (method 0) ZIP writer for the export's photos (A§10). No dependency, no ZIP64: the 1 GiB per-member
// quota keeps a bundle far below 4 GiB, and anything past it throws instead of writing a broken archive.
// Entries are written one at a time to the file, so memory holds one entry. Names are ASCII; the time is fixed
// (1980-01-01), so the same photos give the same bytes.

export type ZipEntry = {
  name: string;
  /** An upper bound of the data's length, for `zipSize`. */
  size: number;
  /** The bytes, or undefined to leave the entry out (the file is gone). */
  read: () => Promise<Buffer | undefined>;
};

const MAX = 0xffffffff;
const NAME = /^[A-Za-z0-9._-]{1,200}$/;
const DOS_DATE = 0x21; // 1980-01-01

/** The archive's size when every entry holds its `size` bytes: what the disk check weighs. */
export const zipSize = (entries: readonly { name: string; size: number }[]): number =>
  22 + entries.reduce((n, e) => n + 30 + 46 + 2 * e.name.length + e.size, 0);

export async function writeZip(path: string, entries: readonly ZipEntry[], mode = 0o600): Promise<void> {
  const fh = await open(path, 'wx', mode);
  try {
    let offset = 0;
    const central: Buffer[] = [];
    for (const e of entries) {
      if (!NAME.test(e.name)) throw new Error('zip_bad_name');
      const data = await e.read();
      if (data === undefined) continue;
      const name = Buffer.from(e.name, 'ascii');
      if (offset + 30 + name.length + data.length > MAX || central.length >= 2 * 0xffff) throw new Error('zip_too_big');
      const crc = crc32(data);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(10, 4); // version needed
      local.writeUInt16LE(DOS_DATE, 12); // flags, method and time stay 0
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(name.length, 26);
      const head = Buffer.alloc(46);
      head.writeUInt32LE(0x02014b50, 0);
      head.writeUInt16LE(20, 4); // version made by
      head.writeUInt16LE(10, 6);
      head.writeUInt16LE(DOS_DATE, 14);
      head.writeUInt32LE(crc, 16);
      head.writeUInt32LE(data.length, 20);
      head.writeUInt32LE(data.length, 24);
      head.writeUInt16LE(name.length, 28);
      head.writeUInt32LE(offset, 42);
      central.push(head, name);
      offset += 30 + name.length + data.length;
      await fh.write(Buffer.concat([local, name, data]));
    }
    const dir = Buffer.concat(central);
    if (offset + dir.length + 22 > MAX) throw new Error('zip_too_big');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(central.length / 2, 8);
    end.writeUInt16LE(central.length / 2, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(offset, 16);
    await fh.write(Buffer.concat([dir, end]));
  } finally {
    await fh.close();
  }
}
