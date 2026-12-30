"""CatVod/hipy Python 蜘蛛的 base.spider 兼容基类（简视频自研实现）。

Python 蜘蛛通常 `from base.spider import Spider`（或 BaseSpider）并继承它，
这里提供它们常用的 log/fetch/post/html/regStr/getProxyUrl 等工具方法，
避免蜘蛛因基类缺方法（如 self.log）直接报错。
"""
import base64
import hashlib
import json
import re
import time
from urllib.parse import parse_qs, quote, unquote, urljoin, urlparse

try:
    import requests
except Exception:  # pragma: no cover
    requests = None


def _is_cert_verify_error(exc):
    text = str(exc).lower()
    return ("certificate_verify_failed" in text
            or "certificate verify failed" in text
            or "certificate has expired" in text
            or "sslcertverificationerror" in text)


def github_mirror_candidates(url):
    """GitHub 文件多镜像候选（与手机 Net / Windows core 一致）。

    zc1230 tvbox.json 本身是 jsdelivr 地址，但配置里 184 个 .py
    全是 raw.githubusercontent.com，国内不开 VPN 时 raw 常连不上。
    蜘蛛代码内部再请求 raw 地址时同样要能换镜像：raw 先走
    jsdelivr，再走 ghproxy 类通道，最后直连；jsdelivr 原址优先。
    """
    u = str(url or "").strip()
    proxied = re.match(
        r"^https?://[^/]+/(https?://(?:raw\.githubusercontent\.com|github\.com)/.+)$",
        u, re.I)
    inner = proxied.group(1) if proxied else u
    m = (re.match(r"^https://raw\.githubusercontent\.com/([^/]+)/([^/]+)/([^/]+)/(.+)$",
                  inner, re.I)
         or re.match(r"^https://github\.com/([^/]+)/([^/]+)/(?:raw|blob)/([^/]+)/(.+)$",
                     inner, re.I))
    out = []

    def add(candidate):
        if candidate and candidate not in out:
            out.append(candidate)

    def add_deps_stripped(owner, repo, branch, path):
        idx = path.find("/deps/")
        if idx <= 0:
            return
        stripped = path[idx + 1:]
        raw = "https://raw.githubusercontent.com/%s/%s/%s/%s" % (
            owner, repo, branch, stripped)
        add("https://cdn.jsdelivr.net/gh/%s/%s@%s/%s" % (
            owner, repo, branch, stripped))
        add("https://ghproxy.net/" + raw)
        add(raw)

    if m:
        owner, repo, branch, path = m.groups()
        raw = "https://raw.githubusercontent.com/%s/%s/%s/%s" % (
            owner, repo, branch, path)
        add("https://cdn.jsdelivr.net/gh/%s/%s@%s/%s" % (
            owner, repo, branch, path))
        for proxy in ("https://ghproxy.net/", "https://gh-proxy.com/",
                      "https://gh-proxy.org/", "https://mirror.ghproxy.com/",
                      "https://gh.nny.de5.net/"):
            add(proxy + raw)
        add(raw)
        add_deps_stripped(owner, repo, branch, path)
        add(u)
        return out
    m = re.match(r"^https://cdn\.jsdelivr\.net/gh/([^/]+)/([^/@]+)@([^/]+)/(.+)$",
                 inner, re.I)
    if m:
        owner, repo, branch, path = m.groups()
        raw = "https://raw.githubusercontent.com/%s/%s/%s/%s" % (
            owner, repo, branch, path)
        add(u)
        for proxy in ("https://ghproxy.net/", "https://gh-proxy.com/",
                      "https://gh-proxy.org/", "https://mirror.ghproxy.com/",
                      "https://gh.nny.de5.net/"):
            add(proxy + raw)
        add(raw)
        add_deps_stripped(owner, repo, branch, path)
        return out
    return [u]


def _mirror_timeout(kwargs):
    """镜像逐个试时单条封顶 10 秒，避免 6 条候选叠出分钟级等待。"""
    timeout = kwargs.get("timeout")
    if timeout is None:
        kwargs["timeout"] = 10
    elif isinstance(timeout, (int, float)) and timeout > 10:
        kwargs["timeout"] = 10
    elif isinstance(timeout, tuple):
        kwargs["timeout"] = tuple(
            min(v, 10) if isinstance(v, (int, float)) else v for v in timeout)
    return kwargs


def install_cert_compat():
    """证书过期兼容 + GitHub 镜像回退（幂等，重复调用不叠补丁）。

    证书：站点证书过期/自签兼容（2026-12-24 歪比巴卜 wbbb1.com
    证书过期实测）。Python 蜘蛛大多直接 requests.get/post，不走
    基类 fetch，只在 fetch 里兜底没用。所以给
    requests.Session.request 和 urllib.request.urlopen 打全局补丁：
    正常请求照常校验证书，只有证书校验失败时才以 verify=False
    重试一次，影视能打开的过期证书站我们也能打开。

    镜像：GET 的 GitHub/jsdelivr/ghproxy 地址逐个候选试，连接
    失败或 HTTP>=400 换下一条（配置 .py 地址和蜘蛛内部 raw
    请求都覆盖，国内不开 VPN 也能打开 zc1230 这类配置）。
    """
    if requests is not None:
        try:
            session_cls = requests.sessions.Session
            if not getattr(session_cls.request, "_jian_cert_compat", False):
                orig_request = session_cls.request

                def request_once(self, args, kwargs):
                    try:
                        return orig_request(self, *args, **kwargs)
                    except Exception as exc:
                        if not _is_cert_verify_error(exc):
                            raise
                        # verify 已显式 False 还失败就不是证书问题，别重试
                        if kwargs.get("verify") is False:
                            raise
                        if len(args) > 13 and args[13] is False:
                            raise
                        try:
                            import urllib3
                            urllib3.disable_warnings(
                                urllib3.exceptions.InsecureRequestWarning)
                        except Exception:
                            pass
                        if len(args) > 13:
                            args = args[:13] + (False,) + args[14:]
                        else:
                            kwargs = dict(kwargs, verify=False)
                        return orig_request(self, *args, **kwargs)

                def request(self, *args, **kwargs):
                    method = args[0] if args else kwargs.get("method", "")
                    url = args[1] if len(args) > 1 else kwargs.get("url", "")
                    candidates = (github_mirror_candidates(url)
                                  if str(method).upper() == "GET" else [url])
                    if len(candidates) <= 1:
                        return request_once(self, args, kwargs)
                    last_resp = None
                    last_exc = None
                    for candidate in candidates:
                        if len(args) > 1:
                            cand_args = (args[0], candidate) + args[2:]
                            cand_kwargs = _mirror_timeout(dict(kwargs))
                        else:
                            cand_args = args
                            cand_kwargs = _mirror_timeout(
                                dict(kwargs, url=candidate))
                        try:
                            resp = request_once(self, cand_args, cand_kwargs)
                        except Exception as exc:
                            last_exc = exc
                            continue
                        if resp.status_code < 400:
                            return resp
                        last_resp = resp
                    if last_resp is not None:
                        return last_resp
                    raise last_exc

                request._jian_cert_compat = True
                session_cls.request = request
        except Exception:
            pass
    try:
        import ssl
        import urllib.error
        import urllib.request
        if not getattr(urllib.request.urlopen, "_jian_cert_compat", False):
            orig_urlopen = urllib.request.urlopen

            def urlopen_once(url, args, kwargs):
                try:
                    return orig_urlopen(url, *args, **kwargs)
                except Exception as exc:
                    if not _is_cert_verify_error(exc):
                        raise
                    if kwargs.get("context") is not None:
                        raise
                    kwargs = dict(
                        kwargs, context=ssl._create_unverified_context())
                    return orig_urlopen(url, *args, **kwargs)

            def urlopen(url, *args, **kwargs):
                raw_url = url.full_url if hasattr(url, "full_url") else url
                method = (url.get_method()
                          if hasattr(url, "get_method") else "GET")
                candidates = (github_mirror_candidates(raw_url)
                              if str(method).upper() == "GET" else [raw_url])
                if len(candidates) <= 1:
                    return urlopen_once(url, args, kwargs)
                last_exc = None
                for candidate in candidates:
                    if hasattr(url, "full_url"):
                        cand = urllib.request.Request(
                            candidate, data=url.data,
                            headers=dict(url.header_items()),
                            origin_req_host=url.origin_req_host,
                            unverifiable=url.unverifiable, method=method)
                    else:
                        cand = candidate
                    cand_kwargs = dict(kwargs)
                    timeout = cand_kwargs.get("timeout")
                    if timeout is None or (
                            isinstance(timeout, (int, float)) and timeout > 10):
                        cand_kwargs["timeout"] = 10
                    try:
                        return urlopen_once(cand, args, cand_kwargs)
                    except urllib.error.HTTPError as exc:
                        last_exc = exc
                        continue
                    except Exception as exc:
                        last_exc = exc
                        continue
                raise last_exc

            urlopen._jian_cert_compat = True
            urllib.request.urlopen = urlopen
    except Exception:
        pass

def install_ipv4_first():
    """DNS 结果 IPv4 排前面（不删 IPv6）。

    Windows 上 Python/urllib3 没有 Happy Eyeballs，站点域名解析出
    AAAA 且本机 IPv6 不通时，每次新连接先干等 IPv6 超时才回退
    IPv4，网盘站探域名+拉列表好几趟串行就慢十几秒；手机安卓
    网络栈自动竞速所以快。只排序不过滤，IPv6-only 站照样能连。
    """
    try:
        import socket
        if getattr(socket.getaddrinfo, "_jian_ipv4_first", False):
            return
        orig_getaddrinfo = socket.getaddrinfo

        def getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
            results = orig_getaddrinfo(host, port, family, type, proto, flags)
            return sorted(results,
                          key=lambda r: 0 if r[0] == socket.AF_INET else 1)

        getaddrinfo._jian_ipv4_first = True
        socket.getaddrinfo = getaddrinfo
    except Exception:
        pass


install_cert_compat()
install_ipv4_first()

PROXY_URL = "http://127.0.0.1:9978/proxy?do=py"

UA = ("Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 "
      "Chrome/120 Safari/537.36")


def _to_bytes(value):
    if value is None:
        return b""
    if isinstance(value, bytes):
        return value
    return str(value).encode("utf-8")


class HtmlText(str):
    """既是 HTML 文本字符串，又能 .xpath() 解析（兼容两种 html() 用法）。"""

    def __new__(cls, text=""):
        return super().__new__(cls, text or "")

    def _tree(self):
        tree = self.__dict__.get("_cached_tree")
        if tree is None:
            from lxml import html as lxml_html
            tree = lxml_html.fromstring(str(self) or "<html></html>")
            self.__dict__["_cached_tree"] = tree
        return tree

    def xpath(self, expr, **kwargs):
        return self._tree().xpath(expr, **kwargs)

    def cssselect(self, expr):
        return self._tree().cssselect(expr)


class _Logger:
    """self.logger.info(...) 形式的日志兼容。"""

    def __init__(self, owner=None):
        self._owner = owner

    def _write(self, level, args, kwargs):
        try:
            print("[py-spider][%s]" % level, *args, **kwargs)
        except Exception:
            pass

    def debug(self, *args, **kwargs):
        self._write("debug", args, kwargs)

    def info(self, *args, **kwargs):
        self._write("info", args, kwargs)

    def warning(self, *args, **kwargs):
        self._write("warning", args, kwargs)

    warn = warning

    def error(self, *args, **kwargs):
        self._write("error", args, kwargs)


class BaseSpider:
    # 子类没调 super().__init__() 时也能拿到这些默认值
    extend = ""
    query_params = None
    t4_api = None

    def __init__(self, query_params=None, t4_api=None, *args, **kwargs):
        self.query_params = query_params if query_params is not None \
            else kwargs.get("queryParams")
        self.t4_api = t4_api or kwargs.get("t4Api") or kwargs.get("proxy_url")
        self.extend = kwargs.get("extend", "") or ""
        self.headers = {"User-Agent": UA}
        self._cache = {}
        self.logger = _Logger(self)

    def __getattr__(self, name):
        # 只在正常查找失败时触发：补子类未初始化时缺的常用属性
        if name == "headers":
            value = {"User-Agent": UA}
        elif name == "_cache":
            value = {}
        elif name == "logger":
            value = _Logger(self)
        elif name in ("extend",):
            value = ""
        elif name in ("query_params", "t4_api"):
            value = None
        else:
            raise AttributeError(name)
        object.__setattr__(self, name, value)
        return value

    # ---------- 日志 ----------
    def log(self, *args, **kwargs):
        try:
            print("[py-spider]", *args, **kwargs)
        except Exception:
            pass

    debug = log
    info = log
    warn = log
    warning = log
    error = log

    # ---------- 生命周期 ----------
    def init(self, extend=""):
        if extend is not None:
            self.extend = extend if isinstance(extend, str) \
                else json.dumps(extend, ensure_ascii=False)

    def setExtendInfo(self, extend):
        self.init(extend)

    def getExtendInfo(self):
        return self.extend

    def getName(self):
        return self.__class__.__name__

    def isVideoFormat(self, url):
        return bool(re.search(r"\.(m3u8|mp4|mkv|flv|avi|mov|ts)(\?|$)",
                              url or "", re.I))

    def manualVideoCheck(self):
        return False

    def getProxyUrl(self, local=False):
        return self.t4_api or PROXY_URL

    getProxy = getProxyUrl

    # ---------- 网络工具 ----------
    def _merged_headers(self, headers):
        merged = {"User-Agent": UA}
        try:
            if isinstance(self.headers, dict):
                merged.update(self.headers)
        except Exception:
            pass
        if headers:
            merged.update(headers)
        return merged

    def fetch(self, url, params=None, headers=None, timeout=20, **kwargs):
        if requests is None:
            raise RuntimeError("requests 未安装")
        return requests.get(url, params=params,
                            headers=self._merged_headers(headers),
                            timeout=timeout, **kwargs)

    def post(self, url, data=None, params=None, headers=None,
             timeout=20, **kwargs):
        if requests is None:
            raise RuntimeError("requests 未安装")
        return requests.post(url, data=data, params=params,
                             headers=self._merged_headers(headers),
                             timeout=timeout, **kwargs)

    def html(self, content, params=None, headers=None, timeout=20, **kwargs):
        """传 URL 就抓取，传 HTML 文本就直接包装；返回可 xpath 的文本。"""
        text = content or ""
        if isinstance(text, str) and re.match(r"https?://", text.strip()) \
                and "<" not in text:
            resp = self.fetch(text.strip(), params=params, headers=headers,
                              timeout=timeout, **kwargs)
            resp.encoding = resp.apparent_encoding or "utf-8"
            text = resp.text
        elif hasattr(text, "text"):
            text = text.text
        return HtmlText(text)

    # ---------- 文本 / URL 工具 ----------
    def regStr(self, reg, src, group=1):
        m = re.search(reg, src or "", re.S)
        return m.group(group) if m else ""

    def cleanText(self, text):
        return re.sub(r"<[^>]+>", "", text or "").strip()

    stripHtml = cleanText

    def joinUrl(self, base, url):
        return urljoin(base or "", url or "")

    fixUrl = joinUrl

    def getHost(self, url):
        parsed = urlparse(url or "")
        return "%s://%s" % (parsed.scheme, parsed.netloc) if parsed.netloc else ""

    def parseQuery(self, url):
        query = urlparse(url or "").query if "://" in (url or "") else (url or "")
        return {k: v[0] if len(v) == 1 else v
                for k, v in parse_qs(query).items()}

    # ---------- 编码 / 摘要 / 加解密 ----------
    def md5(self, text):
        return hashlib.md5(_to_bytes(text)).hexdigest()

    def sha1(self, text):
        return hashlib.sha1(_to_bytes(text)).hexdigest()

    def sha256(self, text):
        return hashlib.sha256(_to_bytes(text)).hexdigest()

    def base64Encode(self, text):
        return base64.b64encode(_to_bytes(text)).decode("utf-8")

    def base64Decode(self, text):
        return base64.b64decode(_to_bytes(text)).decode("utf-8", "ignore")

    b64encode = base64Encode
    b64decode = base64Decode

    def quote(self, text):
        return quote(str(text or ""))

    def unquote(self, text):
        return unquote(str(text or ""))

    def aes(self, mode, encrypt, input, inBase64=False, key="", iv="",
            outBase64=False):
        """兼容 aesX 风格签名：aes('CBC', True/False, data, inB64, key, iv, outB64)。"""
        from Crypto.Cipher import AES
        from Crypto.Util.Padding import pad, unpad
        mode_name = str(mode or "CBC").upper()
        mode_map = {"CBC": AES.MODE_CBC, "ECB": AES.MODE_ECB,
                    "CFB": AES.MODE_CFB, "OFB": AES.MODE_OFB,
                    "CTR": AES.MODE_CTR}
        cipher_mode = mode_map.get(mode_name, AES.MODE_CBC)
        key_bytes = _to_bytes(key)
        iv_bytes = _to_bytes(iv)[:16].ljust(16, b"\0") if iv else b"\0" * 16
        data = base64.b64decode(_to_bytes(input)) if inBase64 else _to_bytes(input)
        if cipher_mode == AES.MODE_ECB:
            cipher = AES.new(key_bytes, cipher_mode)
        elif cipher_mode == AES.MODE_CTR:
            cipher = AES.new(key_bytes, cipher_mode, nonce=b"",
                             initial_value=int.from_bytes(iv_bytes, "big"))
        else:
            cipher = AES.new(key_bytes, cipher_mode, iv_bytes)
        if encrypt:
            if cipher_mode in (AES.MODE_CBC, AES.MODE_ECB):
                data = pad(data, AES.block_size)
            out = cipher.encrypt(data)
            return base64.b64encode(out).decode("utf-8") if outBase64 else out
        out = cipher.decrypt(data)
        if cipher_mode in (AES.MODE_CBC, AES.MODE_ECB):
            try:
                out = unpad(out, AES.block_size)
            except Exception:
                pass
        return base64.b64encode(out).decode("utf-8") if outBase64 \
            else out.decode("utf-8", "ignore")

    # ---------- JSON / 缓存 ----------
    def str2json(self, text):
        if isinstance(text, (dict, list)):
            return text
        return json.loads(text or "{}")

    def json2str(self, obj):
        if isinstance(obj, str):
            return obj
        return json.dumps(obj, ensure_ascii=False)

    def getCache(self, key, default=None):
        return self._cache.get(key, default)

    def setCache(self, key, value):
        self._cache[key] = value
        return value

    def delCache(self, key):
        self._cache.pop(key, None)

    removeCache = delCache

    def clearCache(self):
        self._cache.clear()

    def timestamp(self):
        return int(time.time())

    # ---------- 默认空实现，子类覆盖 ----------
    def homeContent(self, filter):
        return {}

    def homeVideoContent(self):
        return {}

    def categoryContent(self, tid, pg, filter, extend):
        return {}

    def detailContent(self, ids):
        return {}

    def searchContent(self, key, quick, pg="1"):
        return {}

    def playerContent(self, flag, id, vipFlags):
        return {}

    def proxy(self, params):
        return None

    def localProxy(self, params):
        return self.proxy(params)

    def action(self, action, value=None):
        return None

    def destroy(self):
        pass


# 两种导入写法都支持：from base.spider import Spider / BaseSpider
Spider = BaseSpider


def log(*args, **kwargs):
    try:
        print("[py-spider]", *args, **kwargs)
    except Exception:
        pass
