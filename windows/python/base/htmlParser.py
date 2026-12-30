"""base.htmlParser 兼容层（简视频自研）：jsoup 语义选择器 pdfh/pdfa/pd。

规则用 && 分段逐级选，|| 是备用方案；末段 Text/Html/属性名表示取值，
:eq(n)/:lt(n)/:gt(n) 按下标过滤。基于 beautifulsoup4 实现。
"""
import re
from urllib.parse import urljoin

_ATTR_NAMES = {
    "text", "html", "href", "src", "style", "title", "alt", "value",
    "poster", "data-src", "data-original", "data-url", "data-href",
}


def _soup(html):
    from bs4 import BeautifulSoup
    if hasattr(html, "select"):
        return html
    return BeautifulSoup(str(html or ""), "html.parser")


def _select_chain(root, segments):
    current = [root]
    for segment in segments:
        sel = segment.strip()
        if not sel:
            continue
        eq = lt = gt = None

        def _grab(match):
            nonlocal eq, lt, gt
            if match.group(1) == "eq":
                eq = int(match.group(2))
            elif match.group(1) == "lt":
                lt = int(match.group(2))
            else:
                gt = int(match.group(2))
            return ""

        sel = re.sub(r":(eq|lt|gt)\((-?\d+)\)", _grab, sel).strip()
        nxt = []
        if not sel:
            nxt = list(current)
        else:
            for el in current:
                try:
                    nxt.extend(el.select(sel))
                except Exception:
                    pass
        if eq is not None:
            idx = eq if eq >= 0 else len(nxt) + eq
            nxt = [nxt[idx]] if 0 <= idx < len(nxt) else []
        if lt is not None:
            nxt = nxt[:lt]
        if gt is not None:
            nxt = nxt[gt + 1:]
        current = nxt
        if not current:
            break
    return current


def _split_rule(parse):
    """返回 (选择段列表, 取值段 or None)。"""
    segments = [s.strip() for s in str(parse or "").split("&&") if s.strip()]
    value = None
    if segments and segments[-1].lower() in _ATTR_NAMES:
        value = segments.pop().lower()
    return segments, value


def _value_of(el, value):
    if el is None:
        return ""
    if value is None or value == "text":
        return el.get_text().strip() if hasattr(el, "get_text") else str(el)
    if value == "html":
        return "".join(str(c) for c in el.contents) if hasattr(el, "contents") \
            else str(el)
    return el.get(value, "") or ""


class jsoup:
    """既可 jsoup(html).pdfh(rule)，也可 jsoup.pdfh(html, rule)。"""

    def __init__(self, html=""):
        self._html = html

    def pdfa(self, *args):
        html, parse = (self._html, args[0]) if len(args) == 1 else args[:2]
        if not html or not parse:
            return []
        for alt in str(parse).split("||"):
            segments, _ = _split_rule(alt)
            if not segments:
                continue
            found = _select_chain(_soup(html), segments)
            if found:
                return [str(el) for el in found]
        return []

    def pdfh(self, *args):
        if len(args) == 1:
            html, parse, base = self._html, args[0], ""
        else:
            html, parse = args[0], args[1]
            base = args[2] if len(args) > 2 else ""
        if not html or not parse:
            return ""
        for alt in str(parse).split("||"):
            segments, value = _split_rule(alt)
            found = _select_chain(_soup(html), segments) if segments \
                else [_soup(html)]
            if found:
                result = _value_of(found[0], value)
                if result:
                    return result
        return ""

    def pd(self, *args):
        if len(args) == 1:
            html, parse, base = self._html, args[0], ""
        else:
            html, parse = args[0], args[1]
            base = args[2] if len(args) > 2 else ""
        result = self.pdfh(html, parse)
        if result and base:
            return urljoin(base, result)
        return result
