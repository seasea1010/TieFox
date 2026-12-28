using System;
using System.IO;
using Microsoft.UI.Xaml;

namespace TieFoxSetup;

public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        // Self-delete helper: a temp copy of this setup waits for the
        // uninstall window process to exit, then deletes the setup
        // copy left in the install dir and the dir itself if empty.
        // No shell is involved, so paths with spaces/%/quotes cannot
        // be reinterpreted, and there is no fixed-delay race.
        if (args.Length == 3 && args[0] == "--self-delete-cleanup"
            && int.TryParse(args[1], out var parentPid))
        {
            return SelfDeleteCleanup(parentPid, args[2]);
        }
        foreach (var a in args)
        {
            if (a == "--selftest" || a == "--version")
            {
                var v = typeof(Program).Assembly.GetName().Version;
                Console.WriteLine($"TieFox Setup {v}");
                using var s = typeof(Program).Assembly.GetManifestResourceStream("payload.zip");
                if (s == null) { Console.WriteLine("payload: none"); return 3; }
                using var zip = new System.IO.Compression.ZipArchive(s, System.IO.Compression.ZipArchiveMode.Read);
                foreach (var en in zip.Entries)
                    if (System.IO.Path.GetFileName(en.FullName) == "README-DUMMY.txt")
                    { Console.WriteLine("payload: DUMMY (build verification only, not distributable)"); return 2; }
                Console.WriteLine($"payload: {s.Length} bytes");
                return 0;
            }
        }
        WinRT.ComWrappersSupport.InitializeComWrappers();
        Application.Start(p =>
        {
            var ctx = new Microsoft.UI.Dispatching.DispatcherQueueSynchronizationContext(
                Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread());
            System.Threading.SynchronizationContext.SetSynchronizationContext(ctx);
            new App();
        });
        return 0;
    }

    private const int MoveFileDelayUntilReboot = 0x4;

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    private static extern bool MoveFileEx(string existingFileName, string? newFileName, int flags);

    private static int SelfDeleteCleanup(int parentPid, string dir)
    {
        try
        {
            // Only ever delete TieFoxSetup.exe directly inside a
            // non-root directory, and only remove that directory if
            // it ends up empty. Anything else is refused.
            var fullDir = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar);
            var root = Path.GetPathRoot(fullDir)?.TrimEnd(Path.DirectorySeparatorChar);
            if (string.Equals(fullDir, root, StringComparison.OrdinalIgnoreCase)) return 1;
            if (Directory.Exists(fullDir) &&
                (new DirectoryInfo(fullDir).Attributes & FileAttributes.ReparsePoint) != 0) return 1;
            try
            {
                using var parent = System.Diagnostics.Process.GetProcessById(parentPid);
                parent.WaitForExit(120000);
            }
            catch { /* parent already gone */ }
            var setupCopy = Path.Combine(fullDir, "TieFoxSetup.exe");
            for (var attempt = 0; attempt < 30 && File.Exists(setupCopy); attempt++)
            {
                try { File.Delete(setupCopy); }
                catch { System.Threading.Thread.Sleep(500); }
            }
            if (File.Exists(setupCopy)) return 1;
            // Remove the install dir only if it is now empty; unknown
            // files the user added are never force-deleted here.
            try { Directory.Delete(fullDir, recursive: false); } catch { }
            // This helper is itself a temp copy; a running exe cannot
            // delete itself, so leaving it (and its temp folder)
            // behind was residue from every uninstall. Queue both
            // for deletion at next reboot instead. Only do this for
            // the exact shape ScheduleSelfDelete creates
            // (%TEMP%\tiefox-setup-<guid>\TieFoxSetup.exe).
            try
            {
                var self = Environment.ProcessPath;
                var selfDir = self == null ? null : Path.GetDirectoryName(self);
                var tempRoot = Path.GetTempPath().TrimEnd(Path.DirectorySeparatorChar);
                if (self != null && selfDir != null
                    && string.Equals(Path.GetFileName(self), "TieFoxSetup.exe", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(Path.GetDirectoryName(selfDir), tempRoot, StringComparison.OrdinalIgnoreCase)
                    && Path.GetFileName(selfDir).StartsWith("tiefox-setup-", StringComparison.OrdinalIgnoreCase))
                {
                    MoveFileEx(self, null, MoveFileDelayUntilReboot);
                    MoveFileEx(selfDir, null, MoveFileDelayUntilReboot);
                }
            }
            catch { /* residue in %TEMP% is harmless if this fails */ }
            return 0;
        }
        catch { return 1; }
    }
}
