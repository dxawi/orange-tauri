using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;
using WinRT;

namespace OrangeNative;

[ComImport]
[Guid("63aad0b8-7c24-40ff-85a8-640d944cc325")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ISwapChainPanelNative
{
    [PreserveSig] int SetSwapChain(IntPtr swapChain);
}

/// <summary>
/// libmpv 播放器（D3D11 render 后端渲染到 SwapChainPanel）。
/// 所有公开方法/属性须在 UI 线程调用；事件已切回 UI 线程（panel.DispatcherQueue）。
/// 用法：new MpvPlayer(panel) → Initialize() → Load(url, headers)；窗口关闭时 Dispose()。
/// </summary>
public sealed class MpvPlayer : IDisposable
{
    // mpv_format（MpvInterop 未定义的两个）
    private const int FORMAT_NODE = 6;
    private const int FORMAT_NODE_ARRAY = 7;

    [StructLayout(LayoutKind.Sequential)]
    private struct MpvNode { public IntPtr U; public int Format; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MpvNodeList { public int Num; public IntPtr Values; public IntPtr Keys; }

    [DllImport("libmpv-2.dll", EntryPoint = "mpv_set_property", CallingConvention = CallingConvention.Cdecl)]
    private static extern int MpvSetProperty(IntPtr ctx, string name, int format, IntPtr data);

    private readonly SwapChainPanel _panel;
    private ID3D11Device? _device;
    private ID3D11DeviceContext? _context;
    private IDXGISwapChain1? _swapChain;
    private IntPtr _mpv;
    private IntPtr _renderCtx;
    private int _width = 1280, _height = 720;
    private bool _ready, _disposed;
    private bool _hasMedia, _endedFired, _loadErrorReported, _renderErrorReported;
    private bool _headersSet, _userAgentSet;
    private string _defaultUserAgent = "";
    private DateTime _loadStartedUtc = DateTime.MinValue;
    private DispatcherTimer? _pollTimer;
    private long _frames;
    private DateTime _fpsWindowStart = DateTime.UtcNow;
    private DateTime _lastFrameUtc = DateTime.MinValue;
    private double _fps;

    /// <summary>播放到结尾（keep-open 停在最后一帧）时触发一次，Load 后重置。</summary>
    public event Action? PlaybackEnded;

    /// <summary>加载/渲染出错时触发，参数为可读错误信息。</summary>
    public event Action<string>? Error;

    public MpvPlayer(SwapChainPanel panel)
    {
        _panel = panel ?? throw new ArgumentNullException(nameof(panel));
        _panel.SizeChanged += OnPanelSizeChanged;
        _panel.CompositionScaleChanged += OnCompositionScaleChanged;
    }

    public bool IsInitialized => _ready;

    // ---- 状态属性（未初始化/无媒体时返回默认值） ----

    /// <summary>当前播放位置（秒）。</summary>
    public double Position => _ready ? Math.Max(0, Mpv.GetDouble(_mpv, "time-pos")) : 0;

    /// <summary>总时长（秒），直播/未知为 0。</summary>
    public double Duration => _ready ? Math.Max(0, Mpv.GetDouble(_mpv, "duration")) : 0;

    public bool Paused => _ready && Mpv.GetFlag(_mpv, "pause");

    /// <summary>因缓存不足自动暂停（缓冲中）。</summary>
    public bool PausedForCache => _ready && Mpv.GetFlag(_mpv, "paused-for-cache");

    /// <summary>当前硬解方式（如 d3d11va），空字符串表示软解。</summary>
    public string Hwdec => _ready ? Mpv.GetString(_mpv, "hwdec-current") : "";

    /// <summary>已缓存时长（秒）。</summary>
    public double CacheSeconds => _ready ? Math.Max(0, Mpv.GetDouble(_mpv, "demuxer-cache-time")) : 0;

    public long DroppedFrames => _ready ? Mpv.GetInt64(_mpv, "frame-drop-count") : 0;

    public string Codec => _ready ? Mpv.GetString(_mpv, "video-codec") : "";

    public int Width => _ready ? (int)Mpv.GetInt64(_mpv, "width") : 0;

    public int Height => _ready ? (int)Mpv.GetInt64(_mpv, "height") : 0;

    /// <summary>实际渲染帧率（最近 1 秒窗口），停帧超过 2 秒归零。</summary>
    public double Fps => (DateTime.UtcNow - _lastFrameUtc).TotalSeconds > 2 ? 0 : _fps;

    /// <summary>当前进程工作集内存（MB）。</summary>
    public long MemoryMb
    {
        get
        {
            using var proc = Process.GetCurrentProcess();
            return proc.WorkingSet64 / 1024 / 1024;
        }
    }

    // ---- 初始化 ----

    /// <summary>创建 D3D11 设备、swapchain 与 libmpv 实例。失败抛异常且不留半成品，可重试。</summary>
    public void Initialize()
    {
        if (_disposed) throw new ObjectDisposedException(nameof(MpvPlayer));
        if (_ready) return;
        try
        {
            // D3D11 设备（不带 SINGLETHREADED，d3d11va 硬解需要多线程保护）
            var result = D3D11.D3D11CreateDevice(null, DriverType.Hardware,
                DeviceCreationFlags.BgraSupport | DeviceCreationFlags.VideoSupport,
                null, out _device, out _context);
            if (result.Failure || _device == null)
                throw new InvalidOperationException("D3D11CreateDevice: " + result);

            UpdatePanelSize(_panel.ActualWidth, _panel.ActualHeight);
            CreateSwapChain(_width, _height);

            _mpv = Mpv.mpv_create();
            if (_mpv == IntPtr.Zero)
                throw new InvalidOperationException("mpv_create 失败（libmpv-2.dll 缺失？）");
            ulong api = Mpv.mpv_client_api_version();
            // client API 2.6 起才有 D3D11 render 后端
            if (api < ((2UL << 16) | 6))
                throw new InvalidOperationException(
                    $"libmpv client API {api >> 16}.{api & 0xffff} 太旧，需要 2.6+（mpv 0.42+）才有 D3D11 render API");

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
            _defaultUserAgent = Mpv.GetString(_mpv, "user-agent");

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
                if (r < 0)
                    throw new InvalidOperationException("mpv_render_context_create(d3d11): " + Mpv.Error(r));
            }
            finally { Marshal.FreeCoTaskMem(apiType); Marshal.FreeHGlobal(initPtr); }
        }
        catch
        {
            try { _panel.As<ISwapChainPanelNative>().SetSwapChain(IntPtr.Zero); }
            catch { /* panel 已脱离视觉树时忽略 */ }
            ReleaseNative();
            throw;
        }

        _ready = true;
        CompositionTarget.Rendering += OnRendering;
        if (_pollTimer == null)
        {
            _pollTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
            _pollTimer.Tick += (_, _) => Poll();
        }
        _pollTimer.Start();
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
        var native = _panel.As<ISwapChainPanelNative>();
        int hr = native.SetSwapChain(_swapChain.NativePointer);
        if (hr < 0) throw new InvalidOperationException("SetSwapChain hr=0x" + hr.ToString("X8"));
    }

    private void UpdatePanelSize(double widthDip, double heightDip)
    {
        double scale = _panel.CompositionScaleX > 0 ? _panel.CompositionScaleX : 1;
        if (widthDip > 0) _width = Math.Max(1, (int)(widthDip * scale));
        if (heightDip > 0) _height = Math.Max(1, (int)(heightDip * scale));
    }

    private void OnPanelSizeChanged(object sender, SizeChangedEventArgs e) =>
        ResizeSwapChain(e.NewSize.Width, e.NewSize.Height);

    private void OnCompositionScaleChanged(SwapChainPanel sender, object args) =>
        ResizeSwapChain(_panel.ActualWidth, _panel.ActualHeight);

    private void ResizeSwapChain(double widthDip, double heightDip)
    {
        int oldW = _width, oldH = _height;
        UpdatePanelSize(widthDip, heightDip);
        if (_swapChain == null || (_width == oldW && _height == oldH)) return;
        try { _swapChain.ResizeBuffers(0, (uint)_width, (uint)_height, Format.Unknown, SwapChainFlags.None); }
        catch (Exception ex) { RaiseError("ResizeBuffers: " + ex.Message); }
    }

    private void OnRendering(object? sender, object e)
    {
        try { OnRenderingCore(); }
        catch (Exception ex)
        {
            if (!_renderErrorReported)
            {
                _renderErrorReported = true;
                RaiseError("渲染失败：" + ex.Message);
            }
        }
    }

    private void OnRenderingCore()
    {
        if (!_ready || _swapChain == null || _renderCtx == IntPtr.Zero) return;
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
            if (r < 0)
            {
                if (!_renderErrorReported)
                {
                    _renderErrorReported = true;
                    RaiseError("渲染失败：" + Mpv.Error(r));
                }
                return;
            }
        }
        finally { Marshal.FreeHGlobal(fboPtr); }
        _renderErrorReported = false;
        _swapChain.Present(1, PresentFlags.None);
        Mpv.mpv_render_context_report_swap(_renderCtx);
        _frames++;
        _lastFrameUtc = DateTime.UtcNow;
        double elapsed = (_lastFrameUtc - _fpsWindowStart).TotalSeconds;
        if (elapsed >= 1) { _fps = _frames / elapsed; _frames = 0; _fpsWindowStart = _lastFrameUtc; }
    }

    // ---- 播放控制 ----

    /// <summary>
    /// 加载并自动播放。headers 中的 User-Agent 走 mpv user-agent 属性，
    /// 其余走 http-header-fields；传 null/空会清掉上次的 headers 与 UA。
    /// 未 Initialize 时自动初始化。加载失败走 Error 事件，不抛异常。
    /// </summary>
    public void Load(string url, IDictionary<string, string>? headers = null)
    {
        if (_disposed) throw new ObjectDisposedException(nameof(MpvPlayer));
        if (string.IsNullOrWhiteSpace(url)) { RaiseError("播放地址为空"); return; }
        if (!_ready) Initialize();

        _endedFired = false;
        _loadErrorReported = false;
        _renderErrorReported = false;
        _hasMedia = true;
        _loadStartedUtc = DateTime.UtcNow;
        _frames = 0;
        _fps = 0;
        _fpsWindowStart = _loadStartedUtc;
        _lastFrameUtc = DateTime.MinValue;
        ApplyHeaders(headers);
        try
        {
            Mpv.Command(_mpv, "loadfile", url, "replace");
            Mpv.mpv_set_property_string(_mpv, "pause", "no");
        }
        catch (Exception ex)
        {
            _hasMedia = false;
            RaiseError(ex.Message);
        }
    }

    private void ApplyHeaders(IDictionary<string, string>? headers)
    {
        var fields = new List<string>();
        string? userAgent = null;
        if (headers != null)
        {
            foreach (var kv in headers)
            {
                string key = (kv.Key ?? "").Trim();
                string value = (kv.Value ?? "").Trim();
                if (key.Length == 0 || value.Length == 0) continue;
                // 防 CR/LF 把一个 header 拆成两个
                key = key.Replace("\r", " ").Replace("\n", " ");
                value = value.Replace("\r", " ").Replace("\n", " ");
                if (string.Equals(key, "User-Agent", StringComparison.OrdinalIgnoreCase))
                    userAgent = value;
                else
                    fields.Add(key + ": " + value);
            }
        }

        if (userAgent != null)
        {
            Mpv.mpv_set_property_string(_mpv, "user-agent", userAgent);
            _userAgentSet = true;
        }
        else if (_userAgentSet)
        {
            Mpv.mpv_set_property_string(_mpv, "user-agent", _defaultUserAgent);
            _userAgentSet = false;
        }

        if (fields.Count > 0)
        {
            SetHttpHeaderFields(fields);
            _headersSet = true;
        }
        else if (_headersSet)
        {
            SetHttpHeaderFields(fields); // 空数组清除
            _headersSet = false;
        }
    }

    /// <summary>用 mpv node 数组设置 http-header-fields，避免逗号分隔解析拆坏 Accept/Cookie 等值。</summary>
    private void SetHttpHeaderFields(List<string> fields)
    {
        var valuePtrs = new IntPtr[fields.Count];
        IntPtr valuesPtr = IntPtr.Zero, listPtr = IntPtr.Zero, nodePtr = IntPtr.Zero;
        try
        {
            int nodeSize = Marshal.SizeOf<MpvNode>();
            if (fields.Count > 0)
            {
                valuesPtr = Marshal.AllocHGlobal(nodeSize * fields.Count);
                for (int i = 0; i < fields.Count; i++)
                {
                    valuePtrs[i] = Marshal.StringToCoTaskMemUTF8(fields[i]);
                    var node = new MpvNode { U = valuePtrs[i], Format = Mpv.FORMAT_STRING };
                    Marshal.StructureToPtr(node, valuesPtr + i * nodeSize, false);
                }
            }
            var list = new MpvNodeList { Num = fields.Count, Values = valuesPtr, Keys = IntPtr.Zero };
            listPtr = Marshal.AllocHGlobal(Marshal.SizeOf<MpvNodeList>());
            Marshal.StructureToPtr(list, listPtr, false);
            var root = new MpvNode { U = listPtr, Format = FORMAT_NODE_ARRAY };
            nodePtr = Marshal.AllocHGlobal(nodeSize);
            Marshal.StructureToPtr(root, nodePtr, false);
            int r = MpvSetProperty(_mpv, "http-header-fields", FORMAT_NODE, nodePtr);
            if (r < 0 && fields.Count > 0)
                RaiseError("设置 http-header-fields 失败：" + Mpv.Error(r));
        }
        finally
        {
            foreach (var p in valuePtrs) if (p != IntPtr.Zero) Marshal.FreeCoTaskMem(p);
            if (valuesPtr != IntPtr.Zero) Marshal.FreeHGlobal(valuesPtr);
            if (listPtr != IntPtr.Zero) Marshal.FreeHGlobal(listPtr);
            if (nodePtr != IntPtr.Zero) Marshal.FreeHGlobal(nodePtr);
        }
    }

    public void Pause(bool paused)
    {
        if (!_ready) return;
        Mpv.mpv_set_property_string(_mpv, "pause", paused ? "yes" : "no");
    }

    /// <summary>切换暂停/播放，返回切换后的 Paused 状态。</summary>
    public bool TogglePause()
    {
        if (!_ready) return false;
        bool paused = !Paused;
        Pause(paused);
        return paused;
    }

    /// <summary>跳到绝对位置（秒，精确 seek），自动夹在 [0, Duration] 内。</summary>
    public void Seek(double sec)
    {
        if (!_ready || !_hasMedia) return;
        double target = Math.Max(0, sec);
        double dur = Duration;
        if (dur > 0) target = Math.Min(target, dur);
        try
        {
            Mpv.Command(_mpv, "seek",
                target.ToString("F3", CultureInfo.InvariantCulture), "absolute", "exact");
        }
        catch { /* 无可 seek 媒体时忽略，状态轮询会反映真实位置 */ }
    }

    /// <summary>倍速，1 为正常，夹在 0.1–8。</summary>
    public void SetSpeed(double speed)
    {
        if (!_ready) return;
        double v = Math.Clamp(speed, 0.1, 8);
        Mpv.mpv_set_property_string(_mpv, "speed", v.ToString("0.###", CultureInfo.InvariantCulture));
    }

    /// <summary>音量百分比，0–100 为正常范围（最高可到 130 增益），默认 100。</summary>
    public void SetVolume(double volume)
    {
        if (!_ready) return;
        double v = Math.Clamp(volume, 0, 130);
        Mpv.mpv_set_property_string(_mpv, "volume", v.ToString("0.##", CultureInfo.InvariantCulture));
    }

    /// <summary>停止并卸载当前媒体（不触发 PlaybackEnded）。</summary>
    public void Stop()
    {
        _hasMedia = false;
        if (!_ready) return;
        try { Mpv.Command(_mpv, "stop"); } catch { /* 已无媒体时忽略 */ }
    }

    // ---- 轮询判结束/加载失败 ----

    private void Poll()
    {
        if (!_ready || _disposed || !_hasMedia) return;
        double dur = Duration;
        // Load 后 1 秒内不判结束：mpv 异步处理 loadfile 期间 eof-reached 可能残留上一条的值
        if (!_endedFired && dur > 0
            && (DateTime.UtcNow - _loadStartedUtc).TotalSeconds > 1
            && Mpv.GetFlag(_mpv, "eof-reached"))
        {
            _endedFired = true;
            PostToUi(() => PlaybackEnded?.Invoke());
            return;
        }
        // loadfile 是异步的：地址失效时 mpv 回到 idle 且无时长，宽限 5 秒后报加载失败（只报一次）
        if (!_loadErrorReported && dur <= 0
            && (DateTime.UtcNow - _loadStartedUtc).TotalSeconds > 5
            && Mpv.GetFlag(_mpv, "idle-active"))
        {
            _loadErrorReported = true;
            _hasMedia = false;
            RaiseError("加载失败：地址无法打开或已失效");
        }
    }

    private void RaiseError(string message) => PostToUi(() => Error?.Invoke(message));

    private void PostToUi(Action action)
    {
        var queue = _panel.DispatcherQueue;
        if (queue == null || queue.HasThreadAccess) action();
        else queue.TryEnqueue(() => action());
    }

    // ---- 释放 ----

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _ready = false;
        _hasMedia = false;
        _panel.SizeChanged -= OnPanelSizeChanged;
        _panel.CompositionScaleChanged -= OnCompositionScaleChanged;
        CompositionTarget.Rendering -= OnRendering;
        if (_pollTimer != null)
        {
            _pollTimer.Stop();
            _pollTimer = null;
        }
        try { _panel.As<ISwapChainPanelNative>().SetSwapChain(IntPtr.Zero); }
        catch { /* panel 已脱离视觉树时忽略 */ }
        ReleaseNative();
    }

    private void ReleaseNative()
    {
        if (_renderCtx != IntPtr.Zero) { Mpv.mpv_render_context_free(_renderCtx); _renderCtx = IntPtr.Zero; }
        if (_mpv != IntPtr.Zero) { Mpv.mpv_terminate_destroy(_mpv); _mpv = IntPtr.Zero; }
        _swapChain?.Dispose(); _swapChain = null;
        _context?.Dispose(); _context = null;
        _device?.Dispose(); _device = null;
    }
}
