using System;
using System.Buffers.Binary;
using System.IO;
using System.Text;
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
                using var s = Payload.Open();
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

// The browser payload (payload.zip) is appended to the published
// single-file exe as an overlay by the build workflows
// (tiefox/installer/append-payload.ps1), NOT embedded in the
// assembly. IncludeAllContentForSelfExtract (required for WinUI
// single-file) extracts the whole bundle to %TEMP% on the first
// launch of each version; with the payload embedded, that meant
// writing the entire browser-sized zip (inside TieFoxSetup.dll)
// to temp before the window could appear. As an overlay it is
// outside the bundle, is never extracted, and is only read when
// an install actually runs.
//
// Overlay layout, appended after the single-file bundle:
//   [payload.zip bytes][magic "TFXPAY01" 8 bytes][int64 LE length]
// Authenticode signing appends its certificate table after that
// (possibly with alignment padding in between), so the footer is
// located via the PE certificate-table offset, with a bounded
// backward scan as fallback. A payload embedded as an assembly
// resource (local/dev publishes only) is still honoured when no
// overlay is present. A sibling payload.zip next to the setup is
// never read: dropping a file beside the setup must not swap the
// browser.
public static class Payload
{
    private static readonly byte[] Magic = Encoding.ASCII.GetBytes("TFXPAY01");
    private const int FooterSize = 16; // magic + int64 length

    public static Stream? Open()
    {
        try
        {
            var exe = Environment.ProcessPath;
            if (exe != null && File.Exists(exe))
            {
                var fs = new FileStream(exe, FileMode.Open, FileAccess.Read,
                    FileShare.ReadWrite | FileShare.Delete);
                try
                {
                    if (TryLocate(fs, out var start, out var length))
                        return new SubStream(fs, start, length);
                }
                catch { /* fall through to the embedded fallback */ }
                fs.Dispose();
            }
        }
        catch { /* fall through to the embedded fallback */ }
        return typeof(Program).Assembly.GetManifestResourceStream("payload.zip");
    }

    private static bool TryLocate(FileStream fs, out long start, out long length)
    {
        start = 0; length = 0;
        var contentEnd = PeContentEnd(fs) ?? fs.Length;
        // Exact footer position, allowing for the alignment padding
        // signtool may insert before the certificate table.
        for (var pad = 0; pad <= 8; pad++)
            if (TryFooterAt(fs, contentEnd - pad - FooterSize, out start, out length))
                return true;
        // Fallback: bounded backward scan for the magic. Every
        // candidate is validated (length in range, zip signature at
        // the payload start), so a magic-shaped byte sequence inside
        // the compressed payload cannot produce a false hit that
        // also passes validation in practice; if it somehow did,
        // ZipArchive would reject the stream and the install fails
        // loudly instead of extracting the wrong thing.
        var window = (int)Math.Min(fs.Length, 4L * 1024 * 1024);
        var buf = new byte[window];
        fs.Position = fs.Length - window;
        var read = 0;
        while (read < window)
        {
            var n = fs.Read(buf, read, window - read);
            if (n == 0) break;
            read += n;
        }
        for (var i = read - FooterSize; i >= 0; i--)
        {
            var match = true;
            for (var j = 0; j < Magic.Length; j++)
                if (buf[i + j] != Magic[j]) { match = false; break; }
            if (!match) continue;
            var footerPos = fs.Length - window + i;
            if (TryFooterAt(fs, footerPos, out start, out length))
                return true;
        }
        return false;
    }

    private static bool TryFooterAt(FileStream fs, long footerPos,
        out long start, out long length)
    {
        start = 0; length = 0;
        if (footerPos < 0 || footerPos + FooterSize > fs.Length) return false;
        Span<byte> footer = stackalloc byte[FooterSize];
        fs.Position = footerPos;
        try { fs.ReadExactly(footer); } catch { return false; }
        if (!footer[..Magic.Length].SequenceEqual(Magic)) return false;
        length = BinaryPrimitives.ReadInt64LittleEndian(footer[Magic.Length..]);
        if (length <= 0) return false;
        start = footerPos - length;
        if (start < 0) return false;
        // The payload must start with a zip local-file (or empty
        // archive) signature.
        Span<byte> sig = stackalloc byte[4];
        fs.Position = start;
        try { fs.ReadExactly(sig); } catch { return false; }
        return sig[0] == (byte)'P' && sig[1] == (byte)'K'
            && ((sig[2] == 3 && sig[3] == 4) || (sig[2] == 5 && sig[3] == 6));
    }

    // End of the signed content: the Authenticode certificate table
    // offset when present, otherwise the file length. Returns null
    // when the PE headers cannot be parsed.
    private static long? PeContentEnd(FileStream fs)
    {
        try
        {
            Span<byte> buf = stackalloc byte[8];
            if (fs.Length < 0x40) return null;
            fs.Position = 0x3C;
            fs.ReadExactly(buf[..4]);
            var peOffset = BinaryPrimitives.ReadInt32LittleEndian(buf[..4]);
            if (peOffset <= 0 || peOffset + 24 > fs.Length) return null;
            fs.Position = peOffset;
            fs.ReadExactly(buf[..4]);
            if (buf[0] != (byte)'P' || buf[1] != (byte)'E' || buf[2] != 0 || buf[3] != 0)
                return null;
            var optionalHeader = peOffset + 4 + 20;
            fs.Position = optionalHeader;
            fs.ReadExactly(buf[..2]);
            var magic = BinaryPrimitives.ReadUInt16LittleEndian(buf[..2]);
            // Data directories follow the fixed optional-header
            // fields: 112 bytes for PE32+, 96 for PE32. The
            // certificate table is directory index 4; unlike the
            // others its address is a file offset, not an RVA.
            var dirs = magic == 0x20B ? optionalHeader + 112
                     : magic == 0x10B ? optionalHeader + 96
                     : -1;
            if (dirs < 0) return null;
            fs.Position = dirs + 4 * 8;
            fs.ReadExactly(buf);
            var certOffset = BinaryPrimitives.ReadUInt32LittleEndian(buf[..4]);
            var certSize = BinaryPrimitives.ReadUInt32LittleEndian(buf[4..]);
            if (certOffset > 0 && certSize > 0 && certOffset <= fs.Length)
                return certOffset;
            return fs.Length;
        }
        catch { return null; }
    }

    // Seekable read-only view over [start, start+length) of the exe
    // file, so ZipArchive sees exactly the payload zip and nothing
    // before or after it.
    private sealed class SubStream : Stream
    {
        private readonly FileStream _inner;
        private readonly long _start;
        private readonly long _length;
        private long _pos;

        public SubStream(FileStream inner, long start, long length)
        {
            _inner = inner; _start = start; _length = length;
        }

        public override bool CanRead => true;
        public override bool CanSeek => true;
        public override bool CanWrite => false;
        public override long Length => _length;
        public override long Position
        {
            get => _pos;
            set => _pos = Math.Clamp(value, 0, _length);
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            var remaining = _length - _pos;
            if (remaining <= 0) return 0;
            count = (int)Math.Min(count, remaining);
            _inner.Position = _start + _pos;
            var n = _inner.Read(buffer, offset, count);
            _pos += n;
            return n;
        }

        public override int Read(Span<byte> buffer)
        {
            var remaining = _length - _pos;
            if (remaining <= 0) return 0;
            if (buffer.Length > remaining) buffer = buffer[..(int)remaining];
            _inner.Position = _start + _pos;
            var n = _inner.Read(buffer);
            _pos += n;
            return n;
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            var target = origin switch
            {
                SeekOrigin.Begin => offset,
                SeekOrigin.Current => _pos + offset,
                SeekOrigin.End => _length + offset,
                _ => throw new ArgumentOutOfRangeException(nameof(origin)),
            };
            Position = target;
            return _pos;
        }

        public override void Flush() { }
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) =>
            throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing) _inner.Dispose();
            base.Dispose(disposing);
        }
    }
}
