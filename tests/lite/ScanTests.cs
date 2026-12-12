using System;
using System.IO;
using System.Collections.Generic;

internal static class ScanTests
{
    const int Sector = 512;
    const int Record = 1024;
    const int First = 10;
    const int Break = 5;
    const int Second = 100;
    static readonly byte[] disk = new byte[Sector * 256];
    static readonly byte[] table = new byte[16 * Record];

    static void Put(byte[] bytes, int p, byte[] v) { Buffer.BlockCopy(v, 0, bytes, p, v.Length); }
    static void I16(byte[] b, int p, ushort v) { Put(b, p, BitConverter.GetBytes(v)); }
    static void I32(byte[] b, int p, int v) { Put(b, p, BitConverter.GetBytes(v)); }
    static void I64(byte[] b, int p, long v) { Put(b, p, BitConverter.GetBytes(v)); }
    static void Check(bool pass, string desc) { if (!pass) throw new Exception(desc); }

    static byte[] Read(long p, int n)
    {
        Check(p % Sector == 0 && n % Sector == 0, "Reads must align");
        var b = new byte[n];
        Buffer.BlockCopy(disk, (int)p, b, 0, n);
        return b;
    }

    static void Protect(byte[] b)
    {
        I16(b, 48, 0xabba);
        for (int i = 1; i <= 2; ++i)
        {
            I16(b, 48 + i * 2, BitConverter.ToUInt16(b, i * Sector - 2));
            I16(b, i * Sector - 2, 0xabba);
        }
    }

    static byte[] FileRecord(bool used)
    {
        var r = new byte[Record];
        I32(r, 0, 0x454c4946);
        I16(r, 4, 48);
        I16(r, 6, 3);
        I16(r, 20, 56);
        I16(r, 22, (ushort)(used ? 1 : 0));
        return r;
    }

    static void Prepare()
    {
        Put(disk, 3, System.Text.Encoding.ASCII.GetBytes("NTFS    "));
        I16(disk, 11, Sector);
        disk[13] = 1;
        I64(disk, 40, 256);
        I64(disk, 48, First);
        disk[64] = unchecked((byte)-10);
        byte[] metadata = FileRecord(true);
        I32(metadata, 24, 144);
        const int Data = 56;
        I32(metadata, Data, 0x80);
        I32(metadata, Data + 4, 80);
        metadata[Data + 8] = 1;
        I64(metadata, Data + 24, table.Length / Sector - 1);
        I16(metadata, Data + 32, 64);
        I64(metadata, Data + 40, table.Length);
        I64(metadata, Data + 48, table.Length);
        I64(metadata, Data + 56, table.Length);
        Put(metadata, Data + 64, new byte[] {0x11, Break, First, 0x11, 32 - Break, Second - First, 0 });
        I32(metadata, 136, -1);
        Protect(metadata);
        Put(table, 0, metadata);

        byte[] sample = FileRecord(true);
        const int Size = 520;
        I32(sample, 24, Data + 24 + Size + 8);
        I32(sample, Data, 0x80);
        I32(sample, Data + 4, 24 + Size);
        I32(sample, Data + 16, Size);
        I16(sample, Data + 20, 24);
        for (int i = Data + 24; i < sample.Length; i++) sample[i] = 0x3e;
        I32(sample, Data + 24 + Size, -1);
        Protect(sample);
        Put(table, Record * 2, sample); // Record spans the discontinuity.
        byte[] deleted = FileRecord(false);
        deleted[120] = 0x23;
        Protect(deleted);
        Put(table, Record * 3, deleted);
        Buffer.BlockCopy(table, 0, disk, First * Sector, Break * Sector);
        Buffer.BlockCopy(table, Break * Sector, disk, Second * Sector, table.Length - Break * Sector);
    }

    static void CheckMft()
    {
        Prepare();
        var plan = LiteScan.Plan(Read);
        Check(plan.Total == 16 && plan.RecordSize == Record && plan.Extents.Count == 2, "MFT geometry");
        byte[] packet = null;
        LiteScan.StreamMft(plan, Read, b => { Check(packet == null, "Unexpected second chunk"); packet = b; }, () => false);
        Check(packet != null && packet.Length == table.Length, "MFT stream length");
        int p = 2 * Record;
        Check(BitConverter.ToInt32(packet, p) == 0x454c4946 && BitConverter.ToInt32(packet, p + 72) == 520, "Resident size and record order");
        for (int i = 80; i < Record; ++i)
        {
            if (i == 600 || i == 601 || i == 602 || i == 603) continue;
            if (i >= 510 && i < 512 || i >= 1022) continue;
            Check(packet[p + i] == 0, "Resident data and slack");
        }
        Check(BitConverter.ToUInt16(packet, p + 50) == 0 && BitConverter.ToUInt16(packet, p + 52) == 0, "Fixup replacement bytes");
        Check(BitConverter.ToUInt16(packet, p + 510) == 0xabba, "Fixup signature");
        for (int i = 3 * Record; i < 4 * Record; i++) Check(packet[i] == 0, "Deleted records");
        LiteScan.StreamMft(plan, Read, b => { throw new Exception("Cancelled reader emitted bytes"); }, () => true);
        disk[First * Sector + 56 + 67] = 0;
        try { LiteScan.Plan(Read); }
        catch (IOException) { return; }
        throw new Exception("Truncated mapping did not fail");
    }

    static void CheckWalk(string root)
    {
        Directory.CreateDirectory(Path.Combine(root, "child"));
        File.WriteAllText(Path.Combine(root, "child", "test.txt"), "synthetic test");
        var seen = new List<byte[]>();
        LiteScan.Run(root, false, _ => { }, b => seen.Add(b), () => false);
        Check(seen.Count >= 3 && BitConverter.ToUInt32(seen[seen.Count - 1], 0) == 0xffffffff, "Walk end marker");
        Check(BitConverter.ToUInt32(seen[0], 0) == 0 && BitConverter.ToUInt32(seen[0], 4) == 1, "Parent block and child ID reservation");
        Check(BitConverter.ToUInt32(seen[1], 0) == 1, "Child block");
        try { LiteScan.Run(root, false, _ => { }, b => { throw new InvalidOperationException("callback error"); }, () => false); }
        catch (InvalidOperationException e) { Check(e.Message == "callback error", "Wrong worker exception"); return; }
        throw new Exception("Worker exception did not propagate");
    }

    public static void Run()
    {
        CheckMft();
        string root = Path.Combine(Path.GetTempPath(), "dustmap-scan-" + Guid.NewGuid().ToString("N"));
        string child = Path.Combine(root, "child");
        if (Directory.Exists(root) || File.Exists(root)) throw new IOException("Scan fixture path already exists.");
        try
        {
            CheckWalk(root);
        }
        finally
        {
            if (Directory.Exists(child))
            {
                File.Delete(Path.Combine(child, "test.txt"));
                Directory.Delete(child);
            }
            if (Directory.Exists(root)) Directory.Delete(root);
        }
    }
}
