"""简视频 Python 蜘蛛宿主桥：加载配置下载的 .py 蜘蛛并统一调用。

Kotlin 侧只传代码文本和 JSON 参数，返回值统一转 JSON 字符串，
避免跨语言对象转换的坑。
"""
import importlib.machinery
import json
import os
import re
import sys
import types

import base.spider as base_spider


def load_spider(code, ext, proxy_url, file_path=""):
    # exec 蜘蛛代码前先装证书过期兼容补丁，蜘蛛顶层直接 requests 也生效
    base_spider.install_cert_compat()
    base_spider.PROXY_URL = proxy_url
    # 蜘蛛代码常在顶层用 __file__ 算自己所在目录（读同目录文件/加 sys.path），
    # exec 加载的模块默认没有 __file__ 会直接 NameError（2026-12-23 实测）。
    # 把缓存 .py 的真实路径补上，__package__/__spec__/__loader__ 一并给全，
    # compile 也用真实路径，traceback/inspect.getfile 都对得上。
    file_path = file_path or os.path.join(os.getcwd(), "spider.py")
    stem = re.sub(r"\W", "_", os.path.splitext(os.path.basename(file_path))[0])
    module_name = "jian_py_spider_" + (stem or "spider")
    module = types.ModuleType(module_name)
    module.__file__ = file_path
    module.__package__ = ""
    module.__loader__ = None
    spec = importlib.machinery.ModuleSpec(module_name, loader=None, origin=file_path)
    spec.has_location = True
    module.__spec__ = spec
    module.__cached__ = file_path
    sys.modules[module_name] = module
    exec(compile(code, file_path, "exec"), module.__dict__)
    spider_cls = getattr(module, "Spider", None)
    if spider_cls is None:
        raise RuntimeError("Python 蜘蛛里没有 Spider 类")
    # 兼容 __init__() 与 __init__(query_params, t4_api) 两种蜘蛛写法
    spider = None
    for make in (lambda: spider_cls(),
                 lambda: spider_cls(query_params=None, t4_api=proxy_url),
                 lambda: spider_cls(t4_api=proxy_url)):
        try:
            spider = make()
            break
        except TypeError:
            continue
    if spider is None:
        spider = spider_cls()
    # init 前先把 extend/headers 备好，蜘蛛 init 里直接用 self.extend/self.log 不报错
    try:
        spider.extend = ext or ""
    except Exception:
        pass
    try:
        if not isinstance(getattr(spider, "headers", None), dict):
            spider.headers = {"User-Agent": base_spider.UA}
    except Exception:
        pass
    try:
        if getattr(spider, "t4_api", None) is None:
            spider.t4_api = proxy_url
    except Exception:
        pass
    try:
        spider.init(ext)
    except TypeError:
        spider.init()
    return spider


def call(spider, name, args_json):
    args = json.loads(args_json) if args_json else []
    method = getattr(spider, name, None)
    if method is None and name == "proxy":
        method = getattr(spider, "localProxy", None)
    if method is None and name == "localProxy":
        method = getattr(spider, "proxy", None)
    if method is None:
        return ""
    try:
        result = method(*args)
    except TypeError:
        # 个别蜘蛛方法签名少一个参数（如 searchContent 没有 pg）
        result = method(*args[:-1]) if len(args) > 1 else method()
    if result is None:
        return ""
    if isinstance(result, str):
        return result
    return json.dumps(result, ensure_ascii=False)
