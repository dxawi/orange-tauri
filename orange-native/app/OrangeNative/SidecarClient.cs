using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace OrangeNative;

/// <summary>sidecar 侧错误（RPC ok=false、启动失败等），Message 可直接给用户看。</summary>
public sealed class SidecarException : Exception
{
    public SidecarException(string message, string? method = null, Exception? inner = null)
        : base(message, inner)
    {
        Method = method;
    }

    /// <summary>出错的 RPC 方法名（启动失败等非 RPC 错误为 null）。</summary>
    public string? Method { get; }
}

/// <summary>
/// Node sidecar 客户端：拉起 sidecar/server.js（打包布局 app 目录下
/// sidecar/server.js + sidecar/node.exe，node.exe 缺失则用 PATH 里的 node），
/// 经 POST /rpc {method,args} -&gt; {ok,data|error} 调用，
/// GET /events?since=N 拉事件。启动等 stdout 的 ORANGE_SIDECAR_PORT=&lt;port&gt;
/// （sidecar-port.txt 文件作兜底通道），超时 30 秒。
/// Dispose 关 stdin 触发 sidecar 自行收尾，超时则杀整个进程树。
/// 线程安全：RPC 可并发调用（sidecar 单进程多路复用，搜索/播放互不阻塞）。
/// </summary>
public sealed class SidecarClient : IDisposable, IAsyncDisposable
{
    private const string PortPrefix = "ORANGE_SIDECAR_PORT=";
    private static readonly TimeSpan StartTimeout = TimeSpan.FromSeconds(30);

    private readonly HttpClient _http = new() { Timeout = Timeout.InfiniteTimeSpan };
    private readonly object _gate = new();
    private readonly SemaphoreSlim _startGate = new(1, 1);
    private readonly Queue<string> _logTail = new();
    private Process? _process;
    private string? _baseUrl;
    private string? _userDataDir;
    private long _lastEventSeq;
    private bool _disposed;

    /// <summary>sidecar stdout/stderr 非端口行（诊断日志，可能在任意线程触发）。</summary>
    public event Action<string>? DiagnosticLog;

    /// <summary>sidecar 进程退出（非 Dispose 主动关闭时也触发，界面可据此提示重启）。</summary>
    public event Action<int>? ProcessExited;

    /// <summary>启动前可设：注入 ORANGE_VERSION，供 checkUpdate 显示当前版本。</summary>
    public string? Version { get; set; }

    public bool IsRunning
    {
        get { lock (_gate) return _process is { HasExited: false } && _baseUrl != null; }
    }

    /// <summary>sidecar 本机地址，如 http://127.0.0.1:51234（未启动为 null）。</summary>
    public string? BaseUrl { get { lock (_gate) return _baseUrl; } }

    public int? ProcessId
    {
        get { lock (_gate) { try { return _process?.Id; } catch { return null; } } }
    }

    public string? UserDataDir { get { lock (_gate) return _userDataDir; } }

    /// <summary>最近日志尾巴（启动失败排查用）。</summary>
    public string LogTail
    {
        get { lock (_gate) return string.Join("\n", _logTail); }
    }

    // ---------- 启动 ----------

    /// <summary>
    /// 启动 sidecar。userDataDir 经 ORANGE_USER_DATA 传入（不存在会自动建），
    /// store/缓存/日志都落在这里。已在运行时直接返回。
    /// </summary>
    public async Task StartAsync(string userDataDir, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (string.IsNullOrWhiteSpace(userDataDir))
            throw new ArgumentException("userDataDir 不能为空", nameof(userDataDir));
        await _startGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await StartCoreAsync(userDataDir, cancellationToken).ConfigureAwait(false);
        }
        finally { _startGate.Release(); }
    }

    private async Task StartCoreAsync(string userDataDir, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            if (_process is { HasExited: false } && _baseUrl != null) return;
        }

        var fullUserData = Path.GetFullPath(userDataDir);
        Directory.CreateDirectory(fullUserData);
        var (nodeExe, serverJs) = LocateSidecar();

        // 删掉上次残留的端口文件，兜底通道读到的才一定是本次的
        var portFile = Path.Combine(fullUserData, "sidecar-port.txt");
        try { File.Delete(portFile); } catch { /* 删不掉不阻塞，stdout 是主通道 */ }

        var psi = new ProcessStartInfo
        {
            FileName = nodeExe,
            WorkingDirectory = Path.GetDirectoryName(serverJs)!,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        psi.ArgumentList.Add(serverJs);
        psi.Environment["ORANGE_USER_DATA"] = fullUserData;
        // 关 stdin 时 sidecar 自行收尾（flush store、杀蜘蛛/转码），不留孤儿
        psi.Environment["ORANGE_SIDECAR_STDIN_WATCH"] = "1";
        // 与 Tauri 壳一致的省内存收敛：sidecar 堆上限 256MB
        psi.Environment["NODE_OPTIONS"] = "--max-old-space-size=256";
        if (!string.IsNullOrWhiteSpace(Version))
            psi.Environment["ORANGE_VERSION"] = Version;

        Process process;
        try
        {
            process = Process.Start(psi)
                ?? throw new SidecarException($"sidecar 启动失败：{nodeExe} 没能拉起来");
        }
        catch (SidecarException) { throw; }
        catch (Exception e)
        {
            throw new SidecarException(
                $"sidecar 启动失败：{e.Message}（node={nodeExe}）。" +
                "多半是杀软拦截了 node.exe，把安装目录加白名单再试", null, e);
        }

        var portTcs = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        _ = Task.Run(() => PumpStdoutAsync(process, portTcs));
        _ = Task.Run(() => PumpStderrAsync(process));
        _ = Task.Run(() => PollPortFileAsync(portFile, portTcs, process));
        process.EnableRaisingEvents = true;
        process.Exited += (_, _) =>
        {
            int code;
            try { code = process.ExitCode; } catch { code = -1; }
            portTcs.TrySetException(new SidecarException(
                $"sidecar 进程已退出（退出码 {code}）{ErrorDetail(fullUserData)}"));
            try { ProcessExited?.Invoke(code); } catch { /* 订阅方异常不拖垮泵线程 */ }
        };

        int port;
        try
        {
            port = await portTcs.Task.WaitAsync(StartTimeout, cancellationToken).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            KillTree(process);
            throw new SidecarException(
                $"sidecar 启动超时（30 秒没报端口）{ErrorDetail(fullUserData)}");
        }
        catch (OperationCanceledException)
        {
            KillTree(process);
            throw;
        }
        catch (SidecarException)
        {
            KillTree(process);
            throw;
        }

        lock (_gate)
        {
            _process = process;
            _baseUrl = $"http://127.0.0.1:{port}";
            _userDataDir = fullUserData;
            _lastEventSeq = 0;
        }

        // 端口行在 listen 回调里打，理论上已可接请求；探活一次确认
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            cts.CancelAfter(TimeSpan.FromSeconds(5));
            using var resp = await _http.GetAsync($"{_baseUrl}/health", cts.Token).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
                throw new SidecarException($"sidecar 探活失败 HTTP {(int)resp.StatusCode}{ErrorDetail(fullUserData)}");
        }
        catch (SidecarException)
        {
            KillTree(process);
            lock (_gate) { _process = null; _baseUrl = null; }
            throw;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            KillTree(process);
            lock (_gate) { _process = null; _baseUrl = null; }
            throw new SidecarException($"sidecar 探活超时{ErrorDetail(fullUserData)}");
        }
    }

    /// <summary>
    /// 打包布局：app 目录下 sidecar/server.js + sidecar/node.exe（缺失用 PATH node）。
    /// 开发期从 bin\Debug\... 运行时向上找几层，免得手动拷 sidecar。
    /// </summary>
    private static (string NodeExe, string ServerJs) LocateSidecar()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var depth = 0; dir != null && depth < 6; depth++, dir = dir.Parent)
        {
            var serverJs = Path.Combine(dir.FullName, "sidecar", "server.js");
            if (!File.Exists(serverJs)) continue;
            var bundledNode = Path.Combine(dir.FullName, "sidecar",
                OperatingSystem.IsWindows() ? "node.exe" : "node");
            return (File.Exists(bundledNode) ? bundledNode : "node", serverJs);
        }
        throw new SidecarException(
            $"找不到 sidecar/server.js（已在 {AppContext.BaseDirectory} 及其上级目录查找），安装包可能不完整");
    }

    private async Task PumpStdoutAsync(Process process, TaskCompletionSource<int> portTcs)
    {
        try
        {
            string? line;
            while ((line = await process.StandardOutput.ReadLineAsync().ConfigureAwait(false)) != null)
            {
                if (line.StartsWith(PortPrefix, StringComparison.Ordinal)
                    && int.TryParse(line.AsSpan(PortPrefix.Length).Trim(), out var port)
                    && port > 0)
                {
                    portTcs.TrySetResult(port);
                }
                else if (line.Length > 0)
                {
                    NoteLog(line);
                }
            }
        }
        catch { /* 进程退出/管道关闭，Exited 事件负责报错 */ }
    }

    private async Task PumpStderrAsync(Process process)
    {
        try
        {
            string? line;
            while ((line = await process.StandardError.ReadLineAsync().ConfigureAwait(false)) != null)
                if (line.Length > 0) NoteLog(line);
        }
        catch { /* 同上 */ }
    }

    /// <summary>stdout 万一被吞，轮询 sidecar 写的数据目录端口文件兜底。</summary>
    private static async Task PollPortFileAsync(
        string portFile, TaskCompletionSource<int> portTcs, Process process)
    {
        var deadline = DateTime.UtcNow + StartTimeout;
        while (DateTime.UtcNow < deadline && !portTcs.Task.IsCompleted)
        {
            try
            {
                if (process.HasExited) return;
                if (File.Exists(portFile)
                    && int.TryParse((await File.ReadAllTextAsync(portFile).ConfigureAwait(false)).Trim(), out var port)
                    && port > 0)
                {
                    portTcs.TrySetResult(port);
                    return;
                }
            }
            catch { /* 文件正写一半等瞬时错误，下一轮再读 */ }
            await Task.Delay(200).ConfigureAwait(false);
        }
    }

    private void NoteLog(string line)
    {
        lock (_gate)
        {
            _logTail.Enqueue(line);
            while (_logTail.Count > 50) _logTail.Dequeue();
        }
        try { DiagnosticLog?.Invoke(line); } catch { /* 订阅方异常不拖垮泵线程 */ }
    }

    /// <summary>拼启动失败细节：sidecar-error.txt 优先，其次日志尾巴。</summary>
    private string ErrorDetail(string userDataDir)
    {
        try
        {
            var errFile = Path.Combine(userDataDir, "sidecar-error.txt");
            if (File.Exists(errFile))
            {
                var text = File.ReadAllText(errFile).Trim();
                if (text.Length > 0)
                    return "：" + (text.Length > 500 ? text[..500] + "…" : text);
            }
        }
        catch { /* 读不到就用日志尾巴 */ }
        var tail = LogTail;
        return tail.Length > 0 ? "：" + tail : "，无错误输出，可能是杀软拦截了 node.exe";
    }

    private static void KillTree(Process? process)
    {
        if (process == null) return;
        try
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
        }
        catch { /* 已退出/无权限，尽力而为 */ }
    }

    // ---------- RPC ----------

    /// <summary>原始 RPC，返回 data 的克隆 JsonElement（脱离响应文档生命周期）。</summary>
    public Task<JsonElement> RpcJsonAsync(string method, params object?[] args)
        => RpcJsonAsync(method, args, CancellationToken.None);

    /// <summary>原始 RPC（可取消）。ok=false 时抛 SidecarException，Message 为 sidecar 的错误文本。</summary>
    public async Task<JsonElement> RpcJsonAsync(
        string method, object?[] args, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        string baseUrl;
        lock (_gate)
        {
            baseUrl = _baseUrl
                ?? throw new InvalidOperationException("sidecar 还没启动，先 StartAsync");
        }

        var payload = JsonSerializer.Serialize(
            new { method, args = args ?? Array.Empty<object?>() }, SidecarJson.Options);
        using var content = new StringContent(payload, Encoding.UTF8, "application/json");
        HttpResponseMessage resp;
        try
        {
            // 不设默认超时：loadConfig 最长 35 秒、searchAll/downloadUpdate 更久，
            // 由调用方用 CancellationToken 控制。
            resp = await _http.PostAsync($"{baseUrl}/rpc", content, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (HttpRequestException e)
        {
            throw new SidecarException($"连不上 sidecar（{method}）：{e.Message}", method, e);
        }
        using (resp)
        {
            var text = await resp.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
            JsonDocument doc;
            try { doc = JsonDocument.Parse(text); }
            catch (JsonException e)
            {
                throw new SidecarException(
                    $"sidecar 返回了无法解析的内容（{method}，HTTP {(int)resp.StatusCode}）", method, e);
            }
            using (doc)
            {
                var root = doc.RootElement;
                var ok = root.ValueKind == JsonValueKind.Object
                    && root.TryGetProperty("ok", out var okEl)
                    && okEl.ValueKind == JsonValueKind.True;
                if (!ok)
                {
                    var error = root.ValueKind == JsonValueKind.Object
                        && root.TryGetProperty("error", out var errEl)
                        && errEl.ValueKind == JsonValueKind.String
                        ? errEl.GetString()
                        : null;
                    throw new SidecarException(
                        string.IsNullOrWhiteSpace(error) ? $"sidecar 调用失败（{method}）" : error,
                        method);
                }
                return root.TryGetProperty("data", out var data)
                    ? data.Clone()
                    : default;
            }
        }
    }

    /// <summary>类型化 RPC，data 按 Models.cs 形状容错反序列化。</summary>
    public Task<T> RpcAsync<T>(string method, params object?[] args)
        => RpcAsync<T>(method, args, CancellationToken.None);

    /// <summary>类型化 RPC（可取消）。data 为 null 时返回 default（如 detail 无结果）。</summary>
    public async Task<T> RpcAsync<T>(string method, object?[] args, CancellationToken cancellationToken)
    {
        var data = await RpcJsonAsync(method, args, cancellationToken).ConfigureAwait(false);
        if (data.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            return default!;
        try
        {
            return JsonSerializer.Deserialize<T>(data, SidecarJson.Options)!;
        }
        catch (JsonException e)
        {
            throw new SidecarException($"sidecar 返回形状对不上（{method}）：{e.Message}", method, e);
        }
    }

    // ---------- 事件 ----------

    /// <summary>拉自上次轮询以来的新事件，内部游标自动推进。界面定时（如 500ms）调用即可。</summary>
    public Task<EventsPage> PollEventsAsync(CancellationToken cancellationToken = default)
        => PollEventsAsync(Interlocked.Read(ref _lastEventSeq), cancellationToken);

    /// <summary>拉 seq 大于 since 的事件，并把内部游标推进到服务端最新 seq。</summary>
    public async Task<EventsPage> PollEventsAsync(long since, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        string baseUrl;
        lock (_gate)
        {
            baseUrl = _baseUrl
                ?? throw new InvalidOperationException("sidecar 还没启动，先 StartAsync");
        }
        EventsPage? page;
        try
        {
            using var resp = await _http.GetAsync($"{baseUrl}/events?since={since}", cancellationToken)
                .ConfigureAwait(false);
            var text = await resp.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
            page = JsonSerializer.Deserialize<EventsPage>(text, SidecarJson.Options);
        }
        catch (HttpRequestException e)
        {
            throw new SidecarException($"拉 sidecar 事件失败：{e.Message}", null, e);
        }
        catch (JsonException e)
        {
            throw new SidecarException($"sidecar 事件返回无法解析：{e.Message}", null, e);
        }
        page ??= new EventsPage { Seq = since };
        // 游标只前进不后退（并发轮询时防回退重放）
        long current;
        do
        {
            current = Interlocked.Read(ref _lastEventSeq);
            if (page.Seq <= current) break;
        }
        while (Interlocked.CompareExchange(ref _lastEventSeq, page.Seq, current) != current);
        return page;
    }

    // ---------- 类型化方法（与 sidecar methods 一一对应） ----------

    public Task<StoreData> GetStoreAsync(CancellationToken cancellationToken = default)
        => RpcAsync<StoreData>("getStore", Array.Empty<object?>(), cancellationToken);

    /// <summary>
    /// 写 store。patch 只认 configUrl/configHistory/favorites/history/lastHome/
    /// placeholderPics，其余键 sidecar 忽略；from 标识来源窗口，另一窗口经
    /// store:changed 事件同步。patch 可传匿名对象、Dictionary 或 JsonElement。
    /// </summary>
    public Task<bool> SetStoreAsync(object patch, string? from = null, CancellationToken cancellationToken = default)
        => RpcAsync<bool>("setStore", new object?[] { patch, from ?? "" }, cancellationToken);

    /// <summary>加载配置（缓存优先、后台刷新走 config:updated 事件）。最长约 35 秒。</summary>
    public Task<ConfigPayload> LoadConfigAsync(string url, CancellationToken cancellationToken = default)
        => RpcAsync<ConfigPayload>("loadConfig", new object?[] { url }, cancellationToken);

    /// <summary>TMDB 推荐。categoryId 传 movie/tv/trending，空 = 热门电影。</summary>
    public Task<TmdbHomeData> TmdbHomeAsync(string? categoryId = null, CancellationToken cancellationToken = default)
        => RpcAsync<TmdbHomeData>("tmdbHome", new object?[] { categoryId ?? "" }, cancellationToken);

    public Task<HomeData> HomeAsync(string siteKey, CancellationToken cancellationToken = default)
        => RpcAsync<HomeData>("home", new object?[] { siteKey }, cancellationToken);

    public Task<CategoryData> CategoryAsync(string siteKey, string categoryId, int page = 1, CancellationToken cancellationToken = default)
        => RpcAsync<CategoryData>("category", new object?[] { siteKey, categoryId, page }, cancellationToken);

    /// <summary>详情，无结果返回 null。</summary>
    public Task<Vod?> DetailAsync(string siteKey, string vodId, CancellationToken cancellationToken = default)
        => RpcAsync<Vod?>("detail", new object?[] { siteKey, vodId }, cancellationToken);

    /// <summary>搜索联想词，最多 8 条，拉不到返回空列表不报错。</summary>
    public async Task<List<string>> SuggestAsync(string keyword, CancellationToken cancellationToken = default)
        => await RpcAsync<List<string>>("suggest", new object?[] { keyword }, cancellationToken)
            .ConfigureAwait(false) ?? new List<string>();

    /// <summary>
    /// 全站搜索。token 由调用方递增：新搜索发新 token，旧 token 的
    /// search:progress 事件界面直接丢弃。增量分组走事件，本方法返回全量。
    /// </summary>
    public Task<SearchResult> SearchAllAsync(string keyword, string? currentSiteKey = null, long token = 0, CancellationToken cancellationToken = default)
        => RpcAsync<SearchResult>("searchAll", new object?[] { keyword, currentSiteKey ?? "", token }, cancellationToken);

    /// <summary>取播放地址。flag 是 PlaySource.Flag，episodeId 是 Episode.Id。</summary>
    public Task<PlayResult> PlayAsync(string siteKey, string flag, string episodeId, CancellationToken cancellationToken = default)
        => RpcAsync<PlayResult>("play", new object?[] { siteKey, flag, episodeId }, cancellationToken);

    /// <summary>把嗅探到的直链经本机代理包装成与 PlayAsync 同形状的结果。</summary>
    public Task<PlayResult> WrapPlayUrlAsync(string url, IReadOnlyDictionary<string, string>? headers = null, CancellationToken cancellationToken = default)
        => RpcAsync<PlayResult>("wrapPlayUrl", new object?[] { url, headers }, cancellationToken);

    /// <summary>起本机转码（MKV/HEVC 等播不了时兜底），返回转码 HLS 地址。</summary>
    public Task<TranscodeResult> TranscodeAsync(string url, string? reason = null, CancellationToken cancellationToken = default)
        => RpcAsync<TranscodeResult>("transcode", new object?[] { url, reason ?? "" }, cancellationToken);

    public Task<bool> StopTranscodeAsync(CancellationToken cancellationToken = default)
        => RpcAsync<bool>("stopTranscode", Array.Empty<object?>(), cancellationToken);

    public Task<UpdateInfo> CheckUpdateAsync(CancellationToken cancellationToken = default)
        => RpcAsync<UpdateInfo>("checkUpdate", Array.Empty<object?>(), cancellationToken);

    /// <summary>
    /// 下载更新包（kind = setup / portable），进度走 update:progress 事件；
    /// 下完 sidecar 自动打开安装包/定位 zip。耗时长，别给短超时。
    /// </summary>
    public Task<UpdateDownloadResult> DownloadUpdateAsync(string kind = "setup", CancellationToken cancellationToken = default)
        => RpcAsync<UpdateDownloadResult>("downloadUpdate", new object?[] { kind }, cancellationToken);

    // ---------- 关闭 ----------

    public async ValueTask DisposeAsync()
    {
        Process? process;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            process = _process;
            _process = null;
            _baseUrl = null;
        }
        _http.Dispose();
        if (process == null) return;
        try
        {
            // 关 stdin -> sidecar flush store 后自行退出，优先优雅关闭
            try { process.StandardInput.Close(); } catch { /* 管道已断 */ }
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            try { await process.WaitForExitAsync(cts.Token).ConfigureAwait(false); }
            catch (OperationCanceledException) { KillTree(process); }
        }
        finally
        {
            KillTree(process);
            process.Dispose();
        }
    }

    public void Dispose()
    {
        Process? process;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            process = _process;
            _process = null;
            _baseUrl = null;
        }
        _http.Dispose();
        if (process == null) return;
        try
        {
            try { process.StandardInput.Close(); } catch { /* 管道已断 */ }
            if (!process.WaitForExit(2000))
                KillTree(process);
        }
        catch { KillTree(process); }
        finally { process.Dispose(); }
    }
}
