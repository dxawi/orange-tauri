using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media.Imaging;

namespace OrangeNative;

public sealed partial class MainWindow : Window
{
    private readonly SidecarClient _sidecar = new() { Version = "0.3.0" };
    private MpvPlayer? _player;
    private StoreData _store = new();
    private List<Site> _sites = new();
    private Site? _site;
    private string _configUrl = "";
    private List<Category> _categories = new();
    private Category? _category;
    private int _page = 1, _pageCount = 1;
    private Vod? _bannerVod, _detailVod;
    private string _detailSiteKey = "";
    private int _flagIndex, _epIndex;
    private bool _mini, _fullscreen, _seeking, _ready;
    private long _searchToken;
    private readonly DispatcherTimer _tick = new() { Interval = TimeSpan.FromMilliseconds(500) };
    private DateTime _lastSave = DateTime.MinValue;
    private double _resumeAt;

    public MainWindow()
    {
        InitializeComponent();
        AppWindow.Resize(new Windows.Graphics.SizeInt32(1360, 860));
        Closed += OnClosed;
        _tick.Tick += (_, _) => OnTick();
        _tick.Start();
        _ = BootAsync();
    }

    private async Task BootAsync()
    {
        try
        {
            var dir = Path.Combine(Environment.GetFolderPath(
                Environment.SpecialFolder.LocalApplicationData), "OrangeNative");
            Directory.CreateDirectory(dir);
            SideStatus.Text = "后台启动中…";
            await _sidecar.StartAsync(dir);
            _store = await _sidecar.GetStoreAsync();
            _configUrl = _store.ConfigUrl;
            ConfigBox.Text = _configUrl;
            _player = new MpvPlayer(Panel);
            _player.PlaybackEnded += () => _ = PlayEpisodeAsync(_epIndex + 1);
            _player.Error += msg => PlayerHint.Text = msg;
            try { _player.Initialize(); }
            catch (Exception ex) { SideStatus.Text = "播放内核初始化失败：" + ex.Message; }
            _ready = true;
            if (!string.IsNullOrWhiteSpace(_configUrl))
                await LoadConfigAsync(_configUrl);
            else
            {
                SideStatus.Text = "还没配置，去设置里粘贴配置地址";
                await LoadTmdbAsync();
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
        SiteBox.ItemsSource = _sites.Select(s => s.Name).ToList();
        SideStatus.Text = $"共 {_sites.Count} 个可用站" +
            (cfg.Notice.Length > 0 ? " · " + cfg.Notice : "");
        if (_sites.Count > 0) { SiteBox.SelectedIndex = 0; }
        else await LoadTmdbAsync();
    }

    private async Task LoadTmdbAsync()
    {
        try
        {
            var t = await _sidecar.TmdbHomeAsync();
            ShowPosters(t.List, "热门推荐");
        }
        catch { EmptyText.Text = "推荐加载失败，去设置里填配置地址"; }
    }

    private void ShowPosters(List<Vod> list, string title)
    {
        SectionTitle.Text = title;
        PosterGrid.ItemsSource = list;
        EmptyText.Text = list.Count == 0 ? "这里还没有内容" : "";
        _bannerVod = list.FirstOrDefault(v => !string.IsNullOrEmpty(v.DisplayPicSlide));
        if (_bannerVod != null)
        {
            Banner.Visibility = Visibility.Visible;
            BannerTitle.Text = _bannerVod.Name;
            BannerRemark.Text = _bannerVod.Remark;
            try { BannerImage.Source = new BitmapImage(new Uri(_bannerVod.DisplayPicSlide)); }
            catch { Banner.Visibility = Visibility.Collapsed; }
        }
        else Banner.Visibility = Visibility.Collapsed;
        ContentScroll.ChangeView(null, 0, null);
    }

    private async void OnSiteChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_ready || SiteBox.SelectedIndex < 0 || SiteBox.SelectedIndex >= _sites.Count) return;
        _site = _sites[SiteBox.SelectedIndex];
        await LoadHomeAsync();
    }

    private async Task LoadHomeAsync()
    {
        if (_site == null) return;
        SideStatus.Text = "加载 " + _site.Name + "…";
        try
        {
            var home = await _sidecar.HomeAsync(_site.Key);
            _categories = home.Categories;
            CategoryBar.Children.Clear();
            foreach (var c in _categories)
            {
                var b = new Button { Content = c.Name, Tag = c };
                b.Click += async (_, _) => await LoadCategoryAsync(c, 1);
                CategoryBar.Children.Add(b);
            }
            _category = null; _page = 1; _pageCount = 1;
            LoadMoreBtn.Visibility = Visibility.Collapsed;
            var list = home.List;
            if (list.Count == 0 && _categories.Count > 0)
            {
                await LoadCategoryAsync(_categories[0], 1);
                return;
            }
            foreach (var v in list) { v.SiteKey = _site.Key; v.SiteName = _site.Name; }
            ShowPosters(list, _site.Name);
            SideStatus.Text = _site.Name + " 已加载";
        }
        catch (Exception ex) { EmptyText.Text = "加载失败：" + ex.Message; }
    }

    private async Task LoadCategoryAsync(Category c, int page)
    {
        if (_site == null) return;
        _category = c; _page = page;
        try
        {
            var r = await _sidecar.CategoryAsync(_site.Key, c.Id, page);
            _pageCount = Math.Max(1, r.PageCount);
            foreach (var v in r.List) { v.SiteKey = _site.Key; v.SiteName = _site.Name; }
            if (page > 1 && PosterGrid.ItemsSource is List<Vod> old)
                ShowPosters(old.Concat(r.List).ToList(), _site.Name + " · " + c.Name);
            else
                ShowPosters(r.List, _site.Name + " · " + c.Name);
            LoadMoreBtn.Visibility = _page < _pageCount
                ? Visibility.Visible : Visibility.Collapsed;
        }
        catch (Exception ex) { EmptyText.Text = "分类加载失败：" + ex.Message; }
    }

    private async void OnLoadMore(object sender, RoutedEventArgs e)
    {
        if (_category != null) await LoadCategoryAsync(_category, _page + 1);
    }

    private void OnNavHome(object sender, RoutedEventArgs e)
    {
        SettingsLayer.Visibility = Visibility.Collapsed;
        _ = LoadHomeAsync();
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

    private void OnNavFav(object sender, RoutedEventArgs e) =>
        ShowPosters(VisibleSaved(_store.Favorites), "收藏");

    private void OnNavHistory(object sender, RoutedEventArgs e) =>
        ShowPosters(VisibleSaved(_store.History), "历史记录");

    private void OnNavSettings(object sender, RoutedEventArgs e) =>
        SettingsLayer.Visibility = Visibility.Visible;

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
            SettingsStatus.Text = $"当前 0.3.0，最新 {u.Version}（{u.LatestAt}）";
        }
        catch (Exception ex) { SettingsStatus.Text = "检查更新失败：" + ex.Message; }
    }

    private void OnSearchKeyDown(object sender, KeyRoutedEventArgs e)
    {
        if (e.Key == Windows.System.VirtualKey.Enter) OnSearch(sender, e);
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
            ShowPosters(list, $"搜索「{kw}」· {list.Count} 条");
        }
        catch (Exception ex) { EmptyText.Text = "搜索失败：" + ex.Message; }
    }

    private void OnBannerTapped(object sender, TappedRoutedEventArgs e)
    {
        if (_bannerVod != null) _ = OpenDetailAsync(_bannerVod);
    }

    private void OnPosterClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is Vod v) _ = OpenDetailAsync(v);
    }

    private async Task OpenDetailAsync(Vod v)
    {
        string siteKey = v.SiteKey.Length > 0 ? v.SiteKey : (_site?.Key ?? "");
        if (siteKey.Length == 0)
        {
            // TMDB 推荐无站：多站搜索片名
            SearchBox.Text = v.Name;
            OnSearch(this, new RoutedEventArgs());
            return;
        }
        _detailSiteKey = siteKey;
        DetailLayer.Visibility = Visibility.Visible;
        DetailTitle.Text = v.Name;
        DetailMeta.Text = "加载详情…";
        DetailContent.Text = "";
        FlagBar.Children.Clear();
        EpisodeGrid.ItemsSource = null;
        try { DetailPic.Source = new BitmapImage(new Uri(v.DisplayPic)); } catch { }
        try
        {
            var d = await _sidecar.DetailAsync(siteKey, v.Id) ?? v;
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
                    d.Content,
                }.Where(x => x.Length > 0));
            try { DetailPic.Source = new BitmapImage(new Uri(d.DisplayPic)); } catch { }
            UpdateFavBtn();
            FlagBar.Children.Clear();
            for (int i = 0; i < d.PlaySources.Count; i++)
            {
                int idx = i;
                var b = new Button { Content = d.PlaySources[i].Flag };
                b.Click += (_, _) => SelectFlag(idx);
                FlagBar.Children.Add(b);
            }
            if (d.PlaySources.Count > 0) SelectFlag(0);
            else DetailMeta.Text += "（无播放源）";
        }
        catch (Exception ex) { DetailMeta.Text = "详情加载失败：" + ex.Message; }
    }

    private void SelectFlag(int idx)
    {
        if (_detailVod == null || idx < 0 || idx >= _detailVod.PlaySources.Count) return;
        _flagIndex = idx;
        EpisodeGrid.ItemsSource = _detailVod.PlaySources[idx].Episodes;
    }

    private void OnCloseDetail(object sender, RoutedEventArgs e) =>
        DetailLayer.Visibility = Visibility.Collapsed;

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
            v.ExtensionData ??= new Dictionary<string, JsonElement>();
            v.ExtensionData["configUrl"] = JsonSerializer.SerializeToElement(_configUrl);
            _store.Favorites.Insert(0, v);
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

    private void OnEpisodeClick(object sender, ItemClickEventArgs e)
    {
        if (_detailVod == null || e.ClickedItem is not Episode ep) return;
        _epIndex = _detailVod.PlaySources[_flagIndex].Episodes.IndexOf(ep);
        _ = PlayEpisodeAsync(_epIndex);
    }

    private async Task PlayEpisodeAsync(int epIndex)
    {
        if (_detailVod == null || _player == null) return;
        var src = _detailVod.PlaySources.ElementAtOrDefault(_flagIndex);
        if (src == null || epIndex < 0 || epIndex >= src.Episodes.Count) return;
        _epIndex = epIndex;
        var ep = src.Episodes[epIndex];
        PlayerLayer.Visibility = Visibility.Visible;
        PlayerTitle.Text = $"{_detailVod.Name} · {src.Flag} · {ep.Name}";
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
            if (r.Parse == 1)
            {
                PlayerHint.Text = "该源需解析嗅探，原生版暂不支持，换条线路试试";
                return;
            }
            var headers = new Dictionary<string, string>(r.Headers);
            if (r.UserAgent.Length > 0) headers["User-Agent"] = r.UserAgent;
            // 直连优先：有 rawUrl+headers 时 mpv 直连，少一层代理；代理地址则原样播
            string url = r.Url;
            if (r.RawUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase) &&
                headers.Count > 0 && !r.Url.Contains("/proxy?"))
                url = r.RawUrl;
            _player.Load(url, headers.Count > 0 ? headers : null);
            PlayerHint.Text = "正在起播…";
            RecordHistory(src.Flag, ep.Name);
        }
        catch (Exception ex) { PlayerHint.Text = "播放失败：" + ex.Message; }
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
        if (_player == null || PlayerLayer.Visibility != Visibility.Visible) return;
        double pos = _player.Position, dur = _player.Duration;
        if (_resumeAt > 10 && dur > 0 && pos < _resumeAt - 5)
        {
            _player.Seek(_resumeAt);
        }
        else if (_resumeAt > 0 && pos >= _resumeAt - 5) _resumeAt = 0;
        _seeking = true;
        if (dur > 0) SeekSlider.Value = pos / dur * 1000;
        _seeking = false;
        TimeText.Text = $"{Fmt(pos)} / {Fmt(dur)}";
        PlayPauseBtn.Content = _player.Paused ? "播放" : "暂停";
        if (pos > 0) PlayerHint.Visibility = Visibility.Collapsed;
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
        s <= 0 ? "00:00" : $"{(int)s / 60:D2}:{(int)s % 60:D2}";

    private void OnPlayPause(object sender, RoutedEventArgs e) => _player?.TogglePause();

    private void OnSeekChanged(object sender,
        Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_player == null || _seeking) return;
        if (SeekSlider.FocusState == FocusState.Unfocused) return;
        double dur = _player.Duration;
        if (dur > 0) _player.Seek(dur * e.NewValue / 1000);
    }

    private void OnSpeedChanged(object sender, SelectionChangedEventArgs e)
    {
        double[] speeds = { 0.75, 1, 1.25, 1.5, 2 };
        if (_player != null && SpeedBox.SelectedIndex >= 0)
            _player.SetSpeed(speeds[SpeedBox.SelectedIndex]);
    }

    private void OnPrevEpisode(object sender, RoutedEventArgs e) =>
        _ = PlayEpisodeAsync(_epIndex - 1);

    private void OnNextEpisode(object sender, RoutedEventArgs e) =>
        _ = PlayEpisodeAsync(_epIndex + 1);

    private void OnClosePlayer(object sender, RoutedEventArgs e)
    {
        _player?.Stop();
        PlayerLayer.Visibility = Visibility.Collapsed;
        if (_fullscreen) ToggleFullscreen();
        if (_mini) OnMini(sender, e);
    }

    private void OnFullscreen(object sender, RoutedEventArgs e) => ToggleFullscreen();
    private void OnPanelDoubleTapped(object sender, DoubleTappedRoutedEventArgs e) =>
        ToggleFullscreen();

    private void ToggleFullscreen()
    {
        _fullscreen = !_fullscreen;
        AppWindow.SetPresenter(_fullscreen
            ? AppWindowPresenterKind.FullScreen
            : AppWindowPresenterKind.Overlapped);
    }

    private void OnMini(object sender, RoutedEventArgs e)
    {
        _mini = !_mini;
        if (AppWindow.Presenter is OverlappedPresenter p) p.IsAlwaysOnTop = _mini;
        AppWindow.Resize(_mini
            ? new Windows.Graphics.SizeInt32(560, 380)
            : new Windows.Graphics.SizeInt32(1360, 860));
    }

    private void OnClosed(object sender, WindowEventArgs e)
    {
        _tick.Stop();
        _player?.Dispose();
        _sidecar.Dispose();
    }
}
