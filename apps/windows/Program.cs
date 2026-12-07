using System.Diagnostics;
using System.Reflection;
using System.Text;
using System.Drawing;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new NodeForm());
    }
}

internal sealed class NodeForm : Form
{
    private readonly TextBox log = new() { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill, BackColor = Color.FromArgb(20, 27, 38), ForeColor = Color.WhiteSmoke, Font = new Font("Consolas", 10) };
    private readonly FlowLayoutPanel controls = new() { AutoSize = true, Dock = DockStyle.Fill, WrapContents = true };
    private bool busy;
    private Process? live;
    public NodeForm()
    {
        Text = "GENESIS Node · Desktop Preview";
        MinimumSize = new Size(690, 500); Size = new Size(790, 580);
        BackColor = Color.FromArgb(12, 17, 26); ForeColor = Color.WhiteSmoke;
        Font = new Font("Segoe UI", 11); StartPosition = FormStartPosition.CenterScreen;
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(22), ColumnCount = 1, RowCount = 5 };
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var heading = new Label { Text = "GENESIS / NODE", Font = new Font("Segoe UI", 25, FontStyle.Bold), ForeColor = Color.FromArgb(115, 233, 186), AutoSize = true };
        layout.Controls.Add(heading);
        layout.Controls.Add(new Label { Text = "V4 TESTNET  •  READ-ONLY  •  ENGINE v0.1.2-alpha\nRequires WSL Ubuntu and Node.js 26.13+. Setup is not automatic.\nUses an isolated local ledger, not your production node.", AutoSize = true, Padding = new Padding(0, 6, 0, 12) });
        ButtonOf("Setup guide", () => OpenUrl("https://github.com/Sardor00/genesis-node/tree/apps-preview/apps"));
        ButtonOf("Install engine", async () => await Execute("install.sh", null));
        ButtonOf("Check engine", async () => await Execute("run.sh", "check"));
        ButtonOf("Sync once", async () => await Execute("run.sh", "once"));
        ButtonOf("Run continuously", StartLive);
        layout.Controls.Add(controls);
        layout.Controls.Add(log);
        layout.Controls.Add(new Label { Text = "Continuous mode opens a WSL console. Stop there with Ctrl+C. No mining or wallet.", AutoSize = true, Padding = new Padding(0, 10, 0, 0) });
        Controls.Add(layout);
        log.Text = "Ready. Set up WSL and Node.js first, then install the engine.\r\n";
        FormClosing += (_, e) => { if (busy) { e.Cancel = true; MessageBox.Show("The command is still running. Allow it to finish before closing. Continuous mode has its own console."); } };
    }
    private void ButtonOf(string title, Action action)
    {
        var b = new Button { Text = title, AutoSize = true, Padding = new Padding(7), Margin = new Padding(0, 0, 8, 10), FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(34, 49, 59), ForeColor = Color.WhiteSmoke };
        b.Click += (_, _) => action(); controls.Controls.Add(b);
    }
    private static string Script(string name)
    {
        using var reader = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream(name) ?? throw new InvalidOperationException("Missing script"));
        return reader.ReadToEnd().Replace("\r\n", "\n");
    }
    private static ProcessStartInfo Command(string file, string? mode, bool redirected)
    {
        var p = new ProcessStartInfo("wsl.exe") { UseShellExecute = false, CreateNoWindow = redirected, RedirectStandardOutput = redirected, RedirectStandardError = redirected, StandardOutputEncoding = redirected ? Encoding.UTF8 : null, StandardErrorEncoding = redirected ? Encoding.UTF8 : null };
        // WSL default distribution, explicit bash and argument array (no Windows shell).
        foreach (var x in new[] { "--exec", "bash", "-c", Script(file), "genesis-app" }) p.ArgumentList.Add(x);
        if (mode != null) p.ArgumentList.Add(mode);
        return p;
    }
    private void Write(string s)
    {
        if (IsDisposed || !IsHandleCreated) return;
        if (InvokeRequired) { BeginInvoke(new Action(() => Write(s))); return; }
        if (log.TextLength > 100000) { log.Text = log.Text.Substring(log.TextLength - 60000); }
        log.AppendText(s);
    }
    private async Task Execute(string file, string? mode)
    {
        if (busy || (live != null && !live.HasExited)) { Write("Stop the active console or wait for the current operation.\r\n"); return; }
        busy = true; controls.Enabled = false;
        try
        {
            Write("\r\nStarting " + (mode ?? "installation") + "…\r\n");
            using var p = new Process { StartInfo = Command(file, mode, true) };
            p.OutputDataReceived += (_, e) => { if (e.Data != null) Write(e.Data + "\r\n"); };
            p.ErrorDataReceived += (_, e) => { if (e.Data != null) Write(e.Data + "\r\n"); };
            p.Start(); p.BeginOutputReadLine(); p.BeginErrorReadLine();
            await p.WaitForExitAsync(); p.WaitForExit();
            Write("Exit code: " + p.ExitCode + "\r\n");
        }
        catch (Exception ex) { Write("Failed: " + ex.Message + "\r\n"); }
        finally { busy = false; controls.Enabled = true; }
    }
    private void StartLive()
    {
        if (busy || (live != null && !live.HasExited)) { Write("A command is already running.\r\n"); return; }
        try
        {
            live?.Dispose(); live = Process.Start(Command("run.sh", "continuous", false));
            Write("WSL console requested. Inspect its actual sync output. Stop with Ctrl+C in that console.\r\n");
        }
        catch (Exception ex) { Write("Failed: " + ex.Message + "\r\n"); }
    }
    private void OpenUrl(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch (Exception ex) { Write(ex.Message + "\r\n"); }
    }
}
