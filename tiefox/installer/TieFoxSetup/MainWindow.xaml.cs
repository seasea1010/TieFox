using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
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
        if (!HasPayload())
            Show(InfoBarSeverity.Warning, "ペイロードが含まれていません",
                "このセットアップにはTieFox本体（payload.zip）が入っていないため、インストールはできません。公式のTieFox-Setupを使ってください。");
    }

    private bool HasPayload() =>
        typeof(MainWindow).Assembly.GetManifestResourceStream("payload.zip") != null
        || File.Exists(Path.Combine(AppContext.BaseDirectory, "payload.zip"));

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
        if (!HasPayload()) { Show(InfoBarSeverity.Error, "インストールできません", "ペイロード（payload.zip）が含まれていません。"); return; }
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

    private string Install(string target, Action<int> progress)
    {
        Directory.CreateDirectory(target);
        Stream src = typeof(MainWindow).Assembly.GetManifestResourceStream("payload.zip")
            ?? File.OpenRead(Path.Combine(AppContext.BaseDirectory, "payload.zip"));
        using (src)
        using (var zip = new ZipArchive(src, ZipArchiveMode.Read))
        {
            // Find the folder inside the zip that contains the browser exe, flatten it.
            var exeEntry = zip.Entries.FirstOrDefault(en =>
                Path.GetFileName(en.FullName).Equals("tiefox.exe", StringComparison.OrdinalIgnoreCase)
                || Path.GetFileName(en.FullName).Equals("firefox.exe", StringComparison.OrdinalIgnoreCase))
                ?? throw new InvalidDataException("payload.zip の中に tiefox.exe / firefox.exe が見つかりません。");
            var prefix = exeEntry.FullName[..^Path.GetFileName(exeEntry.FullName).Length];
            var entries = zip.Entries.Where(en => en.FullName.StartsWith(prefix) && en.Name.Length > 0).ToList();
            for (int i = 0; i < entries.Count; i++)
            {
                var rel = entries[i].FullName[prefix.Length..].Replace('/', Path.DirectorySeparatorChar);
                var dest = Path.GetFullPath(Path.Combine(target, rel));
                if (!dest.StartsWith(Path.GetFullPath(target) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("不正なパスを含むペイロードです: " + rel);
                Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
                entries[i].ExtractToFile(dest, overwrite: true);
                progress((i + 1) * 100 / Math.Max(1, entries.Count));
            }
            return Path.Combine(target, Path.GetFileName(exeEntry.FullName));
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
        try { File.Copy(self, Path.Combine(target, "TieFoxSetup.exe"), overwrite: true);
              k.SetValue("UninstallString", $"\"{Path.Combine(target, "TieFoxSetup.exe")}\" --uninstall"); } catch { }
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

    private async void OnUninstall(object sender, RoutedEventArgs e)
    {
        var dir = InstalledDir() ?? PathBox.Text.Trim();
        var dlg = new ContentDialog
        {
            Title = "TieFoxをアンインストールしますか？",
            Content = $"{dir} のファイルとショートカットを削除します。プロファイル（ブックマーク等）は残ります。",
            PrimaryButtonText = "アンインストール", CloseButtonText = "キャンセル",
            DefaultButton = ContentDialogButton.Close, XamlRoot = Content.XamlRoot,
        };
        if (await dlg.ShowAsync() != ContentDialogResult.Primary) return;
        try
        {
            foreach (var lnk in new[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "TieFox.lnk"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs", "TieFox.lnk") })
                if (File.Exists(lnk)) File.Delete(lnk);
            Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, throwOnMissingSubKey: false);
            // Delete install dir via a detached cmd so our own exe inside it can go too.
            Process.Start(new ProcessStartInfo("cmd.exe",
                $"/c timeout /t 2 /nobreak >nul & rmdir /s /q \"{dir}\"")
                { UseShellExecute = false, CreateNoWindow = true });
            Show(InfoBarSeverity.Success, "アンインストールしました", "TieFoxを削除しました。");
            UninstallButton.Visibility = Visibility.Collapsed;
        }
        catch (Exception ex) { Show(InfoBarSeverity.Error, "アンインストールに失敗しました", ex.Message); }
    }
}
