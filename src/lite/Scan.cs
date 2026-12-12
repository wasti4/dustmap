using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

internal static class LiteScan
{
    internal static void Run(string root, bool turbo, Action<object> meta, Action<byte[]> block, Func<bool> cancelled)
    {
        string turboNote = null;
        if (turbo && IsDriveRoot(root) && !cancelled())
        {
            using (var handle = OpenVolume(@"\\.\" + root.Substring(0, 2), 0x80000000, 7, IntPtr.Zero, 3, 0, IntPtr.Zero))
            {
                int error = Marshal.GetLastWin32Error();
                if (handle.IsInvalid)
                {
                    turboNote = error == 5 || error == 1314 ? "not-admin" : "failed";
                }
                else
                {
                    var volume = new RawVolume(handle);
                    MftPlan plan = null;
                    try { plan = Plan(volume.Read); }
                    catch (NotSupportedException) { turboNote = "not-ntfs"; }
                    catch (IOException) { turboNote = "failed"; }
                    catch (OverflowException) { turboNote = "failed"; }
                    if (plan != null && !cancelled())
                    {
                        meta(new { mode = "mft", total = plan.Total, recordSize = plan.RecordSize });
                        StreamMft(plan, volume.Read, block, cancelled);
                        return;
                    }
                }
            }
        }

        if (cancelled()) return;
        if (turboNote == null) meta(new { mode = "walk" });
        else meta(new { mode = "walk", turboNote = turboNote });

        new NativeDirectoryWalker((header, data, count) =>
        {
            var packet = new byte[12 + count];
            Buffer.BlockCopy(header, 0, packet, 0, 12);
            if (count > 0) Buffer.BlockCopy(data, 0, packet, 12, count);
            block(packet);
        }, cancelled).Run(root, Math.Min(Environment.ProcessorCount, 12));
    }

    static bool IsDriveRoot(string root)
    {
        if (root == null || root.Length != 3 || root[1] != ':' || root[2] != '\\') return false;
        char drive = char.ToUpperInvariant(root[0]);
        return drive >= 'A' && drive <= 'Z';
    }

    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern SafeFileHandle OpenVolume(string name, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetFilePointerEx(SafeFileHandle handle, long distance, IntPtr newPosition, uint method);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(SafeFileHandle handle, [Out] byte[] buffer, int count, out int read, IntPtr overlapped);

    sealed class RawVolume
    {
        readonly SafeFileHandle handle;

        internal RawVolume(SafeFileHandle handle) { this.handle = handle; }

        internal byte[] Read(long position, int length)
        {
            if (!SetFilePointerEx(handle, position, IntPtr.Zero, 0))
                throw new IOException("Cannot seek on NTFS volume: " + Marshal.GetLastWin32Error());
            var bytes = new byte[length];
            int read;
            if (!ReadFile(handle, bytes, length, out read, IntPtr.Zero))
                throw new IOException("Cannot read NTFS volume: " + Marshal.GetLastWin32Error());
            if (read != length) throw new IOException("Short read from NTFS volume.");
            return bytes;
        }
    }

    internal sealed class Extent
    {
        internal long Position;
        internal long Length;
    }

    internal sealed class MftPlan
    {
        internal int Total;
        internal int RecordSize;
        internal int SectorSize;
        internal readonly List<Extent> Extents = new List<Extent>();
    }

    const uint FileSignature = 0x454c4946;
    const int ChunkSize = 1 << 20;

    static void Ensure(bool condition)
    {
        if (!condition) throw new IOException("Unsupported or inconsistent NTFS $MFT layout.");
    }

    static bool PowerOfTwo(int value) { return value > 0 && (value & (value - 1)) == 0; }

    static byte[] ReadAligned(Func<long, int, byte[]> read, long offset, int length, int sectorSize)
    {
        int trim = (int)(offset % sectorSize);
        int aligned = checked((length + trim + sectorSize - 1) / sectorSize * sectorSize);
        var bytes = read(offset - trim, aligned);
        Ensure(bytes.Length == aligned);
        if (trim == 0 && length == aligned) return bytes;
        var result = new byte[length];
        Buffer.BlockCopy(bytes, trim, result, 0, length);
        return result;
    }

    static void Fixup(byte[] record)
    {
        int offset = BitConverter.ToUInt16(record, 4);
        int count = BitConverter.ToUInt16(record, 6);
        Ensure(offset >= 8 && count >= 2 && offset + count * 2 <= record.Length);
        int stride = record.Length / (count - 1);
        Ensure(stride >= 512 && stride * (count - 1) == record.Length);
        ushort signature = BitConverter.ToUInt16(record, offset);
        for (int i = 1; i < count; i++)
        {
            int end = stride * i - 2;
            Ensure(BitConverter.ToUInt16(record, end) == signature);
            record[end] = record[offset + i * 2];
            record[end + 1] = record[offset + i * 2 + 1];
        }
    }

    static int FindMftData(byte[] record)
    {
        int used = BitConverter.ToInt32(record, 24);
        Ensure(used <= record.Length);
        int start = BitConverter.ToUInt16(record, 20);
        Ensure(start >= 42);
        for (int p = start; p + 16 <= used;)
        {
            uint type = BitConverter.ToUInt32(record, p);
            if (type == 0xffffffff) break;
            int length = BitConverter.ToInt32(record, p + 4);
            Ensure(length >= 16 && length <= used - p);
            if (type == 0x80 && record[p + 9] == 0)
            {
                Ensure(length >= 64 && record[p + 8] == 1);
                return p;
            }
            p += length;
        }
        throw new IOException("Missing $MFT data attribute.");
    }

    internal static MftPlan Plan(Func<long, int, byte[]> read)
    {
        byte[] boot = read(0, 4096);
        Ensure(boot.Length == 4096);
        if (System.Text.Encoding.ASCII.GetString(boot, 3, 8) != "NTFS    ")
            throw new NotSupportedException("Volume is not NTFS.");

        int sector = BitConverter.ToUInt16(boot, 11);
        int spc = boot[13];
        Ensure(sector >= 512 && sector <= 4096 && PowerOfTwo(sector) && (spc <= 128 || spc >= 245));
        int cluster = sector * (spc <= 128 ? spc : 1 << (256 - spc));
        Ensure(cluster > 0 && cluster <= (2 << 20) && PowerOfTwo(cluster));
        int cpr = unchecked((sbyte)boot[64]);
        Ensure(cpr != 0 && cpr >= -16);
        int recordSize = cpr > 0 ? cpr * cluster : 1 << -cpr;
        Ensure(recordSize >= 512 && recordSize <= 65536 && PowerOfTwo(recordSize));

        long volumeSize = checked(BitConverter.ToInt64(boot, 40) * sector);
        long firstCluster = BitConverter.ToInt64(boot, 48);
        long mftStart = checked(firstCluster * cluster);
        int alignedRecordSize = ((recordSize + sector - 1) / sector) * sector;
        Ensure(mftStart >= cluster && mftStart <= volumeSize - alignedRecordSize);
        byte[] record = ReadAligned(read, mftStart, recordSize, sector);
        Ensure(BitConverter.ToUInt32(record, 0) == FileSignature);
        Fixup(record);

        int data = FindMftData(record);
        Ensure(BitConverter.ToInt64(record, data + 16) == 0);
        long lastVcn = BitConverter.ToInt64(record, data + 24);
        long allocated = BitConverter.ToInt64(record, data + 40);
        long size = BitConverter.ToInt64(record, data + 48);
        long initialized = BitConverter.ToInt64(record, data + 56);
        Ensure(allocated > 0 && allocated <= volumeSize && allocated % cluster == 0);
        Ensure(size >= initialized && size <= allocated && initialized % recordSize == 0);
        long total = initialized / recordSize;
        Ensure(total >= 16 && total <= int.MaxValue - 4096);

        var plan = new MftPlan { Total = (int)total, RecordSize = recordSize, SectorSize = sector };
        int mapping = BitConverter.ToUInt16(record, data + 32);
        int end = data + BitConverter.ToInt32(record, data + 4);
        Ensure(mapping >= 64 && mapping < end - data);
        int p = data + mapping;
        long lcn = 0;
        long mapped = 0;
        while (p < end && record[p] != 0)
        {
            int sizes = record[p++];
            int lenWidth = sizes & 15;
            int offWidth = sizes >> 4;
            Ensure(lenWidth >= 1 && lenWidth <= 8 && offWidth >= 1 && offWidth <= 8 && p + lenWidth + offWidth <= end);
            long count = ReadInt(record, p, lenWidth, false);
            p += lenWidth;
            lcn = checked(lcn + ReadInt(record, p, offWidth, true));
            p += offWidth;
            Ensure(count > 0 && lcn >= 1 && (mapped != 0 || lcn == firstCluster));
            long position = checked(lcn * cluster);
            long length = checked(count * cluster);
            Ensure(position <= volumeSize - length && length <= allocated - mapped);
            long wanted = Math.Min(length, initialized - mapped);
            if (wanted > 0) plan.Extents.Add(new Extent { Position = position, Length = wanted });
            mapped += length;
        }
        // Never guess the positions of further records when the base runlist is insufficient.
        Ensure(p < end && mapped >= initialized && mapped / cluster - 1 == lastVcn);
        return plan;
    }

    static long ReadInt(byte[] bytes, int offset, int count, bool signed)
    {
        long value = signed && (bytes[offset + count - 1] & 0x80) != 0 ? -1L : 0L;
        for (int i = count - 1; i >= 0; i--) value = (value << 8) | bytes[offset + i];
        return value;
    }

    // Restore sector trailers before redacting data so the original bytes in
    // the update-sequence array cannot retain any of the redacted content.
    static bool RedactRecord(byte[] packet, int start, int recordSize)
    {
        if (BitConverter.ToUInt32(packet, start) != FileSignature || (packet[start + 22] & 1) == 0) return false;
        int usa = BitConverter.ToUInt16(packet, start + 4);
        int count = BitConverter.ToUInt16(packet, start + 6);
        int used = BitConverter.ToInt32(packet, start + 24);
        int first = BitConverter.ToUInt16(packet, start + 20);
        if (count < 2 || usa < 42 || used > recordSize || used < first + 4 || usa + count * 2 > first) return false;
        int stride = recordSize / (count - 1);
        if (stride < 512 || stride * (count - 1) != recordSize || usa + count * 2 > stride - 2) return false;

        ushort signature = BitConverter.ToUInt16(packet, start + usa);
        for (int i = 1; i < count; i++)
        {
            int trailer = start + stride * i - 2;
            if (BitConverter.ToUInt16(packet, trailer) != signature) return false;
            packet[trailer] = packet[start + usa + i * 2];
            packet[trailer + 1] = packet[start + usa + i * 2 + 1];
        }
        int end = start + used;
        for (int attr = start + first; attr + 4 <= end;)
        {
            uint type = BitConverter.ToUInt32(packet, attr);
            if (type == 0xffffffff)
            {
                Array.Clear(packet, attr + 4, start + recordSize - attr - 4);
                for (int i = 1; i < count; i++)
                {
                    int trailer = start + stride * i - 2;
                    packet[start + usa + i * 2] = packet[trailer];
                    packet[start + usa + i * 2 + 1] = packet[trailer + 1];
                    packet[trailer] = (byte)signature;
                    packet[trailer + 1] = (byte)(signature >> 8);
                }
                return true;
            }
            if (attr + 16 > end) return false;
            int length = BitConverter.ToInt32(packet, attr + 4);
            if (length < 16 || length > end - attr) return false;
            if (type == 0x80 && packet[attr + 8] == 0)
            {
                if (length < 24) return false;
                int valueOffset = BitConverter.ToUInt16(packet, attr + 20);
                if (valueOffset < 24 || valueOffset > length) return false;
                Array.Clear(packet, attr + valueOffset, length - valueOffset);
            }
            attr += length;
        }
        return false;
    }

    internal static void StreamMft(MftPlan plan, Func<long, int, byte[]> read, Action<byte[]> block, Func<bool> cancelled)
    {
        int extentIndex = 0;
        long extentOffset = 0;
        long remaining = (long)plan.Total * plan.RecordSize;
        while (remaining > 0 && !cancelled())
        {
            var packet = new byte[(int)Math.Min(remaining, ChunkSize)];
            int filled = 0;
            while (filled < packet.Length)
            {
                Extent extent = plan.Extents[extentIndex];
                int count = (int)Math.Min(packet.Length - filled, extent.Length - extentOffset);
                byte[] bytes = ReadAligned(read, extent.Position + extentOffset, count, plan.SectorSize);
                Buffer.BlockCopy(bytes, 0, packet, filled, count);
                filled += count;
                extentOffset += count;
                if (extentOffset == extent.Length)
                {
                    extentIndex++;
                    extentOffset = 0;
                }
            }
            for (int p = 0; p < packet.Length; p += plan.RecordSize)
            {
                if (!RedactRecord(packet, p, plan.RecordSize))
                    Array.Clear(packet, p, plan.RecordSize);
            }
            if (cancelled()) return;
            block(packet);
            remaining -= packet.Length;
        }
    }
}
