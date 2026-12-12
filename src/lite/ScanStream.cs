using System;
using System.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// Backpressure covers the whole trip to the worker, including a slow UI.
// Only a few batches can be outstanding, independent of the size of a drive.
internal sealed class ScanStream
{
    const int MaxPending = 3;
    const int BatchSize = 512 * 1024;
    readonly WebView2 view;
    readonly SemaphoreSlim slots = new SemaphoreSlim(MaxPending, MaxPending);
    readonly CancellationTokenSource cancel = new CancellationTokenSource();
    readonly System.Web.Script.Serialization.JavaScriptSerializer json = new System.Web.Script.Serialization.JavaScriptSerializer();
    public readonly int Id;
    byte[] batch;
    int filled;
    string header;

    public ScanStream(int id, WebView2 view)
    {
        Id = id;
        this.view = view;
    }

    public void Cancel() { cancel.Cancel(); }
    public void Ack() { if (!cancel.IsCancellationRequested) slots.Release(); }

    public object Read(string path, bool turbo)
    {
        object metadata = null;
        LiteScan.Run(path, turbo, info => {
            metadata = info;
            header = json.Serialize(new { id = Id, meta = info });
        }, Append, () => cancel.IsCancellationRequested);
        Flush();
        // Queue the final reply only after the worker has seen every block.
        for (int i = 0; i < MaxPending; ++i) Wait();
        return metadata;
    }

    void Append(byte[] block)
    {
        if (filled + block.Length > BatchSize) Flush();
        if (block.Length >= BatchSize) { Send(block, block.Length); return; }
        if (batch == null) batch = new byte[BatchSize];
        Buffer.BlockCopy(block, 0, batch, filled, block.Length);
        filled += block.Length;
    }

    void Flush()
    {
        if (filled == 0) return;
        Send(batch, filled);
        batch = null;
        filled = 0;
    }

    void Wait()
    {
        if (!slots.Wait(TimeSpan.FromSeconds(45), cancel.Token)) throw new TimeoutException();
    }

    void Send(byte[] bytes, int length)
    {
        Wait();
        view.BeginInvoke(new Action(() => {
            if (view.IsDisposed) Cancel();
            if (cancel.IsCancellationRequested) return;
            try {
                var web = view.CoreWebView2;
                using (var memory = web.Environment.CreateSharedBuffer((ulong)length)) {
                    using (var stream = memory.OpenStream()) stream.Write(bytes, 0, length);
                    web.PostSharedBufferToScript(memory, CoreWebView2SharedBufferAccess.ReadOnly, header);
                }
            } catch { Cancel(); }
        }));
    }
}
