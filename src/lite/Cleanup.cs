using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

// Called on the host's STA worker thread. Never pass a path to a command shell.
internal static class LiteCleanup
{
    private static readonly string Windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
    private static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    private static readonly HashSet<string> Protected = ProtectedPaths();

    private static HashSet<string> ProtectedPaths()
    {
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { Windows, Home };
        string system = Path.GetPathRoot(Windows);
        foreach (string name in new[] { "Program Files", "Program Files (x86)", "ProgramData", "Users", "Recovery", "Boot" })
            paths.Add(Path.Combine(system, name));
        foreach (string name in new[] { "AppData", @"AppData\Local", @"AppData\Roaming", @"AppData\LocalLow",
                                      "Documents", "Desktop", "Downloads", "Pictures", "Music", "Videos", "OneDrive" })
            paths.Add(Path.Combine(Home, name));
        foreach (var folder in new[] { Environment.SpecialFolder.LocalApplicationData, Environment.SpecialFolder.ApplicationData,
                                        Environment.SpecialFolder.DesktopDirectory, Environment.SpecialFolder.MyDocuments,
                                        Environment.SpecialFolder.MyPictures, Environment.SpecialFolder.MyMusic, Environment.SpecialFolder.MyVideos })
            paths.Add(Environment.GetFolderPath(folder));
        return paths;
    }

    // Keep this allowlist in sync with src/shared/cache.ts. Folder names and
    // renderer categories alone never authorize clearing a directory.
    private static string RelativeTo(string path, string variable)
    {
        string root = Environment.GetEnvironmentVariable(variable);
        if (string.IsNullOrEmpty(root)) return "";
        root = root.Replace('/', '\\').TrimEnd('\\') + "\\";
        return root.Length > 3 && path.StartsWith(root, StringComparison.OrdinalIgnoreCase)
            ? path.Substring(root.Length).Replace('\\', '/').ToLowerInvariant() : "";
    }

    private static bool CanClear(string path)
    {
        string local = RelativeTo(path, "LOCALAPPDATA");
        string roaming = RelativeTo(path, "APPDATA");
        if (local == "temp" || RelativeTo(path, "SystemRoot") == "temp") return true;
        switch (local)
        {
            case "npm-cache": case "pnpm-cache": case "pip/cache": case "yarn/cache":
            case "nuget/v3-cache": case "nuget/http-cache": case "d3dscache":
            case "nvidia/dxcache": case "nvidia/glcache": case "amd/dxcache": return true;
        }
        const string app = @"^(discord|code|code - insiders|slack)/(cache|code cache|gpucache)$";
        const string browser = @"^(google/chrome|microsoft/edge|bravesoftware/brave-browser|chromium)/user data/";
        const string profile = @"(default|profile [0-9]+)/(cache|code cache|gpucache|dawncache|dawngraphitecache|dawnwebgpucache)";
        return roaming == "npm-cache" || Regex.IsMatch(local, app) || Regex.IsMatch(roaming, app)
            || Regex.IsMatch(local, browser + "(" + profile + "|shadercache|grshadercache|graphitedawncache)$")
            || Regex.IsMatch(local, @"^mozilla/firefox/profiles/[a-z0-9]{8}\.[a-z0-9_.-]+/cache2$");
    }

    private static string Validate(string path)
    {
        if (!Regex.IsMatch(path, @"^[A-Za-z]:\\")) return "relative-path";
        if (path.Length == 3) return "drive-root";
        // Reject traversal, device/stream paths and Win32 aliases before normalization.
        string[] parts = path.Substring(3).Split('\\');
        foreach (string part in parts)
            if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                return "invalid-path";
        if (!path.Equals(Path.GetFullPath(path), StringComparison.OrdinalIgnoreCase)) return "invalid-path";
        if (Protected.Contains(path)) return "protected-folder";
        if (path.StartsWith(Windows + "\\", StringComparison.OrdinalIgnoreCase)
            && !path.Equals(Windows + "\\Temp", StringComparison.OrdinalIgnoreCase)
            && !path.StartsWith(Windows + "\\Temp\\", StringComparison.OrdinalIgnoreCase)) return "windows";
        if (parts[0].Equals("$Recycle.Bin", StringComparison.OrdinalIgnoreCase)
            || parts[0].Equals("System Volume Information", StringComparison.OrdinalIgnoreCase)) return "protected-folder";
        if (parts.Length == 1 && Regex.IsMatch(parts[0].ToLowerInvariant(), @"^(pagefile\.sys|hiberfil\.sys|swapfile\.sys|bootmgr)$"))
            return "system-file";

        // A junction at any ancestor could otherwise redirect a recognized path.
        string current = Path.GetPathRoot(path);
        foreach (string part in parts)
        {
            current = Path.Combine(current, part);
            if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) return "protected-folder";
        }
        return null;
    }

    // Only leaf files may be processed concurrently. The caller reports progress
    // in order and visits subdirectories serially, so nested folders share one limit.
    static readonly ParallelOptions Options = new ParallelOptions { MaxDegreeOfParallelism = 4 };

    private static bool Flush(List<FileInfo> files, Action step)
    {
        if (files.Count == 0) return true;
        int failures = 0;
        Action<FileInfo> remove = file => {
            try { file.Delete(); }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
            catch (IOException) { System.Threading.Interlocked.Increment(ref failures); }
            catch (UnauthorizedAccessException) { System.Threading.Interlocked.Increment(ref failures); }
        };
        if (files.Count >= 16) Parallel.ForEach(files, Options, remove);
        else files.ForEach(remove);
        for (int i = 0; i < files.Count; ++i) step();
        files.Clear();
        return failures == 0;
    }

    // Visit each entry once, keep going past locked files, and never request
    // recursive removal from the framework. A child link is unlinked as a leaf.
    private static bool RemoveEntry(string path, bool keepRoot, Action step)
    {
        try
        {
            FileAttributes attrs = File.GetAttributes(path);
            bool directory = (attrs & FileAttributes.Directory) != 0;
            bool link = (attrs & FileAttributes.ReparsePoint) != 0;
            if (link || !directory)
            {
                if (keepRoot) return false;
                if (directory) Directory.Delete(path, false);
                else File.Delete(path);
                return true;
            }
            bool complete = true;
            var files = new List<FileInfo>();
            foreach (var child in new DirectoryInfo(path).EnumerateFileSystemInfos())
            {
                var file = child as FileInfo;
                if (file != null)
                {
                    files.Add(file);
                    if (files.Count == 64 && !Flush(files, step)) complete = false;
                }
                else if (!RemoveEntry(child.FullName, false, step)) complete = false;
            }
            if (!Flush(files, step)) complete = false;
            if (complete && !keepRoot) Directory.Delete(path, false);
            return complete;
        }
        catch (FileNotFoundException) { return true; }
        catch (DirectoryNotFoundException) { return true; }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
        finally { if (!keepRoot) step(); }
    }

    public static object Run(string[] paths, string mode, Action<int> progress)
    {
        var ok = new List<string>();
        var failed = new List<object>();
        int processed = 0;
        Action step = () => progress(++processed);
        foreach (string input in paths)
        {
            string error = null;
            int before = processed;
            try
            {
                string path = (input ?? "").Replace('/', '\\');
                if (mode == "emptyTrash")
                {
                    // A null or empty argument to SHEmptyRecycleBin targets ALL drives.
                    if (paths.Length != 1 || !Regex.IsMatch(path, @"^[A-Za-z]:\\\z")) error = "invalid-drive";
                    else if (SHEmptyRecycleBin(IntPtr.Zero, path, 7) != 0) error = "recycle-bin";
                }
                else if (mode != "trash" && mode != "permanent" && mode != "contents") error = "unsupported-mode";
                else
                {
                    if (path.Length > 3) path = path.TrimEnd('\\');
                    error = Validate(path);
                    if (error == null)
                    {
                        if (mode == "trash") Recycle(path);
                        else if (mode == "contents" && !CanClear(path)) error = "protected-folder";
                        else if (!RemoveEntry(path, mode == "contents", step)) error = "in-use";
                    }
                }
            }
            catch (Exception e) { error = e.Message; }
            if (error == null) ok.Add(input);
            else failed.Add(new { path = input ?? "", error });
            if (before == processed && mode != "emptyTrash" && (error != null || mode == "trash")) step();
        }
        return new { ok, failed };
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHEmptyRecycleBin(IntPtr owner, string root, uint flags);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IntPtr item);

    private static void Recycle(string path)
    {
        var iid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"); // IShellItem
        var type = Type.GetTypeFromCLSID(new Guid("3AD05575-8857-4850-9277-11B85BDB8E09"));
        var operation = (IFileOperation)Activator.CreateInstance(type);
        IntPtr item = IntPtr.Zero;
        try
        {
            SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item);
            const uint recycleOnDelete = 0x80000, earlyFailure = 0x100000, noConnectedFiles = 0x2000, noUI = 0x614;
            operation.SetOperationFlags(recycleOnDelete | earlyFailure | noConnectedFiles | noUI);
            var sink = new RecycleGuard();
            operation.DeleteItem(item, sink);
            operation.PerformOperations();
            bool aborted;
            operation.GetAnyOperationsAborted(out aborted);
            if (aborted || !sink.Recycled) throw new IOException("recycle-unavailable");
        }
        finally
        {
            if (item != IntPtr.Zero) Marshal.Release(item);
            Marshal.ReleaseComObject(operation);
        }
    }

    // Slots for unused methods preserve the native IFileOperation vtable order.
    [ComImport, Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOperation
    {
        void Advise(); void Unadvise();
        void SetOperationFlags(uint flags);
        void SetProgressMessage(); void SetProgressDialog(); void SetProperties(); void SetOwnerWindow();
        void ApplyPropertiesToItem(); void ApplyPropertiesToItems(); void RenameItem(); void RenameItems();
        void MoveItem(); void MoveItems(); void CopyItem(); void CopyItems();
        void DeleteItem(IntPtr item, ILiteRecycleSink sink);
        void DeleteItems(); void NewItem();
        void PerformOperations();
        void GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    internal sealed class RecycleGuard : ILiteRecycleSink
    {
        public bool Recycled;
        public void PreDeleteItem(uint flags, IntPtr item)
        {
            const uint recycleIfPossible = 0x80;
            // Cancel if the shell has switched to direct deletion.
            if ((flags & recycleIfPossible) == 0) throw new COMException("recycle-unavailable", unchecked((int)0x80004004));
        }
        public void PostDeleteItem(uint flags, IntPtr item, int result, IntPtr recycled)
        {
            Recycled = result >= 0 && recycled != IntPtr.Zero;
        }
        public void StartOperations() { }
        public void FinishOperations(int result) { }
        public void PreRenameItem(uint f, IntPtr i, IntPtr n) { }
        public void PostRenameItem(uint f, IntPtr i, IntPtr n, int h, IntPtr r) { }
        public void PreMoveItem(uint f, IntPtr i, IntPtr d, IntPtr n) { }
        public void PostMoveItem(uint f, IntPtr i, IntPtr d, IntPtr n, int h, IntPtr r) { }
        public void PreCopyItem(uint f, IntPtr i, IntPtr d, IntPtr n) { }
        public void PostCopyItem(uint f, IntPtr i, IntPtr d, IntPtr n, int h, IntPtr r) { }
        public void PreNewItem(uint f, IntPtr d, IntPtr n) { }
        public void PostNewItem(uint f, IntPtr d, IntPtr n, IntPtr t, uint a, int h, IntPtr r) { }
        public void UpdateProgress(uint total, uint done) { }
        public void ResetTimer() { }
        public void PauseTimer() { }
        public void ResumeTimer() { }
    }
}

[ComVisible(true), Guid("04B0F1A7-9490-44BC-96E1-4296A31252E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ILiteRecycleSink
{
    void StartOperations();
    void FinishOperations(int result);
    void PreRenameItem(uint f, IntPtr i, IntPtr n);
    void PostRenameItem(uint f, IntPtr i, IntPtr n, int h, IntPtr r);
    void PreMoveItem(uint f, IntPtr i, IntPtr d, IntPtr n);
    void PostMoveItem(uint f, IntPtr i, IntPtr d, IntPtr n, int h, IntPtr r);
    void PreCopyItem(uint f, IntPtr i, IntPtr d, IntPtr n);
    void PostCopyItem(uint f, IntPtr i, IntPtr d, IntPtr n, int h, IntPtr r);
    void PreDeleteItem(uint flags, IntPtr item);
    void PostDeleteItem(uint flags, IntPtr item, int result, IntPtr recycled);
    void PreNewItem(uint f, IntPtr d, IntPtr n);
    void PostNewItem(uint f, IntPtr d, IntPtr n, IntPtr t, uint a, int h, IntPtr r);
    void UpdateProgress(uint total, uint done);
    void ResetTimer();
    void PauseTimer();
    void ResumeTimer();
}
