using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;

namespace OrangeNative;

/// <summary>嗅探结果：直链 + 播放时要带的请求头（Referer/Cookie/UA）。</summary>
public sealed record SniffResult(string Url, Dictionary<string, string> Headers);

/// <summary>
/// parse=1 解析页真加载嗅探（与 Tauri 版 sniff_parse 同行为）：
/// 仅在静态嗅探/解析接口都失败时按需创建一个 1×1 隐藏 WebView2，
/// 真加载播放页，钩网络请求（WebResourceRequested）+ 轮询页面
/// video/source/资源列表，发现 m3u8/mp4/flv 直链立刻销毁控件。
/// 平时零 WebView 常驻，不拖慢启动与播放；同时只跑一个（省内存），
/// 18 秒超时。WebView2 运行时缺失/初始化失败返回 null，界面提示换线。
/// 须在 UI 线程调用（parent 为窗口根 Grid）。
/// </summary>
public static class ParseSniffer
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(18);

    private const string ScanScript = """
        (function () {
          try {
            var urls = [];
            document.querySelectorAll('video').forEach(function (v) {
              try { v.muted = true; var p = v.play(); if (p) p.catch(function () {}); } catch (e) {}
              if (v.currentSrc) urls.push(v.currentSrc);
              if (v.src) urls.push(v.src);
            });
            document.querySelectorAll('source').forEach(function (s) { if (s.src) urls.push(s.src); });
            performance.getEntriesByType('resource').forEach(function (r) { urls.push(r.name); });
            for (var i = 0; i < urls.length; i++) {
              var u = urls[i] || '';
              var low = u.toLowerCase();
              if ((low.indexOf('.m3u8') >= 0 || low.indexOf('.mp4') >= 0 || low.indexOf('.flv') >= 0)
                  && !/google|baidu|doubleclick|analytics|adservice/.test(low)) return u;
            }
          } catch (e) {}
          return '';
        })()
        """;

    public static bool IsMediaUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        string low = url.ToLowerInvariant();
        if (!low.StartsWith("http://") && !low.StartsWith("https://")) return false;
        if (low.Contains("google") || low.Contains("baidu") ||
            low.Contains("doubleclick") || low.Contains("analytics")) return false;
        string path = low.Split('?')[0];
        return path.EndsWith(".m3u8") || path.EndsWith(".mp4") ||
               path.EndsWith(".flv") || low.Contains(".m3u8?") ||
               low.Contains(".mp4?") || low.Contains(".flv?");
    }

    public static async Task<SniffResult?> SniffAsync(
        Grid parent, string pageUrl,
        IReadOnlyDictionary<string, string>? headers, string userDataDir)
    {
        if (!pageUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
            !pageUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return null;
        if (!await Gate.WaitAsync(0)) return null; // 已有嗅探在跑，不叠开吃内存
        WebView2? view = null;
        try
        {
            view = new WebView2
            {
                Width = 1, Height = 1, Opacity = 0,
                HorizontalAlignment = HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Top,
                IsHitTestVisible = false,
            };
            parent.Children.Add(view);

            string folder = Path.Combine(userDataDir, "webview2-sniff");
            Directory.CreateDirectory(folder);
            var env = await CoreWebView2Environment.CreateWithOptionsAsync(
                null, folder, new CoreWebView2EnvironmentOptions());
            await view.EnsureCoreWebView2Async(env);
            var core = view.CoreWebView2;
            if (core == null) return null;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            string ua = "";
            if (headers != null)
                foreach (var kv in headers)
                    if (string.Equals(kv.Key, "User-Agent", StringComparison.OrdinalIgnoreCase))
                        ua = kv.Value;
            if (ua.Length > 0) core.Settings.UserAgent = ua;

            var found = new TaskCompletionSource<SniffResult>(
                TaskCreationOptions.RunContinuationsAsynchronously);
            SniffResult? mp4Fallback = null;
            DateTime mp4At = DateTime.MinValue;

            void Hit(string uri, Dictionary<string, string> reqHeaders)
            {
                if (!IsMediaUrl(uri) || found.Task.IsCompleted) return;
                var h = new Dictionary<string, string>(reqHeaders, StringComparer.OrdinalIgnoreCase);
                if (!h.ContainsKey("Referer")) h["Referer"] = pageUrl;
                if (ua.Length > 0 && !h.ContainsKey("User-Agent")) h["User-Agent"] = ua;
                if (uri.ToLowerInvariant().Contains(".m3u8"))
                    found.TrySetResult(new SniffResult(uri, h));
                else if (mp4Fallback == null)
                {
                    // mp4/flv 先留作兜底，再等 2.5 秒看有没有更稳的 m3u8
                    mp4Fallback = new SniffResult(uri, h);
                    mp4At = DateTime.UtcNow;
                }
            }

            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, args) =>
            {
                try
                {
                    // 带上站点给的 headers（防盗链页常见；UA 已走 Settings）
                    if (headers != null)
                        foreach (var kv in headers)
                        {
                            if (string.Equals(kv.Key, "User-Agent",
                                    StringComparison.OrdinalIgnoreCase)) continue;
                            try
                            {
                                args.Request.Headers.SetHeader(kv.Key,
                                    kv.Value.Replace("\r", " ").Replace("\n", " "));
                            }
                            catch { /* 个别头不让改，跳过 */ }
                        }
                    var h = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    foreach (string name in new[] { "Referer", "Cookie", "User-Agent" })
                    {
                        try
                        {
                            string v = args.Request.Headers.GetHeader(name);
                            if (!string.IsNullOrEmpty(v)) h[name] = v;
                        }
                        catch { /* 无此头 */ }
                    }
                    Hit(args.Request.Uri, h);
                }
                catch { /* 单个请求异常不拖垮嗅探 */ }
            };

            core.Navigate(pageUrl);

            var deadline = DateTime.UtcNow + Timeout;
            while (DateTime.UtcNow < deadline && !found.Task.IsCompleted)
            {
                if (mp4Fallback != null &&
                    (DateTime.UtcNow - mp4At).TotalSeconds > 2.5)
                    return mp4Fallback;
                try
                {
                    string json = await core.ExecuteScriptAsync(ScanScript);
                    string url = JsonSerializer.Deserialize<string>(json) ?? "";
                    if (url.Length > 0) Hit(url, new Dictionary<string, string>());
                }
                catch { /* 页面还没加载完，下一轮再扫 */ }
                await Task.Delay(700);
            }
            if (found.Task.IsCompleted) return await found.Task;
            return mp4Fallback;
        }
        catch
        {
            return null; // 无 WebView2 运行时等，界面提示换线，不崩
        }
        finally
        {
            try
            {
                if (view != null)
                {
                    parent.Children.Remove(view);
                    view.Close();
                }
            }
            catch { /* 销毁失败不阻塞播放 */ }
            Gate.Release();
        }
    }
}
