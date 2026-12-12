using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed partial class LiteHost
{
    const int WM_NCCALCSIZE = 0x83, WM_NCHITTEST = 0x84;
    const int HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14;

    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    static extern bool IsZoomed(IntPtr window);

    [DllImport("user32.dll")]
    static extern uint GetDpiForWindow(IntPtr window);

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCCALCSIZE && m.LParam != IntPtr.Zero) {
            // Both NCCALCSIZE_PARAMS and the simple variant start with a RECT.
            // Keep Windows' resize borders, but extend the page through the caption.
            var outer = (Rect)Marshal.PtrToStructure(m.LParam, typeof(Rect));
            base.WndProc(ref m);
            var client = (Rect)Marshal.PtrToStructure(m.LParam, typeof(Rect));
            // Maximized frames extend beyond the work area by one frame thickness.
            client.Top = outer.Top + (IsZoomed(m.HWnd) ? client.Left - outer.Left : 0);
            Marshal.StructureToPtr(client, m.LParam, false);
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == WM_NCHITTEST && Padding.Top > 0) {
            var pos = PointToClient(new Point(unchecked((int)m.LParam.ToInt64())));
            if (pos.Y >= 0 && pos.Y < Padding.Top) {
                int corner = Padding.Top * 2;
                m.Result = (IntPtr)(pos.X < corner ? HTTOPLEFT : pos.X >= ClientSize.Width - corner ? HTTOPRIGHT : HTTOP);
                return;
            }
        }
        base.WndProc(ref m);
    }

    bool maximized;

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (!IsHandleCreated || WindowState == FormWindowState.Minimized) return;
        bool zoomed = WindowState == FormWindowState.Maximized;
        // The WebView is a child HWND. Leave a narrow, matching strip for top-edge sizing.
        int top = zoomed ? 0 : Math.Max(4, (int)GetDpiForWindow(Handle) / 24);
        if (Padding.Top != top) Padding = new Padding(0, top, 0, 0);
        if (maximized == zoomed) return;
        maximized = zoomed;
        if (view != null) ReportWindowState();
    }

    void ReportWindowState()
    {
        Send(new { type = "windowState", maximized });
    }

    bool WindowCommand(string command)
    {
        switch (command) {
            case "windowState": ReportWindowState(); break;
            case "minimize": WindowState = FormWindowState.Minimized; break;
            case "maximize": WindowState = maximized ? FormWindowState.Normal : FormWindowState.Maximized; break;
            case "close": BeginInvoke(new Action(Close)); break;
            default: return false;
        }
        return true;
    }
}
