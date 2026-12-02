using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

sealed class Browser : Form
{
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly PreviewToolbar toolbar;
    readonly Label status = new Label { Dock = DockStyle.Top, Height = 22, Visible = false, AutoEllipsis = true,
        ForeColor = Color.Gainsboro, BackColor = Color.FromArgb(35, 35, 35), TextAlign = ContentAlignment.MiddleLeft };
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
    readonly List<CoreWebView2DevToolsProtocolEventReceiver> receivers =
        new List<CoreWebView2DevToolsProtocolEventReceiver>();
    PanePlacement placement;
    string requestedUrl;

    [STAThread]
    static int Main(string[] args)
    {
        // The GUI helper gets pipes from Node, so it does not need a console.
        var utf8 = new UTF8Encoding(false);
        Console.SetIn(new StreamReader(Console.OpenStandardInput(), utf8));
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true });
        Console.SetError(new StreamWriter(Console.OpenStandardError(), utf8) { AutoFlush = true });
        try
        {
            if (args.Length == 1 && args[0] == "--check")
            {
                Console.WriteLine(CoreWebView2Environment.GetAvailableBrowserVersionString());
                return 0;
            }
            if (args.Length != 4) return 1;
            SetProcessDpiAwarenessContext(new IntPtr(-4)); // PER_MONITOR_AWARE_V2
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var window = new Browser(args[0], args[1], args[2], args[3] == "annotations")) Application.Run(window);
            return Environment.ExitCode;
        }
        catch (WebView2RuntimeNotFoundException)
        {
            Console.Error.WriteLine("Install the Microsoft Edge WebView2 Evergreen Runtime.");
            return 1;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);

    protected override bool ShowWithoutActivation { get { return true; } }

    Browser(string url, string profileFolder, string desktop, bool annotations)
    {
        Text = "Herdr Local Browser";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-32000, -32000);
        Size = new Size(720, 640);
        Font = new Font("Segoe UI", 9);
        toolbar = new PreviewToolbar(() => view.GoBack(), () => view.GoForward(), Reload, ToggleAnnotation, OpenAddress);
        toolbar.Address = requestedUrl = url;
        Controls.Add(view);
        Controls.Add(status);
        Controls.Add(toolbar);
        Resize += (s, e) => UpdateScale();
        FormClosed += (s, e) => { if (placement != null) placement.Dispose(); };
        Shown += async (s, e) =>
        {
            try
            {
                placement = new PanePlacement(Handle, desktop);
                UpdateScale();
                // Begin watching the parent before WebView2 initialization.
                Task<string> input = Task.Run(() => Console.ReadLine());
                var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: profileFolder);
                await view.EnsureCoreWebView2Async(environment);
                var core = view.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.IsWebMessageEnabled = false;
                view.KeyDown += (sender, args) =>
                {
                    if (args.Modifiers != Keys.Control) return;
                    var shortcut = ToolbarShortcut(args.KeyCode);
                    if (shortcut == null) return;
                    args.SuppressKeyPress = true;
                    BeginInvoke(shortcut);
                };
                core.NavigationStarting += (sender, args) =>
                {
                    if (!IsWebUrl(args.Uri)) { args.Cancel = true; return; }
                    requestedUrl = args.Uri;
                    toolbar.Annotation(null);
                    ShowStatus("");
                };
                core.NavigationCompleted += (sender, args) =>
                {
                    if (!args.IsSuccess && args.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                        ShowStatus("Could not load this page. " + args.WebErrorStatus);
                };
                core.NewWindowRequested += (sender, args) =>
                {
                    args.Handled = true;
                    Navigate(args.Uri);
                };
                core.SourceChanged += (sender, args) => toolbar.Address = core.Source;
                core.HistoryChanged += (sender, args) => toolbar.History(core.CanGoBack, core.CanGoForward);
                foreach (string method in new[] { "Page.frameNavigated", "Runtime.executionContextCreated",
                    "Runtime.executionContextDestroyed", "Runtime.executionContextsCleared", "Runtime.bindingCalled" })
                {
                    var receiver = core.GetDevToolsProtocolEventReceiver(method);
                    receivers.Add(receiver);
                    receiver.DevToolsProtocolEventReceived += (sender, args) =>
                        Console.WriteLine("{\"method\":" + json.Serialize(method) + ",\"params\":" + args.ParameterObjectAsJson + "}");
                }
                toolbar.Ready(annotations);
                Console.WriteLine("{\"ready\":true}");
                while (!IsDisposed)
                {
                    string line = await input;
                    if (line == null) break;
                    input = Task.Run(() => Console.ReadLine());
                    await Dispatch(line);
                }
            }
            catch (Exception error)
            {
                if (IsDisposed) return;
                Console.Error.WriteLine(error is WebView2RuntimeNotFoundException
                    ? "Install the Microsoft Edge WebView2 Evergreen Runtime." : error.Message);
                Environment.ExitCode = 1;
            }
            finally
            {
                if (!IsDisposed) Close();
            }
        };
    }

    void UpdateScale()
    {
        if (!IsHandleCreated) return;
        float scale = GetDpiForWindow(Handle) / 96f;
        if (scale <= 0) return;
        toolbar.SetScale(scale);
        status.Height = (int)Math.Round(22 * scale);
    }

    void ShowStatus(string text)
    {
        status.Text = text;
        status.Visible = text.Length > 0;
    }

    async void Reload()
    {
        var core = view.CoreWebView2;
        if (core == null) return;
        if (core.Source != requestedUrl) { Navigate(requestedUrl); return; }
        try { await core.CallDevToolsProtocolMethodAsync("Page.reload", "{\"ignoreCache\":true}"); }
        catch (InvalidOperationException) { if (!IsDisposed) view.Reload(); }
    }

    void OpenAddress(string text)
    {
        string input = text.Trim();
        if (!input.Contains("://")) input = "http://" + input;
        if (!IsWebUrl(input)) { ShowStatus("Enter an HTTP or HTTPS URL."); return; }
        view.Focus();
        Navigate(input);
    }

    void ToggleAnnotation()
    {
        view.Focus();
        Console.WriteLine("{\"method\":\"Preview.toggleAnnotation\",\"params\":{}}");
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keys)
    {
        if ((keys & Keys.Modifiers) == Keys.Control)
        {
            var shortcut = ToolbarShortcut(keys & Keys.KeyCode);
            if (shortcut != null) { shortcut(); return true; }
        }
        return base.ProcessCmdKey(ref msg, keys);
    }

    Action ToolbarShortcut(Keys key)
    {
        switch (key)
        {
            case Keys.L: return toolbar.FocusAddress;
            case Keys.R: return Reload;
            case Keys.W: return Close;
            default: return null;
        }
    }

    async Task Dispatch(string line)
    {
        var request = json.Deserialize<Dictionary<string, object>>(line);
        string id = json.Serialize(request["id"]);
        try
        {
            string method = (string)request["method"];
            var arguments = (Dictionary<string, object>)request["params"];
            string result = "{}";
            switch (method)
            {
                case "Preview.navigate": Navigate((string)arguments["url"]); break;
                case "Preview.geometry": result = json.Serialize(placement.Geometry()); break;
                case "Preview.hide": placement.Clear(); break;
                case "Preview.measure":
                    result = json.Serialize(placement.Measure((string)arguments["path"], (int)arguments["first"],
                        (int)arguments["second"], (int)arguments["width"], (int)arguments["height"]));
                    break;
                case "Preview.annotation": toolbar.Annotation((bool?)arguments["active"]); break;
                default: result = await view.CoreWebView2.CallDevToolsProtocolMethodAsync(method, json.Serialize(arguments)); break;
            }
            Console.WriteLine("{\"id\":" + id + ",\"result\":" + result + "}");
        }
        catch (Exception error)
        {
            Console.WriteLine("{\"id\":" + id + ",\"error\":{\"message\":" + json.Serialize(error.Message) + "}}");
        }
    }

    static bool IsWebUrl(string value)
    {
        Uri url;
        return Uri.TryCreate(value, UriKind.Absolute, out url) &&
            (url.Scheme == "http" || url.Scheme == "https") && url.Host.Length > 0;
    }

    void Navigate(string url)
    {
        if (IsWebUrl(url)) view.CoreWebView2.Navigate(url);
    }
}
