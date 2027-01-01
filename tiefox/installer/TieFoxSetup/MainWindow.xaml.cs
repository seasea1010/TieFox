using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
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
    private bool _completed;
    private string? _installedExe;
    private string? _installedDir;
    private bool _autoUninstallStarted;
    // What this run of the setup is, decided by comparing the
    // existing install (registry InstallLocation/DisplayVersion,
    // falling back to the installed exe's file version) with this
    // setup's version. The whole screen -- heading, version line,
    // primary button, progress/completion wording -- follows the
    // mode, so updating an existing install never presents as a
    // fresh install or a plain reinstall.
    private enum SetupMode { Fresh, Update, SameVersion, Downgrade, Repair }
    private SetupMode _mode = SetupMode.Fresh;
    private string? _existingDir;
    private Version? _existingVersion;
    private bool _pathLocked;
    private bool _uninstallMode;
    private enum PayloadState { Unknown, Ok, Dummy, Missing, Corrupt }
    private PayloadState _payloadState = PayloadState.Unknown;
    private readonly object _payloadLock = new();
    private Version SetupVersion =>
        NormalizeVersion(typeof(MainWindow).Assembly.GetName().Version) ?? new Version(0, 1, 0);
    private string SetupVersionText => SetupVersion.ToString(3);
    private string ModeNoun => _mode switch
    {
        SetupMode.Update => "更新",
        SetupMode.SameVersion => "再インストール",
        SetupMode.Downgrade => "ダウングレード",
        SetupMode.Repair => "再インストール",
        _ => "インストール",
    };
    private string ModeButtonText => _mode switch
    {
        SetupMode.Update => "更新する",
        SetupMode.SameVersion => "再インストール / 修復",
        SetupMode.Downgrade => "ダウングレードする",
        SetupMode.Repair => "再インストール / 修復",
        _ => "インストール",
    };
    private string DefaultDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Programs", "TieFox");
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\TieFox";
    private const string ManifestName = ".tiefox-install-manifest.txt";

    public MainWindow()
    {
        InitializeComponent();
        SystemBackdrop = new Microsoft.UI.Xaml.Media.MicaBackdrop();
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(TitleBarArea);
        AppWindow.Resize(new Windows.Graphics.SizeInt32(680, 640));
        var args = Environment.GetCommandLineArgs();
        _uninstallMode = args.Contains("--uninstall");
        // One registry pass decides fresh install vs update vs
        // same-version reinstall vs downgrade vs repair, and the
        // screen is worded for that mode from the first paint.
        var (existingDir, existingVersion) = DetectExisting();
        PathBox.Text = existingDir ?? DefaultDir;
        ApplyMode(existingDir, existingVersion, showStatus: true);
        // The payload check (opening the appended zip and reading
        // its central directory) used to run synchronously here,
        // before the window was ever shown. It now runs in the
        // background after the first paint and only updates the
        // status bar; the result is cached for the install click.
        // Launched from Windows Settings / UninstallString with
        // --uninstall: go straight to the uninstall flow instead of
        // leaving the user to find the button. --quiet (from
        // QuietUninstallString) skips the confirmation dialog and
        // never deletes the profile.
        ((FrameworkElement)Content).Loaded += async (_, _) =>
        {
            if (!_uninstallMode)
            {
                _ = CheckPayloadDeferred();
                return;
            }
            if (_autoUninstallStarted) return;
            _autoUninstallStarted = true;
            var quiet = args.Contains("--quiet");
            var ok = await UninstallCore(quiet);
            if (quiet) Environment.Exit(ok ? 0 : 1);
            // Uninstall cancelled or finished: the install screen is
            // live again, so the payload warning must still surface.
            _ = CheckPayloadDeferred(afterUninstall: true);
        };
    }

    private async Task CheckPayloadDeferred(bool afterUninstall = false)
    {
        var state = await Task.Run(GetPayloadState);
        // Never stomp on an install/uninstall already in progress
        // or on the completion message.
        if (_busy || _completed || (_autoUninstallStarted && !afterUninstall)) return;
        if (state == PayloadState.Dummy)
            Show(InfoBarSeverity.Error, "これはビルド検証用のダミーです",
                "ダミーペイロード入りのため、インストールはできません。公式のTieFox-Setupを使ってください。");
        else if (state == PayloadState.Missing)
            Show(InfoBarSeverity.Warning, "ペイロードが含まれていません",
                "このセットアップにはTieFox本体（payload.zip）が入っていないため、インストールはできません。公式のTieFox-Setupを使ってください。");
        else if (state == PayloadState.Corrupt)
            Show(InfoBarSeverity.Error, "ペイロードを読み取れません",
                "このセットアップのTieFox本体（payload.zip）が壊れているため、インストールはできません。公式のTieFox-Setupをダウンロードし直してください。");
    }

    // Payload presence/dummy check, computed once and cached. The
    // payload itself is only opened here to read the zip central
    // directory; nothing is extracted until an install runs.
    private PayloadState GetPayloadState()
    {
        lock (_payloadLock)
        {
            if (_payloadState != PayloadState.Unknown) return _payloadState;
            try
            {
                using var src = Payload.Open();
                if (src == null) return _payloadState = PayloadState.Missing;
                using var zip = new ZipArchive(src, ZipArchiveMode.Read);
                return _payloadState = zip.Entries.Any(en =>
                    Path.GetFileName(en.FullName) == "README-DUMMY.txt")
                    ? PayloadState.Dummy : PayloadState.Ok;
            }
            catch { return _payloadState = PayloadState.Corrupt; }
        }
    }

    private string? InstalledDirRaw()
    {
        using var k = Registry.CurrentUser.OpenSubKey(UninstallKey);
        var loc = k?.GetValue("InstallLocation") as string;
        return string.IsNullOrEmpty(loc) ? null : loc;
    }

    private string? InstalledDir()
    {
        var loc = InstalledDirRaw();
        return loc != null && Directory.Exists(loc) ? loc : null;
    }

    // Where an uninstall should act: the registry-recorded directory,
    // or -- if that record is already gone (a previous uninstall died
    // halfway) -- this setup copy's own directory when it still holds
    // an install manifest. This keeps a half-uninstalled state
    // recoverable instead of permanently stuck.
    private string? ResolveUninstallDir()
    {
        var installed = InstalledDir();
        if (installed != null) return installed;
        var self = Environment.ProcessPath;
        if (self != null)
        {
            var dir = Path.GetDirectoryName(self);
            if (dir != null && File.Exists(Path.Combine(dir, ManifestName)))
                return dir;
        }
        return null;
    }

    private static Version? NormalizeVersion(Version? v) =>
        v == null ? null : new Version(v.Major, Math.Max(0, v.Minor), Math.Max(0, v.Build));

    private static Version? ParseVersion(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        // Take the leading dotted-number token ("153.9.0",
        // "153.9.0.0", "153.9.0esr" all occur in the wild).
        var token = new string(text.Trim()
            .TakeWhile(c => char.IsDigit(c) || c == '.').ToArray()).Trim('.');
        return Version.TryParse(token, out var v) ? NormalizeVersion(v) : null;
    }

    private static Version? FileVersionOf(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            var info = FileVersionInfo.GetVersionInfo(path);
            return ParseVersion(info.ProductVersion) ?? ParseVersion(info.FileVersion);
        }
        catch { return null; }
    }

    // Find an existing install and its version. The registry
    // (InstallLocation + DisplayVersion, written by
    // RegisterUninstall) is the primary source; when the registry
    // record is gone or has no version, fall back to the file
    // version of the installed browser exe, then of the setup copy
    // left in the install dir. A target folder holding an install
    // manifest also counts (install not registered, e.g. registry
    // record lost), so pointing a fresh-looking setup at an
    // existing install still gets update wording.
    private (string? dir, Version? version) DetectExisting(string? targetHint = null)
    {
        var dir = ResolveUninstallDir();
        if (dir == null && !string.IsNullOrWhiteSpace(targetHint))
        {
            try
            {
                var hint = Path.GetFullPath(targetHint.Trim());
                if (File.Exists(Path.Combine(hint, ManifestName))) dir = hint;
            }
            catch { /* unparseable hint: ValidateTarget reports it */ }
        }
        if (dir == null) return (null, null);
        Version? version = null;
        // DisplayVersion only describes the registered install; do
        // not attribute it to a different directory.
        var registered = InstalledDirRaw();
        if (registered != null &&
            string.Equals(Path.GetFullPath(registered).TrimEnd(Path.DirectorySeparatorChar),
                          Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar),
                          StringComparison.OrdinalIgnoreCase))
        {
            using var k = Registry.CurrentUser.OpenSubKey(UninstallKey);
            version = ParseVersion(k?.GetValue("DisplayVersion") as string);
        }
        version ??= FileVersionOf(Path.Combine(dir, "tiefox.exe"))
                 ?? FileVersionOf(Path.Combine(dir, "firefox.exe"))
                 ?? FileVersionOf(Path.Combine(dir, "TieFoxSetup.exe"));
        return (dir, version);
    }

    private void ApplyMode(string? existingDir, Version? existingVersion, bool showStatus)
    {
        _existingDir = existingDir;
        _existingVersion = existingVersion;
        _mode = existingDir == null ? SetupMode.Fresh
            : existingVersion == null ? SetupMode.Repair
            : existingVersion.CompareTo(SetupVersion) < 0 ? SetupMode.Update
            : existingVersion.CompareTo(SetupVersion) > 0 ? SetupMode.Downgrade
            : SetupMode.SameVersion;
        // An existing install updates in place: installing elsewhere
        // would orphan it when the registry entry is overwritten
        // (ValidateTarget refuses that too), so lock the path field
        // instead of letting the user type a path that only errors.
        _pathLocked = existingDir != null;
        ApplyModeUi(showStatus);
    }

    private void ApplyModeUi(bool showStatus)
    {
        var existing = _existingDir != null;
        UninstallButton.Visibility = existing ? Visibility.Visible : Visibility.Collapsed;
        DefaultBrowserButton.Visibility = existing ? Visibility.Visible : Visibility.Collapsed;
        InstallButton.Content = ModeButtonText;
        LaunchToggle.Header = $"{ModeNoun}後にTieFoxを起動";
        BrowseButton.IsEnabled = !_busy && !_completed && !_pathLocked;
        PathBox.IsEnabled = !_busy && !_completed && !_pathLocked;
        if (_uninstallMode)
        {
            // The uninstall flow owns this screen; keep the plain
            // setup wording it has always had.
            Title = "TieFox セットアップ";
            TitleBarText.Text = "TieFox セットアップ";
            HeadingText.Text = "TieFoxへようこそ";
            VersionText.Text = $"TieFox {SetupVersionText} をインストールします";
            InstallButton.Content = existing ? "再インストール / 修復" : "インストール";
            LaunchToggle.Header = "インストール後にTieFoxを起動";
            if (showStatus && existing)
                Show(InfoBarSeverity.Informational, "インストール済みです",
                    "修復、アンインストール、既定のブラウザ設定ができます。");
            return;
        }
        Title = _mode == SetupMode.Update ? "TieFox アップデート" : "TieFox セットアップ";
        TitleBarText.Text = Title;
        HeadingText.Text = _mode switch
        {
            SetupMode.Update => "TieFoxを更新",
            SetupMode.SameVersion => "TieFoxは最新です",
            SetupMode.Downgrade => "TieFoxをダウングレード",
            SetupMode.Repair => "TieFoxの修復",
            _ => "TieFoxへようこそ",
        };
        VersionText.Text = _mode switch
        {
            SetupMode.Update => $"TieFox {_existingVersion} → {SetupVersionText} に更新します",
            SetupMode.SameVersion => $"TieFox {SetupVersionText} はインストール済みです（同じバージョン）",
            SetupMode.Downgrade => $"TieFox {_existingVersion} → {SetupVersionText} にダウングレードします",
            SetupMode.Repair => $"TieFox {SetupVersionText} を再インストールします（現在のバージョン不明）",
            _ => $"TieFox {SetupVersionText} をインストールします",
        };
        if (!showStatus) return;
        switch (_mode)
        {
            case SetupMode.Update:
                Show(InfoBarSeverity.Informational, "新しいバージョンがあります",
                    $"TieFox {_existingVersion} が {_existingDir} にインストールされています。{SetupVersionText} に更新します。プロファイルや設定はそのまま残ります。");
                break;
            case SetupMode.SameVersion:
                Show(InfoBarSeverity.Informational, "最新バージョンです",
                    $"TieFox {SetupVersionText} が既にインストールされています。問題がある場合は再インストール／修復もできます。");
                break;
            case SetupMode.Downgrade:
                Show(InfoBarSeverity.Warning, "古いバージョンのセットアップです",
                    $"インストール済みの {_existingVersion} の方が新しいです。ダウングレードすると、プロファイルの互換性などで問題が出ることがあります。");
                break;
            case SetupMode.Repair:
                Show(InfoBarSeverity.Informational, "インストール済みです",
                    "現在のバージョンを確認できませんでした。再インストール／修復、アンインストール、既定のブラウザ設定ができます。");
                break;
        }
    }

    // After a successful uninstall the screen must stop presenting
    // as an update/reinstall of a browser that is no longer there.
    private void ResetToFreshAfterUninstall()
    {
        if (_completed) return;
        ApplyMode(null, null, showStatus: false);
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

    private void OnLaunch(object sender, RoutedEventArgs e)
    {
        if (_installedExe == null || !File.Exists(_installedExe))
        {
            Show(InfoBarSeverity.Error, "起動できません", "TieFox本体が見つかりません。再インストールしてください。");
            return;
        }
        Process.Start(new ProcessStartInfo(_installedExe)
            { UseShellExecute = true, WorkingDirectory = _installedDir });
        LaunchButton.IsEnabled = false;
        LaunchButton.Content = "起動しました";
    }

    private void SetInstallingUi(bool installing)
    {
        InstallButton.IsEnabled = !installing && !_completed;
        CancelButton.IsEnabled = !installing;
        BrowseButton.IsEnabled = !installing && !_completed && !_pathLocked;
        PathBox.IsEnabled = !installing && !_completed && !_pathLocked;
        DesktopToggle.IsEnabled = !installing && !_completed;
        StartMenuToggle.IsEnabled = !installing && !_completed;
        LaunchToggle.IsEnabled = !installing && !_completed;
        UninstallButton.IsEnabled = !installing;
    }

    private void OnDefaultBrowser(object sender, RoutedEventArgs e)
    {
        // Open this install's own default-apps page, like the
        // browser itself does (WindowsDefaultBrowser.cpp:
        // registeredAppUser=TieFox-<install hash>), instead of the
        // generic list where the user must hunt for TieFox among
        // every registered app. Fall back to the generic page when
        // the install directory is unknown.
        var dir = _installedDir ?? InstalledDir();
        var uri = dir != null
            ? $"ms-settings:defaultapps?registeredAppUser=TieFox-{AumidsFor(dir)[0]}"
            : "ms-settings:defaultapps";
        Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true });
    }

    private async void OnInstall(object sender, RoutedEventArgs e)
    {
        if (_busy) return;
        var target = PathBox.Text.Trim();
        if (string.IsNullOrWhiteSpace(target)) { Show(InfoBarSeverity.Error, "インストール先が空です", "フォルダを指定してください。"); return; }
        _busy = true;
        SetInstallingUi(true);
        try
        {
            // Cached by the deferred startup check in the common
            // case; computed off the UI thread if the user clicked
            // before that finished.
            var payloadState = await Task.Run(GetPayloadState);
            if (payloadState != PayloadState.Ok)
            {
                Show(InfoBarSeverity.Error, $"{ModeNoun}できません",
                    payloadState == PayloadState.Corrupt
                        ? "ペイロードを読み取れません（壊れている可能性があります）。公式のTieFox-Setupをダウンロードし直してください。"
                        : "有効なペイロードが含まれていません（ダミーまたは欠落）。");
                return;
            }
            var targetError = ValidateTarget(target);
            if (targetError != null) { Show(InfoBarSeverity.Error, "インストール先が不正です", targetError); return; }
            // Re-detect against the chosen target: a setup that
            // looked fresh at startup may be pointed at an existing
            // (unregistered) install folder, and the progress and
            // completion wording must match what is really
            // happening -- update, reinstall, or downgrade.
            var (existingDir, existingVersion) = DetectExisting(target);
            ApplyMode(existingDir, existingVersion, showStatus: false);
            InstallButton.Content = $"{ModeNoun}中...";
            Progress.Visibility = Visibility.Visible; Progress.IsIndeterminate = true;
            Progress.Value = 0;
            ProgressText.Text = "準備中...";
            StatusBar.IsOpen = false;
            try
            {
                var (exe, warnings) = await Task.Run(() => Install(target, (pct, phase) =>
                    DispatcherQueue.TryEnqueue(() =>
                    {
                        Progress.IsIndeterminate = pct < 0;
                        if (pct >= 0) Progress.Value = pct;
                        ProgressText.Text = pct >= 0 ? $"{phase} {pct}%" : phase;
                    })));
                Progress.IsIndeterminate = true;
                ProgressText.Text = "Windowsへ登録中...";
                warnings.AddRange(RegisterUninstall(target, exe));
                if (DesktopToggle.IsOn) CreateShortcut(
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "TieFox.lnk"), exe);
                if (StartMenuToggle.IsOn)
                {
                    var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs");
                    Directory.CreateDirectory(dir);
                    CreateShortcut(Path.Combine(dir, "TieFox.lnk"), exe);
                }
                _completed = true;
                _installedExe = exe;
                _installedDir = target;
                Progress.IsIndeterminate = false;
                Progress.Value = 100;
                ProgressText.Text = $"{ModeNoun}完了（100%）";
                var msg = _mode switch
                {
                    SetupMode.Update =>
                        $"TieFoxを {_existingVersion} から {SetupVersionText} に更新しました（{target}）。",
                    SetupMode.Downgrade =>
                        $"TieFoxを {_existingVersion} から {SetupVersionText} にダウングレードしました（{target}）。",
                    SetupMode.SameVersion or SetupMode.Repair =>
                        $"TieFox {SetupVersionText} を再インストールしました（{target}）。",
                    _ => $"TieFoxを {target} にインストールしました。",
                };
                if (warnings.Count > 0)
                    msg += " ただし: " + string.Join(" ", warnings);
                Show(warnings.Count > 0 ? InfoBarSeverity.Warning : InfoBarSeverity.Success,
                    $"{ModeNoun}が完了しました", msg);
                DefaultBrowserButton.Visibility = Visibility.Visible;
                UninstallButton.Visibility = Visibility.Visible;
                LaunchButton.Visibility = Visibility.Visible;
                InstallButton.Content = $"{ModeNoun}完了";
                CancelButton.Content = "閉じる";
                if (LaunchToggle.IsOn)
                {
                    Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true, WorkingDirectory = target });
                    LaunchButton.IsEnabled = false;
                    LaunchButton.Content = "起動しました";
                }
            }
            catch (Exception ex)
            {
                Show(InfoBarSeverity.Error, $"{ModeNoun}に失敗しました", ex.Message);
                Progress.IsIndeterminate = false;
                Progress.Value = 0;
                ProgressText.Text = "失敗しました。もう一度お試しください。";
                InstallButton.Content = ModeButtonText;
            }
        }
        finally
        {
            _busy = false;
            // On success the install button stays disabled (labelled
            // e.g. 更新完了); only a failure re-enables it for retry.
            SetInstallingUi(false);
        }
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
        // A junction/symlink as the target itself would make the
        // staging swap move the link instead of the folder and makes
        // every later path check ambiguous. Refuse it.
        if (Directory.Exists(full) &&
            (new DirectoryInfo(full).Attributes & FileAttributes.ReparsePoint) != 0)
            return "インストール先がジャンクション／シンボリックリンクです。実フォルダを指定してください。";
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
            return $"既に {existing} にインストールされています。先にアンインストールするか、同じフォルダを指定してください。";
        return null;
    }

    // Processes that look like this install's browser. Returns
    // (confirmedRunning, uninspectable): a process we cannot inspect
    // (access denied) must not be silently treated as "not running".
    private static (bool, int) BrowserRunning(string dir)
    {
        var fullDir = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar);
        var unknown = 0;
        foreach (var name in new[] { "tiefox", "firefox" })
            foreach (var proc in Process.GetProcessesByName(name))
            {
                try
                {
                    var exePath = proc.MainModule?.FileName;
                    if (exePath != null && exePath.StartsWith(fullDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        return (true, unknown);
                }
                catch { unknown++; }
                finally { proc.Dispose(); }
            }
        return (false, unknown);
    }

    private (string, List<string>) Install(string target, Action<int, string> progress)
    {
        var warnings = new List<string>();
        target = Path.GetFullPath(target);
        // Refuse while the installed browser is running (locked files would
        // leave a half-old/half-new mix).
        var (running, unknown) = BrowserRunning(target);
        if (running)
            throw new InvalidOperationException("TieFoxが起動中です。閉じてからもう一度実行してください。");
        if (unknown > 0 && Directory.Exists(target))
            warnings.Add($"確認できないブラウザプロセスが{unknown}件ありました。ファイルがロックされていた場合は失敗として表示されます。");
        var parent = Path.GetDirectoryName(target) ?? throw new InvalidDataException("インストール先が不正です。");
        Directory.CreateDirectory(parent);
        var staging = Path.Combine(parent, ".tiefox-staging-" + Guid.NewGuid().ToString("N"));
        var backup = Path.Combine(parent, ".tiefox-backup-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(staging);
            string exeName;
            var manifest = new List<string>();
            using (var src = Payload.Open()
                   ?? throw new InvalidDataException("ペイロードが含まれていません。"))
            using (var zip = new ZipArchive(src, ZipArchiveMode.Read))
            {
                if (zip.Entries.Any(en => Path.GetFileName(en.FullName) == "README-DUMMY.txt"))
                    throw new InvalidDataException("ダミーペイロードのためインストールできません。");
                // Shallowest exe wins, and it must be unique at that
                // depth: a decoy/nested copy earlier in the archive
                // must not decide which subtree gets installed.
                var exeCandidates = zip.Entries.Where(en =>
                    Path.GetFileName(en.FullName).Equals("tiefox.exe", StringComparison.OrdinalIgnoreCase)
                    || Path.GetFileName(en.FullName).Equals("firefox.exe", StringComparison.OrdinalIgnoreCase))
                    .OrderBy(en => en.FullName.Count(c => c == '/')).ToList();
                if (exeCandidates.Count == 0)
                    throw new InvalidDataException("payload.zip の中に tiefox.exe / firefox.exe が見つかりません。");
                var shallowest = exeCandidates[0].FullName.Count(c => c == '/');
                if (exeCandidates.Count(en => en.FullName.Count(c => c == '/') == shallowest) > 1)
                    throw new InvalidDataException("payload.zip の中にブラウザ本体が複数あります。");
                var exeEntry = exeCandidates[0];
                exeName = Path.GetFileName(exeEntry.FullName);
                var prefix = exeEntry.FullName[..^exeName.Length];
                var entries = zip.Entries.Where(en => en.FullName.StartsWith(prefix) && en.Name.Length > 0).ToList();
                // Duplicate / case-colliding entries would silently
                // overwrite each other on Windows and corrupt the
                // manifest; refuse the payload instead.
                var seenNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var en in entries)
                    if (!seenNames.Add(en.FullName[prefix.Length..]))
                        throw new InvalidDataException("payload.zip に重複したファイルがあります: " + en.FullName);
                // Progress by uncompressed bytes, not file count: a
                // few huge DLLs dominate, so count-based progress sat
                // still then jumped, looking frozen.
                long totalBytes = Math.Max(1, entries.Sum(en => en.Length));
                long doneBytes = 0;
                progress(0, "展開中...");
                for (int i = 0; i < entries.Count; i++)
                {
                    var rel = entries[i].FullName[prefix.Length..].Replace('/', Path.DirectorySeparatorChar);
                    var dest = Path.GetFullPath(Path.Combine(staging, rel));
                    if (!dest.StartsWith(Path.GetFullPath(staging) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("不正なパスを含むペイロードです: " + rel);
                    Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
                    entries[i].ExtractToFile(dest, overwrite: true);
                    manifest.Add(rel);
                    doneBytes += entries[i].Length;
                    progress((int)Math.Min(99, doneBytes * 100 / totalBytes),
                        $"展開中... ({i + 1}/{entries.Count} ファイル)");
                }
            }
            progress(-1, "仕上げ中...");
            File.WriteAllLines(Path.Combine(staging, ManifestName), manifest);
            // Swap staging into place; roll back on failure.
            var hadOld = Directory.Exists(target);
            if (hadOld) Directory.Move(target, backup);
            try { Directory.Move(staging, target); }
            catch { if (hadOld && !Directory.Exists(target)) Directory.Move(backup, target); throw; }
            if (hadOld)
            {
                // Never recursive-delete through a junction the user
                // may have placed inside the old install dir.
                if (!Directory.Exists(backup) || DeleteTreeNoReparse(backup) > 0)
                    warnings.Add($"旧版のバックアップフォルダ {backup} を完全には削除できませんでした。不要なら手動で削除してください。");
            }
            return (Path.Combine(target, exeName), warnings);
        }
        finally
        {
            try { if (Directory.Exists(staging)) DeleteTreeNoReparse(staging); } catch { }
        }
    }

    private List<string> RegisterUninstall(string target, string exe)
    {
        var warnings = new List<string>();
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
        k.SetValue("QuietUninstallString", $"\"{self}\" --uninstall --quiet");
        k.SetValue("NoModify", 1, RegistryValueKind.DWord);
        k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        // Default-browser registration in exactly the shape the
        // browser itself expects (see RegisterCapabilities).
        RegisterCapabilities(exe, target);
        // Copy setup into install dir so uninstall survives deleting the download.
        try
        {
            File.Copy(self, Path.Combine(target, "TieFoxSetup.exe"), overwrite: true);
            k.SetValue("UninstallString", $"\"{Path.Combine(target, "TieFoxSetup.exe")}\" --uninstall");
            k.SetValue("QuietUninstallString", $"\"{Path.Combine(target, "TieFoxSetup.exe")}\" --uninstall --quiet");
        }
        catch
        {
            warnings.Add("セットアップ自身をインストール先へコピーできませんでした。アンインストールにはダウンロードしたセットアップが必要です。");
        }
        return warnings;
    }

    // ---- Default-browser registration (BUGCHECK15 route 7) ----
    //
    // The browser decides "can I become the default?" by looking for
    // ProgIDs FirefoxURL-<aumid> / FirefoxHTML-<aumid> /
    // FirefoxPDF-<aumid>, where <aumid> is the install hash
    // (CityHash64 of the UTF-16 install path, hex) -- the same IDs
    // the NSIS installer registers. The old Fluent registration
    // (TieFoxHTML + Software\TieFox\Capabilities, http/https/.html
    // only) never matched that, so in-browser default-setting always
    // failed over to the Settings page and PDF/mailto were not even
    // candidates. Register the NSIS shape instead, from HKCU:
    //   Software\Classes\Firefox{URL,HTML,PDF}-<aumid>
    //   Software\Clients\StartMenuInternet\TieFox-<aumid>\Capabilities
    //   Software\RegisteredApplications  TieFox-<aumid> -> ...\Capabilities
    //   Software\Mozilla\TieFox\TaskBarIDs  <dir> -> <aumid>
    // and clean up the legacy Fluent keys plus stale registrations
    // whose exe no longer exists (NSIS<->Fluent mutual cleanup), so
    // Settings does not list two TieFox entries or dead ones.

    private static readonly string[] FileAssociations =
        { ".htm", ".html", ".shtml", ".xht", ".xhtml", ".svg", ".webp", ".avif" };
    private static readonly string[] UrlAssociations = { "http", "https", "mailto" };

    private static string InstallHash(string dir)
    {
        var bytes = Encoding.Unicode.GetBytes(dir.TrimEnd(Path.DirectorySeparatorChar));
        return CityHash64(bytes).ToString("X");
    }

    // Canonical form the browser hashes: junction/symlink-resolved,
    // correct-case long path, no trailing slash.
    private static string CanonicalDir(string dir)
    {
        var full = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar);
        try
        {
            // Resolve reparse points component by component (a junction
            // in a parent must resolve too, like the browser does).
            var root = Path.GetPathRoot(full) ?? "";
            var current = root;
            foreach (var part in full[root.Length..].Split(Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
            {
                current = Path.Combine(current, part);
                var info = new DirectoryInfo(current);
                if (info.Exists && (info.Attributes & FileAttributes.ReparsePoint) != 0)
                {
                    var resolved = info.ResolveLinkTarget(returnFinalTarget: true);
                    if (resolved != null) current = resolved.FullName.TrimEnd(Path.DirectorySeparatorChar);
                }
            }
            full = current;
        }
        catch { /* fall back to the plain full path */ }
        // Correct the case / expand 8.3 names.
        try
        {
            var sb = new StringBuilder(1024);
            if (GetLongPathName(full, sb, sb.Capacity) > 0) full = sb.ToString();
        }
        catch { }
        return full.TrimEnd(Path.DirectorySeparatorChar);
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int GetLongPathName(string lpszShortPath, StringBuilder lpszLongPath, int cchBuffer);

    // All AUMIDs this install might be known by: hash of the canonical
    // path (what the browser computes) and, if different, hash of the
    // path as given (what an NSIS install to the same folder used).
    private static List<string> AumidsFor(string dir)
    {
        var list = new List<string> { InstallHash(CanonicalDir(dir)) };
        var plain = InstallHash(Path.GetFullPath(dir));
        if (!list.Contains(plain)) list.Add(plain);
        return list;
    }

    private static void RegisterProgId(string progId, string exe, string description)
    {
        using var prog = Registry.CurrentUser.CreateSubKey($@"Software\Classes\{progId}");
        prog.SetValue("", description);
        prog.SetValue("FriendlyTypeName", description);
        using (var cmd = prog.CreateSubKey(@"shell\open\command"))
            cmd.SetValue("", $"\"{exe}\" -osint -url \"%1\"");
        using (var icon = prog.CreateSubKey("DefaultIcon"))
            icon.SetValue("", exe + ",0");
    }

    private static void RegisterCapabilities(string exe, string dir)
    {
        var aumids = AumidsFor(dir);
        var aumid = aumids[0];
        // Remove a leftover default-browser-agent task from an NSIS
        // install of this same folder: the agent is disabled by
        // branding prefs, and Fluent does not maintain the task.
        RunDefaultBrowserAgentUninstall(dir, aumid);

        foreach (var id in aumids)
        {
            RegisterProgId($"FirefoxURL-{id}", exe, "TieFox URL");
            RegisterProgId($"FirefoxHTML-{id}", exe, "TieFox HTML Document");
            RegisterProgId($"FirefoxPDF-{id}", exe, "TieFox PDF Document");
        }
        var clientKey = $@"Software\Clients\StartMenuInternet\TieFox-{aumid}";
        using (var client = Registry.CurrentUser.CreateSubKey(clientKey))
        {
            client.SetValue("", "TieFox");
            using (var icon = client.CreateSubKey("DefaultIcon"))
                icon.SetValue("", exe + ",0");
            using (var cmd = client.CreateSubKey(@"shell\open\command"))
                cmd.SetValue("", $"\"{exe}\"");
            using var cap = client.CreateSubKey("Capabilities");
            cap.SetValue("ApplicationName", "TieFox");
            cap.SetValue("ApplicationDescription", "TieFox web browser");
            cap.SetValue("ApplicationIcon", exe + ",0");
            using (var url = cap.CreateSubKey("URLAssociations"))
                foreach (var scheme in UrlAssociations) url.SetValue(scheme, $"FirefoxURL-{aumid}");
            using (var file = cap.CreateSubKey("FileAssociations"))
            {
                foreach (var ext in FileAssociations) file.SetValue(ext, $"FirefoxHTML-{aumid}");
                file.SetValue(".pdf", $"FirefoxPDF-{aumid}");
            }
            using (var start = cap.CreateSubKey("StartMenu"))
                start.SetValue("StartMenuInternet", $"TieFox-{aumid}");
        }
        using (var reg = Registry.CurrentUser.CreateSubKey(@"Software\RegisteredApplications"))
            reg.SetValue($"TieFox-{aumid}", clientKey + @"\Capabilities");
        // TaskBarIDs: the browser reads the AUMID for this install
        // path from here before falling back to the install hash;
        // writing it makes both agree even through junctions/case.
        using (var task = Registry.CurrentUser.CreateSubKey(@"Software\Mozilla\TieFox\TaskBarIDs"))
        {
            task.SetValue(CanonicalDir(dir), aumid);
            task.SetValue(Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar), aumid);
        }
        // An NSIS install of this same folder may have registered
        // its client under the non-canonical hash; keeping both
        // lists TieFox twice in Settings default apps. The ProgIDs
        // for both hashes stay (the browser may compute either),
        // but only the canonical client/registration remains.
        foreach (var id in aumids.Skip(1))
        {
            var otherClient = $@"Software\Clients\StartMenuInternet\TieFox-{id}";
            var otherCmd = RegistryValue(otherClient + @"\shell\open\command", "");
            if (otherCmd == null || ExeFromCommand(otherCmd).Equals(exe, StringComparison.OrdinalIgnoreCase)
                || !File.Exists(ExeFromCommand(otherCmd)))
            {
                Registry.CurrentUser.DeleteSubKeyTree(otherClient, throwOnMissingSubKey: false);
                using var reg2 = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", writable: true);
                if ((reg2?.GetValue($"TieFox-{id}") as string) == otherClient + @"\Capabilities")
                    reg2.DeleteValue($"TieFox-{id}", throwOnMissingValue: false);
            }
        }
        CleanLegacyAndStaleRegistrations(exe, aumids);
    }

    private static void RunDefaultBrowserAgentUninstall(string dir, string aumid)
    {
        try
        {
            var agent = Path.Combine(dir, "default-browser-agent.exe");
            if (!File.Exists(agent)) return;
            var psi = new ProcessStartInfo(agent, $"uninstall {aumid}")
            { UseShellExecute = false, CreateNoWindow = true };
            using var p = Process.Start(psi);
            p?.WaitForExit(15000);
        }
        catch { /* best effort; a leftover task is cleaned on uninstall */ }
    }

    // Delete the pre-unification Fluent registration and any
    // TieFox/FirefoxProgID registration whose exe is gone. A
    // registration pointing at another still-existing install
    // (e.g. a separate NSIS install) is left alone.
    private static void CleanLegacyAndStaleRegistrations(string currentExe, List<string> currentAumids)
    {
        try
        {
            // Legacy Fluent shape.
            var legacyCmd = RegistryValue(@"Software\Classes\TieFoxHTML\shell\open\command", "");
            if (legacyCmd == null || ExeFromCommand(legacyCmd).Equals(currentExe, StringComparison.OrdinalIgnoreCase)
                || !File.Exists(ExeFromCommand(legacyCmd)))
            {
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\TieFoxHTML", throwOnMissingSubKey: false);
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\TieFox", throwOnMissingSubKey: false);
                using var reg = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", writable: true);
                if ((reg?.GetValue("TieFox") as string) == @"Software\TieFox\Capabilities")
                    reg.DeleteValue("TieFox", throwOnMissingValue: false);
            }
            // Stale ProgIDs / clients from installs that no longer exist.
            foreach (var root in new[] { @"Software\Classes", @"Software\Clients\StartMenuInternet" })
            {
                using var key = Registry.CurrentUser.OpenSubKey(root, writable: true);
                if (key == null) continue;
                foreach (var name in key.GetSubKeyNames())
                {
                    var isOurs = name.StartsWith("FirefoxURL-", StringComparison.OrdinalIgnoreCase)
                        || name.StartsWith("FirefoxHTML-", StringComparison.OrdinalIgnoreCase)
                        || name.StartsWith("FirefoxPDF-", StringComparison.OrdinalIgnoreCase)
                        || name.StartsWith("TieFox-", StringComparison.OrdinalIgnoreCase);
                    if (!isOurs) continue;
                    if (currentAumids.Any(id => name.EndsWith("-" + id, StringComparison.OrdinalIgnoreCase))) continue;
                    var cmd = RegistryValue($@"{root}\{name}\shell\open\command", "")
                        ?? RegistryValue($@"{root}\{name}\DefaultIcon", "");
                    if (cmd == null) continue;
                    var exe = ExeFromCommand(cmd);
                    // Only claim it if it looks like a TieFox install
                    // (tiefox.exe) or its exe has vanished entirely;
                    // a real Firefox install's ProgIDs stay untouched.
                    var looksTieFox = Path.GetFileName(exe).Equals("tiefox.exe", StringComparison.OrdinalIgnoreCase);
                    if (!looksTieFox && File.Exists(exe)) continue;
                    if (File.Exists(exe) && !exe.Equals(currentExe, StringComparison.OrdinalIgnoreCase)) continue;
                    key.DeleteSubKeyTree(name, throwOnMissingSubKey: false);
                    if (root.EndsWith("StartMenuInternet", StringComparison.OrdinalIgnoreCase))
                    {
                        using var reg = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", writable: true);
                        reg?.DeleteValue(name, throwOnMissingValue: false);
                    }
                }
            }
        }
        catch { /* cleanup is best-effort; registration above already succeeded */ }
    }

    private static string? RegistryValue(string keyPath, string name)
    {
        using var k = Registry.CurrentUser.OpenSubKey(keyPath);
        return k?.GetValue(name) as string;
    }

    private static string ExeFromCommand(string command)
    {
        var s = command.Trim();
        if (s.StartsWith("\""))
        {
            var end = s.IndexOf('"', 1);
            return end > 0 ? s[1..end] : s.Trim('"');
        }
        var comma = s.LastIndexOf(',');
        if (comma > 0 && int.TryParse(s[(comma + 1)..], out _)) s = s[..comma];
        var space = s.IndexOf(' ');
        return space > 0 ? s[..space] : s;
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

    private static string? ShortcutTarget(string lnk)
    {
        try
        {
            var shellType = Type.GetTypeFromProgID("WScript.Shell")!;
            dynamic shell = Activator.CreateInstance(shellType)!;
            dynamic sc = shell.CreateShortcut(lnk);
            return sc.TargetPath as string;
        }
        catch { return null; }
    }

    // Self-deletion without cmd.exe: copy this setup to a unique temp
    // folder and let that copy wait for us to exit, then delete the
    // setup copy inside the install dir and the dir itself if empty.
    // No shell, no %VAR% expansion, no name-based cmd.exe lookup, and
    // no fixed 2-second race against a still-open window.
    private static bool ScheduleSelfDelete(string dir)
    {
        try
        {
            var self = Environment.ProcessPath;
            if (self == null) return false;
            var tempDir = Path.Combine(Path.GetTempPath(), "tiefox-setup-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tempDir);
            var tempExe = Path.Combine(tempDir, "TieFoxSetup.exe");
            File.Copy(self, tempExe);
            var psi = new ProcessStartInfo(tempExe,
                $"--self-delete-cleanup {Environment.ProcessId} \"{dir}\"")
            { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath() };
            Process.Start(psi);
            return true;
        }
        catch { return false; }
    }

    private async void OnUninstall(object sender, RoutedEventArgs e) => await UninstallCore(quiet: false);

    private async Task<bool> UninstallCore(bool quiet)
    {
        if (_busy) return false;
        // Only ever uninstall the recorded/own directory, never
        // whatever happens to be typed in the path box.
        var dir = ResolveUninstallDir();
        if (dir == null)
        {
            // Stuck state: a registry entry whose folder is gone.
            // Offer to remove just the registration so Settings stops
            // listing a browser that does not exist.
            var raw = InstalledDirRaw();
            if (raw != null && !quiet)
            {
                var dlg0 = new ContentDialog
                {
                    Title = "インストール先が見つかりません",
                    Content = $"{raw} が存在しません。登録情報だけを削除しますか？",
                    PrimaryButtonText = "登録だけ削除", CloseButtonText = "キャンセル",
                    DefaultButton = ContentDialogButton.Close, XamlRoot = Content.XamlRoot,
                };
                if (await dlg0.ShowAsync() == ContentDialogResult.Primary)
                {
                    UnregisterAll(raw);
                    Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, throwOnMissingSubKey: false);
                    ResetToFreshAfterUninstall();
                    Show(InfoBarSeverity.Success, "登録を削除しました", "残っていた登録情報を削除しました。");
                    UninstallButton.Visibility = Visibility.Collapsed;
                    return true;
                }
                return false;
            }
            if (!quiet) Show(InfoBarSeverity.Error, "アンインストールできません", "インストール情報が見つかりません。");
            return false;
        }
        var fullDir = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar);
        if ((new DirectoryInfo(fullDir).Attributes & FileAttributes.ReparsePoint) != 0)
        {
            if (!quiet) Show(InfoBarSeverity.Error, "アンインストールできません",
                "インストール先がジャンクション／シンボリックリンクのため、安全のため自動削除しません。実フォルダを確認してください: " + fullDir);
            return false;
        }
        var manifestPath = Path.Combine(fullDir, ManifestName);
        if (!File.Exists(manifestPath))
        {
            if (!quiet)
            {
                var dlg1 = new ContentDialog
                {
                    Title = "マニフェストがありません",
                    Content = "インストールマニフェストが無いため、ファイルは自動削除しません。" +
                        "登録情報だけを削除して詰み状態を解消しますか？フォルダ自体は残ります: " + fullDir,
                    PrimaryButtonText = "登録だけ削除", CloseButtonText = "キャンセル",
                    DefaultButton = ContentDialogButton.Close, XamlRoot = Content.XamlRoot,
                };
                if (await dlg1.ShowAsync() == ContentDialogResult.Primary)
                {
                    UnregisterAll(fullDir);
                    Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, throwOnMissingSubKey: false);
                    ResetToFreshAfterUninstall();
                    Show(InfoBarSeverity.Warning, "登録だけ削除しました",
                        "ファイルは残っています。不要なら手動で削除してください: " + fullDir);
                    UninstallButton.Visibility = Visibility.Collapsed;
                    return true;
                }
            }
            return false;
        }
        var deleteProfile = false;
        if (!quiet)
        {
            var profileCheck = new CheckBox
            {
                Content = "プロファイル（ブックマーク・設定・パスワード等）も削除する",
                IsChecked = false,
            };
            var panel = new StackPanel { Spacing = 12 };
            panel.Children.Add(new TextBlock
            {
                Text = $"{fullDir} にインストールしたファイルとショートカットを削除します。" +
                    "インストール後に追加されたファイルは残ります。プロファイルは、チェックした場合だけ削除します。",
                TextWrapping = TextWrapping.Wrap,
            });
            panel.Children.Add(profileCheck);
            var dlg = new ContentDialog
            {
                Title = "TieFoxをアンインストールしますか？",
                Content = panel,
                PrimaryButtonText = "アンインストール", CloseButtonText = "キャンセル",
                DefaultButton = ContentDialogButton.Close, XamlRoot = Content.XamlRoot,
            };
            if (await dlg.ShowAsync() != ContentDialogResult.Primary) return false;
            deleteProfile = profileCheck.IsChecked == true;
        }
        _busy = true;
        try
        {
            var (running, unknown) = BrowserRunning(fullDir);
            if (running)
            {
                if (!quiet) Show(InfoBarSeverity.Error, "アンインストールできません", "TieFoxが起動中です。閉じてからもう一度実行してください。");
                return false;
            }
            if (unknown > 0 && !quiet)
            {
                var dlg2 = new ContentDialog
                {
                    Title = "起動中か確認できないプロセスがあります",
                    Content = $"確認できないブラウザプロセスが{unknown}件あります。TieFoxが起動中だと削除に失敗します。続行しますか？",
                    PrimaryButtonText = "続行", CloseButtonText = "キャンセル",
                    DefaultButton = ContentDialogButton.Close, XamlRoot = Content.XamlRoot,
                };
                if (await dlg2.ShowAsync() != ContentDialogResult.Primary) return false;
            }
            // Stop the default-browser-agent task before its exe goes.
            foreach (var id in AumidsFor(fullDir)) RunDefaultBrowserAgentUninstall(fullDir, id);

            // Delete exactly the files we installed (manifest), and
            // never through a junction/symlink: a reparse point inside
            // the install dir must not let deletion escape it.
            var manifestLines = File.ReadAllLines(manifestPath);
            var failed = new List<string>();
            foreach (var rel in manifestLines)
            {
                if (string.IsNullOrWhiteSpace(rel)) continue;
                var dest = Path.GetFullPath(Path.Combine(fullDir, rel));
                if (!dest.StartsWith(fullDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                { failed.Add(rel + "（不正なパス）"); continue; }
                if (!File.Exists(dest)) continue; // already gone (partial retry)
                if (HasReparseComponent(fullDir, dest))
                { failed.Add(rel + "（ジャンクション経由のため削除しません）"); continue; }
                try { if (File.Exists(dest)) File.Delete(dest); }
                catch { }
                if (File.Exists(dest)) failed.Add(rel);
            }
            if (failed.Count > 0)
            {
                // Honest failure: registry entry, manifest and the
                // retry button all stay, and this is NOT reported as
                // success.
                if (!quiet) Show(InfoBarSeverity.Error, "アンインストールに失敗しました",
                    $"{failed.Count}件のファイルを削除できませんでした（起動中・ロック中など）。" +
                    "TieFoxを閉じてから、もう一度アンインストールを実行してください。例: " +
                    string.Join(", ", failed.Take(5)));
                return false;
            }
            // Remove now-empty directories bottom-up; unknown files keep theirs.
            foreach (var sub in Directory.EnumerateDirectories(fullDir, "*", SearchOption.AllDirectories)
                         .OrderByDescending(d => d.Length))
            {
                if ((new DirectoryInfo(sub).Attributes & FileAttributes.ReparsePoint) != 0) continue;
                try { Directory.Delete(sub, recursive: false); } catch { }
            }
            // Shortcuts: only ones that actually point at this install.
            var exeCandidates = new[] { Path.Combine(fullDir, "tiefox.exe"), Path.Combine(fullDir, "firefox.exe") };
            foreach (var lnk in new[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "TieFox.lnk"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs", "TieFox.lnk") })
            {
                if (!File.Exists(lnk)) continue;
                var target = ShortcutTarget(lnk);
                if (target != null && exeCandidates.Any(c => c.Equals(target, StringComparison.OrdinalIgnoreCase)))
                {
                    try { File.Delete(lnk); } catch { }
                }
            }
            // Registry last-but-one, manifest last: if anything here
            // throws, rewrite the manifest so a retry stays possible.
            try
            {
                UnregisterAll(fullDir);
                Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, throwOnMissingSubKey: false);
                File.Delete(manifestPath);
            }
            catch (Exception ex)
            {
                try { File.WriteAllLines(manifestPath, manifestLines); } catch { }
                if (!quiet) Show(InfoBarSeverity.Error, "アンインストールに失敗しました",
                    "登録情報の削除に失敗しました。もう一度実行してください: " + ex.Message);
                return false;
            }
            var profileNote = "";
            if (deleteProfile)
            {
                var profileFailed = DeleteProfileDirs();
                profileNote = profileFailed == 0
                    ? "プロファイルも削除しました。"
                    : $"プロファイルの一部（{profileFailed}件）を削除できませんでした。手動で確認してください。";
            }
            var selfInDir = Environment.ProcessPath != null &&
                Environment.ProcessPath.StartsWith(fullDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
            var remaining = Directory.Exists(fullDir)
                ? Directory.EnumerateFileSystemEntries(fullDir).ToList() : new List<string>();
            ResetToFreshAfterUninstall();
            UninstallButton.Visibility = Visibility.Collapsed;
            DefaultBrowserButton.Visibility = Visibility.Collapsed;
            if (!selfInDir && remaining.Count == 0)
            {
                try { Directory.Delete(fullDir, recursive: false); } catch { }
                if (!quiet) Show(InfoBarSeverity.Success, "アンインストールしました", "TieFoxを削除しました。" + profileNote);
            }
            else if (selfInDir && remaining.Count == 1 &&
                     string.Equals(Path.GetFileName(remaining[0]), "TieFoxSetup.exe", StringComparison.OrdinalIgnoreCase))
            {
                var scheduled = ScheduleSelfDelete(fullDir);
                if (!quiet) Show(scheduled ? InfoBarSeverity.Success : InfoBarSeverity.Warning,
                    "アンインストールしました",
                    (scheduled
                        ? "TieFoxを削除しました。セットアップ自身もこのウィンドウを閉じた後に削除されます。"
                        : $"TieFoxを削除しました。セットアップ自身（{remaining[0]}）は削除できなかったため、手動で削除してください。")
                    + profileNote);
            }
            else
            {
                // Even when user-added files remain, our own setup
                // copy inside the folder is ours to remove; leaving
                // it behind was pure residue. The helper only deletes
                // TieFoxSetup.exe and the folder if it becomes empty.
                var scheduled = selfInDir && ScheduleSelfDelete(fullDir);
                if (!quiet) Show(InfoBarSeverity.Warning, "アンインストールしました（一部残っています）",
                    "次の項目は削除せず残しました。不要なら手動で削除してください: " +
                    string.Join(", ", remaining.Select(Path.GetFileName)
                        .Where(n => !scheduled ||
                            !string.Equals(n, "TieFoxSetup.exe", StringComparison.OrdinalIgnoreCase))) +
                    "。" + (scheduled ? "セットアップ自身はこのウィンドウを閉じた後に削除されます。" : "") + profileNote);
            }
            return true;
        }
        catch (Exception ex)
        {
            if (!quiet) Show(InfoBarSeverity.Error, "アンインストールに失敗しました", ex.Message);
            return false;
        }
        finally { _busy = false; }
    }

    // True if dest itself or any directory between fullDir and dest
    // is a junction/symlink (deleting through it could escape fullDir).
    private static bool HasReparseComponent(string fullDir, string dest)
    {
        var rel = Path.GetRelativePath(fullDir, dest);
        var current = fullDir;
        foreach (var part in rel.Split(Path.DirectorySeparatorChar))
        {
            current = Path.Combine(current, part);
            try
            {
                if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) return true;
            }
            catch { return true; }
        }
        return false;
    }

    // Profile roots: %APPDATA%\seasea1010\TieFox and the Local
    // counterpart (MOZ_APP_VENDOR=seasea1010, basename TieFox).
    private static int DeleteProfileDirs()
    {
        var failed = 0;
        foreach (var root in new[] {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "seasea1010", "TieFox"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "seasea1010", "TieFox") })
        {
            if (!Directory.Exists(root)) continue;
            if ((new DirectoryInfo(root).Attributes & FileAttributes.ReparsePoint) != 0) { failed++; continue; }
            failed += DeleteTreeNoReparse(root);
        }
        return failed;
    }

    private static int DeleteTreeNoReparse(string dir)
    {
        var failed = 0;
        foreach (var entry in Directory.EnumerateFileSystemEntries(dir))
        {
            try
            {
                var attrs = File.GetAttributes(entry);
                if ((attrs & FileAttributes.ReparsePoint) != 0) { failed++; continue; }
                if ((attrs & FileAttributes.Directory) != 0) failed += DeleteTreeNoReparse(entry);
                else File.Delete(entry);
            }
            catch { failed++; }
        }
        try { Directory.Delete(dir, recursive: false); } catch { failed++; }
        return failed;
    }

    // Remove every registration this install created or may have
    // inherited from an NSIS install of the same folder: ProgIDs,
    // StartMenuInternet client, RegisteredApplications, TaskBarIDs,
    // Run key, toast AUMID, App Paths, UserChoice/OpenWith entries
    // pointing at our ProgIDs, and the legacy Fluent keys.
    private static void UnregisterAll(string dir)
    {
        var fullDir = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar);
        var aumids = AumidsFor(fullDir);
        var progIds = aumids.SelectMany(id => new[] { $"FirefoxURL-{id}", $"FirefoxHTML-{id}", $"FirefoxPDF-{id}" }).ToList();
        foreach (var progId in progIds)
        {
            var cmd = RegistryValue($@"Software\Classes\{progId}\shell\open\command", "");
            // Only delete a ProgID that points into this folder (or
            // nowhere): another install sharing the hash is impossible,
            // but a hand-edited key should not be silently taken over.
            if (cmd == null || ExeFromCommand(cmd).StartsWith(fullDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
                || !File.Exists(ExeFromCommand(cmd)))
                Registry.CurrentUser.DeleteSubKeyTree($@"Software\Classes\{progId}", throwOnMissingSubKey: false);
        }
        foreach (var id in aumids)
        {
            Registry.CurrentUser.DeleteSubKeyTree($@"Software\Clients\StartMenuInternet\TieFox-{id}", throwOnMissingSubKey: false);
            using (var reg = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", writable: true))
                reg?.DeleteValue($"TieFox-{id}", throwOnMissingValue: false);
            using (var run = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", writable: true))
            {
                var value = run?.GetValue($"Mozilla-TieFox-{id}") as string;
                if (value != null && value.IndexOf(fullDir, StringComparison.OrdinalIgnoreCase) >= 0)
                    run!.DeleteValue($"Mozilla-TieFox-{id}", throwOnMissingValue: false);
            }
            foreach (var prefix in new[] { "TieFoxToast-", "FirefoxToast-" })
            {
                var toastKey = $@"Software\Classes\AppUserModelId\{prefix}{id}";
                var icon = RegistryValue(toastKey, "IconUri");
                if (icon != null && icon.StartsWith(fullDir, StringComparison.OrdinalIgnoreCase))
                    Registry.CurrentUser.DeleteSubKeyTree(toastKey, throwOnMissingSubKey: false);
            }
        }
        using (var task = Registry.CurrentUser.OpenSubKey(@"Software\Mozilla\TieFox\TaskBarIDs", writable: true))
        {
            if (task != null)
                foreach (var name in task.GetValueNames())
                    if (name.Equals(fullDir, StringComparison.OrdinalIgnoreCase)
                        || name.Equals(CanonicalDir(fullDir), StringComparison.OrdinalIgnoreCase))
                        task.DeleteValue(name, throwOnMissingValue: false);
        }
        foreach (var exeName in new[] { "tiefox.exe", "firefox.exe" })
        {
            var appPath = RegistryValue($@"Software\Microsoft\Windows\CurrentVersion\App Paths\{exeName}", "");
            if (appPath != null && ExeFromCommand(appPath).StartsWith(fullDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                Registry.CurrentUser.DeleteSubKeyTree($@"Software\Microsoft\Windows\CurrentVersion\App Paths\{exeName}", throwOnMissingSubKey: false);
        }
        // UserChoice / OpenWithProgids entries naming our ProgIDs:
        // leaving them points Windows at a deleted ProgID.
        foreach (var scheme in UrlAssociations)
            CleanUserChoice($@"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\{scheme}\UserChoice", progIds);
        foreach (var ext in FileAssociations.Concat(new[] { ".pdf" }))
        {
            CleanUserChoice($@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}\UserChoice", progIds);
            using var openWith = Registry.CurrentUser.OpenSubKey(
                $@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}\OpenWithProgids", writable: true);
            if (openWith != null)
                foreach (var progId in progIds) openWith.DeleteValue(progId, throwOnMissingValue: false);
        }
        // Legacy Fluent registration, if it pointed here.
        var legacyCmd = RegistryValue(@"Software\Classes\TieFoxHTML\shell\open\command", "");
        if (legacyCmd == null || ExeFromCommand(legacyCmd).StartsWith(fullDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
            || !File.Exists(ExeFromCommand(legacyCmd)))
        {
            Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\TieFoxHTML", throwOnMissingSubKey: false);
            Registry.CurrentUser.DeleteSubKeyTree(@"Software\TieFox", throwOnMissingSubKey: false);
            using var reg = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", writable: true);
            if ((reg?.GetValue("TieFox") as string) == @"Software\TieFox\Capabilities")
                reg.DeleteValue("TieFox", throwOnMissingValue: false);
        }
    }

    private static void CleanUserChoice(string keyPath, List<string> progIds)
    {
        try
        {
            var progId = RegistryValue(keyPath, "ProgId");
            if (progId != null && progIds.Contains(progId, StringComparer.OrdinalIgnoreCase))
                Registry.CurrentUser.DeleteSubKeyTree(keyPath, throwOnMissingSubKey: false);
        }
        catch { /* UserChoice keys are ACL-protected on some builds; Windows falls back when the ProgID is gone */ }
    }

    // ---- CityHash64 (install hash), transcribed from
    // other-licenses/nsis/Contrib/CityHash/cityhash/city.cpp, the
    // same code GetInstallHash uses. ----
    private static ulong CityHash64(byte[] s)
    {
        const ulong k0 = 0xc3a5c85c97cb3127UL;
        const ulong k1 = 0xb492b66fbe98f273UL;
        const ulong k2 = 0x9ae16a3b2f90404fUL;
        const ulong k3 = 0xc949d7c7509e6557UL;
        static ulong Rotate(ulong v, int shift) => shift == 0 ? v : (v >> shift) | (v << (64 - shift));
        static ulong ShiftMix(ulong v) => v ^ (v >> 47);
        static ulong HashLen16(ulong u, ulong v)
        {
            const ulong kMul = 0x9ddfea08eb382d69UL;
            var a = (u ^ v) * kMul;
            a ^= a >> 47;
            var b = (v ^ a) * kMul;
            b ^= b >> 47;
            b *= kMul;
            return b;
        }
        ulong Load64(int offset) => BitConverter.ToUInt64(s, offset);
        uint Load32(int offset) => BitConverter.ToUInt32(s, offset);
        (ulong, ulong) WeakHash(int offset, ulong a, ulong b)
        {
            var w = Load64(offset); var x = Load64(offset + 8);
            var y = Load64(offset + 16); var z = Load64(offset + 24);
            a += w;
            b = Rotate(b + a + z, 21);
            var c = a;
            a += x; a += y;
            b += Rotate(a, 44);
            return (a + z, b + c);
        }
        var len = s.Length;
        unchecked
        {
            if (len <= 16)
            {
                if (len > 8)
                {
                    var a = Load64(0);
                    var b = Load64(len - 8);
                    return HashLen16(a, Rotate(b + (ulong)len, len)) ^ b;
                }
                if (len >= 4)
                {
                    var a = Load32(0);
                    return HashLen16((ulong)len + ((ulong)a << 3), Load32(len - 4));
                }
                if (len > 0)
                {
                    uint y = (uint)s[0] + ((uint)s[len >> 1] << 8);
                    uint z = (uint)len + ((uint)s[len - 1] << 2);
                    return ShiftMix(y * k2 ^ z * k3) * k2;
                }
                return k2;
            }
            if (len <= 32)
            {
                var a = Load64(0) * k1;
                var b = Load64(8);
                var c = Load64(len - 8) * k2;
                var d = Load64(len - 16) * k0;
                return HashLen16(Rotate(a - b, 43) + Rotate(c, 30) + d,
                                 a + Rotate(b ^ k3, 20) - c + (ulong)len);
            }
            if (len <= 64)
            {
                var z = Load64(24);
                var a = Load64(0) + ((ulong)len + Load64(len - 16)) * k0;
                var b = Rotate(a + z, 52);
                var c = Rotate(a, 37);
                a += Load64(8);
                c += Rotate(a, 7);
                a += Load64(16);
                var vf = a + z;
                var vs = b + Rotate(a, 31) + c;
                a = Load64(16) + Load64(len - 32);
                z = Load64(len - 8);
                b = Rotate(a + z, 52);
                c = Rotate(a, 37);
                a += Load64(len - 24);
                c += Rotate(a, 7);
                a += Load64(len - 16);
                var wf = a + z;
                var ws = b + Rotate(a, 31) + c;
                var r = ShiftMix((vf + ws) * k2 + (wf + vs) * k0);
                return ShiftMix(r * k0 + vs) * k2;
            }
            var x = Load64(0);
            var y2 = Load64(len - 16) ^ k1;
            var z2 = Load64(len - 56) ^ k0;
            var v = WeakHash(len - 64, (ulong)len, y2);
            var w = WeakHash(len - 32, (ulong)len * k1, k0);
            z2 += ShiftMix(v.Item2) * k1;
            x = Rotate(z2 + x, 39) * k1;
            y2 = Rotate(y2, 33) * k1;
            var remaining = (len - 1) & ~63;
            var offset = 0;
            do
            {
                x = Rotate(x + y2 + v.Item1 + Load64(offset + 16), 37) * k1;
                y2 = Rotate(y2 + v.Item2 + Load64(offset + 48), 42) * k1;
                x ^= w.Item2;
                y2 ^= v.Item1;
                z2 = Rotate(z2 ^ w.Item1, 33);
                v = WeakHash(offset, v.Item2 * k1, x + w.Item1);
                w = WeakHash(offset + 32, z2 + w.Item2, y2);
                (z2, x) = (x, z2);
                offset += 64;
                remaining -= 64;
            } while (remaining != 0);
            return HashLen16(HashLen16(v.Item1, w.Item1) + ShiftMix(y2) * k1 + z2,
                             HashLen16(v.Item2, w.Item2) + x);
        }
    }
}
