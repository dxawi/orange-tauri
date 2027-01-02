using System;
using System.Linq;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Storage.Streams;

namespace OrangeNative;

/// <summary>
/// sidecar 返回形状的数据模型（对齐 tauri-spike/sidecar/server.js 与
/// windows/src/core.js 的 parseVod / configPayload / homeData 等）。
/// 解析一律容错：数字 id、字符串数字、bool/字符串混写、缺字段都不抛错，
/// 缺省为空字符串 / 0 / 空列表。未知字段经 ExtensionData 原样保留，
/// 收藏/历史回写 setStore 时不丢进度等前端字段。
/// </summary>
public static class SidecarJson
{
    /// <summary>sidecar 协议共用的序列化选项（RpcAsync 内部即用此项）。</summary>
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNameCaseInsensitive = true,
        // 中文原样输出，不转 \uXXXX，方便落盘/日志排查
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        Converters = { new NullToEmptyListFactory() },
    };
}

/// <summary>List&lt;T&gt; 容错：JSON null/缺失读成空列表，界面不用判空。</summary>
internal sealed class NullToEmptyListFactory : JsonConverterFactory
{
    public override bool CanConvert(Type typeToConvert)
        => typeToConvert.IsGenericType
            && typeToConvert.GetGenericTypeDefinition() == typeof(List<>);

    public override JsonConverter CreateConverter(Type typeToConvert, JsonSerializerOptions options)
        => (JsonConverter)Activator.CreateInstance(
            typeof(NullToEmptyListConverter<>).MakeGenericType(typeToConvert.GetGenericArguments()[0]))!;

    private sealed class NullToEmptyListConverter<T> : JsonConverter<List<T>>
    {
        public override List<T> Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        {
            var list = new List<T>();
            if (reader.TokenType != JsonTokenType.StartArray)
            {
                if (reader.TokenType is JsonTokenType.StartObject)
                    using (JsonDocument.ParseValue(ref reader)) { }
                return list;
            }
            while (reader.Read() && reader.TokenType != JsonTokenType.EndArray)
            {
                if (typeof(T) == typeof(string))
                {
                    // 字符串列表也容错：数字元素读成其文本
                    var s = reader.TokenType switch
                    {
                        JsonTokenType.String => reader.GetString() ?? "",
                        JsonTokenType.Number => Encoding.UTF8.GetString(reader.ValueSpan),
                        JsonTokenType.True => "true",
                        JsonTokenType.False => "false",
                        JsonTokenType.Null => null,
                        _ => Skip(ref reader),
                    };
                    if (s != null) list.Add((T)(object)s);
                    continue;
                }
                // 逐元素反序列化（不走 List<T> 本身，避免与本转换器递归）
                var item = JsonSerializer.Deserialize<T>(ref reader, options);
                if (item != null) list.Add(item);
            }
            return list;
        }

        private static string? Skip(ref Utf8JsonReader reader)
        {
            using (JsonDocument.ParseValue(ref reader)) { }
            return null;
        }

        public override void Write(Utf8JsonWriter writer, List<T> value, JsonSerializerOptions options)
        {
            writer.WriteStartArray();
            if (value != null)
                foreach (var item in value)
                    JsonSerializer.Serialize(writer, item, options);
            writer.WriteEndArray();
        }
    }
}

/// <summary>string 字段容错：数字/bool 也读成字符串，null 读成 ""。</summary>
internal sealed class FlexibleStringConverter : JsonConverter<string>
{
    public override string Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        switch (reader.TokenType)
        {
            case JsonTokenType.String:
                return reader.GetString() ?? "";
            case JsonTokenType.Number:
                // 整数 id 不带小数点；其余保留原始文本
                return reader.TryGetInt64(out var n)
                    ? n.ToString(CultureInfo.InvariantCulture)
                    : Encoding.UTF8.GetString(reader.ValueSpan);
            case JsonTokenType.True:
                return "true";
            case JsonTokenType.False:
                return "false";
            case JsonTokenType.Null:
            case JsonTokenType.None:
                return "";
            default:
                // 对象/数组等意外形状：跳过，不让整包解析失败
                using (JsonDocument.ParseValue(ref reader)) { }
                return "";
        }
    }

    public override void Write(Utf8JsonWriter writer, string value, JsonSerializerOptions options)
        => writer.WriteStringValue(value ?? "");
}

/// <summary>Unsupported 专用：false/null/"" = 支持；true = 通用原因；字符串 = 具体原因。</summary>
internal sealed class UnsupportedConverter : JsonConverter<string>
{
    public override string Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        switch (reader.TokenType)
        {
            case JsonTokenType.String:
                return reader.GetString() ?? "";
            case JsonTokenType.True:
                return "不支持";
            case JsonTokenType.False:
            case JsonTokenType.Null:
            case JsonTokenType.None:
                return "";
            default:
                using (JsonDocument.ParseValue(ref reader)) { }
                return "";
        }
    }

    public override void Write(Utf8JsonWriter writer, string value, JsonSerializerOptions options)
        => writer.WriteStringValue(value ?? "");
}

/// <summary>int 字段容错："1"、1.0、true 都读成整数，读不出为 0。</summary>
internal sealed class FlexibleIntConverter : JsonConverter<int>
{
    public override int Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        switch (reader.TokenType)
        {
            case JsonTokenType.Number:
                if (reader.TryGetInt32(out var n)) return n;
                return reader.TryGetDouble(out var d) ? (int)d : 0;
            case JsonTokenType.String:
                var s = reader.GetString();
                return int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var v)
                    ? v
                    : double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var dv) ? (int)dv : 0;
            case JsonTokenType.True:
                return 1;
            default:
                if (reader.TokenType is JsonTokenType.StartObject or JsonTokenType.StartArray)
                    using (JsonDocument.ParseValue(ref reader)) { }
                return 0;
        }
    }

    public override void Write(Utf8JsonWriter writer, int value, JsonSerializerOptions options)
        => writer.WriteNumberValue(value);
}

/// <summary>long 字段容错（文件大小等）。</summary>
internal sealed class FlexibleLongConverter : JsonConverter<long>
{
    public override long Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        switch (reader.TokenType)
        {
            case JsonTokenType.Number:
                if (reader.TryGetInt64(out var n)) return n;
                return reader.TryGetDouble(out var d) ? (long)d : 0;
            case JsonTokenType.String:
                var s = reader.GetString();
                return long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) ? v : 0;
            case JsonTokenType.True:
                return 1;
            default:
                if (reader.TokenType is JsonTokenType.StartObject or JsonTokenType.StartArray)
                    using (JsonDocument.ParseValue(ref reader)) { }
                return 0;
        }
    }

    public override void Write(Utf8JsonWriter writer, long value, JsonSerializerOptions options)
        => writer.WriteNumberValue(value);
}

/// <summary>bool 字段容错：1/"1"/"true" 也算 true。</summary>
internal sealed class FlexibleBoolConverter : JsonConverter<bool>
{
    public override bool Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        switch (reader.TokenType)
        {
            case JsonTokenType.True:
                return true;
            case JsonTokenType.False:
            case JsonTokenType.Null:
            case JsonTokenType.None:
                return false;
            case JsonTokenType.Number:
                return reader.TryGetDouble(out var d) && d != 0;
            case JsonTokenType.String:
                var s = (reader.GetString() ?? "").Trim();
                return s.Equals("true", StringComparison.OrdinalIgnoreCase)
                    || s == "1" || s.Equals("yes", StringComparison.OrdinalIgnoreCase);
            default:
                using (JsonDocument.ParseValue(ref reader)) { }
                return false;
        }
    }

    public override void Write(Utf8JsonWriter writer, bool value, JsonSerializerOptions options)
        => writer.WriteBooleanValue(value);
}

/// <summary>Dictionary&lt;string,string&gt; 容错：值是数字/bool 也读成字符串。</summary>
internal sealed class FlexibleStringMapConverter : JsonConverter<Dictionary<string, string>>
{
    public override Dictionary<string, string> Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (reader.TokenType != JsonTokenType.StartObject)
        {
            if (reader.TokenType is JsonTokenType.StartArray)
                using (JsonDocument.ParseValue(ref reader)) { }
            return map;
        }
        while (reader.Read() && reader.TokenType != JsonTokenType.EndObject)
        {
            if (reader.TokenType != JsonTokenType.PropertyName) continue;
            var key = reader.GetString() ?? "";
            reader.Read();
            map[key] = reader.TokenType switch
            {
                JsonTokenType.String => reader.GetString() ?? "",
                JsonTokenType.Number => Encoding.UTF8.GetString(reader.ValueSpan),
                JsonTokenType.True => "true",
                JsonTokenType.False => "false",
                JsonTokenType.Null => "",
                _ => SkipValue(ref reader),
            };
        }
        return map;
    }

    private static string SkipValue(ref Utf8JsonReader reader)
    {
        using (JsonDocument.ParseValue(ref reader)) { }
        return "";
    }

    public override void Write(Utf8JsonWriter writer, Dictionary<string, string> value, JsonSerializerOptions options)
    {
        writer.WriteStartObject();
        if (value != null)
            foreach (var kv in value)
                writer.WriteString(kv.Key, kv.Value ?? "");
        writer.WriteEndObject();
    }
}

/// <summary>配置里的一个站点（configPayload.sites[]）。</summary>
public sealed class Site
{
    [JsonPropertyName("key")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Key { get; set; } = "";

    [JsonPropertyName("name")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Name { get; set; } = "";

    /// <summary>不支持原因，空字符串 = 可用（如「加固 jar 电脑不支持」）。</summary>
    [JsonPropertyName("unsupported")]
    [JsonConverter(typeof(UnsupportedConverter))]
    public string Unsupported { get; set; } = "";

    [JsonIgnore]
    public bool IsSupported => string.IsNullOrEmpty(Unsupported);

    /// <summary>站点类型：0/1 CMS、3 蜘蛛、4 T4 接口。</summary>
    [JsonPropertyName("type")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int Type { get; set; }

    /// <summary>0 = 不可搜索，其余可搜索。</summary>
    [JsonPropertyName("searchable")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int Searchable { get; set; } = 1;

    [JsonPropertyName("indexs")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int Indexs { get; set; }

    [JsonPropertyName("netdisk")]
    [JsonConverter(typeof(FlexibleBoolConverter))]
    public bool Netdisk { get; set; }
}

/// <summary>分类（home.categories[] / tmdbHome.categories[]）。</summary>
public sealed class Category
{
    [JsonPropertyName("id")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Id { get; set; } = "";

    [JsonPropertyName("name")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Name { get; set; } = "";
}

/// <summary>一集。Id 是传给 play 的 episodeId（常为直链或站内标识）。</summary>
public sealed class Episode
{
    [JsonPropertyName("name")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Name { get; set; } = "";

    [JsonPropertyName("id")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Id { get; set; } = "";
}

/// <summary>
/// 一条播放线路。sidecar 里线路名字段叫 name（core.js parseVod），
/// 播放时把 Flag 原样传给 play(siteKey, flag, episodeId)；
/// 也兼容少数源直接给的 flag 字段。
/// </summary>
public sealed class PlaySource
{
    [JsonPropertyName("name")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Flag { get; set; } = "";

    /// <summary>兼容别名：JSON 里若是 flag 而非 name 也能读；写出时与 name 同值。</summary>
    [JsonPropertyName("flag")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string FlagAlias
    {
        get => Flag;
        set { if (!string.IsNullOrEmpty(value)) Flag = value; }
    }

    [JsonPropertyName("episodes")]
    public List<Episode> Episodes { get; set; } = new();
}

/// <summary>
/// 一部影片（home/category/detail/search/tmdb 列表项同形状，core.js parseVod）。
/// Pic/PicSlide 是原始地址；PicProxy/PicHeroProxy/PicSlideProxy 是 sidecar
/// 本机代理地址（带防盗链头、缩放），界面显示优先用 DisplayPic/DisplayPicSlide。
/// 原始地址保留是为了收藏/历史回写时不把 127.0.0.1 旧端口存进 store。
/// </summary>
/// <summary>
/// 海报下载器：不用 BitmapImage(Uri) 直连——真机海报全空白（本机代理
/// 地址 WinRT 图片栈拉不到 / 上游 webp 解不了）。改 HttpClient 自己下
/// 字节（本机 sidecar 通道已验证可达）再 SetSourceAsync，代理失败
/// 自动换原始地址。并发封顶防首屏几十张一起抢带宽。
/// </summary>
public static class PosterLoader
{
    private static readonly HttpClient Http = new()
    { Timeout = TimeSpan.FromSeconds(20) };
    private static readonly SemaphoreSlim Gate = new(8);

    public static async Task<BitmapImage?> LoadAsync(
        IEnumerable<string> urls, int decodeWidth = 540)
    {
        var candidates = new List<string>();
        foreach (var u in urls)
        {
            if (string.IsNullOrEmpty(u)) continue;
            candidates.Add(u);
            // 原图直连兜底再加 weserv 转 jpg：图床常给伪装 jpg 的 webp，
            // WinUI 解不了；weserv 输出真 jpg
            if (u.StartsWith("http", StringComparison.OrdinalIgnoreCase) &&
                !u.Contains("127.0.0.1") && !u.Contains("weserv.nl") &&
                !u.Contains("wsrv.nl"))
                candidates.Add(
                    "https://images.weserv.nl/?url=" +
                    Uri.EscapeDataString(u) + "&w=" + decodeWidth + "&q=85&output=jpg");
        }
        foreach (var url in candidates)
        {
            if (string.IsNullOrEmpty(url) ||
                !url.StartsWith("http", StringComparison.OrdinalIgnoreCase))
                continue;
            await Gate.WaitAsync();
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                req.Headers.TryAddWithoutValidation("User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36");
                req.Headers.TryAddWithoutValidation("Accept",
                    "image/jpeg,image/png,image/gif,image/*;q=0.8");
                using var resp = await Http.SendAsync(req);
                if (!resp.IsSuccessStatusCode) continue;
                var bytes = await resp.Content.ReadAsByteArrayAsync();
                // webp 字节 WinUI 解不了，跳过换下一个候选（weserv jpg）
                if (bytes.Length > 12 &&
                    System.Text.Encoding.ASCII.GetString(bytes, 0, 4) == "RIFF" &&
                    System.Text.Encoding.ASCII.GetString(bytes, 8, 4) == "WEBP")
                    continue;
                if (bytes.Length < 100) continue;
                var img = new BitmapImage { DecodePixelWidth = decodeWidth };
                // stream 不主动 Dispose：BitmapImage 可能延迟解码，关早了图空白
                var stream = new InMemoryRandomAccessStream();
                using (var writer = new DataWriter(stream))
                {
                    writer.WriteBytes(bytes);
                    await writer.StoreAsync();
                    writer.DetachStream();
                }
                stream.Seek(0);
                await img.SetSourceAsync(stream);
                return img;
            }
            catch { /* 换下一个地址 */ }
            finally { Gate.Release(); }
        }
        return null;
    }
}

public sealed class Vod : INotifyPropertyChanged
{
    public event PropertyChangedEventHandler? PropertyChanged;
    [JsonPropertyName("id")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Id { get; set; } = "";

    [JsonPropertyName("name")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Name { get; set; } = "";

    [JsonPropertyName("pic")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Pic { get; set; } = "";

    /// <summary>海报代理地址（360 宽），可能为空。</summary>
    [JsonPropertyName("picProxy")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string PicProxy { get; set; } = "";

    /// <summary>详情大图代理地址（720 宽），可能为空。</summary>
    [JsonPropertyName("picHeroProxy")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string PicHeroProxy { get; set; } = "";

    /// <summary>横版轮播图原始地址，可能为空。</summary>
    [JsonPropertyName("picSlide")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string PicSlide { get; set; } = "";

    /// <summary>横版轮播图代理地址（1280 宽），可能为空。</summary>
    [JsonPropertyName("picSlideProxy")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string PicSlideProxy { get; set; } = "";

    [JsonPropertyName("remark")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Remark { get; set; } = "";

    [JsonPropertyName("score")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Score { get; set; } = "";

    [JsonPropertyName("year")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Year { get; set; } = "";

    [JsonPropertyName("area")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Area { get; set; } = "";

    [JsonPropertyName("typeName")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string TypeName { get; set; } = "";

    [JsonPropertyName("actor")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Actor { get; set; } = "";

    [JsonPropertyName("director")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Director { get; set; } = "";

    [JsonPropertyName("content")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Content { get; set; } = "";

    [JsonPropertyName("playSources")]
    public List<PlaySource> PlaySources { get; set; } = new();

    /// <summary>收藏/历史条目带的来源站（列表接口本身不带，可能为空）。</summary>
    [JsonPropertyName("siteKey")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string SiteKey { get; set; } = "";

    [JsonPropertyName("siteName")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string SiteName { get; set; } = "";

    /// <summary>界面海报地址：代理优先，原始兜底。</summary>
    [JsonIgnore]
    public string Subtitle => string.Join(" · ", new[]{Year,Area,Score,SiteName}.Where(x=>!string.IsNullOrEmpty(x)));
    [JsonIgnore]
    public string DisplayPic => NormalizePic(!string.IsNullOrEmpty(PicProxy) ? PicProxy : Pic);
    internal static string NormalizePic(string u)
    {
        u = (u ?? "").Trim();
        if (u.StartsWith("//")) return "https:" + u;
        return u;
    }
    private BitmapImage? _posterImage;
    private string _posterImageUrl = "";
    private bool _posterLoading;
    /// <summary>海报图对象：首次绑定时异步下载（代理→原始兜底），下好通知刷新。</summary>
    [JsonIgnore]
    public BitmapImage? PosterImage
    {
        get
        {
            var url = DisplayPic;
            if (string.IsNullOrEmpty(url)) return null;
            if (_posterImageUrl != url && !_posterLoading)
            {
                _posterLoading = true;
                _posterImageUrl = url;
                _ = LoadPosterAsync(url);
            }
            return _posterImage;
        }
    }

    private async Task LoadPosterAsync(string url)
    {
        var img = await PosterLoader.LoadAsync(
            new[] { url, NormalizePic(Pic) });
        _posterLoading = false;
        if (img != null && _posterImageUrl == url)
        {
            _posterImage = img;
            PropertyChanged?.Invoke(this,
                new PropertyChangedEventArgs(nameof(PosterImage)));
        }
    }

    /// <summary>界面横幅地址：横版代理优先，其次横版原始，再退竖海报大图。</summary>
    [JsonIgnore]
    public string DisplayPicSlide =>
        !string.IsNullOrEmpty(PicSlideProxy) ? PicSlideProxy
        : !string.IsNullOrEmpty(PicSlide) ? PicSlide
        : !string.IsNullOrEmpty(PicHeroProxy) ? PicHeroProxy
        : DisplayPic;

    /// <summary>未建模字段（进度、时间戳等）原样保留，回写不丢。</summary>
    [JsonExtensionData]
    public Dictionary<string, JsonElement>? ExtensionData { get; set; }
}

/// <summary>搜索结果按站分组（searchAll.groups[] / search:progress 事件 group）。</summary>
public sealed class SearchGroup
{
    [JsonPropertyName("siteKey")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string SiteKey { get; set; } = "";

    [JsonPropertyName("siteName")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string SiteName { get; set; } = "";

    [JsonPropertyName("list")]
    public List<Vod> List { get; set; } = new();
}

/// <summary>loadConfig / config:updated 事件的载荷（configPayload）。</summary>
public sealed class ConfigPayload
{
    [JsonPropertyName("configUrl")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string ConfigUrl { get; set; } = "";

    [JsonPropertyName("sites")]
    public List<Site> Sites { get; set; } = new();

    [JsonPropertyName("totalSites")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int TotalSites { get; set; }

    [JsonPropertyName("configHistory")]
    public List<string> ConfigHistory { get; set; } = new();

    [JsonPropertyName("magnetHidden")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int MagnetHidden { get; set; }

    [JsonPropertyName("adultHidden")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int AdultHidden { get; set; }

    [JsonPropertyName("jarHidden")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int JarHidden { get; set; }

    [JsonPropertyName("jarSupported")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int JarSupported { get; set; }

    /// <summary>直播源原始 JSON（原生版暂不建模，需要时自行解析）。</summary>
    [JsonPropertyName("lives")]
    public JsonElement? Lives { get; set; }

    /// <summary>如「配置下载失败，已用本地缓存」，无则为空。</summary>
    [JsonPropertyName("notice")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Notice { get; set; } = "";
}

/// <summary>home 返回：分类 + 首页列表。</summary>
public sealed class HomeData
{
    [JsonPropertyName("categories")]
    public List<Category> Categories { get; set; } = new();

    [JsonPropertyName("list")]
    public List<Vod> List { get; set; } = new();
}

/// <summary>category 返回：列表 + 分页信息（pageCount/total 可能为 0 = 未知）。</summary>
public sealed class CategoryData
{
    [JsonPropertyName("list")]
    public List<Vod> List { get; set; } = new();

    [JsonPropertyName("page")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int Page { get; set; }

    [JsonPropertyName("pageCount")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int PageCount { get; set; }

    [JsonPropertyName("total")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int Total { get; set; }
}

/// <summary>tmdbHome 返回：推荐分类 + 列表（列表项 Id 形如 tmdb-movie-123）。</summary>

/// <summary>searchAll 返回。Total 是参与搜索的站数；增量结果走 search:progress 事件。</summary>
public sealed class SearchResult
{
    [JsonPropertyName("groups")]
    public List<SearchGroup> Groups { get; set; } = new();

    [JsonPropertyName("total")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int Total { get; set; }

    [JsonPropertyName("cached")]
    [JsonConverter(typeof(FlexibleBoolConverter))]
    public bool Cached { get; set; }
}

/// <summary>
/// play / wrapPlayUrl 返回。Url 是可直接播的地址（多为本机代理）；
/// Parse=1 表示仍是待解析的网页地址（原生版无隐藏窗口嗅探时需提示换线）；
/// Kind 为 hls / flv / native。
/// </summary>
public sealed class PlayResult
{
    [JsonPropertyName("url")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Url { get; set; } = "";

    [JsonPropertyName("rawUrl")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string RawUrl { get; set; } = "";

    [JsonPropertyName("kind")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Kind { get; set; } = "";

    [JsonPropertyName("parse")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int Parse { get; set; }

    [JsonPropertyName("headers")]
    [JsonConverter(typeof(FlexibleStringMapConverter))]
    public Dictionary<string, string> Headers { get; set; } = new(StringComparer.OrdinalIgnoreCase);

    [JsonPropertyName("userAgent")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string UserAgent { get; set; } = "";
}

/// <summary>transcode 返回：本机转码 HLS 地址。</summary>
public sealed class TranscodeResult
{
    [JsonPropertyName("url")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Url { get; set; } = "";

    [JsonPropertyName("kind")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Kind { get; set; } = "";

    /// <summary>remux（只换封装）或 transcode（重编码）。</summary>
    [JsonPropertyName("mode")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Mode { get; set; } = "";
}

/// <summary>checkUpdate 返回：当前版本 + 最新安装包的时间/大小。</summary>
public sealed class UpdateInfo
{
    [JsonPropertyName("version")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Version { get; set; } = "";

    [JsonPropertyName("latestAt")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string LatestAt { get; set; } = "";

    [JsonPropertyName("size")]
    [JsonConverter(typeof(FlexibleLongConverter))]
    public long Size { get; set; }
}

/// <summary>downloadUpdate 返回：已下载文件与所用通道（进度走 update:progress 事件）。</summary>
public sealed class UpdateDownloadResult
{
    [JsonPropertyName("file")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string File { get; set; } = "";

    [JsonPropertyName("channel")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Channel { get; set; } = "";

    [JsonPropertyName("channels")]
    public List<string> Channels { get; set; } = new();

    [JsonPropertyName("size")]
    [JsonConverter(typeof(FlexibleLongConverter))]
    public long Size { get; set; }

    [JsonPropertyName("sha256")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Sha256 { get; set; } = "";
}

/// <summary>
/// getStore 返回。Favorites/History 条目是 Vod 形状加来源站与进度等
/// 未建模字段（ExtensionData 保留）；LastHome 形状由界面自定，原样透传。
/// </summary>
public sealed class StoreData
{
    [JsonPropertyName("configUrl")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string ConfigUrl { get; set; } = "";

    [JsonPropertyName("configHistory")]
    public List<string> ConfigHistory { get; set; } = new();

    [JsonPropertyName("lastHome")]
    public JsonElement? LastHome { get; set; }

    [JsonPropertyName("placeholderPics")]
    public List<string> PlaceholderPics { get; set; } = new();

    [JsonPropertyName("favorites")]
    public List<Vod> Favorites { get; set; } = new();

    [JsonPropertyName("history")]
    public List<Vod> History { get; set; } = new();
}

/// <summary>
/// /events 一条事件。Type 如 config:updated、search:progress、
/// store:changed、update:progress；Payload 形状随 Type 而变，
/// 用 JsonSerializer.Deserialize&lt;ConfigPayload&gt;(Payload, SidecarJson.Options) 等按需转。
/// </summary>
public sealed class SidecarEvent
{
    [JsonPropertyName("seq")]
    [JsonConverter(typeof(FlexibleLongConverter))]
    public long Seq { get; set; }

    [JsonPropertyName("type")]
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Type { get; set; } = "";

    [JsonPropertyName("payload")]
    public JsonElement Payload { get; set; }
}

/// <summary>/events 一页：Seq 是服务端最新序号，下次以它为 since。</summary>
public sealed class EventsPage
{
    [JsonPropertyName("seq")]
    [JsonConverter(typeof(FlexibleLongConverter))]
    public long Seq { get; set; }

    [JsonPropertyName("events")]
    public List<SidecarEvent> Events { get; set; } = new();
}
