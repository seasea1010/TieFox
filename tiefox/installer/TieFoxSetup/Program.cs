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
                Console.WriteLine(s == null ? "payload: none" : $"payload: {s.Length} bytes");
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
