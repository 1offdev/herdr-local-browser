using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// Herdr renders the terminal as one GPU surface. Use two pairs of colored
// cells in its own screenshot to locate just the preview terminal.
sealed class PanePlacement : IDisposable
{
    readonly IntPtr window;
    readonly string desktop;
    readonly Timer timer = new Timer { Interval = 40 };
    IntPtr host;
    Rectangle pane;
    Size measuredClient;
    Rectangle lastPosition;
    bool shown;

    public PanePlacement(IntPtr window, string desktop)
    {
        this.window = window;
        this.desktop = desktop;
        timer.Tick += (sender, args) => Position();
        timer.Start();
    }

    public object Geometry()
    {
        if (host == IntPtr.Zero || !IsWindow(host))
        {
            host = FindHost();
            if (host != IntPtr.Zero)
            {
                if (IntPtr.Size == 8) SetWindowLongPtr(window, -8, host);
                else SetWindowLong(window, -8, host.ToInt32());
            }
        }
        Rectangle client;
        if (!CurrentClient(out client)) return null;
        return new { window = host.ToInt64(), width = client.Width, height = client.Height };
    }

    public bool Measure(string path, int first, int second, int width, int height)
    {
        Rectangle client;
        if (!CurrentClient(out client) || client.Width != width || client.Height != height)
        {
            Clear();
            return false;
        }
        using (var bitmap = new Bitmap(path))
        {
            Rectangle pixels = FindMarkers(bitmap, first, second);
            if (pixels.IsEmpty)
            {
                Clear();
                return false;
            }
            pane = Rectangle.FromLTRB(pixels.Left * width / bitmap.Width, pixels.Top * height / bitmap.Height,
                pixels.Right * width / bitmap.Width, pixels.Bottom * height / bitmap.Height);
            measuredClient = client.Size;
        }
        Position();
        return true;
    }

    public void Clear()
    {
        pane = Rectangle.Empty;
        Hide();
    }

    IntPtr FindHost()
    {
        IntPtr match = IntPtr.Zero;
        foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(desktop)))
        {
            using (process)
            {
                try
                {
                    if (!string.Equals(process.MainModule.FileName, desktop, StringComparison.OrdinalIgnoreCase)
                        || process.MainWindowHandle == IntPtr.Zero) continue;
                    // A screenshot belongs to one app home. Never place it over
                    // an unrelated window when the owning process is ambiguous.
                    if (match != IntPtr.Zero) return IntPtr.Zero;
                    match = process.MainWindowHandle;
                }
                catch (System.ComponentModel.Win32Exception) { }
                catch (InvalidOperationException) { }
            }
        }
        return match;
    }

    bool CurrentClient(out Rectangle bounds)
    {
        bounds = Rectangle.Empty;
        NativeRect rect;
        var origin = new NativePoint();
        IntPtr foreground = GetForegroundWindow();
        if (host == IntPtr.Zero || !IsWindowVisible(host) || IsIconic(host) ||
            (foreground != window && GetAncestor(foreground, 3) != host) ||
            !GetClientRect(host, out rect) || !ClientToScreen(host, ref origin)) return false;
        bounds = new Rectangle(origin.X, origin.Y, rect.Right, rect.Bottom);
        return bounds.Width > 0 && bounds.Height > 0;
    }

    void Position()
    {
        Rectangle client;
        if (pane.IsEmpty || !CurrentClient(out client) || client.Size != measuredClient)
        {
            Hide();
            return;
        }
        var position = pane;
        position.Offset(client.Location);
        if (!shown || position != lastPosition)
        {
            // Raise an overlay which was hidden during measurement, without
            // taking focus from the split header, divider, or agent pane.
            shown = SetWindowPos(window, IntPtr.Zero, position.X, position.Y, position.Width, position.Height,
                0x0010 | 0x0040); // NOACTIVATE | SHOWWINDOW
            lastPosition = position;
        }
    }

    void Hide()
    {
        if (shown) ShowWindow(window, 0);
        shown = false;
    }

    public void Dispose() { timer.Dispose(); }

    static Rectangle FindMarkers(Bitmap bitmap, int first, int second)
    {
        var rect = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
        var data = bitmap.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            var row = new int[bitmap.Width];
            int left = -1, top = -1, right = -1, bottom = -1;
            for (int y = 0; y < bitmap.Height; y++)
            {
                Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
                for (int x = 3; x < row.Length - 2; x++)
                {
                    int before = row[x - 1] & 0xffffff, after = row[x] & 0xffffff;
                    if (before == after || (before != first && before != second)) continue;
                    if ((row[x - 3] & 0xffffff) != before || (row[x + 2] & 0xffffff) != after) continue;
                    if (top < 0 && before == first && after == second)
                    {
                        left = x;
                        while (left > 0 && (row[left - 1] & 0xffffff) == first) left--;
                        top = y;
                    }
                    else if (top >= 0 && y > top + 15 && before == second && after == first)
                    {
                        right = x + 1;
                        while (right < row.Length && (row[right] & 0xffffff) == first) right++;
                        bottom = y + 1;
                    }
                }
            }
            return right > left + 20 && bottom > top + 15
                ? Rectangle.FromLTRB(left, top, right, bottom) : Rectangle.Empty;
        }
        finally { bitmap.UnlockBits(data); }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct NativePoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    struct NativeRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out NativeRect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref NativePoint point);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] static extern int SetWindowLong(IntPtr hwnd, int index, int value);
}
