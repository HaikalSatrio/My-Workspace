// Peluncur Workspace: menjalankan desktop.mjs dengan Node tanpa jendela konsol.
using System;
using System.Diagnostics;
using System.IO;

using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("Workspace")]
[assembly: System.Reflection.AssemblyProduct("Workspace")]
[assembly: System.Reflection.AssemblyVersion("1.0.1.0")]

static class Launcher
{
    const string Title = "Workspace";

    [STAThread]
    static int Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.Combine(dir, "desktop.mjs");
        if (!File.Exists(script))
            return Fail("desktop.mjs tidak ditemukan di samping Workspace.exe.\n" +
                        "Simpan Workspace.exe di folder aplikasi bersama file lainnya.");

        string node = FindNode();
        if (node == null)
            return Fail("Node.js tidak ditemukan. Instal Node.js 24 dari https://nodejs.org lalu coba lagi.");

        string data = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Astra");
        Directory.CreateDirectory(data);
        string log = Path.Combine(data, "workspace-" + Guid.NewGuid().ToString("N") + ".log");
        string project = args.Length > 0 ? args[0] : "";
        if (project.IndexOf('"') >= 0) return Fail("Lokasi proyek tidak valid.");
        if (project.Length > 0) {
            try { project = Path.GetFullPath(project); }
            catch (Exception e) { return Fail(e.Message); }
            if (project.EndsWith("\\")) project += ".";
        }
        var psi = new ProcessStartInfo
        {
            FileName = node,
            Arguments = "--require \"" + Path.Combine(dir, "launcher", "startup.cjs") +
                        "\" \"" + script + "\" \"" + project + "\"",
            WorkingDirectory = dir,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        psi.EnvironmentVariables["WORKSPACE_ERROR_LOG"] = log;
        string gh = Path.Combine(dir, "github", "bin");
        psi.EnvironmentVariables["PATH"] = gh + ";" + Environment.GetEnvironmentVariable("PATH");

        Process p;
        try { p = Process.Start(psi); }
        catch (Exception e) { return Fail("Gagal menjalankan Node.js: " + e.Message); }

        // Tunggu sebentar: jika Node langsung berhenti, tampilkan alasannya.
        if (p.WaitForExit(6000) && p.ExitCode != 0)
        {
            string text = "";
            try { text = File.ReadAllText(log); } catch { }
            if (text.Length > 1500) text = text.Substring(text.Length - 1500);
            if (String.IsNullOrWhiteSpace(text))
                text = "Node.js berhenti dengan kode " + p.ExitCode + ".\n" + node;
            return Fail("Workspace gagal dimulai.\n\n" + text.Trim() + (File.Exists(log) ? "\n\nLog: " + log : ""));
        }
        return 0;
    }

    static string FindNode()
    {
        string path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string part in path.Split(';'))
        {
            try
            {
                string f = Path.Combine(part.Trim().Trim('"'), "node.exe");
                if (part.Trim().Length > 0 && File.Exists(f)) return f;
            }
            catch { }
        }
        foreach (string root in new[] {
            Environment.GetEnvironmentVariable("ProgramFiles"),
            Environment.GetEnvironmentVariable("ProgramFiles(x86)"),
            Environment.GetEnvironmentVariable("LOCALAPPDATA") + "\\Programs" })
        {
            if (string.IsNullOrEmpty(root)) continue;
            string f = Path.Combine(root, "nodejs", "node.exe");
            if (File.Exists(f)) return f;
        }
        return null;
    }

    static int Fail(string message)
    {
        MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        return 1;
    }
}
