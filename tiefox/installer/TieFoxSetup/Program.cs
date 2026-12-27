using System;
using System.IO;
using Microsoft.UI.Xaml;

namespace TieFoxSetup;

public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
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
}
