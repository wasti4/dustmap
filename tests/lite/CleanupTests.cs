using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

internal static class CleanupTests
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.I1)]
    private static extern bool CreateSymbolicLink(string name, string target, uint flags);

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception("Cleanup: " + message);
    }

    private static void Expect(string mode, int successes, int steps, params string[] paths)
    {
        var counts = new List<int>();
        var result = LiteCleanup.Run(paths, mode, counts.Add);
        var ok = (List<string>)result.GetType().GetProperty("ok").GetValue(result, null);
        var failed = (List<object>)result.GetType().GetProperty("failed").GetValue(result, null);
        Check(ok.Count == successes && failed.Count == paths.Length - successes, mode + " result counts");
        foreach (var failure in failed)
        {
            string path = (string)failure.GetType().GetProperty("path").GetValue(failure, null);
            string error = (string)failure.GetType().GetProperty("error").GetValue(failure, null);
            Check(Array.IndexOf(paths, path) >= 0 && !string.IsNullOrEmpty(error), "failure detail");
        }
        Check(counts.Count == steps, mode + " progress count");
        for (int i = 0; i < steps; i++) Check(counts[i] == i + 1, "nonmonotonic progress");
    }

    public static void Run()
    {
        // Exercise the Shell callback without touching the actual Recycle Bin.
        var guard = new LiteCleanup.RecycleGuard();
        bool aborted = false;
        try { guard.PreDeleteItem(0, IntPtr.Zero); }
        catch (COMException e) { aborted = e.ErrorCode == unchecked((int)0x80004004); }
        Check(aborted, "Shell permanent fallback must be cancelled");
        guard.PreDeleteItem(0x80, IntPtr.Zero);
        guard.PostDeleteItem(0x80, IntPtr.Zero, 0, IntPtr.Zero);
        Check(!guard.Recycled, "missing recycled item reported as success");

        string previous = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        string temp = Path.GetFullPath(Path.GetTempPath());
        string root = Path.GetFullPath(Path.Combine(temp, "dustmap-cleanup-" + Guid.NewGuid().ToString("N")));
        Check(Path.GetDirectoryName(root).TrimEnd('\\') == temp.TrimEnd('\\') && !Directory.Exists(root), "unexpected test root");
        Directory.CreateDirectory(root);
        try
        {
            Environment.SetEnvironmentVariable("LOCALAPPDATA", root);
            string pip = Path.Combine(root, "pip");
            string cache = Path.Combine(pip, "Cache");
            string keep = Path.Combine(pip, "settings.ini");
            string nested = Path.Combine(cache, "nested");
            Directory.CreateDirectory(nested);
            File.WriteAllText(keep, "preserve");
            File.WriteAllText(Path.Combine(nested, "a"), "cached");
            File.WriteAllText(Path.Combine(cache, "b"), "cached");
            Expect("contents", 0, 2, pip, Path.Combine(root, @"pip\..\pip\Cache"));
            Expect("contents", 1, 3, cache);
            Check(Directory.GetFileSystemEntries(cache).Length == 0, "cache root missing or not empty");
            Expect("permanent", 0, 4, Path.Combine(cache, @"..\settings.ini"), keep + ".", keep + ":stream", "relative.txt");
            Expect("unknown-mode", 0, 1, keep);
            Check(File.ReadAllText(keep) == "preserve", "non-cache file changed");

            // Multiple batches must drain even when an earlier batch contains a locked file.
            using (File.Open(Path.Combine(cache, "blocked"), FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                for (int i = 0; i < 257; ++i) File.WriteAllText(Path.Combine(cache, i + ".tmp"), "x");
                Expect("contents", 0, 258, cache);
                Check(Directory.GetFiles(cache).Length == 1, "incomplete cache batch");
            }
            Expect("contents", 1, 1, cache);

            string work = Path.Combine(root, "work");
            Directory.CreateDirectory(work);
            string sibling = Path.Combine(work, "sibling");
            File.WriteAllText(sibling, "remove");
            using (File.Open(Path.Combine(work, "locked"), FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                Expect("permanent", 0, 3, work);
                Check(!File.Exists(sibling), "locked file stopped other work");
            }
            Expect("permanent", 1, 2, work);
            Check(!Directory.Exists(work), "selected tree was not removed");

            // Directory symlinks require Developer Mode or the symlink privilege.
            string link = Path.Combine(root, "npm-cache");
            string data = Path.Combine(root, "data");
            Directory.CreateDirectory(data);
            string marker = Path.Combine(data, "file");
            File.WriteAllText(marker, "preserve");
            if (CreateSymbolicLink(link, data, 3))
            {
                try
                {
                    Expect("contents", 0, 1, link);
                    Expect("permanent", 0, 1, Path.Combine(link, "file"));
                    string child = Path.Combine(cache, "child-link");
                    Check(CreateSymbolicLink(child, data, 3), "child link creation");
                    Expect("contents", 1, 1, cache);
                    Check(!Directory.Exists(child) && File.ReadAllText(marker) == "preserve", "link target modified");
                }
                finally { Directory.Delete(link, false); }
            }
            else Console.WriteLine("Cleanup symlink checks skipped (Win32 error " + Marshal.GetLastWin32Error() + ").");
        }
        finally
        {
            Environment.SetEnvironmentVariable("LOCALAPPDATA", previous);
            Directory.Delete(root, true);
        }
    }
}
