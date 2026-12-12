using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed partial class LiteHost : Form
{
    const string Origin = "https://dustmap.invalid/";
    WebView2 view;
    bool recovering, recovered;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
    readonly string system = Path.GetPathRoot(Environment.SystemDirectory).Substring(0, 2);
    readonly string[] args;
    ScanStream active;
    string root;
    bool cleaning;

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new LiteHost(args));
    }

    internal LiteHost(string[] arguments)
    {
        args = arguments;
        Text = "Dustmap";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(13, 13, 15);
        StartPosition = FormStartPosition.CenterScreen;
        var area = Screen.PrimaryScreen.WorkingArea;
        ClientSize = new Size(Math.Min(1400, area.Width - 32), Math.Min(900, area.Height - 64));
        MinimumSize = new Size(760, 540);
        CreateView();
        FormClosing += (s, e) => {
            if (cleaning && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; return; }
            if (active != null) active.Cancel();
        };
        Shown += Start;
    }

    void CreateView()
    {
        view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
        Controls.Add(view);
    }

    // Recreate a failed runtime once. Never replay a file operation after a restart.
    async void Recover(object sender, CoreWebView2ProcessFailedEventArgs e)
    {
        if (recovering || IsDisposed || (e.ProcessFailedKind != CoreWebView2ProcessFailedKind.BrowserProcessExited
            && e.ProcessFailedKind != CoreWebView2ProcessFailedKind.RenderProcessExited)) return;
        recovering = true;
        if (active != null) active.Cancel();
        Debug.WriteLine(e.ProcessFailedKind + " " + e.Reason + " " + e.ExitCode);
        await Task.Yield();
        while (cleaning && !IsDisposed) await Task.Delay(100);
        if (IsDisposed) return;
        if (recovered) {
            MessageBox.Show(this, "WebView2 stopped. Restart Dustmap or use the Electron version.", Text);
            Close();
            return;
        }
        recovered = true;
        view.Dispose();
        CreateView();
        recovering = false;
        Start(this, EventArgs.Empty);
    }

    string Arg(string name)
    {
        string prefix = "--" + name + "=";
        var arg = args.FirstOrDefault(a => a.StartsWith(prefix, StringComparison.Ordinal));
        return arg == null ? null : arg.Substring(prefix.Length);
    }

    async void Start(object sender, EventArgs argsEvent)
    {
        try {
            string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Dustmap", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, profile);
            await view.EnsureCoreWebView2Async(env);
            var web = view.CoreWebView2;
            // Let WebView2 handle moving, double-clicking and the native system menu.
            web.Settings.IsNonClientRegionSupportEnabled = true;
            web.Settings.AreHostObjectsAllowed = false;
            web.Settings.AreDefaultContextMenusEnabled = false;
            web.Settings.AreDevToolsEnabled = false;
            web.Settings.IsStatusBarEnabled = false;
            web.Settings.IsZoomControlEnabled = false;
            web.Settings.IsBuiltInErrorPageEnabled = false;
            web.Settings.AreBrowserAcceleratorKeysEnabled = false;
            web.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            web.WebResourceRequested += Resource;
            web.NewWindowRequested += (s, e) => e.Handled = true;
            web.PermissionRequested += (s, e) => e.State = CoreWebView2PermissionState.Deny;
            web.DownloadStarting += (s, e) => e.Cancel = true;
            web.FrameNavigationStarting += (s, e) => e.Cancel = true;
            web.ProcessFailed += Recover;
            web.WebMessageReceived += Message;
            string page = Origin + "index.html?lite=1";
            if (args.Contains("--demo")) page += "&demo=1&scan=C%3A%5C";
            foreach (string key in new[] { "theme", "lang" })
                if (Arg(key) != null) page += "&" + key + "=" + Uri.EscapeDataString(Arg(key));
            web.NavigationStarting += (s, e) => e.Cancel = e.Uri != page;
            web.Navigate(page);
        } catch (Exception ex) {
            if (IsDisposed) return;
            MessageBox.Show(this, "Dustmap requires Microsoft Edge WebView2 Runtime.\n" + ex.Message, Text);
            Close();
        }
    }

    // Serve only files embedded at build time. No disk mapping or HTTP listener.
    void Resource(object sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var uri = new Uri(e.Request.Uri);
        Stream data = null;
        if (uri.AbsoluteUri.StartsWith(Origin, StringComparison.Ordinal) && e.Request.Method == "GET")
            data = Assembly.GetExecutingAssembly().GetManifestResourceStream("web" + uri.AbsolutePath);
        string type;
        switch (Path.GetExtension(uri.AbsolutePath)) {
            case ".html": type = "text/html; charset=utf-8"; break;
            case ".js": type = "text/javascript; charset=utf-8"; break;
            case ".css": type = "text/css; charset=utf-8"; break;
            case ".woff2": type = "font/woff2"; break;
            default: type = "application/octet-stream"; break;
        }
        e.Response = view.CoreWebView2.Environment.CreateWebResourceResponse(data, data == null ? 404 : 200,
            data == null ? "Not Found" : "OK", "Content-Type: " + type + "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff");
    }

    sealed class Request
    {
        public int id { get; set; }
        public string method { get; set; }
        public string path { get; set; }
        public string[] paths { get; set; }
        public string mode { get; set; }
        public string text { get; set; }
        public bool dark { get; set; }
        public bool turbo { get; set; }
    }

    void Send(object data)
    {
        if (recovering || IsDisposed || view.IsDisposed) return;
        try {
            var web = view.CoreWebView2;
            if (web != null) web.PostWebMessageAsJson(json.Serialize(data));
        } catch (InvalidOperationException) { }
          catch (COMException) { }
    }

    async void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        var source = view;
        if (recovering || !e.Source.StartsWith(Origin + "index.html?", StringComparison.Ordinal)) return;
        Request r = null;
        try {
            r = json.Deserialize<Request>(e.WebMessageAsJson);
            if (WindowCommand(r.method)) return;
            if (r.method == "ack" || r.method == "cancel") {
                if (active != null && active.Id == r.id) {
                    if (r.method == "ack") active.Ack();
                    else active.Cancel();
                }
                return;
            }
            object result = await Dispatch(r, e);
            if (source == view) Send(new { id = r.id, result });
        } catch {
            if (r != null && source == view) Send(new { id = r.id, error = "operation-failed" });
        }
    }

    static string ValidPath(string value)
    {
        if (String.IsNullOrEmpty(value) || value.Contains("\"") || value.StartsWith(@"\\.\") ||
            value.StartsWith(@"\\?\") || !(value.StartsWith(@"\\") ||
            (value.Length >= 3 && value[1] == ':' && value[2] == '\\'))) throw new IOException();
        return Path.GetFullPath(value);
    }

    bool UnderRoot(string value)
    {
        var full = ValidPath(value);
        return root != null && (full.Equals(root, StringComparison.OrdinalIgnoreCase) ||
            full.StartsWith(root.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase));
    }

    async Task<object> Dispatch(Request r, CoreWebView2WebMessageReceivedEventArgs e)
    {
        switch (r.method) {
            case "startup":
                string scan = Arg("scan");
                if (scan != null && Directory.Exists(scan)) root = ValidPath(scan);
                var env = new { LOCALAPPDATA = Environment.GetEnvironmentVariable("LOCALAPPDATA"),
                    APPDATA = Environment.GetEnvironmentVariable("APPDATA"), SystemRoot = Environment.GetEnvironmentVariable("SystemRoot") };
                var principal = new WindowsPrincipal(WindowsIdentity.GetCurrent());
                return new { platform = "win32", elevated = principal.IsInRole(WindowsBuiltInRole.Administrator), autoScan = root, systemDrive = system,
                    home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), env, accessTracking = Tracking(),
                    version = Assembly.GetExecutingAssembly().GetName().Version.ToString(3) };
            case "drives": return await Task.Run(() => Drives());
            case "chooseFolder":
                using (var dlg = new FolderBrowserDialog()) {
                    dlg.ShowNewFolderButton = false;
                    if (dlg.ShowDialog(this) != DialogResult.OK) return null;
                    return root = ValidPath(dlg.SelectedPath);
                }
            case "dropped":
                var file = e.AdditionalObjects.OfType<CoreWebView2File>().FirstOrDefault();
                if (file == null || !Directory.Exists(file.Path)) return "";
                return root = ValidPath(file.Path);
            case "theme":
                BackColor = r.dark ? Color.FromArgb(13, 13, 15) : Color.FromArgb(243, 243, 245);
                int dark = r.dark ? 1 : 0;
                DwmSetWindowAttribute(Handle, 20, ref dark, 4);
                return null;
            case "space": return await Task.Run(() => Space(ValidPath(r.path)));
            case "stat":
                if (!UnderRoot(r.path)) throw new IOException();
                return await Task.Run(() => Stat(r.path));
            case "read":
                string folder = ValidPath(r.path);
                if (folder.Length == 3 || UnderRoot(folder)) {
                    if (folder.Length == 3) root = folder;
                    if (active != null) active.Cancel();
                    var stream = active = new ScanStream(r.id, view);
                    try { return await Task.Run(() => stream.Read(folder, r.turbo)); }
                    finally { if (active == stream) active = null; }
                }
                throw new IOException();
            case "cleanup":
                if (cleaning || active != null || r.paths == null || r.paths.Length == 0 || !r.paths.All(UnderRoot))
                    throw new IOException();
                cleaning = true;
                try { return await Clean(r.paths, r.mode); }
                finally { cleaning = false; }
            case "copyText": Clipboard.SetText(r.text); return null;
            case "elevate":
                string command = "";
                if (r.path != null) {
                    string path = ValidPath(r.path);
                    command = " \"--scan=" + path.TrimEnd('\\') + (path.EndsWith("\\") ? "\\\\" : "") + "\"";
                }
                try {
                    Process.Start(new ProcessStartInfo(Application.ExecutablePath, command) { UseShellExecute = true, Verb = "runas" });
                    BeginInvoke(new Action(Close));
                    return true;
                } catch { return false; }
            case "openPath":
            case "reveal":
                if (!UnderRoot(r.path) || (!Directory.Exists(r.path) && !File.Exists(r.path))) return "unavailable";
                if (r.method == "reveal") Process.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"),
                    "/select,\"" + r.path + "\"");
                else Process.Start(new ProcessStartInfo(r.path) { UseShellExecute = true });
                return "";
            case "diskCleanup":
                if (!UnderRoot(r.path) || !Char.IsLetter(r.path[0]) || r.path[1] != ':') throw new IOException();
                Process.Start(Path.Combine(Environment.SystemDirectory, "cleanmgr.exe"), "/d " + r.path.Substring(0, 2));
                return null;
            default: throw new InvalidOperationException();
        }
    }

    Task<object> Clean(string[] paths, string mode)
    {
        var done = new TaskCompletionSource<object>();
        var thread = new Thread(() => {
            try {
                int sent = 0, processed = 0;
                var timer = Stopwatch.StartNew();
                Action<int> post = n => {
                    sent = n;
                    BeginInvoke(new Action(() => Send(new { type = "cleanup", data = new { processed = n } })));
                    timer.Restart();
                };
                var result = LiteCleanup.Run(paths, mode, n => {
                    processed = n;
                    if (sent == 0 || timer.ElapsedMilliseconds >= 100) post(n);
                });
                if (processed != sent) post(processed);
                done.SetResult(result);
            } catch (Exception ex) { done.SetException(ex); }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.IsBackground = true;
        thread.Start();
        return done.Task;
    }

    static string Tracking()
    {
        try {
            object value = Microsoft.Win32.Registry.GetValue(
                @"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\FileSystem", "NtfsDisableLastAccessUpdate", null);
            if (value is int) return ((int)value & 1) == 0 ? "on" : "off";
        } catch { }
        return "unknown";
    }

    object Drives()
    {
        var list = new List<object>();
        foreach (var drive in DriveInfo.GetDrives()) {
            try {
                if (drive.IsReady && drive.TotalSize > 0) list.Add(new {
                    root = drive.Name, letter = drive.Name.Substring(0, 1), label = drive.VolumeLabel,
                    fs = drive.DriveFormat, total = drive.TotalSize, free = drive.AvailableFreeSpace,
                    kind = drive.DriveType.ToString().ToLowerInvariant(), system = drive.Name.StartsWith(system, StringComparison.OrdinalIgnoreCase)
                });
            } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
        return list;
    }

    static object Space(string path)
    {
        long free, total, unused;
        GetDiskFreeSpaceEx(path, out free, out total, out unused);
        return new { free, total };
    }

    static object Stat(string path)
    {
        try {
            var attrs = File.GetAttributes(path);
            if ((attrs & FileAttributes.ReparsePoint) != 0) return new { kind = "skip" };
            if ((attrs & FileAttributes.Directory) != 0) return new { kind = "directory" };
            uint hi;
            uint low = GetCompressedFileSize(path, out hi);
            return new { kind = "file", size = new FileInfo(path).Length, alloc = ((long)hi << 32) | low };
        } catch (FileNotFoundException) { return new { kind = "missing" }; }
          catch (DirectoryNotFoundException) { return new { kind = "missing" }; }
          catch (UnauthorizedAccessException) { return new { kind = "skip" }; }
    }

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr handle, int attribute, ref int value, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool GetDiskFreeSpaceEx(string path, out long available, out long total, out long free);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetCompressedFileSize(string path, out uint high);
}
