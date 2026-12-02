using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

sealed class PreviewToolbar : Control
{
    static readonly Color Surface = Color.FromArgb(43, 43, 43);
    static readonly Color Ink = Color.FromArgb(235, 235, 235);
    readonly ToolTip tips = new ToolTip();
    readonly IconButton back, forward, reload, annotate;
    readonly TextBox address = new TextBox {
        AccessibleName = "Address", BorderStyle = BorderStyle.None, BackColor = Surface,
        ForeColor = Ink, TextAlign = HorizontalAlignment.Center
    };
    Rectangle nav, field, picker;
    bool annotationAvailable;
    float scale = 1;

    public PreviewToolbar(Action goBack, Action goForward, Action refresh, Action toggle, Action<string> navigate)
    {
        Dock = DockStyle.Top;
        Height = 42;
        BackColor = Color.FromArgb(23, 23, 23);
        DoubleBuffered = true;
        back = new IconButton(this, "Back");
        forward = new IconButton(this, "Forward");
        reload = new IconButton(this, "Reload");
        annotate = new IconButton(this, "Annotate");
        Controls.AddRange(new Control[] { back, forward, reload, annotate, address });
        back.Click += (s, e) => goBack();
        forward.Click += (s, e) => goForward();
        reload.Click += (s, e) => refresh();
        annotate.Click += (s, e) => toggle();
        foreach (var button in new[] { back, forward, reload, annotate }) tips.SetToolTip(button, button.AccessibleName);
        back.Enabled = forward.Enabled = reload.Enabled = annotate.Enabled = address.Enabled = false;
        annotate.Visible = false;
        address.KeyDown += (s, e) =>
        {
            if (e.KeyCode != Keys.Enter) return;
            e.SuppressKeyPress = true;
            navigate(address.Text);
        };
    }

    public string Address { set { address.Text = value; } }
    public void FocusAddress() { address.Focus(); address.SelectAll(); }
    public void Ready(bool enableAnnotation) { reload.Enabled = address.Enabled = true; annotationAvailable = enableAnnotation; annotate.Visible = enableAnnotation; PerformLayout(); }
    public void History(bool canGoBack, bool canGoForward) { back.Enabled = canGoBack; forward.Enabled = canGoForward; }
    public void Annotation(bool? active)
    {
        annotate.Enabled = active.HasValue;
        annotate.Selected = active == true;
        Invalidate(true);
    }

    int Px(int logical) { return (int)Math.Round(logical * scale); }

    public void SetScale(float value)
    {
        if (scale == value) return;
        scale = value;
        Height = Px(42);
        PerformLayout();
    }

    protected override void OnLayout(LayoutEventArgs e)
    {
        base.OnLayout(e);
        if (back == null) return;
        nav = new Rectangle(Px(8), Px(6), Px(82), Px(30));
        picker = new Rectangle(Px(95), Px(6), Px(30), Px(30));
        var left = annotationAvailable ? Px(130) : Px(95);
        field = new Rectangle(left, Px(6), Math.Max(1, Width - left - Px(8)), Px(30));
        back.Bounds = new Rectangle(nav.Left + Px(3), nav.Top, Px(25), nav.Height);
        forward.Bounds = new Rectangle(back.Right, nav.Top, Px(25), nav.Height);
        reload.Bounds = new Rectangle(forward.Right + Px(1), nav.Top, Px(25), nav.Height);
        annotate.Bounds = picker;
        address.Bounds = new Rectangle(field.Left + Px(8), field.Top + (field.Height - address.PreferredHeight) / 2,
            Math.Max(1, field.Width - Px(16)), address.PreferredHeight);
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        DrawSurfaces(e.Graphics);
    }

    void DrawSurfaces(Graphics g)
    {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        DrawPill(g, nav, Surface);
        DrawPill(g, field, Surface);
        if (annotationAvailable) DrawPill(g, picker, annotate.Selected ? Color.FromArgb(31, 92, 186) : Surface);
        using (var line = new Pen(Color.FromArgb(76, 76, 76)))
            g.DrawLine(line, forward.Right, nav.Top + Px(8), forward.Right, nav.Bottom - Px(8));
    }

    static void DrawPill(Graphics g, Rectangle bounds, Color color)
    {
        if (bounds.Width < bounds.Height || bounds.Height < 2) return;
        int diameter = bounds.Height - 1;
        using (var path = new GraphicsPath())
        using (var fill = new SolidBrush(color))
        using (var edge = new Pen(Color.FromArgb(57, 57, 57)))
        {
            path.AddArc(bounds.X, bounds.Y, diameter, diameter, 90, 180);
            path.AddArc(bounds.Right - diameter - 1, bounds.Y, diameter, diameter, 270, 180);
            path.CloseFigure();
            g.FillPath(fill, path);
            g.DrawPath(edge, path);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) tips.Dispose();
        base.Dispose(disposing);
    }

    sealed class IconButton : Button
    {
        readonly PreviewToolbar toolbar;
        bool hovered;
        public bool Selected { get; set; }

        public IconButton(PreviewToolbar toolbar, string name)
        {
            this.toolbar = toolbar;
            AccessibleName = name;
            FlatStyle = FlatStyle.Flat;
            SetStyle(ControlStyles.Opaque | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hovered = true; Invalidate(); }
        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hovered = false; Invalidate(); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(toolbar.BackColor);
            var background = g.Save();
            g.TranslateTransform(-Left, -Top);
            toolbar.DrawSurfaces(g);
            g.Restore(background);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TranslateTransform(Width / 2f, Height / 2f);
            var zoom = Height / 30f;
            g.ScaleTransform(zoom, zoom);
            using (var pen = new Pen(Enabled ? Ink : Color.FromArgb(104, 104, 104), 1.5f))
            {
                pen.StartCap = pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                if (Enabled && (hovered || Focused))
                {
                    using (var hover = new SolidBrush(Color.FromArgb(25, Color.White)))
                        g.FillEllipse(hover, -10, -10, 20, 20);
                }
                switch (AccessibleName)
                {
                    case "Back": g.DrawLines(pen, new[] { new Point(2, -5), new Point(-3, 0), new Point(2, 5) }); break;
                    case "Forward": g.DrawLines(pen, new[] { new Point(-2, -5), new Point(3, 0), new Point(-2, 5) }); break;
                    case "Reload":
                        g.DrawArc(pen, -5, -5, 10, 10, -16, 285);
                        g.DrawLines(pen, new[] { new Point(-2, -8), new Point(1, -5), new Point(-2, -2) });
                        break;
                    default:
                        pen.DashStyle = DashStyle.Dash;
                        g.DrawRectangle(pen, -7, -7, 10, 10);
                        pen.DashStyle = DashStyle.Solid;
                        g.DrawLines(pen, new[] { new Point(-2, -4), new Point(6, -4), new Point(6, 0) });
                        g.DrawLines(pen, new[] { new Point(0, 7), new Point(-3, 7), new Point(-3, -1) });
                        g.DrawLines(pen, new[] { new Point(2, 7), new Point(1, 1), new Point(7, 4), new Point(4, 5), new Point(6, 8) });
                        break;
                }
            }
        }
    }
}
