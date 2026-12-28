using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Win32;
using Windows.Storage.Pickers;
using WinRT.Interop;

namespace TieFoxSetup;

public sealed partial class MainWindow : Window
{
    private bool _busy;
    private string DefaultDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Programs", "TieFox");
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\TieFox";

    public MainWindow()
    {
        InitializeComponent();
        SystemBackdrop = new Microsoft.UI.Xaml.Media.MicaBackdrop();
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(TitleBarArea);
        AppWindow.Resize(new Windows.Graphics.SizeInt32(680, 640));
        PathBox.Text = InstalledDir() ?? DefaultDir;
        var v = typeof(MainWindow).Assembly.GetName().Version;
        VersionText.Text = $"TieFox {v?.ToString(3)} をインストールします";
        if (InstalledDir() != null || Environment.GetCommandLineArgs().Contains("--uninstall"))
        {
            InstallButton.Content = "再インストール / 修復";
            UninstallButton.Visibility = Visibility.Visible;
            DefaultBrowserButton.Visibility = Visibility.Visible;
            Show(InfoBarSeverity.Informational, "インストール済みです", "修復、アンインストール、既定のブラウザ設定ができます。");
        }
        if (IsDummyPayload())
            Show(InfoBarSeverity.Error, "これはビルド検証用のダミーです",
                "ダミーペイロード入りのため、インストールはできません。公式のTieFox-Setupを使ってください。");
        else if (!HasPayload())
            Show(InfoBarSeverity.Warning, "ペイロードが含まれていません",
                "このセットアップにはTieFox本体（payload.zip）が入っていないため、インストールはできません。公式のTieFox-Setupを使ってください。");
    }

    // Embedded payload only: a sibling payload.zip must never be picked up
    // (dropping a file next to the setup must not swap the browser).
    private bool HasPayload() =>
        typeof(MainWindow).Assembly.GetManifestResourceStream("payload.zip") != null;

    private bool IsDummyPayload()
    {
        using var src = typeof(MainWindow).Assembly.GetManifestResourceStream("payload.zip");
        if (src == null) return false;
        using var zip = new ZipArchive(src, ZipArchiveMode.Read);
        return zip.Entries.Any(en => Path.GetFileName(en.FullName) == "README-DUMMY.txt");
    }

    private string? InstalledDir()
    {
        using var k = Registry.CurrentUser.OpenSubKey(UninstallKey);
        var loc = k?.GetValue("InstallLocation") as string;
        return !string.IsNullOrEmpty(loc) && Directory.Exists(loc) ? loc : null;
    }

    private void Show(InfoBarSeverity sev, string title, string msg)
    {
        StatusBar.Severity = sev; StatusBar.Title = title; StatusBar.Message = msg; StatusBar.IsOpen = true;
    }

    private async void OnBrowse(object sender, RoutedEventArgs e)
    {
        var picker = new FolderPicker { SuggestedStartLocation = PickerLocationId.ComputerFolder };
        picker.FileTypeFilter.Add("*");
        InitializeWithWindow.Initialize(picker, WindowNative.GetWindowHandle(this));
        var folder = await picker.PickSingleFolderAsync();
        if (folder != null) PathBox.Text = Path.Combine(folder.Path, "TieFox");
    }

    private void OnCancel(object sender, RoutedEventArgs e) { if (!_busy) Close(); }

    private void OnDefaultBrowser(object sender, RoutedEventArgs e) =>
        Process.Start(new ProcessStartInfo("ms-settings:defaultapps") { UseShellExecute = true });

    private async void OnInstall(object sender, RoutedEventArgs e)
    {
        if (_busy) return;
        var target = PathBox.Text.Trim();
        if (string.IsNullOrWhiteSpace(target)) { Show(InfoBarSeverity.Error, "インストール先が空です", "フォルダを指定してください。"); return; }
        if (!HasPayload() || IsDummyPayload()) { Show(InfoBarSeverity.Error, "インストールできません", "有効なペイロードが含まれていません（ダミーまたは欠落）。"); return; }
        var targetError = ValidateTarget(target);
        if (targetError != null) { Show(InfoBarSeverity.Error, "インストール先が不正です", targetError); return; }
        _busy = true; InstallButton.IsEnabled = false;
        Progress.Visibility = Visibility.Visible; Progress.IsIndeterminate = false;
        try
        {
            var exe = await Task.Run(() => Install(target, p =>
                DispatcherQueue.TryEnqueue(() => { Progress.Value = p; ProgressText.Text = $"展開中... {p}%"; })));
            RegisterUninstall(target, exe);
            if (DesktopToggle.IsOn) CreateShortcut(
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "TieFox.lnk"), exe);
            if (StartMenuToggle.IsOn)
            {
                var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs");
                Directory.CreateDirectory(dir);
                CreateShortcut(Path.Combine(dir, "TieFox.lnk"), exe);
            }
            Progress.Value = 100; ProgressText.Text = "完了";
            Show(InfoBarSeverity.Success, "インストールが完了しました", $"TieFoxを {target} にインストールしました。");
            DefaultBrowserButton.Visibility = Visibility.Visible;
            UninstallButton.Visibility = Visibility.Visible;
            if (LaunchToggle.IsOn)
                Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true, WorkingDirectory = target });
        }
        catch (Exception ex)
        {
            Show(InfoBarSeverity.Error, "インストールに失敗しました", ex.Message);
            ProgressText.Text = "";
        }
        finally { _busy = false; InstallButton.IsEnabled = true; }
    }

    private string? ValidateTarget(string target)
    {
        string full;
        try { full = Path.GetFullPath(target); } catch { return "パスとして解釈できません。"; }
        if (full.IndexOfAny(new[] { '"', '<', '>', '|', '*', '?' }) >= 0) return "使えない文字が含まれています。";
        var root = Path.GetPathRoot(full);
        if (string.Equals(full.TrimEnd(Path.DirectorySeparatorChar), root?.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
            return "ドライブのルートにはインストールできません。";
        foreach (var special in new[] {
            Environment.GetFolderPath(Environment.SpecialFolder.Windows),
            Environment.GetFolderPath(Environment.SpecialFolder.System),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) })
            if (!string.IsNullOrEmpty(special) &&
                string.Equals(full.TrimEnd(Path.DirectorySeparatorChar), special.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
                return "システム／プロファイルフォルダそのものにはインストールできません。サブフォルダを指定してください。";
        // Refuse a non-empty folder that is not an existing Fluent
        // TieFox install (manifest present), so we never take over
        // someone else's files. tiefox.exe/firefox.exe alone proves
        // nothing: an NSIS install has no manifest and its folder
        // must not be swapped away and deleted as "backup".
        if (Directory.Exists(full) && Directory.EnumerateFileSystemEntries(full).Any()
            && !File.Exists(Path.Combine(full, ManifestName)))
            return "既存のファイルがあるフォルダです。空のフォルダか、このセットアップでインストールしたTieFoxのフォルダを指定してください（NSIS版やFirefoxのフォルダは上書きできません）。";
        // No double installs: installing elsewhere would orphan the
        // existing install when the registry entry is overwritten.
        var existing = InstalledDir();
        if (existing != null &&
            !string.Equals(Path.GetFullPath(existing).TrimEnd(Path.DirectorySeparatorChar),
                           full.TrimEnd(Path.DirectorySeparatorChar),
                           StringComparison.OrdinalIgnoreCase))
            return $"既に {existing} にインストールされています。先にアンインストールするか、同じフォルダを指定して修復してください。";
        return null;
    }

    private const string ManifestName = ".tiefox-install-manifest.txt";

    private string Install(string target, Action<int> progress)
    {
        target = Path.GetFullPath(target);
        // Refuse while the installed browser is running (locked files would
        // leave a half-old/half-new mix).
        foreach (var name in new[] { "tiefox", "firefox" })
            foreach (var proc in Process.GetProcessesByName(name))
            {
                try
                {
                    var exePath = proc.MainModule?.FileName;
                    if (exePath != null && exePath.StartsWith(target + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("TieFoxが起動中です。閉じてからもう一度実行してください。");
                }
                catch (InvalidOperationException) { throw; }
                catch { /* cannot inspect other processes; extraction will fail loudly if locked */ }
            }
        var parent = Path.GetDirectoryName(target) ?? throw new InvalidDataException("インストール先が不正です。");
        Directory.CreateDirectory(parent);
        var staging = Path.Combine(parent, ".tiefox-staging-" + Guid.NewGuid().ToString("N"));
        var backup = Path.Combine(parent, ".tiefox-backup-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(staging);
            string exeName;
            var manifest = new List<string>();
            using (var src = typeof(MainWindow).Assembly.GetManifestResourceStream("payload.zip")
                   ?? throw new InvalidDataException("ペイロードが含まれていません。"))
            using (var zip = new ZipArchive(src, ZipArchiveMode.Read))
            {
                if (zip.Entries.Any(en => Path.GetFileName(en.FullName) == "README-DUMMY.txt"))
                    throw new InvalidDataException("ダミーペイロードのためインストールできません。");
                var exeEntry = zip.Entries.FirstOrDefault(en =>
                    Path.GetFileName(en.FullName).Equals("tiefox.exe", StringComparison.OrdinalIgnoreCase)
                    || Path.GetFileName(en.FullName).Equals("firefox.exe", StringComparison.OrdinalIgnoreCase))
                    ?? throw new InvalidDataException("payload.zip の中に tiefox.exe / firefox.exe が見つかりません。");
                exeName = Path.GetFileName(exeEntry.FullName);
                var prefix = exeEntry.FullName[..^exeName.Length];
                var entries = zip.Entries.Where(en => en.FullName.StartsWith(prefix) && en.Name.Length > 0).ToList();
                for (int i = 0; i < entries.Count; i++)
                {
                    var rel = entries[i].FullName[prefix.Length..].Replace('/', Path.DirectorySeparatorChar);
                    var dest = Path.GetFullPath(Path.Combine(staging, rel));
                    if (!dest.StartsWith(Path.GetFullPath(staging) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("不正なパスを含むペイロードです: " + rel);
                    Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
                    entries[i].ExtractToFile(dest, overwrite: true);
                    manifest.Add(rel);
                    progress((i + 1) * 100 / Math.Max(1, entries.Count));
                }
            }
            File.WriteAllLines(Path.Combine(staging, ManifestName), manifest);
            // Swap staging into place; roll back on failure.
            var hadOld = Directory.Exists(target);
            if (hadOld) Directory.Move(target, backup);
            try { Directory.Move(staging, target); }
            catch { if (hadOld && !Directory.Exists(target)) Directory.Move(backup, target); throw; }
            if (hadOld) { try { Directory.Delete(backup, recursive: true); } catch { /* leftover backup dir is harmless */ } }
            return Path.Combine(target, exeName);
        }
        finally
        {
            try { if (Directory.Exists(staging)) Directory.Delete(staging, recursive: true); } catch { }
        }
    }

    private void RegisterUninstall(string target, string exe)
    {
        using var k = Registry.CurrentUser.CreateSubKey(UninstallKey);
        var v = typeof(MainWindow).Assembly.GetName().Version?.ToString(3) ?? "0.1.0";
        k.SetValue("DisplayName", "TieFox");
        k.SetValue("DisplayVersion", v);
        k.SetValue("Publisher", "seasea1010");
        k.SetValue("InstallLocation", target);
        k.SetValue("DisplayIcon", exe);
        k.SetValue("URLInfoAbout", "https://tiefox.pages.dev/");
        var self = Environment.ProcessPath ?? exe;
        k.SetValue("UninstallString", $"\"{self}\" --uninstall");
        k.SetValue("NoModify", 1, RegistryValueKind.DWord);
        k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        // Copy setup into install dir so uninstall survives deleting the download.
        RegisterCapabilities(exe);
        try { File.Copy(self, Path.Combine(target, "TieFoxSetup.exe"), overwrite: true);
              k.SetValue("UninstallString", $"\"{Path.Combine(target, "TieFoxSetup.exe")}\" --uninstall"); } catch { }
    }

    // HKCU capabilities so Windows Settings > Default apps can list TieFox.
    private static void RegisterCapabilities(string exe)
    {
        using (var cap = Registry.CurrentUser.CreateSubKey(@"Software\TieFox\Capabilities"))
        {
            cap.SetValue("ApplicationName", "TieFox");
            cap.SetValue("ApplicationDescription", "TieFox web browser");
            cap.SetValue("ApplicationIcon", exe + ",0");
            using var url = cap.CreateSubKey("URLAssociations");
            url.SetValue("http", "TieFoxHTML");
            url.SetValue("https", "TieFoxHTML");
            using var file = cap.CreateSubKey("FileAssociations");
            file.SetValue(".html", "TieFoxHTML");
            file.SetValue(".htm", "TieFoxHTML");
        }
        using (var prog = Registry.CurrentUser.CreateSubKey(@"Software\Classes\TieFoxHTML"))
        {
            prog.SetValue("", "TieFox HTML Document");
            using var cmd = prog.CreateSubKey(@"shell\open\command");
            cmd.SetValue("", $"\"{exe}\" -osint -url \"%1\"");
            using var icon = prog.CreateSubKey("DefaultIcon");
            icon.SetValue("", exe + ",0");
        }
        using var reg = Registry.CurrentUser.CreateSubKey(@"Software\RegisteredApplications");
        reg.SetValue("TieFox", @"Software\TieFox\Capabilities");
    }

    private static void CreateShortcut(string lnk, string exe)
    {
        var shellType = Type.GetTypeFromProgID("WScript.Shell")!;
        dynamic shell = Activator.CreateInstance(shellType)!;
        dynamic sc = shell.CreateShortcut(lnk);
        sc.TargetPath = exe;
        sc.WorkingDirectory = Path.GetDirectoryName(exe);
        sc.IconLocation = exe;
        sc.Description = "TieFox";
        sc.Save();
    }

    private static void ScheduleSelfDelete(string dir)
    {
        try
        {
            var self = Environment.ProcessPath;
            if (self == null) return;
            var cmd = $"/c ping 127.0.0.1 -n 3 > nul & del /f /q \"{self}\" & rmdir \"{dir}\"";
            Process.Start(new ProcessStartInfo("cmd.exe", cmd)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WorkingDirectory = Path.GetTempPath(),
            });
        }
        catch { /* leftover setup exe is harmless; user was told */ }
    }

    private async void OnUninstall(object sender, RoutedEventArgs e)
    {
        // Only ever uninstall the directory recorded in the registry, never
        // whatever happens to be typed in the path box.
        var dir = InstalledDir();
        if (dir == null) { Show(InfoBarSeverity.Error, "アンインストールできません", "インストール情報が見つかりません。"); return; }
        var manifestPath = Path.Combine(dir, ManifestName);
        if (!File.Exists(manifestPath))
        { Show(InfoBarSeverity.Error, "アンインストールできません", "インストールマニフェストが無いため、安全のため自動削除しません。フォルダを手動で確認してください: " + dir); return; }
        var dlg = new ContentDialog
        {
            Title = "TieFoxをアンインストールしますか？",
            Content = $"{dir} にインストールしたファイルとショートカットを削除します。プロファイル（ブックマーク等）と、インストール後に追加されたファイルは残ります。",
            PrimaryButtonText = "アンインストール", CloseButtonText = "キャンセル",
            DefaultButton = ContentDialogButton.Close, XamlRoot = Content.XamlRoot,
        };
        if (await dlg.ShowAsync() != ContentDialogResult.Primary) return;
        try
        {
            // Refuse while the browser is running from this dir.
            foreach (var proc in Process.GetProcessesByName("tiefox"))
            {
                try
                {
                    var exePath = proc.MainModule?.FileName;
                    if (exePath != null && exePath.StartsWith(Path.GetFullPath(dir) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    { Show(InfoBarSeverity.Error, "アンインストールできません", "TieFoxが起動中です。閉じてからもう一度実行してください。"); return; }
                }
                catch { }
            }
            // Delete files FIRST and registry entries LAST: if file
            // deletion fails, the uninstall entry must survive so the
            // user can retry instead of being left with orphan files
            // and no uninstaller.
            // Delete exactly the files we installed (manifest), nothing else.
            var fullDir = Path.GetFullPath(dir);
            var failedDeletes = 0;
            foreach (var rel in File.ReadAllLines(manifestPath))
            {
                if (string.IsNullOrWhiteSpace(rel)) continue;
                var dest = Path.GetFullPath(Path.Combine(fullDir, rel));
                if (!dest.StartsWith(fullDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) continue;
                try { if (File.Exists(dest)) File.Delete(dest); }
                catch { failedDeletes++; }
                if (File.Exists(dest)) failedDeletes++;
            }
            if (failedDeletes == 0)
            {
                try { File.Delete(manifestPath); } catch { failedDeletes++; }
            }
            // Remove now-empty directories bottom-up; unknown files keep theirs.
            foreach (var sub in Directory.EnumerateDirectories(fullDir, "*", SearchOption.AllDirectories)
                         .OrderByDescending(d => d.Length))
                try { Directory.Delete(sub, recursive: false); } catch { }
            // Registry/shortcuts only after every file is gone; a
            // locked file keeps the uninstall entry for retry.
            if (failedDeletes == 0)
            {
                foreach (var lnk in new[] {
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "TieFox.lnk"),
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs", "TieFox.lnk") })
                    if (File.Exists(lnk)) File.Delete(lnk);
                Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, throwOnMissingSubKey: false);
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\TieFox", throwOnMissingSubKey: false);
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\TieFoxHTML", throwOnMissingSubKey: false);
                using (var reg = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", writable: true))
                    reg?.DeleteValue("TieFox", throwOnMissingValue: false);
            }
            var selfInDir = Environment.ProcessPath != null &&
                Environment.ProcessPath.StartsWith(fullDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
            var remaining = Directory.Exists(fullDir) ? Directory.EnumerateFileSystemEntries(fullDir).ToList() : new List<string>();
            if (!selfInDir && remaining.Count == 0)
            {
                try { Directory.Delete(fullDir, recursive: false); } catch { }
                Show(InfoBarSeverity.Success, "アンインストールしました", "TieFoxを削除しました。");
            }
            else if (selfInDir && remaining.Count == 1 &&
                     string.Equals(Path.GetFileName(remaining[0]), "TieFoxSetup.exe", StringComparison.OrdinalIgnoreCase))
            {
                // Only our own setup copy remains: schedule its
                // deletion after this process exits.
                ScheduleSelfDelete(fullDir);
                Show(InfoBarSeverity.Success, "アンインストールしました",
                    "TieFoxを削除しました。セットアップ自身も終了後に削除されます。");
            }
            else
            {
                // Unknown files remain; tell the user exactly what is
                // left instead of force-deleting it.
                Show(InfoBarSeverity.Warning, "アンインストールしました（一部残っています）",
                    "次の項目は削除せず残しました。不要なら手動で削除してください: " + string.Join(", ", remaining.Select(Path.GetFileName)));
            }
            UninstallButton.Visibility = Visibility.Collapsed;
        }
        catch (Exception ex) { Show(InfoBarSeverity.Error, "アンインストールに失敗しました", ex.Message); }
    }
}
