using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;
using WinRT;

namespace OrangeNative.Prototype;

[ComImport]
[Guid("63aad0b8-7c24-40ff-85a8-640d944cc325")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ISwapChainPanelNative
{
    [PreserveSig] int SetSwapChain(IntPtr swapChain);
}

public sealed partial class MainWindow : Window
{
    private ID3D11Device? _device;
    private ID3D11DeviceContext? _context;
    private IDXGISwapChain1? _swapChain;
    private IntPtr _mpv;
    private IntPtr _renderCtx;
    private int _width = 1280, _height = 720;
    private bool _ready, _seeking, _mini, _fullscreen;
    private long _frames;
    private DateTime _fpsWindowStart = DateTime.UtcNow;
    private double _fps;
    private readonly DispatcherTimer _statsTimer = new() { Interval = TimeSpan.FromMilliseconds(500) };
    private readonly Stopwatch _coldStart = Stopwatch.StartNew();

    public MainWindow()
    {
        InitializeComponent();
        AppWindow.Resize(new Windows.Graphics.SizeInt32(1280, 820));
        Closed += OnClosed;
        _statsTimer.Tick += (_, _) => UpdateStats();
        _statsTimer.Start();
        try { InitPlayer(); }
        catch (Exception ex) { StatsText.Text = "初始化失败：" + ex.Message; }
    }

    private void InitPlayer()
    {
        // D3D11 设备（不带 SINGLETHREADED，d3d11va 硬解需要多线程保护）
        var result = D3D11.D3D11CreateDevice(null, DriverType.Hardware,
            DeviceCreationFlags.BgraSupport | DeviceCreationFlags.VideoSupport,
            null, out _device, out _context);
        if (result.Failure || _device == null) throw new InvalidOperationException("D3D11CreateDevice: " + result);

        CreateSwapChain(_width, _height);

        _mpv = Mpv.mpv_create();
        if (_mpv == IntPtr.Zero) throw new InvalidOperationException("mpv_create 失败（libmpv-2.dll 缺失？）");
        ulong api = Mpv.mpv_client_api_version();
        // client API 2.6 起才有 D3D11 render 后端
        if (api < ((2UL << 16) | 6))
            throw new InvalidOperationException($"libmpv client API {api >> 16}.{api & 0xffff} 太旧，需要 2.6+（mpv 0.42+）才有 D3D11 render API");

        void Opt(string k, string v) => Mpv.mpv_set_option_string(_mpv, k, v);
        Opt("vo", "libmpv");
        Opt("hwdec", "auto-safe");
        Opt("cache", "yes");
        Opt("cache-secs", "45");
        Opt("demuxer-max-bytes", "134217728");      // 128MiB 封顶省内存
        Opt("demuxer-max-back-bytes", "33554432");  // 32MiB
        Opt("keep-open", "yes");
        Opt("osc", "no");
        Opt("input-default-bindings", "no");
        int r = Mpv.mpv_initialize(_mpv);
        if (r < 0) throw new InvalidOperationException("mpv_initialize: " + Mpv.Error(r));

        var apiType = Marshal.StringToCoTaskMemUTF8("d3d11");
        var init = new Mpv.D3D11InitParams { Device = _device.NativePointer };
        var initPtr = Marshal.AllocHGlobal(Marshal.SizeOf<Mpv.D3D11InitParams>());
        try
        {
            Marshal.StructureToPtr(init, initPtr, false);
            var @params = new[]
            {
                new Mpv.RenderParam { Type = Mpv.PARAM_API_TYPE, Data = apiType },
                new Mpv.RenderParam { Type = Mpv.PARAM_D3D11_INIT_PARAMS, Data = initPtr },
                new Mpv.RenderParam { Type = Mpv.PARAM_INVALID, Data = IntPtr.Zero },
            };
            r = Mpv.mpv_render_context_create(out _renderCtx, _mpv, @params);
            if (r < 0) throw new InvalidOperationException("mpv_render_context_create(d3d11): " + Mpv.Error(r));
        }
        finally { Marshal.FreeCoTaskMem(apiType); Marshal.FreeHGlobal(initPtr); }

        _ready = true;
        CompositionTarget.Rendering += OnRendering;
        StatsText.Text = $"就绪：libmpv API {api >> 16}.{api & 0xffff}，冷启 {_coldStart.ElapsedMilliseconds}ms，内存 {MemMb()}MB";
    }

    private void CreateSwapChain(int w, int h)
    {
        using var dxgiDevice = _device!.QueryInterface<IDXGIDevice>();
        using var adapter = dxgiDevice.GetAdapter();
        using var factory = adapter.GetParent<IDXGIFactory2>();
        var desc = new SwapChainDescription1
        {
            Width = (uint)Math.Max(1, w), Height = (uint)Math.Max(1, h),
            // libmpv D3D11 render（libplacebo）要求：RGBA 纹理带 UAV 用途
            // 才能作 blit_dst（FL11+），且需 ShaderInput；缺 UAV 会黑屏/渲染失败。
            Format = Format.R8G8B8A8_UNorm, Stereo = false,
            SampleDescription = new SampleDescription(1, 0),
            BufferUsage = Usage.RenderTargetOutput | Usage.ShaderInput | Usage.UnorderedAccess,
            BufferCount = 2,
            Scaling = Scaling.Stretch, SwapEffect = SwapEffect.FlipDiscard,
            AlphaMode = AlphaMode.Ignore, Flags = SwapChainFlags.None,
        };
        _swapChain = factory.CreateSwapChainForComposition(_device, desc, null);
        var native = Panel.As<ISwapChainPanelNative>();
        int hr = native.SetSwapChain(_swapChain.NativePointer);
        if (hr < 0) throw new InvalidOperationException("SetSwapChain hr=0x" + hr.ToString("X8"));
    }

    private void OnPanelSizeChanged(object sender, SizeChangedEventArgs e)
    {
        double scale = Panel.CompositionScaleX > 0 ? Panel.CompositionScaleX : 1;
        int w = Math.Max(1, (int)(e.NewSize.Width * scale));
        int h = Math.Max(1, (int)(e.NewSize.Height * scale));
        if (w == _width && h == _height) return;
        _width = w; _height = h;
        _swapChain?.ResizeBuffers(0, (uint)w, (uint)h, Format.Unknown, SwapChainFlags.None);
    }

    private void OnRendering(object? sender, object e)
    {
        if (!_ready || _swapChain == null) return;
        ulong flags = Mpv.mpv_render_context_update(_renderCtx);
        if ((flags & 1) == 0) return; // MPV_RENDER_UPDATE_FRAME
        using var backBuffer = _swapChain.GetBuffer<ID3D11Texture2D>(0);
        var fbo = new Mpv.D3D11Fbo { Tex = backBuffer.NativePointer };
        var fboPtr = Marshal.AllocHGlobal(Marshal.SizeOf<Mpv.D3D11Fbo>());
        try
        {
            Marshal.StructureToPtr(fbo, fboPtr, false);
            var @params = new[]
            {
                new Mpv.RenderParam { Type = Mpv.PARAM_D3D11_FBO, Data = fboPtr },
                new Mpv.RenderParam { Type = Mpv.PARAM_INVALID, Data = IntPtr.Zero },
            };
            int r = Mpv.mpv_render_context_render(_renderCtx, @params);
            if (r < 0) { StatsText.Text = "渲染失败：" + Mpv.Error(r); return; }
        }
        finally { Marshal.FreeHGlobal(fboPtr); }
        _swapChain.Present(1, PresentFlags.None);
        Mpv.mpv_render_context_report_swap(_renderCtx);
        StatusOverlay.Visibility = Visibility.Collapsed;
        _frames++;
        var now = DateTime.UtcNow;
        double elapsed = (now - _fpsWindowStart).TotalSeconds;
        if (elapsed >= 1) { _fps = _frames / elapsed; _frames = 0; _fpsWindowStart = now; }
    }

    private void Load(string url)
    {
        if (!_ready) return;
        UrlBox.Text = url;
        try { Mpv.Command(_mpv, "loadfile", url, "replace"); }
        catch (Exception ex) { StatsText.Text = ex.Message; }
    }

    private void OnPlayUrl(object sender, RoutedEventArgs e) { if (!string.IsNullOrWhiteSpace(UrlBox.Text)) Load(UrlBox.Text.Trim()); }
    private void OnSampleHls(object sender, RoutedEventArgs e) => Load("https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8");
    private void OnSampleMp4(object sender, RoutedEventArgs e) => Load("https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4");

    private async void OnOpenFile(object sender, RoutedEventArgs e)
    {
        var picker = new Windows.Storage.Pickers.FileOpenPicker();
        var hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        WinRT.Interop.InitializeWithWindow.Initialize(picker, hwnd);
        picker.FileTypeFilter.Add(".mkv"); picker.FileTypeFilter.Add(".mp4");
        picker.FileTypeFilter.Add(".flv"); picker.FileTypeFilter.Add(".ts");
        var file = await picker.PickSingleFileAsync();
        if (file != null) Load(file.Path);
    }

    private void OnPlayPause(object sender, RoutedEventArgs e)
    {
        if (!_ready) return;
        bool paused = Mpv.GetFlag(_mpv, "pause");
        Mpv.mpv_set_property_string(_mpv, "pause", paused ? "no" : "yes");
        PlayPauseBtn.Content = paused ? "暂停" : "播放";
    }

    private void OnSeekChanged(object sender, Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (!_ready || _seeking) return;
        double dur = Mpv.GetDouble(_mpv, "duration");
        if (dur <= 0) return;
        // 只在用户拖动（指针按下）时 seek，避免状态刷新回写触发
        if (SeekSlider.FocusState == FocusState.Unfocused) return;
        Mpv.Command(_mpv, "seek", (dur * e.NewValue / 100).ToString("F2", System.Globalization.CultureInfo.InvariantCulture), "absolute", "exact");
    }

    private void OnSpeedChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_ready) return;
        string[] speeds = { "0.75", "1", "1.25", "1.5", "2" };
        if (SpeedBox.SelectedIndex >= 0)
            Mpv.mpv_set_property_string(_mpv, "speed", speeds[SpeedBox.SelectedIndex]);
    }

    private void OnFullscreen(object sender, RoutedEventArgs e) => ToggleFullscreen();
    private void OnPanelDoubleTapped(object sender, DoubleTappedRoutedEventArgs e) => ToggleFullscreen();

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
        if (AppWindow.Presenter is OverlappedPresenter p)
            p.IsAlwaysOnTop = _mini;
        AppWindow.Resize(_mini
            ? new Windows.Graphics.SizeInt32(520, 360)
            : new Windows.Graphics.SizeInt32(1280, 820));
    }

    private static long MemMb()
    {
        using var proc = Process.GetCurrentProcess();
        return proc.WorkingSet64 / 1024 / 1024;
    }

    private void UpdateStats()
    {
        if (!_ready) return;
        double pos = Mpv.GetDouble(_mpv, "time-pos");
        double dur = Mpv.GetDouble(_mpv, "duration");
        _seeking = true;
        if (dur > 0) SeekSlider.Value = pos / dur * 100;
        _seeking = false;
        TimeText.Text = $"{Fmt(pos)} / {Fmt(dur)}";
        string hwdec = Mpv.GetString(_mpv, "hwdec-current");
        double cache = Mpv.GetDouble(_mpv, "demuxer-cache-time");
        bool pausedForCache = Mpv.GetFlag(_mpv, "paused-for-cache");
        long dropped = Mpv.GetInt64(_mpv, "frame-drop-count");
        string codec = Mpv.GetString(_mpv, "video-codec");
        long w = Mpv.GetInt64(_mpv, "width"), h = Mpv.GetInt64(_mpv, "height");
        StatsText.Text =
            $"fps {_fps:F1} | 内存 {MemMb()}MB | hwdec {(string.IsNullOrEmpty(hwdec) ? "软解" : hwdec)} | " +
            $"编码 {codec} {w}x{h} | 缓存 {cache:F1}s{(pausedForCache ? "（缓冲中）" : "")} | 丢帧 {dropped} | 面板 {_width}x{_height}";
    }

    private static string Fmt(double s) =>
        s <= 0 ? "00:00" : $"{(int)s / 60:D2}:{(int)s % 60:D2}";

    private void OnClosed(object sender, WindowEventArgs e)
    {
        CompositionTarget.Rendering -= OnRendering;
        _statsTimer.Stop();
        if (_renderCtx != IntPtr.Zero) Mpv.mpv_render_context_free(_renderCtx);
        if (_mpv != IntPtr.Zero) Mpv.mpv_terminate_destroy(_mpv);
        _swapChain?.Dispose(); _context?.Dispose(); _device?.Dispose();
    }
}
