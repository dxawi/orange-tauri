"""一个橙子 Windows 版 Python 蜘蛛子进程入口。

协议：stdin 每行一个 JSON 请求，stdout 每行一个 JSON 响应（id 对应）。
蜘蛛自己的 print/log 全部改道 stderr，不污染协议通道。
宿主逻辑与手机版共用 jian_host.load_spider / call（base.spider 兼容层同源）。
"""
import json
import os
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# 协议通道先占住真实 stdout，之后蜘蛛的 print 走 stderr
_proto_out = sys.stdout
sys.stdout = sys.stderr

import jian_host  # noqa: E402

_spider = None


def _send(obj):
    _proto_out.write(json.dumps(obj, ensure_ascii=False) + "\n")
    _proto_out.flush()


def main():
    global _spider
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        req_id = req.get("id")
        try:
            kind = req.get("type")
            if kind == "init":
                _spider = jian_host.load_spider(
                    req.get("code") or "",
                    req.get("ext") or "",
                    req.get("proxyUrl") or "",
                    req.get("filePath") or "",
                )
                _send({"id": req_id, "ok": True, "result": ""})
            elif kind == "call":
                if _spider is None:
                    raise RuntimeError("Python 蜘蛛还没初始化")
                result = jian_host.call(
                    _spider, req.get("name") or "",
                    json.dumps(req.get("args") or [], ensure_ascii=False))
                _send({"id": req_id, "ok": True, "result": result})
            else:
                raise RuntimeError("未知请求 %s" % kind)
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            _send({"id": req_id, "ok": False,
                   "error": "%s: %s" % (type(exc).__name__, exc)})


if __name__ == "__main__":
    main()
