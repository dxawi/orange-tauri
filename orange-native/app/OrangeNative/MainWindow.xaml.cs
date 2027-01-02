using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.System;

namespace OrangeNative;

public sealed partial class MainWindow : Window
{
    private const string AppVersion = "0.7.10";

    // WinUI COM 异常 Message 常为空，界面只剩「加载失败：」没法查，
    // 空时带上异常类型名
    private static string ErrText(Exception ex) =>
        string.IsNullOrWhiteSpace(ex.Message) ? ex.GetType().Name : ex.Message;
    private readonly SidecarClient _sidecar = new() { Version = AppVersion };
    private MpvPlayer? _player;
    private StoreData _store = new();
    private List<Site> _sites = new();
    private int _siteIndex;
    private int _speedIndex = 1;
    private List<string> _configHistory = new();
    private Site? _site;
    private string _configUrl = "";
    private List<Category> _categories = new();
    private Category? _category;
    private int _page = 1, _pageCount = 1;
    private Vod? _bannerVod, _detailVod;
    private string _detailSiteKey = "";
    private int _flagIndex, _epIndex;
    private readonly List<Button> _flagButtons = new();
    private bool _epReverse; private int _epGroup;
    private bool _mini, _fullscreen, _seeking, _ready, _playing;
    // 小窗状态保持：进小窗前记下窗口位置/大小/是否最大化，返回时原样恢复；
    // 小窗里进全屏，Esc 退出全屏回到小窗（不是大窗），播放状态全程不动
    private Windows.Graphics.PointInt32 _preMiniPos;
    private Windows.Graphics.SizeInt32 _preMiniSize;
    private bool _preMiniMaximized, _hasPreMini, _returnToMini;
    private bool _titleBarDetached;
    private string _savedMode = "";
    private bool _selectMode;
    private long _searchToken;
    private readonly DispatcherTimer _tick = new() { Interval = TimeSpan.FromMilliseconds(500) };
    private DateTime _lastSave = DateTime.MinValue;
    private double _resumeAt;
    private string _dataDir = "";
    private long _playToken;
    private DateTime _ignoreEndedUntil = DateTime.MinValue;
    private DateTime _suppressPosterClickUntil = DateTime.MinValue;
    private DateTime _lastPointerMove = DateTime.UtcNow;
    private int _autoRetry;
    private bool _loadingSettings;
    private long _navToken, _detailToken;
    private bool _loadingEpisode, _resumeSeekSent, _loadingPage;
    private DateTime _loadStartedAt = DateTime.MinValue;
    private long _watchdogToken = -1;
    private double _preMuteVolume = 100;
    // 本地偏好（音量/倍速/窗口/片头片尾按剧），落 native-settings.json
    private sealed class NativeSettings
    {
        public double Volume { get; set; } = 100;
        public int SpeedIndex { get; set; } = 1;
        public int WinW { get; set; } = 1360;
        public int WinH { get; set; } = 860;
        public Dictionary<string, int[]> Skip { get; set; } = new(); // 剧名 -> [片头秒, 片尾秒]
    }
    private NativeSettings _settings = new();
    private string _introDoneKey = "", _outroDoneKey = "";

    public MainWindow()
    {
        InitializeComponent();
        try
        {
            // 原版一排顶栏：标题栏融入通栏米白顶栏，窗口按钮同排右侧，
            // 不再有白色系统标题栏（Gong 2027-01-02 定版截图）。
            ExtendsContentIntoTitleBar = true;
            SetTitleBar(TopBar);
            var tb = AppWindow.TitleBar;
            var clear = Windows.UI.Color.FromArgb(0, 0, 0, 0);
            var fg = Windows.UI.Color.FromArgb(255, 60, 66, 74);
            tb.BackgroundColor = clear; tb.ForegroundColor = fg;
            tb.InactiveBackgroundColor = clear;
            tb.InactiveForegroundColor = Windows.UI.Color.FromArgb(255, 163, 167, 173);
            tb.ButtonBackgroundColor = clear; tb.ButtonForegroundColor = fg;
            tb.ButtonInactiveBackgroundColor = clear;
            tb.ButtonInactiveForegroundColor = Windows.UI.Color.FromArgb(255, 163, 167, 173);
            tb.ButtonHoverBackgroundColor = Windows.UI.Color.FromArgb(255, 237, 232, 222);
            tb.ButtonHoverForegroundColor = Windows.UI.Color.FromArgb(255, 194, 65, 12);
            tb.ButtonPressedBackgroundColor = Windows.UI.Color.FromArgb(255, 255, 237, 213);
            tb.ButtonPressedForegroundColor = Windows.UI.Color.FromArgb(255, 194, 65, 12);
            SetCaptionDark(false);
        }
        catch { }
        SetNavSelected(NavHome); // 首页初始橙底白字
        AppWindow.Resize(new Windows.Graphics.SizeInt32(1360, 860));
        Closed += OnClosed;
        // 全屏顶部白线：切 presenter 后系统会把标题栏高度重置回来，
        // 窗口一变就重申收起+纯黑（Gong 反复反馈白线还在）
        AppWindow.Changed += (_, _) => { if (_fullscreen || _mini) ApplyFullscreenChrome(); };
        if (Content is FrameworkElement root)
        {
            // handledEventsToo：焦点在按钮/滑杆/播放面板时按键被控件吃掉，
            // 普通 KeyDown 收不到 Esc（Gong 真机反馈 Esc 退不了全屏）。
            // 只注册 PreviewKeyDown 一条：同时注册 KeyDown 会让同一次 Esc
            // 来两遍，退出全屏（搬播放器+换 presenter）耗时超过 80ms 去重
            // 窗口时，第二遍落到「停止播放」，Esc 后就播不了了
            // （v0.6.7 真机事故：画面停在「已停止，点选集播放」）。
            root.AddHandler(UIElement.PreviewKeyDownEvent,
                new KeyEventHandler(OnRootKeyDown), true);
        }
        // 详情页铺满：播放器按左栏宽度 16:9 定高（封顶不超一屏），
        // 右侧线路+选集框与播放器等高、上下对齐（Gong 定版）
        DetailMainGrid.SizeChanged += (_, _) => SyncDetailHeights();
        DetailLayer.SizeChanged += (_, _) => SyncDetailHeights();
        DetailIntroCard.SizeChanged += (_, _) => SyncDetailHeights();
        // 右侧等分网格随面板宽度自适应，不需按宽重建（重建会重置滚动）
        ContentScroll.SizeChanged += (_, _) => { SyncPosterGridSize(); SyncBannerWidth(); };
        ContentStack.SizeChanged += (_, _) => SyncPosterGridSize();
        // 顶栏窄窗口：站点/搜索胶囊弹性收缩（XAML 星列），再窄先收品牌字，
        // 搜索按钮永远完整可见、不被右上角窗口按钮盖住
        TopBar.SizeChanged += (_, _) =>
        {
            var vis = TopBar.ActualWidth < 1020
                ? Visibility.Collapsed : Visibility.Visible;
            if (BrandText.Visibility != vis) BrandText.Visibility = vis;
        };
        // 横幅对齐靠实测海报排：网格每次布局完成（缩放/滚动条/列数变化）后重测。
        // 注意：LayoutUpdated 里绝不能改网格尺寸（SyncPosterGridSize 改
        // ItemWidth/ItemHeight 会再次触发布局，滚动条出现/消失时可用宽度
        // 来回跳，布局循环异常直接闪退，v0.7.9 真机打开就退）。网格尺寸
        // 只由 SizeChanged 驱动，LayoutUpdated 只做只读测量+横幅对齐。
        PosterGrid.LayoutUpdated += (_, _) => SyncBannerWidth();
        // 列表下滑接近底部自动加载下一页，不用点「加载更多」
        ContentScroll.ViewChanged += (_, _) =>
        {
            if (_category == null || _loadingPage) return;
            bool more = _pageCount > 0 ? _page < _pageCount : true;
            if (!more) return;
            if (ContentScroll.VerticalOffset >=
                ContentScroll.ScrollableHeight - 700)
                _ = LoadCategoryAsync(_category, _page + 1);
        };
        EpisodePanelScroll.PointerWheelChanged += (_, e) =>
        {
            int d = e.GetCurrentPoint(EpisodePanelScroll).Properties.MouseWheelDelta;
            EpisodePanelScroll.ChangeView(null,
                Math.Max(0, EpisodePanelScroll.VerticalOffset - d), null, true);
            e.Handled = true;
        };
        _tick.Tick += (_, _) => OnTick();
        _tick.Start();
        _ = BootAsync();
    }


    // 窗口按钮配色：浅色页米白、播放全屏/小窗纯黑（治顶部白条、白/红悬停突兀）
    private void SetCaptionDark(bool dark)
    {
        try
        {
            var tb = AppWindow.TitleBar;
            // 深色时标题栏/按钮底用与播放顶栏一致的不透明黑：
            // 透明底会透出系统白色非客户区，全屏顶部留一条白线
            var bg = dark ? Windows.UI.Color.FromArgb(255, 17, 17, 23)
                          : Windows.UI.Color.FromArgb(0, 0, 0, 0);
            var fg = dark ? Windows.UI.Color.FromArgb(255, 255, 255, 255)
                          : Windows.UI.Color.FromArgb(255, 60, 66, 74);
            tb.BackgroundColor = bg; tb.ForegroundColor = fg;
            tb.InactiveBackgroundColor = bg; tb.InactiveForegroundColor = fg;
            tb.ButtonBackgroundColor = bg; tb.ButtonForegroundColor = fg;
            tb.ButtonInactiveBackgroundColor = bg;
            tb.ButtonInactiveForegroundColor = fg;
            tb.ButtonHoverBackgroundColor = dark
                ? Windows.UI.Color.FromArgb(255, 42, 42, 42)
                : Windows.UI.Color.FromArgb(255, 237, 232, 222);
            tb.ButtonHoverForegroundColor = dark
                ? Windows.UI.Color.FromArgb(255, 255, 255, 255)
                : Windows.UI.Color.FromArgb(255, 194, 65, 12);
            tb.ButtonPressedBackgroundColor = tb.ButtonHoverBackgroundColor;
            tb.ButtonPressedForegroundColor = tb.ButtonHoverForegroundColor;
            RootGrid.Background = new Microsoft.UI.Xaml.Media.SolidColorBrush(dark
                ? Windows.UI.Color.FromArgb(255, 0, 0, 0)
                : Windows.UI.Color.FromArgb(255, 247, 245, 240));
        }
        catch { }
    }

    // 播放器在详情页内嵌 / 全屏小窗铺满之间搬家（同一 SwapChainPanel 不重建）
    // 已经在目标宿主里就不要搬：SwapChainPanel 反复摘挂可能抛异常，
    // 而 OpenDetail 是 fire-and-forget，异常被吞后详情请求根本没发出去，
    // 界面就一直停在「加载详情…」（v0.6.6 真机事故）。搬家失败也不能
    // 挡住详情加载，所以这里兜底不抛。
    private void MovePlayer(bool overlay)
    {
        try
        {
            var target = overlay
                ? (Microsoft.UI.Xaml.Controls.Panel)OverlayHost
                : InlinePlayerHost;
            if (!ReferenceEquals(PlayerRoot.Parent, target))
            {
                if (PlayerRoot.Parent is Microsoft.UI.Xaml.Controls.Panel parent)
                    parent.Children.Remove(PlayerRoot);
                target.Children.Add(PlayerRoot);
            }
        }
        catch { /* 搬不动就留在原地，详情照常加载 */ }
        PlayerRoot.CornerRadius = new CornerRadius(overlay ? 0 : 12);
        // 覆盖层（全屏/小窗）顶栏右侧留出窗口按钮位，分辨率等文字不被遮
        PlayerTopBar.Padding = overlay
            ? new Thickness(20, 0, 160, 0) : new Thickness(20, 0, 20, 0);
        OverlayHost.Visibility = overlay ? Visibility.Visible : Visibility.Collapsed;
        InlinePlayerHost.Visibility = overlay ? Visibility.Collapsed : Visibility.Visible;
        DetailPosterHost.Visibility = Visibility.Collapsed;
        if (overlay)
        {
            PlayerRoot.Width = double.NaN;
            PlayerRoot.Height = double.NaN;
        }
        else SyncDetailHeights();
    }

    private static void SetWidthIfChanged(FrameworkElement el, double w)
    {
        if (double.IsNaN(el.Width) || Math.Abs(el.Width - w) > 1) el.Width = w;
    }

    // 详情页显式像素定宽（v0.7.5 修 v0.7.4 回归）：v0.7.3 把右列改成
    // star+MinWidth/MaxWidth 后，DetailMainGrid 在 ScrollViewer/StackPanel
    // 里按播放器宿主的内容期望尺寸量宽，左列撑满整宽、右侧线路/选集
    // 被挤出屏幕，画面只剩右半边。改由代码按窗口实际宽度算左右像素宽
    // 并逐个钉死宿主宽度，不再依赖 star 列在无限测量下的分配。
    private void SyncDetailHeights()
    {
        double total = DetailLayer.ActualWidth - 48; // DetailScroll 左右 Padding 24
        if (total < 700) return;
        double rightW = Math.Clamp(total * 0.33, 380, 470);
        if (total - rightW - 16 < 420) rightW = Math.Max(320, total - 436);
        double leftW = total - rightW - 16;
        SetWidthIfChanged(DetailContentStack, total);
        SetWidthIfChanged(DetailMainGrid, total);
        if (Math.Abs(DetailLeftCol.Width.Value - leftW) > 1)
            DetailLeftCol.Width = new GridLength(leftW);
        if (Math.Abs(DetailRightCol.Width.Value - rightW) > 1)
            DetailRightCol.Width = new GridLength(rightW);
        SetWidthIfChanged(DetailLeftStack, leftW);
        SetWidthIfChanged(DetailPosterHost, leftW);
        SetWidthIfChanged(InlinePlayerHost, leftW);
        SetWidthIfChanged(DetailSidePanel, rightW);
        double introH = DetailIntroCard.ActualHeight;
        double h = leftW * 9.0 / 16.0;
        double cap = Math.Max(492, DetailLayer.ActualHeight - 140 - introH);
        h = Math.Clamp(h, 492, cap);
        if (Math.Abs(InlinePlayerHost.Height - h) > 1)
            InlinePlayerHost.Height = h;
        // 内嵌时播放器根与宿主同宽同高，SwapChainPanel 随之拿到正确尺寸，
        // libmpv 画面完整居中，不再右偏只剩半边
        if (!_fullscreen && !_mini &&
            ReferenceEquals(PlayerRoot.Parent, InlinePlayerHost))
        {
            SetWidthIfChanged(PlayerRoot, leftW);
            if (double.IsNaN(PlayerRoot.Height) ||
                Math.Abs(PlayerRoot.Height - h) > 1)
                PlayerRoot.Height = h;
        }
        // 右侧线路+选集总高与播放器一致，顶部和底部对齐（简介在下方铺满总宽）
        if (Math.Abs(DetailSidePanel.Height - h) > 1)
            DetailSidePanel.Height = h;
    }

    private async Task BootAsync()
    {
        try
        {
            var dir = Path.Combine(Environment.GetFolderPath(
                Environment.SpecialFolder.LocalApplicationData), "OrangeNative");
            Directory.CreateDirectory(dir);
            _dataDir = dir;
            LoadNativeSettings();
            AppWindow.Resize(new Windows.Graphics.SizeInt32(
                Math.Max(900, _settings.WinW), Math.Max(560, _settings.WinH)));
            SideStatus.Text = "后台启动中…";
            await _sidecar.StartAsync(dir);
            _store = await _sidecar.GetStoreAsync();
            _configUrl = _store.ConfigUrl;
            ConfigBox.Text = _configUrl;
            _configHistory = _store.ConfigHistory.ToList();
            _player = new MpvPlayer(Panel);
            _player.PlaybackEnded += () =>
            {
                // 片尾切集/手动切集后旧流 ended 不再连环跳一集
                if (_loadingEpisode || DateTime.UtcNow < _ignoreEndedUntil) return;
                if (!_playing) return;
                _ = PlayEpisodeAsync(_epIndex + 1);
            };
            _player.Error += OnPlayerError;
            _loadingSettings = true;
            VolumeSlider.Value = _settings.Volume;
            _speedIndex = Math.Clamp(_settings.SpeedIndex, 0, 4);
            SpeedBtn.Content = SpeedLabels[_speedIndex];
            _loadingSettings = false;
            try { _player.Initialize(); _player.SetVolume(_settings.Volume); }
            catch (Exception ex) { SideStatus.Text = "播放内核初始化失败：" + ex.Message; }
            _ready = true;
            if (!string.IsNullOrWhiteSpace(_configUrl))
                await LoadConfigAsync(_configUrl);
            else
            {
                SideStatus.Text = "还没配置，去设置里粘贴配置地址";
                EmptyText.Text = "还没配置，去设置里粘贴配置地址";
            }
        }
        catch (Exception ex)
        {
            SideStatus.Text = "启动失败：" + ex.Message;
            EmptyText.Text = "后台没起来：" + ex.Message;
        }
    }

    private async Task LoadConfigAsync(string url)
    {
        SideStatus.Text = "加载配置…";
        var cfg = await _sidecar.LoadConfigAsync(url);
        _configUrl = cfg.ConfigUrl.Length > 0 ? cfg.ConfigUrl : url;
        _sites = cfg.Sites.Where(s => s.IsSupported).ToList();
        // 站点置顶口径与现版一致
        string[] pin = { "剧踪", "厂长", "咕噜", "金牌", "西瓜" };
        _sites = _sites.OrderBy(s =>
        {
            int i = Array.FindIndex(pin, p => s.Name.Contains(p));
            return i < 0 ? 99 : i;
        }).ToList();
        
        if (cfg.ConfigHistory.Count > 0) _configHistory = cfg.ConfigHistory.ToList();
        SideStatus.Text = $"共 {_sites.Count} 个可用站" +
            (cfg.Notice.Length > 0 ? " · " + cfg.Notice : "");
        if (_sites.Count > 0)
        {
            _siteIndex = 0;
            _site = _sites[0];
            SiteBtnText.Text = _site.Name;
            await LoadHomeAsync(); // 首页=当前源推荐
        }
        else EmptyText.Text = "没有可用站，换个配置试试";
    }


    // 海报网格随窗口自适应（Gong 真机：未最大化时右边整片空）。
    // 根源：卡片固定 178 宽 + 内容栈在可横滚 ScrollViewer 里按内容期望
    // 宽度定宽，窗口变宽列数不增、右边留大空白。改法：内容栈铺满视口
    // （XAML 禁横滚+去 MaxWidth），这里按可用宽度算列数（目标卡宽约
    // 182），列宽等分可用宽度、卡高按原 178:312 比例，整排拉伸填满；
    // 分类/搜索/收藏/历史共用同一网格，一并生效。
    private bool _syncingPosterGrid;
    private double _posterGridBasis;
    private void SyncPosterGridSize()
    {
        // 防重入+防布局循环（v0.7.9 打开闪退）：改 ItemWidth/ItemHeight
        // 会触发布局与 SizeChanged，处理中再进来直接返回；可用宽度以
        // ContentScroll 外宽为基准（不随竖滚动条出现/消失跳动），并预留
        // 滚动条宽，断开「改尺寸→滚动条 toggling→宽度变→再改尺寸」回路。
        if (_syncingPosterGrid) return;
        try
        {
            double basis = ContentScroll.ActualWidth;
            if (basis < 300) return;
            // 迟滞：窗口宽度变化不足 24px 不重排，避免临界宽度反复横跳
            if (Math.Abs(basis - _posterGridBasis) < 24
                && _posterGridBasis > 0) return;
            if (PosterGrid.ItemsPanelRoot is not ItemsWrapGrid wrap) return;
            double avail = basis - 64 - 16; // ContentScroll 左右 Padding + 滚动条预留
            int cols = Math.Clamp((int)Math.Round(avail / 190.0), 2, 10);
            double itemW = Math.Floor(avail / cols);
            double cardH = (itemW - 8) * 312.0 / 178.0;
            double itemH = Math.Ceiling(cardH) + 14;
            _posterGridBasis = basis;
            if (Math.Abs(wrap.ItemWidth - itemW) <= 0.5
                && Math.Abs(wrap.ItemHeight - itemH) <= 0.5) return;
            _syncingPosterGrid = true;
            try
            {
                wrap.ItemWidth = itemW;
                wrap.ItemHeight = itemH;
            }
            finally { _syncingPosterGrid = false; }
        }
        catch { /* 布局同步失败绝不能带崩启动，下次 SizeChanged 再试 */ }
    }

    // 横幅左右边缘与下方小海报排严格对齐（Gong 定版）：不再按卡宽+间距估算
    // （GridView 容器自带内边距，估算与实际排布差一截，v0.7.6 真机右边缘短一截）。
    // 布局完成后实测第一排海报卡的左右边缘，横幅左距与宽度直接对齐实测值；
    // 窗口缩放、滚动条出现、列数变化都会触发 LayoutUpdated 重测。
    private bool _syncingBanner;
    private void SyncBannerWidth()
    {
        try { SyncBannerWidthCore(); }
        catch { /* 测量失败不带崩界面，下次布局再测 */ }
    }
    private void SyncBannerWidthCore()
    {
        if (_syncingBanner || Banner.Visibility != Visibility.Visible) return;
        int n = PosterGrid.Items.Count;
        if (n == 0) return;
        double left = double.NaN, right = 0, firstTop = double.NaN;
        for (int i = 0; i < Math.Min(n, 40); i++)
        {
            if (PosterGrid.ContainerFromIndex(i) is not FrameworkElement container) continue;
            var card = FindPosterCard(container);
            if (card == null || card.ActualWidth < 10) continue;
            var pos = card.TransformToVisual(PosterGrid)
                .TransformPoint(new Windows.Foundation.Point(0, 0));
            if (double.IsNaN(firstTop)) firstTop = pos.Y;
            if (pos.Y > firstTop + 1) break; // 只量第一排
            if (double.IsNaN(left)) left = pos.X;
            right = Math.Max(right, pos.X + card.ActualWidth);
        }
        if (double.IsNaN(left) || right - left < 200) return;
        double w = right - left;
        if (!double.IsNaN(Banner.Width) && Math.Abs(Banner.Width - w) <= 0.5
            && Math.Abs(Banner.Margin.Left - left) <= 0.5) return;
        _syncingBanner = true;
        try
        {
            Banner.Margin = new Thickness(left, 0, 0, 0);
            Banner.Width = w;
        }
        finally { _syncingBanner = false; }
    }

    private static FrameworkElement? FindPosterCard(DependencyObject root)
    {
        int count = VisualTreeHelper.GetChildrenCount(root);
        for (int i = 0; i < count; i++)
        {
            var child = VisualTreeHelper.GetChild(root, i);
            if (child is FrameworkElement fe && fe.Tag as string == "PosterCard") return fe;
            var found = FindPosterCard(child);
            if (found != null) return found;
        }
        return null;
    }

    private void ShowPosters(List<Vod> list, string title,
        bool showBanner = true, bool keepScroll = false)
    {
        LoadMoreBtn.Visibility = Visibility.Collapsed;
        ClearSavedBtn.Visibility = Visibility.Collapsed;
        SelectSavedBtn.Visibility = Visibility.Collapsed;
        _savedMode = ""; ExitSelectMode();
        SectionTitle.Text = title;
        PosterGrid.ItemsSource = list;
        EmptyText.Text = list.Count == 0 ? "这里还没有内容" : "";
        // 横幅优先真横图（PicSlide），没有才用竖海报右侧原比例显示，不硬拉伸
        _bannerVod = showBanner
            ? list.FirstOrDefault(v => !string.IsNullOrEmpty(v.PicSlide))
              ?? list.FirstOrDefault(v => !string.IsNullOrEmpty(v.DisplayPicSlide))
            : null;
        if (_bannerVod != null)
        {
            Banner.Visibility = Visibility.Visible;
            BannerTitle.Text = _bannerVod.Name;
            BannerRemark.Text = _bannerVod.Remark;
            var bannerVod = _bannerVod;
            BannerImage.Source = null; BannerBackdrop.Source = null;
            _ = PosterLoader.LoadAsync(new[] { bannerVod.DisplayPicSlide,
                Vod.NormalizePic(bannerVod.PicSlide), Vod.NormalizePic(bannerVod.Pic) }, 720)
                .ContinueWith(t =>
                {
                    if (_bannerVod == bannerVod && t.Result != null)
                    {
                        BannerBackdrop.Source = t.Result;
                        BannerImage.Source = t.Result;
                    }
                }, TaskScheduler.FromCurrentSynchronizationContext());
        }
        else Banner.Visibility = Visibility.Collapsed;
        SyncPosterGridSize();
        SyncBannerWidth();
        if (!keepScroll) ContentScroll.ChangeView(null, 0, null);
    }

    private static Microsoft.UI.Xaml.Media.SolidColorBrush Brush(byte r, byte g, byte b) =>
        new(Windows.UI.Color.FromArgb(255, r, g, b));

    // 线路/分组药丸悬停兜底：代码事件改色，不只靠模板 VisualState
    private static void ChipHover(Button b, Func<bool> selected)
    {
        b.PointerEntered += (_, _) => { if (!selected()) { b.Background = Brush(255, 243, 232); b.Foreground = Brush(194, 65, 12); b.BorderBrush = Brush(249, 115, 22); } };
        b.PointerExited += (_, _) =>
        {
            bool on = selected();
            b.Background = on ? Brush(249, 115, 22) : Brush(255, 253, 249);
            b.Foreground = on ? Brush(255, 255, 255) : Brush(43, 43, 46);
            b.BorderBrush = on ? Brush(249, 115, 22) : Brush(232, 226, 216);
        };
    }

    // 自绘下拉行：悬停用代码事件直接改色（ComboBox 模板 PointerOver 真机不生效）
    private Button HoverRow(string text, bool selected, Action onClick)
    {
        var normal = new Microsoft.UI.Xaml.Media.SolidColorBrush(
            Windows.UI.Color.FromArgb(255, selected ? (byte)255 : (byte)255,
                selected ? (byte)237 : (byte)253, selected ? (byte)213 : (byte)249));
        // 悬停比当前站更深一档，两者能区分；移开恢复
        var hover = new Microsoft.UI.Xaml.Media.SolidColorBrush(
            Windows.UI.Color.FromArgb(255, 253, 186, 116));
        var ink = new Microsoft.UI.Xaml.Media.SolidColorBrush(
            Windows.UI.Color.FromArgb(255, 43, 43, 46));
        var orange = new Microsoft.UI.Xaml.Media.SolidColorBrush(
            Windows.UI.Color.FromArgb(255, 194, 65, 12));
        var b = new Button
        {
            // 默认 Button 模板 PointerOver 会盖掉代码设的 Background，
            // 悬停跟随真机不生效；用无 VisualState 的自绘模板
            Style = (Style)RootGrid.Resources["HoverRowBtn"],
            Content = text,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Left,
            Padding = new Thickness(14, 9, 14, 9),
            CornerRadius = new CornerRadius(8),
            BorderThickness = new Thickness(0),
            Background = normal,
            Foreground = selected ? orange : ink,
            FontWeight = selected ? Microsoft.UI.Text.FontWeights.Bold
                                  : Microsoft.UI.Text.FontWeights.Normal,
            FontSize = 14,
        };
        b.PointerEntered += (_, _) => { b.Background = hover; b.Foreground = orange; };
        b.PointerMoved += (_, _) => { b.Background = hover; b.Foreground = orange; };
        b.PointerExited += (_, _) => { b.Background = normal; b.Foreground = selected ? orange : ink; };
        b.Click += (_, _) => onClick();
        return b;
    }

    private static Flyout ListFlyout(IEnumerable<Button> rows, double width)
    {
        var panel = new StackPanel { Spacing = 2, Width = width };
        foreach (var r in rows) panel.Children.Add(r);
        var scroll = new ScrollViewer
        {
            Content = panel,
            MaxHeight = 520,
            Padding = new Thickness(6),
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
        };
        // Flyout 里滚轮默认不滚列表（Gong 真机反馈换源滚动无效），手动接管
        scroll.PointerWheelChanged += (_, e) =>
        {
            int d = e.GetCurrentPoint(scroll).Properties.MouseWheelDelta;
            scroll.ChangeView(null, Math.Max(0, scroll.VerticalOffset - d), null, true);
            e.Handled = true;
        };
        return new Flyout { Content = scroll };
    }

    private void OnSiteBtnClick(object sender, RoutedEventArgs e)
    {
        if (_sites.Count == 0) return;
        Flyout? fly = null;
        var rows = _sites.Select((site, i) => HoverRow(site.Name, i == _siteIndex, async () =>
        {
            fly?.Hide();
            if (i == _siteIndex) return;
            _siteIndex = i;
            _site = _sites[i];
            SiteBtnText.Text = _site.Name;
            await LoadHomeAsync();
        })).ToList();
        fly = ListFlyout(rows, 240);
        fly.ShowAt(SiteBtn);
    }

    private void OnConfigHistoryClick(object sender, RoutedEventArgs e)
    {
        if (_configHistory.Count == 0) return;
        Flyout? fly = null;
        var rows = _configHistory.Select(url => HoverRow(url, url == ConfigBox.Text, () =>
        {
            fly?.Hide();
            ConfigBox.Text = url;
        })).ToList();
        fly = ListFlyout(rows, 560);
        fly.ShowAt(ConfigHistoryBtn);
    }

    private async Task LoadHomeAsync(bool categoriesOnly = false)
    {
        if (_site == null) return;
        var site = _site;
        long token = ++_navToken;
        SideStatus.Text = "加载 " + site.Name + "…";
        try
        {
            var home = await _sidecar.HomeAsync(site.Key);
            if (token != _navToken) return;
            _categories = home.Categories;
            CategoryBar.Children.Clear();
            foreach (var c in _categories)
            {
                var b = new Button { Content = c.Name, Tag = c, Style = (Style)RootGrid.Resources["CatBtn"] };
                b.PointerEntered += (_, _) => b.Foreground = Brush(194, 65, 12);
                b.PointerExited += (_, _) => b.Foreground =
                    _category != null && _category.Id == c.Id ? Brush(194, 65, 12) : Brush(60, 66, 74);
                b.Click += async (_, _) => await LoadCategoryAsync(c, 1);
                CategoryBar.Children.Add(b);
            }
            _category = null; _page = 1; _pageCount = 1;
            LoadMoreBtn.Visibility = Visibility.Collapsed;
            var list = home.List;
            if ((list.Count == 0 || list.All(v => string.IsNullOrEmpty(v.DisplayPic)))
                && _categories.Count > 0)
            {
                await LoadCategoryAsync(_categories[0], 1);
                return;
            }
            foreach (var v in list) { v.SiteKey = site.Key; v.SiteName = site.Name; }
            ShowPosters(list, site.Name + " · 推荐");
            SideStatus.Text = site.Name + " 已加载";
        }
        catch (Exception ex) { EmptyText.Text = "加载失败：" + ErrText(ex); }
    }

    private async Task LoadCategoryAsync(Category c, int page)
    {
        if (_site == null) return;
        var site = _site;
        long token = ++_navToken;
        _category = c; _page = page;
        foreach (var child in CategoryBar.Children.OfType<Button>())
        {
            bool on = child.Tag is Category cc && cc.Id == c.Id;
            // 原版分类页签：选中深橙字 + 橙下划线，未选中灰字无底
            child.Background = new Microsoft.UI.Xaml.Media.SolidColorBrush(
                Windows.UI.Color.FromArgb(0, 0, 0, 0));
            child.BorderBrush = new Microsoft.UI.Xaml.Media.SolidColorBrush(on
                ? Windows.UI.Color.FromArgb(255, 249, 115, 22)
                : Windows.UI.Color.FromArgb(0, 0, 0, 0));
            child.Foreground = new Microsoft.UI.Xaml.Media.SolidColorBrush(on
                ? Windows.UI.Color.FromArgb(255, 194, 65, 12)
                : Windows.UI.Color.FromArgb(255, 60, 66, 74));
            child.FontWeight = on ? Microsoft.UI.Text.FontWeights.Bold
                                  : Microsoft.UI.Text.FontWeights.Normal;
        }
        LoadMoreBtn.IsEnabled = false;
        _loadingPage = true;
        try
        {
            var r = await _sidecar.CategoryAsync(site.Key, c.Id, page);
            if (token != _navToken) return;
            _pageCount = r.PageCount;
            foreach (var v in r.List) { v.SiteKey = site.Key; v.SiteName = site.Name; }
            if (page > 1 && PosterGrid.ItemsSource is List<Vod> old)
                ShowPosters(old.Concat(r.List).ToList(), site.Name + " · " + c.Name,
                    showBanner: false, keepScroll: true);
            else
                ShowPosters(r.List, site.Name + " · " + c.Name, showBanner: false);
            // 自动下滑加载，按钮不再显示（不用用户点）
            LoadMoreBtn.Visibility = Visibility.Collapsed;
        }
        catch (Exception ex)
        {
            if (token == _navToken) EmptyText.Text = "分类加载失败：" + ErrText(ex);
        }
        finally { LoadMoreBtn.IsEnabled = true; _loadingPage = false; }
    }

    private async void OnLoadMore(object sender, RoutedEventArgs e)
    {
        if (_category != null) await LoadCategoryAsync(_category, _page + 1);
    }

    // 原版定版：顶栏导航选中橙底白字药丸，其余透明底墨字
    private void SetNavSelected(Button sel)
    {
        foreach (var b in new[] { NavHome, NavFav, NavHistory, NavSettings })
        {
            bool on = b == sel;
            b.Background = on
                ? new Microsoft.UI.Xaml.Media.SolidColorBrush(
                    Windows.UI.Color.FromArgb(255, 249, 115, 22))
                : new Microsoft.UI.Xaml.Media.SolidColorBrush(
                    Windows.UI.Color.FromArgb(0, 0, 0, 0));
            b.Foreground = new Microsoft.UI.Xaml.Media.SolidColorBrush(on
                ? Windows.UI.Color.FromArgb(255, 255, 255, 255)
                : Windows.UI.Color.FromArgb(255, 43, 43, 46));
            b.FontWeight = on ? Microsoft.UI.Text.FontWeights.Bold
                              : Microsoft.UI.Text.FontWeights.Normal;
        }
    }


    private void OnPosterImageFailed(object sender, ExceptionRoutedEventArgs e)
    {
        if (sender is Image img && img.DataContext is Vod v)
        {
            var fallback = Vod.NormalizePic(v.Pic);
            if (!string.IsNullOrEmpty(fallback) && fallback != v.DisplayPic)
                _ = PosterLoader.LoadAsync(new[] { fallback }).ContinueWith(t =>
                {
                    if (t.Result != null) img.Source = t.Result;
                }, TaskScheduler.FromCurrentSynchronizationContext());
        }
    }

    private void OnBannerPlay(object sender, RoutedEventArgs e)
    {
        if (_bannerVod != null) _ = OpenDetailAsync(_bannerVod);
    }

    private void LeavePlayerIfOpen()
    {
        if (_playing)
            OnClosePlayer(this, new RoutedEventArgs());
        EnsureNormalWindow();
    }

    // 点导航离开播放页后窗口必须回到正常大小：全屏/小窗残留状态
    // 会让设置页缩成一小块（Gong 真机截图图二）
    private void EnsureNormalWindow()
    {
        _returnToMini = false;
        if (_fullscreen) ToggleFullscreen();
        if (_mini) OnMini(this, new RoutedEventArgs());
        TopBar.Visibility = Visibility.Visible;
        MainArea.Visibility = Visibility.Visible;
        TopRow.Height = new GridLength(64);
        OverlayHost.Visibility = Visibility.Collapsed;
        SetCaptionDark(false);
        try
        {
            if (AppWindow.Size.Width < 900 || AppWindow.Size.Height < 560)
                AppWindow.Resize(new Windows.Graphics.SizeInt32(
                    Math.Max(900, _settings.WinW), Math.Max(560, _settings.WinH)));
        }
        catch { }
    }

    private void OnNavHome(object sender, RoutedEventArgs e)
    {
        SetNavSelected(NavHome);
        LeavePlayerIfOpen();
        SettingsLayer.Visibility = Visibility.Collapsed;
        DetailLayer.Visibility = Visibility.Collapsed;
        _ = LoadHomeAsync(); // 主页=当前源推荐
    }

    private List<Vod> VisibleSaved(List<Vod> list) => list.Where(v =>
    {
        // 历史/收藏只显示当前配置（Gong 2027-01-01 定版）
        string cu = ExtStr(v, "configUrl");
        return string.IsNullOrEmpty(cu) ||
               string.Equals(cu.Trim(), _configUrl.Trim(), StringComparison.OrdinalIgnoreCase);
    }).ToList();

    private static string ExtStr(Vod v, string key) =>
        v.ExtensionData != null && v.ExtensionData.TryGetValue(key, out var e) &&
        e.ValueKind == JsonValueKind.String ? e.GetString() ?? "" : "";

    private static double ExtNum(Vod v, string key) =>
        v.ExtensionData != null && v.ExtensionData.TryGetValue(key, out var e) &&
        e.ValueKind == JsonValueKind.Number && e.TryGetDouble(out var d) ? d : 0;

    private void OnNavFav(object sender, RoutedEventArgs e)
    {
        SetNavSelected(NavFav);
        LeavePlayerIfOpen();
        DetailLayer.Visibility = Visibility.Collapsed;
        SettingsLayer.Visibility = Visibility.Collapsed;
        ++_navToken;
        ShowPosters(VisibleSaved(_store.Favorites), "收藏", showBanner: false);
        _savedMode = "fav"; ClearSavedBtn.Visibility = Visibility.Visible; ClearSavedBtn.Content = "清除收藏"; SelectSavedBtn.Visibility = Visibility.Visible;
    }

    private void OnNavHistory(object sender, RoutedEventArgs e)
    {
        SetNavSelected(NavHistory);
        LeavePlayerIfOpen();
        DetailLayer.Visibility = Visibility.Collapsed;
        SettingsLayer.Visibility = Visibility.Collapsed;
        ++_navToken;
        ShowPosters(VisibleSaved(_store.History), "历史记录", showBanner: false);
        _savedMode = "history"; ClearSavedBtn.Visibility = Visibility.Visible; ClearSavedBtn.Content = "清除历史记录"; SelectSavedBtn.Visibility = Visibility.Visible;
    }

    private void OnNavSettings(object sender, RoutedEventArgs e)
    {
        SetNavSelected(NavSettings);
        LeavePlayerIfOpen();
        DetailLayer.Visibility = Visibility.Collapsed;
        SettingsLayer.Visibility = Visibility.Visible;
    }

    private void OnCloseSettings(object sender, RoutedEventArgs e) =>
        SettingsLayer.Visibility = Visibility.Collapsed;

    private async void OnLoadConfig(object sender, RoutedEventArgs e)
    {
        var url = ConfigBox.Text.Trim();
        if (url.Length == 0) return;
        try
        {
            await LoadConfigAsync(url);
            SettingsStatus.Text = "配置已加载";
            SettingsLayer.Visibility = Visibility.Collapsed;
        }
        catch (Exception ex) { SettingsStatus.Text = "加载失败：" + ex.Message; }
    }

    private async void OnCheckUpdate(object sender, RoutedEventArgs e)
    {
        try
        {
            var u = await _sidecar.CheckUpdateAsync();
            SettingsStatus.Text = $"当前 {AppVersion}，最新 {u.Version}（{u.LatestAt}）";
        }
        catch (Exception ex) { SettingsStatus.Text = "检查更新失败：" + ex.Message; }
    }

    private void OnSearchQuery(AutoSuggestBox sender, AutoSuggestBoxQuerySubmittedEventArgs e)
        => OnSearch(sender, new RoutedEventArgs());

    private void OnSearchSuggestion(AutoSuggestBox sender, AutoSuggestBoxSuggestionChosenEventArgs e)
    {
        if (e.SelectedItem is string kw) { SearchBox.Text = kw; OnSearch(sender, new RoutedEventArgs()); }
    }

    private long _suggestToken;
    private async void OnSearchTextChanged(AutoSuggestBox sender, AutoSuggestBoxTextChangedEventArgs e)
    {
        if (e.Reason != AutoSuggestionBoxTextChangeReason.UserInput || !_ready) return;
        string kw = sender.Text.Trim();
        long token = ++_suggestToken;
        if (kw.Length == 0) { sender.ItemsSource = null; return; }
        await Task.Delay(300);
        if (token != _suggestToken) return;
        try
        {
            var list = await _sidecar.SuggestAsync(kw);
            if (token == _suggestToken) sender.ItemsSource = list;
        }
        catch { /* 联想拉不到不打扰 */ }
    }

    private async void OnSearch(object sender, RoutedEventArgs e)
    {
        var kw = SearchBox.Text.Trim();
        if (kw.Length == 0 || !_ready) return;
        long token = ++_searchToken;
        SectionTitle.Text = "搜索「" + kw + "」…";
        try
        {
            var r = await _sidecar.SearchAllAsync(kw, _site?.Key, token);
            if (token != _searchToken) return;
            var list = new List<Vod>();
            foreach (var g in r.Groups)
                foreach (var v in g.List) { v.SiteKey = g.SiteKey; v.SiteName = g.SiteName; list.Add(v); }
            ShowPosters(list, $"搜索「{kw}」· {list.Count} 条", showBanner: false);
        }
        catch (Exception ex) { EmptyText.Text = "搜索失败：" + ex.Message; }
    }

    private void OnBannerTapped(object sender, TappedRoutedEventArgs e)
    {
        if (_bannerVod != null) _ = OpenDetailAsync(_bannerVod);
    }

    private void OnPosterClick(object sender, ItemClickEventArgs e)
    {
        if (DateTime.UtcNow < _suppressPosterClickUntil) return; // 长按搜索后松手不进详情
        if (e.ClickedItem is Vod v) _ = OpenDetailAsync(v);
    }

    // 长按/右键海报：多站搜索同名（Gong 2027-01-01 要求）
    private void OnPosterHolding(object sender, HoldingRoutedEventArgs e)
    {
        if (e.HoldingState != Microsoft.UI.Input.HoldingState.Started) return;
        e.Handled = true;
        LongPressSearch(sender);
    }

    private void OnPosterRightTapped(object sender, RightTappedRoutedEventArgs e)
    {
        e.Handled = true;
        LongPressSearch(sender);
    }

    private void LongPressSearch(object sender)
    {
        if (sender is FrameworkElement fe && fe.DataContext is Vod v &&
            !string.IsNullOrWhiteSpace(v.Name))
        {
            _suppressPosterClickUntil = DateTime.UtcNow.AddMilliseconds(800);
            SearchBox.Text = v.Name;
            OnSearch(this, new RoutedEventArgs());
        }
    }

    private async Task OpenDetailAsync(Vod v)
    {
        string siteKey = v.SiteKey ?? "";
        if (siteKey.Length == 0)
        {
            // 无站条目：自动多站搜索片名（不能拿当前站的 id 硬加载详情）
            DetailLayer.Visibility = Visibility.Collapsed;
            SearchBox.Text = v.Name;
            OnSearch(this, new RoutedEventArgs());
            return;
        }
        long token = ++_detailToken;
        _detailSiteKey = siteKey;
        DetailLayer.Visibility = Visibility.Visible;
        DetailTitle.Text = v.Name;
        DetailMeta.Text = "加载详情…";
        DetailContent.Text = "";
        FlagBar.Children.Clear(); _flagButtons.Clear();
        EpisodeList.Children.Clear(); EpisodeGroupBar.Children.Clear();
        DetailSource.Text = v.SiteName.Length > 0 ? "来源：" + v.SiteName : "";
        // 点进来播放器就显示（Gong 定版），详情回来自动播放
        DetailPosterHost.Visibility = Visibility.Collapsed;
        if (!_fullscreen && !_mini) MovePlayer(false);
        InlinePlayerHost.Visibility = Visibility.Visible;
        DispatcherQueue.TryEnqueue(() => SyncDetailHeights());
        PlayerHint.Visibility = Visibility.Visible;
        PlayerHint.Text = "正在加载…";
        try
        {
            // 详情请求加超时+重试一次：蜘蛛单次调用最长挂 90 秒，
            // 不设限界面会一直停在「加载详情…」没任何反馈
            Vod? detail = null;
            for (int attempt = 0; attempt < 2 && detail == null; attempt++)
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                try { detail = await _sidecar.DetailAsync(siteKey, v.Id, cts.Token); }
                catch (OperationCanceledException) when (attempt == 0)
                { DetailMeta.Text = "加载详情…（重试中）"; }
            }
            var d = detail ?? v;
            if (token != _detailToken) return;
            // 线路去重（Gong 反馈重复）：同名线路保留集数最多的一条，集去重
            d.PlaySources = d.PlaySources
                .GroupBy(x => (x.Flag ?? "").Trim())
                .Select(g => g.OrderByDescending(x => x.Episodes.Count).First())
                .ToList();
            foreach (var ps in d.PlaySources)
                ps.Episodes = ps.Episodes
                    .GroupBy(e => (e.Name ?? "") + "|" + (e.Id ?? ""))
                    .Select(g => g.First()).ToList();
            DetailSource.Text = "来源：" + v.SiteName;
            d.SiteKey = siteKey;
            d.SiteName = v.SiteName;
            _detailVod = d;
            DetailTitle.Text = d.Name;
            DetailMeta.Text = string.Join(" · ",
                new[] { d.Year, d.Area, d.TypeName, d.Score, d.Remark }
                    .Where(x => !string.IsNullOrEmpty(x)));
            DetailContent.Text = string.Join("\n",
                new[]
                {
                    d.Actor.Length > 0 ? "主演：" + d.Actor : "",
                    d.Director.Length > 0 ? "导演：" + d.Director : "",
                    CleanContent(d.Content),
                }.Where(x => x.Length > 0));
            UpdateFavBtn();
            BuildFlagBar();
            if (d.PlaySources.Count > 0)
            {
                // 回到上次看的线路（历史里记的 sourceName）
                var hist = _store.History.FirstOrDefault(h =>
                    h.SiteKey == siteKey && h.Id == d.Id);
                string lastFlag = hist != null ? ExtStr(hist, "sourceName") : "";
                int idx = d.PlaySources.FindIndex(x => x.Flag == lastFlag);
                SelectFlag(idx >= 0 ? idx : 0);
                int startEp = 0;
                if (hist != null)
                {
                    int ep = (int)ExtNum(hist, "epIndex");
                    var eps = d.PlaySources[_flagIndex].Episodes;
                    if (ep >= 0 && ep < eps.Count)
                    {
                        startEp = ep;
                        _epGroup = (_epReverse ? eps.Count - 1 - ep : ep) / 20;
                        RenderEpisodes();
                    }
                }
                // 点进来自动播放：有历史续上次集，没有从第一集
                if (token == _detailToken &&
                    d.PlaySources[_flagIndex].Episodes.Count > 0)
                {
                    _autoRetry = 0;
                    _ = PlayEpisodeAsync(startEp);
                }
            }
            else
            {
                DetailMeta.Text += "（无播放源）";
                PlayerHint.Visibility = Visibility.Visible;
                PlayerHint.Text = "无播放源，换个站试试";
            }
        }
        catch (OperationCanceledException)
        {
            DetailMeta.Text = "详情加载超时，点返回再进一次或换个站试试";
            PlayerHint.Text = "详情加载超时";
        }
        catch (Exception ex) { DetailMeta.Text = "详情加载失败：" + ErrText(ex); }
    }

    // 站方简介常带「欢迎在线观看…分享给朋友…」套话且正文重复两遍，
    // 有「剧情简介:」标记时只取标记后的正文
    private static string CleanContent(string content)
    {
        string c = (content ?? "").Trim();
        foreach (var marker in new[] { "剧情简介:", "剧情简介：" })
        {
            int i = c.LastIndexOf(marker, StringComparison.Ordinal);
            if (i >= 0 && c.Length - i - marker.Length > 20)
                return c[(i + marker.Length)..].Trim();
        }
        return c;
    }

    // 线路照原版参考图：每行2颗等分网格、两行可见，超了框内上下滚。
    // 不再量宽换行（估宽溢出会把按钮截在右边缘外）。
    private void BuildFlagBar()
    {
        FlagBar.Children.Clear();
        _flagButtons.Clear();
        if (_detailVod == null) return;
        for (int i = 0; i < _detailVod.PlaySources.Count; i += 2)
        {
            var row = new Grid { ColumnSpacing = 8 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            for (int j = i; j < Math.Min(i + 2, _detailVod.PlaySources.Count); j++)
            {
                int idx = j;
                string flag = _detailVod.PlaySources[j].Flag ?? "";
                var b = new Button { Content = flag, Style = (Style)RootGrid.Resources["ChipBtn"],
                    Height = 32, FontSize = 12.5, Padding = new Thickness(6, 0, 6, 0),
                    HorizontalAlignment = HorizontalAlignment.Stretch };
                ToolTipService.SetToolTip(b, flag);
                ChipHover(b, () => idx == _flagIndex);
                b.Click += (_, _) => SelectFlag(idx);
                Grid.SetColumn(b, j - i);
                row.Children.Add(b);
                _flagButtons.Add(b);
            }
            FlagBar.Children.Add(row);
        }
        int flagRows = (_detailVod.PlaySources.Count + 1) / 2;
        FlagScroll.Height = Math.Min(flagRows, 2) * 38 - 6;
        ApplyFlagSelection();
    }

    private void ApplyFlagSelection()
    {
        for (int i = 0; i < _flagButtons.Count; i++)
            if (_flagButtons[i] is Button b)
            {
                bool on = i == _flagIndex;
                b.Background = new Microsoft.UI.Xaml.Media.SolidColorBrush(on
                    ? Windows.UI.Color.FromArgb(255, 249, 115, 22)
                    : Windows.UI.Color.FromArgb(255, 255, 253, 249));
                b.BorderBrush = new Microsoft.UI.Xaml.Media.SolidColorBrush(on
                    ? Windows.UI.Color.FromArgb(255, 249, 115, 22)
                    : Windows.UI.Color.FromArgb(255, 232, 226, 216));
                b.Foreground = new Microsoft.UI.Xaml.Media.SolidColorBrush(on
                    ? Windows.UI.Color.FromArgb(255, 255, 255, 255)
                    : Windows.UI.Color.FromArgb(255, 43, 43, 46));
                b.FontWeight = on ? Microsoft.UI.Text.FontWeights.Bold
                                  : Microsoft.UI.Text.FontWeights.Normal;
            }
    }

    private void SelectFlag(int idx)
    {
        if (_detailVod == null || idx < 0 || idx >= _detailVod.PlaySources.Count) return;
        _flagIndex = idx;
        ApplyFlagSelection();
        _epGroup = 0;
        RenderEpisodes();
    }

    private void OnReverseEpisodes(object sender, RoutedEventArgs e)
    {
        _epReverse = !_epReverse; _epGroup = 0;
        ReverseBtn.Content = _epReverse ? "正序" : "倒序";
        RenderEpisodes();
    }

    // 选集分组（原版每组20集 1-20/21-35）+倒序，选中橙底白字，悬停橙框
    private void RenderEpisodes()
    {
        if (_detailVod == null || _flagIndex >= _detailVod.PlaySources.Count) return;
        var all = _detailVod.PlaySources[_flagIndex].Episodes;
        var order = Enumerable.Range(0, all.Count).ToList();
        if (_epReverse) order.Reverse();
        const int size = 20;
        int groups = (order.Count + size - 1) / size;
        _epGroup = Math.Clamp(_epGroup, 0, Math.Max(0, groups - 1));
        // 分组照原版参考图：每行4颗等分胶囊、两行可见，超了框内上下滚，
        // 207集共11组全部可滚到点选，不横向溢出截断
        EpisodeGroupBar.Children.Clear();
        EpisodeGroupRow.Visibility = groups > 1 ? Visibility.Visible : Visibility.Collapsed;
        if (groups > 1)
        {
            for (int g0 = 0; g0 < groups; g0 += 4)
            {
                var row = new Grid { ColumnSpacing = 8 };
                for (int c = 0; c < 4; c++)
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                for (int g = g0; g < Math.Min(g0 + 4, groups); g++)
                {
                    int gg = g;
                    int from = g * size + 1, to = Math.Min(order.Count, (g + 1) * size);
                    bool on = g == _epGroup;
                    var b = new Button
                    {
                        Content = $"{from}-{to}",
                        Style = (Style)RootGrid.Resources["ChipBtn"],
                        Height = 32, FontSize = 12.5, Padding = new Thickness(2, 0, 2, 0),
                        HorizontalAlignment = HorizontalAlignment.Stretch,
                        Background = on ? Brush(249, 115, 22) : Brush(255, 253, 249),
                        BorderBrush = on ? Brush(249, 115, 22) : Brush(232, 226, 216),
                        Foreground = on ? Brush(255, 255, 255) : Brush(43, 43, 46),
                        FontWeight = on ? Microsoft.UI.Text.FontWeights.Bold
                                        : Microsoft.UI.Text.FontWeights.Normal,
                    };
                    ChipHover(b, () => gg == _epGroup);
                    b.Click += (_, _) => { _epGroup = gg; RenderEpisodes(); };
                    Grid.SetColumn(b, g - g0);
                    row.Children.Add(b);
                }
                EpisodeGroupBar.Children.Add(row);
            }
            // 当前组滚到可见（两行窗口内）
            double gTarget = Math.Max(0, (_epGroup / 4) * 38 - 38);
            DispatcherQueue.TryEnqueue(() =>
                EpisodeGroupScroll.ChangeView(null, gTarget, null, true));
        }
        // 集数照原版参考图：一行四集、五行等分铺满面板剩余高度，完整可见
        EpisodeList.Children.Clear();
        EpisodeList.RowDefinitions.Clear();
        EpisodeList.ColumnDefinitions.Clear();
        EpisodeList.RowSpacing = 8;
        EpisodeList.ColumnSpacing = 8;
        for (int r = 0; r < 5; r++)
            EpisodeList.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        for (int c = 0; c < 4; c++)
            EpisodeList.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var page = order.Skip(_epGroup * size).Take(size).ToList();
        for (int i = 0; i < page.Count; i++)
        {
            int idx = page[i];
            bool on = idx == _epIndex;
            var b = new Button
            {
                Content = all[idx].Name,
                Padding = new Thickness(2, 0, 2, 0),
                CornerRadius = new CornerRadius(8),
                FontSize = 13,
                HorizontalAlignment = HorizontalAlignment.Stretch,
                VerticalAlignment = VerticalAlignment.Stretch,
                Background = on ? Brush(249, 115, 22) : Brush(255, 253, 249),
                BorderBrush = on ? Brush(249, 115, 22) : Brush(232, 226, 216),
                BorderThickness = new Thickness(1),
                Foreground = on ? Brush(255, 255, 255) : Brush(43, 43, 46),
                FontWeight = on ? Microsoft.UI.Text.FontWeights.Bold
                                : Microsoft.UI.Text.FontWeights.Normal,
            };
            b.PointerEntered += (_, _) =>
            { if (idx != _epIndex) { b.BorderBrush = Brush(249, 115, 22); b.Foreground = Brush(194, 65, 12); b.Background = Brush(255, 243, 232); } };
            b.PointerExited += (_, _) =>
            { if (idx != _epIndex) { b.BorderBrush = Brush(232, 226, 216); b.Foreground = Brush(43, 43, 46); b.Background = Brush(255, 253, 249); } };
            b.Click += (_, _) => { _autoRetry = 0; _ = PlayEpisodeAsync(idx); };
            Grid.SetRow(b, i / 4);
            Grid.SetColumn(b, i % 4);
            EpisodeList.Children.Add(b);
        }
    }

    private void OnCloseDetail(object sender, RoutedEventArgs e) { LeavePlayerIfOpen();
        DetailLayer.Visibility = Visibility.Collapsed; }

    private void UpdateFavBtn()
    {
        bool on = _detailVod != null && _store.Favorites.Any(f =>
            f.SiteKey == _detailSiteKey && f.Id == _detailVod.Id);
        FavBtn.Content = on ? "已收藏" : "收藏";
    }

    private async void OnToggleFav(object sender, RoutedEventArgs e)
    {
        if (_detailVod == null) return;
        var v = _detailVod;
        var hit = _store.Favorites.FirstOrDefault(f =>
            f.SiteKey == _detailSiteKey && f.Id == v.Id);
        if (hit != null) _store.Favorites.Remove(hit);
        else
        {
            _store.Favorites.Insert(0, new Vod
            {
                Id = v.Id, Name = v.Name, Pic = v.Pic, Remark = v.Remark,
                Year = v.Year, Area = v.Area, Score = v.Score,
                SiteKey = _detailSiteKey, SiteName = v.SiteName,
                ExtensionData = new Dictionary<string, JsonElement>
                {
                    ["configUrl"] = JsonSerializer.SerializeToElement(_configUrl),
                },
            });
        }
        UpdateFavBtn();
        try { await _sidecar.SetStoreAsync(new { favorites = _store.Favorites }, "native"); }
        catch { }
    }

    private void OnDetailSearch(object sender, RoutedEventArgs e)
    {
        if (_detailVod == null) return;
        DetailLayer.Visibility = Visibility.Collapsed;
        SearchBox.Text = _detailVod.Name;
        OnSearch(this, new RoutedEventArgs());
    }

    private async Task PlayEpisodeAsync(int epIndex)
    {
        if (_detailVod == null || _player == null) return;
        var src = _detailVod.PlaySources.ElementAtOrDefault(_flagIndex);
        if (src == null || epIndex < 0 || epIndex >= src.Episodes.Count) return;
        _epIndex = epIndex;
        int orderPos = _epReverse ? src.Episodes.Count - 1 - epIndex : epIndex;
        _epGroup = Math.Max(0, orderPos) / 20;
        long token = ++_playToken;
        _loadingEpisode = true;
        _resumeSeekSent = false;
        _ignoreEndedUntil = DateTime.UtcNow.AddMinutes(5);
        RenderEpisodes();
        RefreshSkipLabels();
        var ep = src.Episodes[epIndex];
        _playing = true;
        if (!_fullscreen && !_mini) MovePlayer(false);
        DetailScroll.ChangeView(null, 0, null);
        PlayerHint.Visibility = Visibility.Visible;
        PlayerHint.Text = "正在解析…";
        // 续播：同片同集历史进度
        var hist = _store.History.FirstOrDefault(h =>
            h.SiteKey == _detailSiteKey && h.Id == _detailVod.Id);
        _resumeAt = hist != null && ExtStr(hist, "epName") == ep.Name
            ? ExtNum(hist, "position") : 0;
        try
        {
            var r = await _sidecar.PlayAsync(_detailSiteKey, src.Flag, ep.Id);
            if (token != _playToken) return;
            if (r.Parse == 1)
            {
                // 静态嗅探/解析接口没拿到直链：隐藏窗口真加载嗅探（用完销毁）
                PlayerHint.Text = "正在嗅探播放地址…";
                var sniffHeaders = new Dictionary<string, string>(r.Headers);
                if (r.UserAgent.Length > 0) sniffHeaders["User-Agent"] = r.UserAgent;
                var sniffed = await ParseSniffer.SniffAsync(
                    RootGrid, r.RawUrl.Length > 0 ? r.RawUrl : r.Url,
                    sniffHeaders, _dataDir);
                if (token != _playToken) return;
                if (sniffed == null)
                {
                    _loadingEpisode = false;
                    PlayerHint.Text = "嗅探没拿到地址，换条线路试试";
                    OnPlayerError("加载失败：嗅探没拿到地址");
                    return;
                }
                r = await _sidecar.WrapPlayUrlAsync(sniffed.Url, sniffed.Headers);
                if (token != _playToken) return;
            }
            var headers = new Dictionary<string, string>(r.Headers);
            if (r.UserAgent.Length > 0) headers["User-Agent"] = r.UserAgent;
            // 直连优先：有 rawUrl+headers 时 mpv 直连，少一层代理；代理地址则原样播
            string url = r.Url;
            if (r.RawUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase) &&
                headers.Count > 0 && !r.Url.Contains("/proxy?"))
                url = r.RawUrl;
            _player.Load(url, headers.Count > 0 ? headers : null);
            _loadingEpisode = false;
            _loadStartedAt = DateTime.UtcNow;
            _ignoreEndedUntil = DateTime.UtcNow.AddSeconds(2);
            ApplySpeed();
            PlayerHint.Visibility = Visibility.Visible;
            PlayerHint.Text = "正在起播…";
            RecordHistory(src.Flag, ep.Name);
        }
        catch (Exception ex)
        {
            if (token != _playToken) return;
            _loadingEpisode = false;
            PlayerHint.Text = "播放失败：" + ex.Message;
            OnPlayerError("加载失败：" + ex.Message);
        }
    }

    private void RecordHistory(string flag, string epName)
    {
        if (_detailVod == null) return;
        var v = _detailVod;
        var item = new Vod
        {
            Id = v.Id, Name = v.Name, Pic = v.Pic, Remark = $"{flag} {epName}",
            SiteKey = _detailSiteKey, SiteName = v.SiteName,
            ExtensionData = new Dictionary<string, JsonElement>
            {
                ["configUrl"] = JsonSerializer.SerializeToElement(_configUrl),
                ["sourceName"] = JsonSerializer.SerializeToElement(flag),
                ["epName"] = JsonSerializer.SerializeToElement(epName),
                ["epIndex"] = JsonSerializer.SerializeToElement(_epIndex),
                ["position"] = JsonSerializer.SerializeToElement(_resumeAt),
                ["time"] = JsonSerializer.SerializeToElement(
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),
            },
        };
        _store.History.RemoveAll(h => h.SiteKey == item.SiteKey && h.Id == item.Id);
        _store.History.Insert(0, item);
        _store.History = _store.History.Take(100).ToList();
        _ = SaveHistoryAsync();
    }

    private async Task SaveHistoryAsync()
    {
        try { await _sidecar.SetStoreAsync(new { history = _store.History }, "native"); }
        catch { }
    }

    private void OnTick()
    {
        if (_player == null || !_playing) return;
        double pos = _player.Position, dur = _player.Duration;
        if (_resumeAt > 10 && dur > 0 && pos < _resumeAt - 5 && !_resumeSeekSent)
        {
            _resumeSeekSent = true;
            _player.Seek(Math.Min(_resumeAt, Math.Max(0, dur - 15)));
        }
        else if (_resumeAt > 0 && pos >= _resumeAt - 5) _resumeAt = 0;
        _seeking = true;
        if (dur > 0) SeekSlider.Value = pos / dur * 1000;
        _seeking = false;
        TimeText.Text = $"{Fmt(pos)} / {Fmt(dur)}";
        PlayPauseIcon.Glyph = _player.Paused ? "\uE768" : "\uE769";
        if (_player.PausedForCache)
        {
            PlayerHint.Visibility = Visibility.Visible;
            PlayerHint.Text = "缓冲中…";
        }
        else if (pos > 0) PlayerHint.Visibility = Visibility.Collapsed;
        if (pos > 1) _autoRetry = 0;
        if (!_loadingEpisode && pos <= 0 && !_player.Paused &&
            _loadStartedAt != DateTime.MinValue &&
            (DateTime.UtcNow - _loadStartedAt).TotalSeconds > 35 &&
            _watchdogToken != _playToken)
        {
            _watchdogToken = _playToken;
            OnPlayerError("加载失败：起播超时");
        }
        ApplySkip(pos, dur);
        // 全屏 3 秒无鼠标移动藏控制条，动一下回来；暂停时不藏
        bool showBars = (!_fullscreen && !_mini) || _player.Paused ||
            (DateTime.UtcNow - _lastPointerMove).TotalSeconds < 3;
        PlayerTopBar.Visibility = showBars ? Visibility.Visible : Visibility.Collapsed;
        PlayerBottomBar.Visibility = showBars ? Visibility.Visible : Visibility.Collapsed;
        ResolutionText.Text = _player.Width > 0 && _player.Height > 0
            ? $"{_player.Width}×{_player.Height}" : "";
        PlayerStats.Text =
            $"{_player.Fps:F0}fps · {_player.MemoryMb}MB · " +
            $"{(string.IsNullOrEmpty(_player.Hwdec) ? "软解" : _player.Hwdec)} · " +
            $"缓存 {_player.CacheSeconds:F0}s{(_player.PausedForCache ? "（缓冲）" : "")}";
        // 进度每 5 秒落盘
        if (pos > 5 && DateTime.UtcNow - _lastSave > TimeSpan.FromSeconds(5) &&
            _detailVod != null)
        {
            _lastSave = DateTime.UtcNow;
            var h = _store.History.FirstOrDefault(x =>
                x.SiteKey == _detailSiteKey && x.Id == _detailVod.Id);
            if (h != null)
            {
                h.ExtensionData ??= new Dictionary<string, JsonElement>();
                h.ExtensionData["position"] = JsonSerializer.SerializeToElement(pos);
                h.ExtensionData["duration"] = JsonSerializer.SerializeToElement(dur);
                _ = SaveHistoryAsync();
            }
        }
    }

    private static string Fmt(double s) =>
        s <= 0 ? "00:00"
        : s >= 3600 ? $"{(int)s / 3600}:{(int)s % 3600 / 60:D2}:{(int)s % 60:D2}"
        : $"{(int)s / 60:D2}:{(int)s % 60:D2}";

    private void OnPlayPause(object sender, RoutedEventArgs e) => _player?.TogglePause();

    private void OnSeekChanged(object sender,
        Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_player == null || _seeking) return;
        if (SeekSlider.FocusState == FocusState.Unfocused) return;
        double dur = _player.Duration;
        if (dur > 0) _player.Seek(dur * e.NewValue / 1000);
    }

    private static readonly double[] Speeds = { 0.75, 1, 1.25, 1.5, 2 };
    private static readonly string[] SpeedLabels = { "0.75x", "1x", "1.25x", "1.5x", "2x" };
    private void ApplySpeed() => _player?.SetSpeed(Speeds[_speedIndex]);
    private void OnSpeedBtnClick(object sender, RoutedEventArgs e)
    {
        Flyout? fly = null;
        var rows = SpeedLabels.Select((label, i) => HoverRow(label, i == _speedIndex, () =>
        {
            fly?.Hide();
            _speedIndex = i;
            SpeedBtn.Content = label;
            ApplySpeed();
            _settings.SpeedIndex = i;
            SaveNativeSettings();
        })).ToList();
        fly = ListFlyout(rows, 140);
        fly.ShowAt(SpeedBtn);
    }
    private void OnVolumeChanged(object sender,
        Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        _player?.SetVolume(e.NewValue);
        if (!_loadingSettings)
        {
            _settings.Volume = e.NewValue;
            SaveNativeSettings();
        }
    }

    private void OnPrevEpisode(object sender, RoutedEventArgs e)
    { _autoRetry = 0; _ = PlayEpisodeAsync(_epIndex - 1); }

    private void OnNextEpisode(object sender, RoutedEventArgs e)
    { _autoRetry = 0; _ = PlayEpisodeAsync(_epIndex + 1); }

    private void OnToggleEpisodePanel(object sender, RoutedEventArgs e)
    {
        if (EpisodePanel.Visibility == Visibility.Visible)
        { EpisodePanel.Visibility = Visibility.Collapsed; return; }
        var eps = _detailVod?.PlaySources.ElementAtOrDefault(_flagIndex)?.Episodes;
        EpisodePanelList.Children.Clear();
        if (eps != null)
            for (int i = 0; i < eps.Count; i++)
            {
                int idx = i;
                var b = new Button
                {
                    Content = eps[i].Name,
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left,
                    Padding = new Thickness(14, 9, 14, 9),
                    CornerRadius = new CornerRadius(8),
                };
                if (i == _epIndex)
                {
                    b.Background = new Microsoft.UI.Xaml.Media.SolidColorBrush(
                        Windows.UI.Color.FromArgb(255, 249, 115, 22));
                    b.Foreground = new Microsoft.UI.Xaml.Media.SolidColorBrush(
                        Windows.UI.Color.FromArgb(255, 255, 255, 255));
                }
                b.Click += (_, _) =>
                {
                    EpisodePanel.Visibility = Visibility.Collapsed;
                    _autoRetry = 0;
                    _ = PlayEpisodeAsync(idx);
                };
                EpisodePanelList.Children.Add(b);
            }
        EpisodePanel.Visibility = Visibility.Visible;
        // 滚到当前集附近
        if (_epIndex > 3)
            EpisodePanelScroll.ChangeView(null, (_epIndex - 3) * 44, null, true);
    }

    private void OnClosePlayer(object sender, RoutedEventArgs e)
    {
        if (_mini || _fullscreen)
        {
            // 小窗/全屏点返回：回详情页内嵌，保持当时播放状态
            // （在播继续播、暂停保持暂停），绝不停播
            bool wasPaused = _player?.Paused ?? false;
            _returnToMini = false;
            if (_fullscreen) ToggleFullscreen();
            if (_mini) SetMini(false);
            if (_playing && _player != null)
                DispatcherQueue.TryEnqueue(() => _player.Pause(wasPaused));
            RenderEpisodes();
            return;
        }
        ++_playToken;
        _loadingEpisode = false;
        SaveProgressNow();
        _player?.Stop();
        _returnToMini = false;
        if (_fullscreen) ToggleFullscreen();
        EpisodePanel.Visibility = Visibility.Collapsed;
        _playing = false;
        if (_mini) OnMini(sender, e);
        MovePlayer(false);
        InlinePlayerHost.Visibility = Visibility.Visible;
        DetailPosterHost.Visibility = Visibility.Collapsed;
        PlayerHint.Visibility = Visibility.Visible;
        PlayerHint.Text = "已停止，点选集播放";
        SetCaptionDark(false);
        RenderEpisodes();
    }

    private void OnFullscreen(object sender, RoutedEventArgs e) => ToggleFullscreen();
    private void OnPanelDoubleTapped(object sender, DoubleTappedRoutedEventArgs e) =>
        ToggleFullscreen();

    private void ToggleFullscreen()
    {
        _lastPointerMove = DateTime.UtcNow;
        if (!_fullscreen && _mini)
        {
            // 小窗进全屏：记住要回小窗，退出全屏时恢复小窗状态
            _returnToMini = true;
            _mini = false;
            if (AppWindow.Presenter is OverlappedPresenter mp)
                mp.IsAlwaysOnTop = false;
            SkipIntroBtn.Visibility = Visibility.Visible;
            SkipOutroBtn.Visibility = Visibility.Visible;
            SpeedBtn.Visibility = Visibility.Visible;
            EpisodeBtn.Visibility = Visibility.Visible;
            VolumeSlider.Visibility = Visibility.Visible;
            PlayerStats.Visibility = Visibility.Visible;
        }
        _fullscreen = !_fullscreen;
        // 真全屏：藏顶栏与主区，播放层铺满整窗；顶/底控制条悬浮，
        // 3 秒无鼠标移动自动藏（OnTick），动一下回来。退出恢复顶栏。
        TopBar.Visibility = _fullscreen ? Visibility.Collapsed : Visibility.Visible;
        MainArea.Visibility = _fullscreen ? Visibility.Collapsed : Visibility.Visible;
        TopRow.Height = new GridLength(_fullscreen ? 0 : 64);
        MovePlayer(_fullscreen);
        PlayerTopBar.Visibility = Visibility.Visible;
        PlayerBottomBar.Visibility = Visibility.Visible;
        // 先切 presenter 再收标题栏：顺序反了系统会把标题栏高度重置，
        // 顶部留一条白线（v0.6.x 真机反复出现）
        AppWindow.SetPresenter(_fullscreen
            ? AppWindowPresenterKind.FullScreen
            : AppWindowPresenterKind.Overlapped);
        ApplyFullscreenChrome();
        // presenter 切换是异步的，下一帧再重申一次
        DispatcherQueue.TryEnqueue(ApplyFullscreenChrome);
        if (!_fullscreen && _returnToMini)
        {
            // 从小窗进的全屏：退出后回到小窗，位置大小与进全屏前一致，
            // 播放进度/集数/暂停状态全程不重置
            _returnToMini = false;
            DispatcherQueue.TryEnqueue(() => SetMini(true, keepSaved: true));
        }
    }

    // 全屏顶部白线根治：标题栏高度收起 + 标题栏/按钮纯黑 +
    // 根布局上移 2px 盖住系统残留的 1px 非客户区条；退出全屏恢复
    private void ApplyFullscreenChrome()
    {
        try
        {
            if (_fullscreen)
            {
                // 全屏白线根因：ExtendsContentIntoTitleBar=true 时系统仍保留
                // 标题栏非客户区，PreferredHeightOption.Collapsed 压不掉最顶
                // 1px 白线，SetTitleBar 指向的 TopBar 又已隐藏。全屏时彻底
                // 脱离自定义标题栏，退出再恢复一排顶栏。
                if (!_titleBarDetached)
                {
                    SetTitleBar(null);
                    ExtendsContentIntoTitleBar = false;
                    _titleBarDetached = true;
                }
            }
            else
            {
                if (_titleBarDetached)
                {
                    ExtendsContentIntoTitleBar = true;
                    _titleBarDetached = false;
                }
                // 小窗标题栏拖拽区指向可见的播放顶栏（指向已隐藏的 TopBar
                // 时系统非客户区透白，顶部一条白条）；顶栏右留窗口按钮位，
                // 返回/分辨率与窗口按钮同一中心线、背景统一黑不遮字
                SetTitleBar(_mini ? (UIElement)PlayerTopBar : TopBar);
                PlayerTopBar.Padding = _mini
                    ? new Thickness(20, 0, 150, 0) : new Thickness(20, 0, 20, 0);
                AppWindow.TitleBar.PreferredHeightOption = _mini
                    ? Microsoft.UI.Windowing.TitleBarHeightOption.Tall
                    : Microsoft.UI.Windowing.TitleBarHeightOption.Standard;
            }
        }
        catch { }
        SetCaptionDark(_fullscreen || _mini);
        // 根布局上移 + 顶部黑盖条双保险，盖残留非客户区条
        // 只全屏上移（小窗上移会让顶栏与窗口按钮错开中心线）
        RootGrid.Margin = _fullscreen
            ? new Thickness(0, -4, 0, -4) : new Thickness(0);
        TopEdgeCover.Visibility = (_fullscreen || _mini)
            ? Visibility.Visible : Visibility.Collapsed;
        if (!_fullscreen) TopRow.Height = new GridLength(_mini ? 0 : 64);
    }

    private void OnMini(object sender, RoutedEventArgs e)
    {
        if (_fullscreen)
        {
            bool keep = _returnToMini;
            _returnToMini = false;
            ToggleFullscreen();
            if (!_mini) SetMini(true, keepSaved: keep);
            return;
        }
        SetMini(!_mini);
    }

    private void SetMini(bool on, bool keepSaved = false)
    {
        if (on == _mini) return;
        bool wasPaused = _player?.Paused ?? false;
        if (on && !keepSaved)
        {
            _preMiniPos = AppWindow.Position;
            _preMiniSize = AppWindow.Size;
            _preMiniMaximized = AppWindow.Presenter is OverlappedPresenter op &&
                op.State == OverlappedPresenterState.Maximized;
            _hasPreMini = true;
        }
        _mini = on;
        if (AppWindow.Presenter is OverlappedPresenter p) p.IsAlwaysOnTop = _mini;
        // 小窗保留播放顶栏：返回/分辨率与窗口按钮同一条线、统一黑底
        // （藏掉顶栏时标题栏区透出系统白色，小窗顶部一条白条）
        PlayerTopBar.Visibility = Visibility.Visible;
        PlayerStats.Visibility = _mini ? Visibility.Collapsed : Visibility.Visible;
        var miniVis = _mini ? Visibility.Collapsed : Visibility.Visible;
        SkipIntroBtn.Visibility = miniVis;
        SkipOutroBtn.Visibility = miniVis;
        SpeedBtn.Visibility = miniVis;
        EpisodeBtn.Visibility = miniVis;
        if (_mini) EpisodePanel.Visibility = Visibility.Collapsed;
        TopBar.Visibility = _mini ? Visibility.Collapsed : Visibility.Visible;
        MainArea.Visibility = _mini ? Visibility.Collapsed : Visibility.Visible;
        TopRow.Height = new GridLength(_mini ? 0 : 64);
        MovePlayer(_mini);
        ApplyFullscreenChrome();
        VolumeSlider.Visibility = miniVis;
        try
        {
            if (_mini)
            {
                if (AppWindow.Presenter is OverlappedPresenter rp &&
                    rp.State == OverlappedPresenterState.Maximized)
                    rp.Restore();
                AppWindow.Resize(new Windows.Graphics.SizeInt32(520, 340));
            }
            else if (_hasPreMini)
            {
                // 返回大窗：恢复进小窗前的位置/大小/最大化，原样保持
                AppWindow.MoveAndResize(new Windows.Graphics.RectInt32(
                    _preMiniPos.X, _preMiniPos.Y,
                    Math.Max(900, _preMiniSize.Width),
                    Math.Max(560, _preMiniSize.Height)));
                if (_preMiniMaximized &&
                    AppWindow.Presenter is OverlappedPresenter mp2)
                    mp2.Maximize();
            }
            else
                AppWindow.Resize(new Windows.Graphics.SizeInt32(
                    Math.Max(900, _settings.WinW), Math.Max(560, _settings.WinH)));
        }
        catch { }
        if (_playing && _player != null)
            DispatcherQueue.TryEnqueue(() => _player.Pause(wasPaused));
    }


    // ---------- 片头/片尾（与现版同行为：按剧记、每集只跳一次、右键取消） ----------
    private string SkipShowName() => _detailVod?.Name ?? "";
    private string EpisodeKey() =>
        $"{_detailSiteKey}|{_detailVod?.Id}|{_flagIndex}|{_epIndex}";
    private int SkipSec(bool intro)
    {
        if (_settings.Skip.TryGetValue(SkipShowName(), out var v) && v.Length >= 2)
            return Math.Max(0, intro ? v[0] : v[1]);
        return 0;
    }
    private static string FmtSkip(int sec) => $"{sec / 60}:{sec % 60:D2}";
    private void RefreshSkipLabels()
    {
        SkipIntroBtn.Content = "片头·" + FmtSkip(SkipSec(true));
        SkipOutroBtn.Content = "片尾·" + FmtSkip(SkipSec(false));
    }
    private void SetSkip(bool intro)
    {
        if (_player == null || SkipShowName().Length == 0) return;
        double dur = _player.Duration, pos = _player.Position;
        if (!intro && dur <= 0)
        {
            PlayerHint.Visibility = Visibility.Visible;
            PlayerHint.Text = "还没拿到总时长，稍等再设片尾";
            return;
        }
        int sec = intro ? (int)Math.Floor(pos)
            : Math.Max(0, (int)Math.Floor(dur - pos));
        if (!_settings.Skip.TryGetValue(SkipShowName(), out var v) || v.Length < 2)
            v = new int[2];
        v[intro ? 0 : 1] = sec;
        _settings.Skip[SkipShowName()] = v;
        SaveNativeSettings();
        // 刚设定的本集不立刻触发；片尾位置回到片尾点之前重新武装（当集生效）
        if (intro) _introDoneKey = EpisodeKey(); else _outroDoneKey = EpisodeKey();
        RefreshSkipLabels();
        PlayerHint.Visibility = Visibility.Visible;
        PlayerHint.Text = sec > 0
            ? $"已设{(intro ? "片头" : "片尾")} {FmtSkip(sec)}（本剧，右键取消）"
            : $"已取消{(intro ? "片头" : "片尾")}跳过";
    }
    private void ClearSkip(bool intro)
    {
        if (_settings.Skip.TryGetValue(SkipShowName(), out var v) && v.Length >= 2)
        {
            v[intro ? 0 : 1] = 0;
            SaveNativeSettings();
        }
        RefreshSkipLabels();
        PlayerHint.Visibility = Visibility.Visible;
        PlayerHint.Text = $"已取消{(intro ? "片头" : "片尾")}跳过";
    }
    private void OnSetSkipIntro(object sender, RoutedEventArgs e) => SetSkip(true);
    private void OnSetSkipOutro(object sender, RoutedEventArgs e) => SetSkip(false);
    private void OnClearSkipIntro(object sender, RightTappedRoutedEventArgs e)
    { e.Handled = true; ClearSkip(true); }
    private void OnClearSkipOutro(object sender, RightTappedRoutedEventArgs e)
    { e.Handled = true; ClearSkip(false); }

    private void ApplySkip(double pos, double dur)
    {
        if (_player == null || _player.Paused || dur <= 0 || pos <= 0) return;
        if (SkipShowName().Length == 0) return;
        string key = EpisodeKey();
        int outro = SkipSec(false);
        // 片尾当集武装：剩余明显大于设定值（留 2 秒）解除挡住
        if (_outroDoneKey == key && outro > 0 && dur - pos > outro + 2)
            _outroDoneKey = "";
        int intro = SkipSec(true);
        if (intro > 0 && pos < intro && _introDoneKey != key && _resumeAt <= 0)
        {
            _introDoneKey = key;
            _player.Seek(intro);
            PlayerHint.Visibility = Visibility.Visible;
            PlayerHint.Text = "已跳过片头";
            return;
        }
        if (outro > 0 && dur - pos > 0 && dur - pos <= outro && _outroDoneKey != key)
        {
            _outroDoneKey = key;
            var eps = _detailVod?.PlaySources.ElementAtOrDefault(_flagIndex)?.Episodes;
            if (eps == null || _epIndex >= eps.Count - 1) return; // 最后一集停住
            PlayerHint.Visibility = Visibility.Visible;
            PlayerHint.Text = "跳过片尾，下一集";
            _ = PlayEpisodeAsync(_epIndex + 1);
        }
    }

    // ---------- 播放错误自动换线（最多换 2 条，防死循环） ----------
    private void OnPlayerError(string msg)
    {
        PlayerHint.Visibility = Visibility.Visible;
        PlayerHint.Text = msg;
        if (!msg.Contains("加载失败") || _detailVod == null) return;
        if (!_playing) return;
        if (_autoRetry >= 2) return;
        for (int i = 1; i <= _detailVod.PlaySources.Count; i++)
        {
            int idx = (_flagIndex + i) % _detailVod.PlaySources.Count;
            if (idx == _flagIndex) break;
            if (_epIndex < _detailVod.PlaySources[idx].Episodes.Count)
            {
                _autoRetry++;
                PlayerHint.Text = $"这条线打不开，自动换「{_detailVod.PlaySources[idx].Flag}」…";
                SelectFlag(idx);
                _ = PlayEpisodeAsync(_epIndex);
                return;
            }
        }
    }

    // ---------- 键盘：空格暂停、左右快退快进、上下音量、F 全屏、Esc 退出 ----------
    private DateTime _lastKeyAt = DateTime.MinValue;
    private VirtualKey _lastKey;
    private DateTime _escGuardUntil = DateTime.MinValue;
    private void OnRootKeyDown(object sender, KeyRoutedEventArgs e)
    {
        // Preview 与普通 KeyDown 会各来一次，同一按键 80ms 内只处理一次
        if (e.Key == _lastKey &&
            (DateTime.UtcNow - _lastKeyAt).TotalMilliseconds < 80)
        { e.Handled = true; return; }
        _lastKey = e.Key; _lastKeyAt = DateTime.UtcNow;
        if (e.Key == VirtualKey.Escape)
        {
            // 长按重复/重复事件不连锁：刚处理过一次 Esc，700ms 内的
            // 再来一遍直接吞掉，绝不从「退全屏」连锁到下一层动作。
            if (e.KeyStatus.WasKeyDown || DateTime.UtcNow < _escGuardUntil)
            { e.Handled = true; return; }
            if (EpisodePanel.Visibility == Visibility.Visible)
                EpisodePanel.Visibility = Visibility.Collapsed;
            else if (_fullscreen) ToggleFullscreen();
            else if (_mini) OnMini(sender, new RoutedEventArgs());
            // 播放中 Esc 只退全屏/小窗/面板，绝不停播（停播走返回/导航）；
            // 以前这里 Esc 会 OnClosePlayer，退全屏后第二遍 Esc 就把
            // 播放停了且点暂停也恢复不了（v0.6.7 真机事故）。
            else if (_playing) { }
            else if (DetailLayer.Visibility == Visibility.Visible)
                DetailLayer.Visibility = Visibility.Collapsed;
            else if (SettingsLayer.Visibility == Visibility.Visible)
                SettingsLayer.Visibility = Visibility.Collapsed;
            else return;
            _escGuardUntil = DateTime.UtcNow.AddMilliseconds(700);
            e.Handled = true;
            return;
        }
        // 空格/F/M 长按重复会连环切换暂停/全屏/静音，只认第一次按下
        if (e.KeyStatus.WasKeyDown &&
            e.Key is VirtualKey.Space or VirtualKey.F or VirtualKey.M)
        { e.Handled = true; return; }
        if (!_playing || _player == null) return;
        var focused = Microsoft.UI.Xaml.Input.FocusManager.GetFocusedElement(
            (Content as FrameworkElement)?.XamlRoot);
        if (focused is TextBox or AutoSuggestBox or ComboBox) return;
        switch (e.Key)
        {
            case VirtualKey.Space:
                _player.TogglePause(); e.Handled = true; break;
            case VirtualKey.Left:
                _player.Seek(Math.Max(0, _player.Position - 10)); e.Handled = true; break;
            case VirtualKey.Right:
                _player.Seek(_player.Position + 10); e.Handled = true; break;
            case VirtualKey.Up:
                VolumeSlider.Value = Math.Min(100, VolumeSlider.Value + 5); e.Handled = true; break;
            case VirtualKey.Down:
                VolumeSlider.Value = Math.Max(0, VolumeSlider.Value - 5); e.Handled = true; break;
            case VirtualKey.F:
                ToggleFullscreen(); e.Handled = true; break;
            case VirtualKey.M:
                if (VolumeSlider.Value > 0)
                { _preMuteVolume = VolumeSlider.Value; VolumeSlider.Value = 0; }
                else VolumeSlider.Value = _preMuteVolume > 0 ? _preMuteVolume : 100;
                e.Handled = true; break;
        }
    }

    private void OnPlayerPointerMoved(object sender, PointerRoutedEventArgs e) =>
        _lastPointerMove = DateTime.UtcNow;

    // ---------- 设置层杂项 ----------
    // 选择清除：点「选择删除」进多选，勾好再点「删除选中」
    private void ExitSelectMode()
    {
        _selectMode = false;
        // 必须先清选中再切 None：SelectionMode=None 时改 SelectedItems
        // WinUI 直接抛空消息异常，ShowPosters 每页都调这里，首页/分类
        // 会全挂成「加载失败：」（v0.6.5 真机事故）
        try
        {
            if (PosterGrid.SelectionMode != ListViewSelectionMode.None)
                PosterGrid.SelectedItems.Clear();
        }
        catch { }
        PosterGrid.SelectionMode = ListViewSelectionMode.None;
        PosterGrid.IsItemClickEnabled = true;
        SelectSavedBtn.Content = "选择删除";
    }

    private void OnSelectSaved(object sender, RoutedEventArgs e)
    {
        if (_selectMode) { ExitSelectMode(); RefreshSaved(); return; }
        _selectMode = true;
        PosterGrid.SelectionMode = ListViewSelectionMode.Multiple;
        PosterGrid.IsItemClickEnabled = false;
        SelectSavedBtn.Content = "完成";
        ClearSavedBtn.Content = "删除选中";
    }

    private void RefreshSaved()
    {
        if (_savedMode == "history") OnNavHistory(this, new RoutedEventArgs());
        else if (_savedMode == "fav") OnNavFav(this, new RoutedEventArgs());
    }

    private async void OnClearSaved(object sender, RoutedEventArgs e)
    {
        if (_selectMode)
        {
            var picked = PosterGrid.SelectedItems.OfType<Vod>().ToList();
            if (picked.Count == 0) { ExitSelectMode(); RefreshSaved(); return; }
            var list = _savedMode == "history" ? _store.History : _store.Favorites;
            foreach (var v in picked) list.Remove(v);
            try
            {
                await _sidecar.SetStoreAsync(_savedMode == "history"
                    ? new { history = _store.History }
                    : (object)new { favorites = _store.Favorites }, "native");
            }
            catch { }
            ExitSelectMode();
            RefreshSaved();
            return;
        }
        if (_savedMode == "history")
        {
            _store.History.Clear();
            try { await _sidecar.SetStoreAsync(new { history = _store.History }, "native"); } catch { }
            OnNavHistory(sender, e);
        }
        else if (_savedMode == "fav")
        {
            _store.Favorites.Clear();
            try { await _sidecar.SetStoreAsync(new { favorites = _store.Favorites }, "native"); } catch { }
            OnNavFav(sender, e);
        }
    }

    // ---------- 本地偏好落盘 ----------
    private string SettingsFile => Path.Combine(_dataDir, "native-settings.json");
    private void LoadNativeSettings()
    {
        try
        {
            if (File.Exists(SettingsFile))
                _settings = JsonSerializer.Deserialize<NativeSettings>(
                    File.ReadAllText(SettingsFile)) ?? new NativeSettings();
        }
        catch { _settings = new NativeSettings(); }
    }
    private void SaveNativeSettings()
    {
        if (_dataDir.Length == 0) return;
        try
        {
            string tmp = SettingsFile + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(_settings));
            File.Move(tmp, SettingsFile, true);
        }
        catch { /* 偏好写失败不打扰播放 */ }
    }

    private void SaveProgressNow()
    {
        try
        {
            if (_player == null || _detailVod == null) return;
            double pos = _player.Position, dur = _player.Duration;
            if (pos <= 5) return;
            var h = _store.History.FirstOrDefault(x =>
                x.SiteKey == _detailSiteKey && x.Id == _detailVod.Id);
            if (h == null) return;
            h.ExtensionData ??= new Dictionary<string, JsonElement>();
            h.ExtensionData["position"] = JsonSerializer.SerializeToElement(
                dur > 0 && pos > dur - 15 ? 0 : pos);
            h.ExtensionData["duration"] = JsonSerializer.SerializeToElement(dur);
            _ = SaveHistoryAsync();
        }
        catch { }
    }

    private void OnClosed(object sender, WindowEventArgs e)
    {
        ++_playToken;
        SaveProgressNow();
        try
        {
            if (!_mini && !_fullscreen)
            {
                _settings.WinW = AppWindow.Size.Width;
                _settings.WinH = AppWindow.Size.Height;
                SaveNativeSettings();
            }
        }
        catch { }
        _tick.Stop();
        _player?.Dispose();
        _sidecar.Dispose();
    }
}
