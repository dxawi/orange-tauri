package orange.jarhost;

import android.app.ActivityThread;
import android.app.Application;
import android.content.Context;
import android.content.res.AssetManager;

import com.github.catvod.utils.Proxy;
import com.googlecode.d2j.dex.Dex2jar;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * 一个橙子 Windows 版 jar 爬虫 Java 宿主。
 *
 * 进程常驻，stdin/stdout 一行一个 JSON（UTF-8）：
 * 请求 {id, type:"init"|"call"|"proxy"|"ping", siteKey, jarFile, classJarFile,
 *       api:"csp_Gulu", ext:"...", proxyUrl:"http://127.0.0.1:PORT/proxy?do=jar&site=KEY",
 *       method:"homeContent", args:[...], params:{...}}
 * 响应 {id, ok:true, result:"字符串"} 或 {id, ok:false, error:"...", guarded:true/false}
 *
 * init：原始 dex jar 先查加固特征（.guard 条目，或 assets/、lib/ 下的 .so），
 *       加固 jar 直接回 guarded:true，不解密、不尝试加载。
 *       普通 jar 用 dex2jar 转成 class jar 写到 classJarFile（临时文件 + 原子改名），
 *       已有缓存直接用；同 jar 多站共享一个 URLClassLoader（父加载器为宿主，桩类优先）。
 * call：反射调蜘蛛方法；同一 siteKey 串行、不同站并行（线程池）。
 * proxy：调蜘蛛 proxy(Map)（实例或静态），result 为 JSON 字符串
 *       "[code,\"type\",\"body\"]"；body 是非 UTF-8 的 byte[] 时 base64 编码，
 *       并追加第 4 个元素 "base64" 标记。
 * ping：result "pong"。
 *
 * stdout 只写协议行，日志全部走 stderr。stdin EOF 后退出。
 * 数据目录：环境变量 ORANGE_JAR_DATA（见 com.github.catvod.utils.Path）。
 */
public class JarHost {

    private static final Map<String, Site> SITES = new ConcurrentHashMap<>();
    private static final Map<String, URLClassLoader> LOADERS = new ConcurrentHashMap<>();
    private static final Map<String, Object> JAR_LOCKS = new ConcurrentHashMap<>();
    // 每站一个单线程队列：同站严格按请求顺序串行（init 一定排在后续 call 前），不同站并行
    private static final Map<String, ExecutorService> SITE_QUEUES = new ConcurrentHashMap<>();

    private static class Site {
        String siteKey;
        String api;
        String jarFile;
        String proxyUrl;
        Object spider;
        Class<?> spiderClass;
        Class<?> initClass;
        ClassLoader loader;
    }

    private static class GuardedException extends Exception {
        GuardedException(String message) {
            super(message);
        }
    }

    /**
     * 认系统代理环境变量（HTTPS_PROXY 等）：开着代理的电脑上 jar 蜘蛛直连
     * 常失败（首页分类能出、片单全空），Node/Python 侧都走 env 代理，
     * Java 侧设默认 ProxySelector + 代理认证，让蜘蛛自建的 OkHttpClient
     * 和 HttpURLConnection 一并走代理。127.0.0.1 本地代理直连不绕。
     */
    private static void applyEnvProxy() {
        String raw = null;
        for (String key : new String[]{"HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"}) {
            String v = System.getenv(key);
            if (v != null && !v.trim().isEmpty()) { raw = v.trim(); break; }
        }
        if (raw == null) return;
        try {
            java.net.URI uri = new java.net.URI(raw.contains("://") ? raw : "http://" + raw);
            if (uri.getHost() == null) return;
            int port = uri.getPort() > 0 ? uri.getPort() : 3128;
            java.net.Proxy proxy = new java.net.Proxy(java.net.Proxy.Type.HTTP,
                    new java.net.InetSocketAddress(uri.getHost(), port));
            java.net.ProxySelector.setDefault(new java.net.ProxySelector() {
                @Override
                public List<java.net.Proxy> select(java.net.URI u) {
                    String host = u.getHost() == null ? "" : u.getHost();
                    if (host.equals("127.0.0.1") || host.equals("localhost") || host.equals("0.0.0.0")) {
                        return List.of(java.net.Proxy.NO_PROXY);
                    }
                    return List.of(proxy);
                }

                @Override
                public void connectFailed(java.net.URI u, java.net.SocketAddress sa, java.io.IOException ioe) {
                }
            });
            String userInfo = uri.getUserInfo();
            if (userInfo != null && userInfo.contains(":")) {
                String[] parts = userInfo.split(":", 2);
                String user = java.net.URLDecoder.decode(parts[0], StandardCharsets.UTF_8);
                String pass = java.net.URLDecoder.decode(parts[1], StandardCharsets.UTF_8);
                System.setProperty("jdk.http.auth.tunneling.disabledSchemes", "");
                java.net.Authenticator.setDefault(new java.net.Authenticator() {
                    @Override
                    protected java.net.PasswordAuthentication getPasswordAuthentication() {
                        if (getRequestorType() == RequestorType.PROXY) {
                            return new java.net.PasswordAuthentication(user, pass.toCharArray());
                        }
                        return null;
                    }
                });
            }
            System.err.println("[JarHost] env proxy on: " + uri.getHost() + ":" + port);
        } catch (Throwable e) {
            System.err.println("[JarHost] env proxy parse failed: " + e.getMessage());
        }
    }

    public static void main(String[] args) throws Exception {
        applyEnvProxy();
        System.setOut(new PrintStream(System.out, true, StandardCharsets.UTF_8.name()));
        BufferedReader reader = new BufferedReader(
                new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = reader.readLine()) != null) {
            String trimmed = line.trim();
            if (trimmed.isEmpty()) continue;
            JSONObject request;
            try {
                request = new JSONObject(trimmed);
            } catch (Throwable e) {
                System.err.println("[JarHost] bad request line: " + e.getMessage());
                continue;
            }
            String type = request.optString("type", "");
            if ("ping".equals(type)) {
                respondOk(request, "pong");
            } else {
                String siteKey = request.optString("siteKey", "");
                ExecutorService queue = SITE_QUEUES.computeIfAbsent(siteKey, k ->
                        Executors.newSingleThreadExecutor(r -> {
                            Thread t = new Thread(r, "orange-jarhost-" + k);
                            t.setDaemon(true);
                            return t;
                        }));
                queue.execute(() -> handle(request));
            }
        }
        // EOF：等在途请求跑完再退，避免管道喂完就丢响应
        for (ExecutorService queue : SITE_QUEUES.values()) queue.shutdown();
        for (ExecutorService queue : SITE_QUEUES.values()) {
            queue.awaitTermination(120, java.util.concurrent.TimeUnit.SECONDS);
        }
        System.exit(0);
    }

    private static void handle(JSONObject request) {
        String type = request.optString("type", "");
        {
            try {
                String result;
                switch (type) {
                    case "init":
                        result = doInit(request);
                        break;
                    case "call":
                        result = doCall(request);
                        break;
                    case "proxy":
                        result = doProxy(request);
                        break;
                    default:
                        throw new IllegalArgumentException("unknown type: " + type);
                }
                respondOk(request, result);
            } catch (GuardedException e) {
                respondError(request, e.getMessage(), true);
            } catch (Throwable e) {
                respondError(request, rootMessage(e), false);
            }
        }
    }

    // ------------------------------------------------------------------ init

    private static String doInit(JSONObject request) throws Exception {
        String siteKey = request.optString("siteKey", "");
        String jarFile = request.optString("jarFile", "");
        String classJarFile = request.optString("classJarFile", "");
        String api = request.optString("api", "");
        String proxyUrl = request.optString("proxyUrl", "");
        Object extRaw = request.opt("ext");
        String ext = extRaw == null || extRaw == JSONObject.NULL ? "" : String.valueOf(extRaw);

        if (siteKey.isEmpty()) throw new IllegalArgumentException("init missing siteKey");
        if (api.isEmpty()) throw new IllegalArgumentException("init missing api");
        if (jarFile.isEmpty()) throw new IllegalArgumentException("init missing jarFile");

        Site existing = SITES.get(siteKey);
        if (existing != null && existing.api.equals(api) && existing.jarFile.equals(jarFile)) {
            // 幂等：同站重复 init 只刷新代理地址
            if (!proxyUrl.isEmpty()) existing.proxyUrl = proxyUrl;
            Proxy.setProxyUrl(existing.proxyUrl);
            ensureInitContext(existing.initClass);
            return "ok";
        }

        File jar = new File(jarFile);
        if (!jar.isFile()) throw new IllegalArgumentException("jar file not found: " + jarFile);

        JarInfo info = inspectJar(jar);
        if (info.guardedEntry != null) {
            throw new GuardedException("加固 jar（" + info.guardedEntry
                    + "）电脑版不支持，请换普通 jar 配置");
        }

        File classJar;
        if (!info.hasDex && info.hasClass) {
            // 本身就是 class jar，直接加载
            classJar = jar;
        } else if (!info.hasDex) {
            throw new IllegalArgumentException("jar 里没有 classes.dex，不是爬虫 jar: " + jarFile);
        } else {
            classJar = ensureClassJar(jar, classJarFile);
        }

        String loaderKey = classJar.getCanonicalPath();
        URLClassLoader loader = LOADERS.get(loaderKey);
        if (loader == null) {
            URL[] urls = classJar.equals(jar)
                    ? new URL[]{classJar.toURI().toURL()}
                    : new URL[]{classJar.toURI().toURL(), jar.toURI().toURL()};
            loader = new URLClassLoader(urls, JarHost.class.getClassLoader());
            LOADERS.put(loaderKey, loader);
        }
        AssetManager.registerJar(jar);

        String className = api.contains(".")
                ? api
                : "com.github.catvod.spider." + (api.startsWith("csp_") ? api.substring(4) : api);
        Class<?> spiderClass;
        try {
            spiderClass = Class.forName(className, true, loader);
        } catch (Throwable e) {
            throw new IllegalArgumentException("爬虫类不存在: " + className + " (" + rootMessage(e) + ")");
        }

        Object spider = spiderClass.getDeclaredConstructor().newInstance();
        Context context = ActivityThread.currentApplication();
        setField(spiderClass, spider, "mContext", context);
        setField(spiderClass, spider, "siteKey", siteKey);
        Proxy.setProxyUrl(proxyUrl);

        ClassLoader oldTccl = Thread.currentThread().getContextClassLoader();
        Thread.currentThread().setContextClassLoader(loader);
        Class<?> initClass = null;
        try {
            // 蜘蛛包自己的 Init 上下文：安卓宿主会先 Init.init(context)，
            // 不调的话 Init.context() 为 null，豆瓣首页这类站一加载就
            // 在 getFilesDir() 上空指针。Init.init 内部还可能因桌面桩
            // 缺失在赋值前/后抛错，所以调完再强制把 Context 写进
            // 静态字段与单例实例字段（常见形态 get().app），并校验。
            initClass = injectInitContext(loader, context);
            try {
                Method init = spiderClass.getMethod("init", Context.class, String.class);
                init.invoke(spider, context, ext);
            } catch (NoSuchMethodException e) {
                Method init = spiderClass.getMethod("init", Context.class);
                init.invoke(spider, context);
            }
        } catch (InvocationTargetException e) {
            throw new Exception("蜘蛛 init 失败: " + rootMessage(e));
        } finally {
            Thread.currentThread().setContextClassLoader(oldTccl);
        }

        Site site = new Site();
        site.siteKey = siteKey;
        site.api = api;
        site.jarFile = jarFile;
        site.proxyUrl = proxyUrl;
        site.spider = spider;
        site.spiderClass = spiderClass;
        site.initClass = initClass;
        site.loader = loader;
        SITES.put(siteKey, site);
        System.err.println("[JarHost] init ok site=" + siteKey + " api=" + api);
        return "ok";
    }

    private static class JarInfo {
        String guardedEntry;
        boolean hasDex;
        boolean hasClass;
    }

    /** 只看 zip 条目名判断加固与内容，不读、不解密加固载荷。 */
    private static JarInfo inspectJar(File jar) throws Exception {
        JarInfo info = new JarInfo();
        try (ZipFile zip = new ZipFile(jar)) {
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                String name = entries.nextElement().getName();
                String lower = name.toLowerCase();
                if (lower.endsWith(".guard")
                        || ((lower.startsWith("assets/") || lower.startsWith("lib/"))
                        && lower.endsWith(".so"))) {
                    if (info.guardedEntry == null) info.guardedEntry = name;
                }
                if (lower.matches("classes\\d*\\.dex")) info.hasDex = true;
                if (lower.endsWith(".class")) info.hasClass = true;
            }
        }
        return info;
    }

    private static File ensureClassJar(File jar, String classJarFile) throws Exception {
        File target;
        if (classJarFile != null && !classJarFile.isEmpty()) {
            target = new File(classJarFile);
        } else {
            String hash = md5(jar.getCanonicalPath() + "|" + jar.length() + "|" + jar.lastModified());
            target = new File(com.github.catvod.utils.Path.cache(), "jarhost-" + hash + ".jar");
        }
        if (target.isFile() && target.length() > 0) return target;

        Object lock = JAR_LOCKS.computeIfAbsent(target.getCanonicalPath(), k -> new Object());
        synchronized (lock) {
            if (target.isFile() && target.length() > 0) return target;
            File parent = target.getAbsoluteFile().getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            Path tmp = Files.createTempFile(parent.toPath(), "jarhost-", ".tmp.jar");
            try {
                System.err.println("[JarHost] converting dex -> class jar: " + jar.getName());
                Dex2jar.from(jar).to(tmp);
                if (!Files.exists(tmp) || Files.size(tmp) == 0) {
                    throw new IllegalStateException("dex 转换产物为空: " + jar.getName());
                }
                try {
                    Files.move(tmp, target.toPath(),
                            StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
                } catch (Throwable atomicFailed) {
                    Files.move(tmp, target.toPath(), StandardCopyOption.REPLACE_EXISTING);
                }
            } finally {
                Files.deleteIfExists(tmp);
            }
        }
        return target;
    }

    // ------------------------------------------------------------------ call

    private static String doCall(JSONObject request) throws Exception {
        Site site = requireSite(request);
        String method = request.optString("method", "");
        JSONArray argsRaw = request.optJSONArray("args");
        final JSONArray args = argsRaw == null ? new JSONArray() : argsRaw;
        String proxyUrl = request.optString("proxyUrl", "");
        if (!proxyUrl.isEmpty()) site.proxyUrl = proxyUrl;

        Object result = invokeSpider(site, () -> {
            switch (method) {
                case "homeContent": {
                    boolean filter = args.length() > 0 && args.optBoolean(0, true);
                    Method m = site.spiderClass.getMethod("homeContent", boolean.class);
                    return m.invoke(site.spider, filter);
                }
                case "homeVideoContent": {
                    Method m = site.spiderClass.getMethod("homeVideoContent");
                    return m.invoke(site.spider);
                }
                case "categoryContent": {
                    String tid = args.optString(0, "");
                    String pg = args.length() > 1 ? String.valueOf(args.opt(1)) : "1";
                    boolean filter = args.length() > 2 && args.optBoolean(2, true);
                    HashMap<String, String> extend = new HashMap<>();
                    JSONObject extendJson = args.optJSONObject(3);
                    if (extendJson != null) {
                        Iterator<String> keys = extendJson.keys();
                        while (keys.hasNext()) {
                            String key = keys.next();
                            Object value = extendJson.opt(key);
                            extend.put(key, value == null || value == JSONObject.NULL
                                    ? "" : String.valueOf(value));
                        }
                    }
                    Method m = site.spiderClass.getMethod("categoryContent",
                            String.class, String.class, boolean.class, HashMap.class);
                    return m.invoke(site.spider, tid, pg, filter, extend);
                }
                case "detailContent": {
                    Method m = site.spiderClass.getMethod("detailContent", List.class);
                    return m.invoke(site.spider, toStringList(args.opt(0)));
                }
                case "searchContent": {
                    String key = args.optString(0, "");
                    boolean quick = args.length() > 1 && args.optBoolean(1, false);
                    String pg = args.length() > 2 ? String.valueOf(args.opt(2)) : "1";
                    try {
                        // 三参优先；基类三参默认委托两参，只重写两参的蜘蛛也能走通
                        Method m = site.spiderClass.getMethod("searchContent",
                                String.class, boolean.class, String.class);
                        return m.invoke(site.spider, key, quick, pg);
                    } catch (NoSuchMethodException e) {
                        Method m = site.spiderClass.getMethod("searchContent",
                                String.class, boolean.class);
                        return m.invoke(site.spider, key, quick);
                    }
                }
                case "playerContent": {
                    String flag = args.optString(0, "");
                    String id = args.length() > 1 ? String.valueOf(args.opt(1)) : "";
                    Method m = site.spiderClass.getMethod("playerContent",
                            String.class, String.class, List.class);
                    return m.invoke(site.spider, flag, id, toStringList(args.opt(2)));
                }
                case "action": {
                    Object raw = args.opt(0);
                    String action = raw == null || raw == JSONObject.NULL ? "" : String.valueOf(raw);
                    Method m = site.spiderClass.getMethod("action", String.class);
                    return m.invoke(site.spider, action);
                }
                default:
                    throw new IllegalArgumentException("unknown method: " + method);
            }
        });
        return result == null ? "" : String.valueOf(result);
    }

    // ----------------------------------------------------------------- proxy

    private static String doProxy(JSONObject request) throws Exception {
        Site site = requireSite(request);
        Map<String, String> params = new HashMap<>();
        JSONObject paramsJson = request.optJSONObject("params");
        if (paramsJson == null) {
            JSONArray args = request.optJSONArray("args");
            if (args != null) paramsJson = args.optJSONObject(0);
        }
        if (paramsJson != null) {
            Iterator<String> keys = paramsJson.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                Object value = paramsJson.opt(key);
                params.put(key, value == null || value == JSONObject.NULL
                        ? "" : String.valueOf(value));
            }
        }
        String proxyUrl = request.optString("proxyUrl", "");
        if (!proxyUrl.isEmpty()) site.proxyUrl = proxyUrl;

        Object result = invokeSpider(site, () -> {
            // 实例方法与静态方法同签名时 getMethod 都能拿到；实例返回 null 再找静态
            Method m = findProxyMethod(site.spiderClass, false);
            Object value = m != null ? m.invoke(site.spider, params) : null;
            if (value == null) {
                Method staticMethod = findProxyMethod(site.spiderClass, true);
                if (staticMethod != null && staticMethod != m) {
                    value = staticMethod.invoke(null, params);
                }
            }
            return value;
        });

        if (result == null) {
            throw new IllegalStateException("蜘蛛 proxy 返回 null");
        }
        if (!(result instanceof Object[])) {
            throw new IllegalStateException("蜘蛛 proxy 返回类型不对: " + result.getClass().getName());
        }
        Object[] parts = (Object[]) result;
        int code = parts.length > 0 && parts[0] instanceof Number
                ? ((Number) parts[0]).intValue() : 200;
        String type = parts.length > 1 && parts[1] != null
                ? String.valueOf(parts[1]) : "text/plain";
        Object body = parts.length > 2 ? parts[2] : "";

        JSONArray out = new JSONArray();
        out.put(code);
        out.put(type);
        if (body instanceof byte[]) {
            byte[] bytes = (byte[]) body;
            String text = decodeUtf8Strict(bytes);
            if (text != null) {
                out.put(text);
            } else {
                // 二进制 body：base64 + 第 4 元素标记，JS 侧据此解码
                out.put(Base64.getEncoder().encodeToString(bytes));
                out.put("base64");
            }
        } else if (body instanceof InputStream) {
            byte[] bytes = readAll((InputStream) body);
            String text = decodeUtf8Strict(bytes);
            if (text != null) {
                out.put(text);
            } else {
                out.put(Base64.getEncoder().encodeToString(bytes));
                out.put("base64");
            }
        } else {
            out.put(body == null ? "" : String.valueOf(body));
        }
        return out.toString();
    }

    private static Method findProxyMethod(Class<?> cls, boolean wantStatic) {
        for (Class<?> c = cls; c != null; c = c.getSuperclass()) {
            try {
                Method m = c.getDeclaredMethod("proxy", Map.class);
                if (Modifier.isStatic(m.getModifiers()) == wantStatic) {
                    m.setAccessible(true);
                    return m;
                }
            } catch (NoSuchMethodException ignored) {
            }
        }
        return null;
    }

    // ---------------------------------------------------------------- helpers

    private interface SpiderCall {
        Object run() throws Exception;
    }

    private static Object invokeSpider(Site site, SpiderCall call) throws Exception {
        Proxy.setProxyUrl(site.proxyUrl);
        ClassLoader oldTccl = Thread.currentThread().getContextClassLoader();
        Thread.currentThread().setContextClassLoader(site.loader);
        try {
            // 每次调用前校验：Init.context() 仍为 null 就重新注入，
            // 避免别的站/别的 jar 把单例上下文冲掉后整站空指针。
            ensureInitContext(site.initClass);
            return call.run();
        } catch (InvocationTargetException e) {
            throw new Exception(rootMessage(e));
        } finally {
            Thread.currentThread().setContextClassLoader(oldTccl);
            Proxy.clearProxyUrl();
        }
    }

    // ------------------------------------------------------- Init 上下文注入

    private static Class<?> injectInitContext(ClassLoader loader, Context context) {
        Class<?> initClass;
        try {
            initClass = Class.forName("com.github.catvod.spider.Init", true, loader);
        } catch (Throwable e) {
            // 没有 Init 类的 jar 不受影响
            return null;
        }
        injectInitContext(initClass, context);
        return initClass;
    }

    private static void ensureInitContext(Class<?> initClass) {
        if (initClass == null) return;
        boolean hasAccessor = false;
        for (Method m : allMethods(initClass)) {
            if (Modifier.isStatic(m.getModifiers()) && m.getParameterCount() == 0
                    && (m.getName().equals("context") || m.getName().equals("getContext"))) {
                hasAccessor = true;
                break;
            }
        }
        if (hasAccessor && readInitContext(initClass) == null) {
            injectInitContext(initClass, ActivityThread.currentApplication());
        }
    }

    private static void injectInitContext(Class<?> initClass, Context context) {
        boolean invoked = invokeInitMethod(initClass, context);
        // Init.init 可能在给 app/context 赋值前就因桌面环境抛错
        // （旧版把异常吞掉，于是 Init.context() 一直是 null），
        // 这里不依赖它成功：静态字段 + 单例实例字段都强制写一遍。
        int written = setContextFields(initClass, null, context, true);
        Object singleton = findInitSingleton(initClass);
        if (singleton != null) {
            written += setContextFields(initClass, singleton, context, false);
        }
        Object current = readInitContext(initClass);
        System.err.println("[JarHost] Init context injected invoked=" + invoked
                + " fields=" + written + " context=" + (current != null));
        if (current == null) {
            System.err.println("[JarHost] WARNING Init.context() still null for "
                    + initClass.getName());
        }
    }

    /** 调蜘蛛包自己的 Init.init(Context[, ...]) 等静态入口，失败只记日志。 */
    private static boolean invokeInitMethod(Class<?> initClass, Context context) {
        List<Method> candidates = new ArrayList<>();
        for (Method m : allMethods(initClass)) {
            if (!Modifier.isStatic(m.getModifiers())) continue;
            String name = m.getName();
            if (!name.equals("init") && !name.equals("setContext")
                    && !name.equals("setApplication")) continue;
            Class<?>[] params = m.getParameterTypes();
            if (params.length == 0 || !params[0].isAssignableFrom(context.getClass())) continue;
            candidates.add(m);
        }
        // 参数最少的优先（标准形态就是 init(Context) 一个参数）
        candidates.sort((a, b) -> Integer.compare(
                a.getParameterCount(), b.getParameterCount()));
        for (Method m : candidates) {
            try {
                Class<?>[] params = m.getParameterTypes();
                Object[] args = new Object[params.length];
                args[0] = context;
                for (int i = 1; i < params.length; i++) args[i] = defaultValue(params[i]);
                m.setAccessible(true);
                m.invoke(null, args);
                return true;
            } catch (Throwable e) {
                System.err.println("[JarHost] Init." + m.getName() + " failed: "
                        + rootMessage(e));
            }
        }
        return false;
    }

    private static Object defaultValue(Class<?> type) {
        if (type == String.class) return "";
        if (type == boolean.class) return false;
        if (type == int.class || type == short.class || type == byte.class) return 0;
        if (type == long.class) return 0L;
        if (type == float.class) return 0f;
        if (type == double.class) return 0d;
        if (type == char.class) return '\0';
        return null;
    }

    /** 把 context 写进 Init 的静态/实例 Context、Application 字段。 */
    private static int setContextFields(Class<?> initClass, Object target,
                                        Context context, boolean wantStatic) {
        int written = 0;
        for (Class<?> c = initClass; c != null && c != Object.class; c = c.getSuperclass()) {
            for (Field field : c.getDeclaredFields()) {
                if (Modifier.isStatic(field.getModifiers()) != wantStatic) continue;
                Class<?> type = field.getType();
                if (!type.isAssignableFrom(context.getClass())) continue;
                String name = field.getName().toLowerCase();
                boolean knownType = type == Context.class || type == Application.class;
                boolean knownName = name.contains("context") || name.equals("app")
                        || name.contains("application");
                if (!knownType && !knownName) continue;
                try {
                    field.setAccessible(true);
                    field.set(target, context);
                    written++;
                } catch (Throwable e) {
                    System.err.println("[JarHost] set Init field " + field.getName()
                            + " failed: " + rootMessage(e));
                }
            }
        }
        return written;
    }

    /** 找 Init 单例：get()/getInstance() 或 INSTANCE 字段（含内部 Loader 类）。 */
    private static Object findInitSingleton(Class<?> initClass) {
        for (Method m : allMethods(initClass)) {
            if (!Modifier.isStatic(m.getModifiers()) || m.getParameterCount() != 0) continue;
            String name = m.getName();
            if (!name.equals("get") && !name.equals("getInstance")
                    && !name.equals("instance")) continue;
            if (!initClass.isAssignableFrom(m.getReturnType())) continue;
            try {
                m.setAccessible(true);
                Object value = m.invoke(null);
                if (value != null) return value;
            } catch (Throwable e) {
                System.err.println("[JarHost] Init." + name + "() failed: "
                        + rootMessage(e));
            }
        }
        List<Class<?>> holders = new ArrayList<>();
        holders.add(initClass);
        for (Class<?> nested : initClass.getDeclaredClasses()) holders.add(nested);
        for (Class<?> holder : holders) {
            for (Field field : holder.getDeclaredFields()) {
                if (!Modifier.isStatic(field.getModifiers())) continue;
                if (!initClass.isAssignableFrom(field.getType())) continue;
                try {
                    field.setAccessible(true);
                    Object value = field.get(null);
                    if (value == null && !Modifier.isFinal(field.getModifiers())) {
                        value = initClass.getDeclaredConstructor().newInstance();
                        field.set(null, value);
                    }
                    if (value != null) return value;
                } catch (Throwable e) {
                    System.err.println("[JarHost] Init singleton field " + field.getName()
                            + " failed: " + rootMessage(e));
                }
            }
        }
        return null;
    }

    private static Object readInitContext(Class<?> initClass) {
        for (Method m : allMethods(initClass)) {
            if (!Modifier.isStatic(m.getModifiers()) || m.getParameterCount() != 0) continue;
            String name = m.getName();
            if (!name.equals("context") && !name.equals("getContext")) continue;
            try {
                m.setAccessible(true);
                return m.invoke(null);
            } catch (Throwable e) {
                return null;
            }
        }
        return null;
    }

    private static List<Method> allMethods(Class<?> cls) {
        Map<String, Method> bySignature = new HashMap<>();
        for (Class<?> c = cls; c != null && c != Object.class; c = c.getSuperclass()) {
            for (Method m : c.getDeclaredMethods()) {
                StringBuilder sig = new StringBuilder(m.getName());
                for (Class<?> p : m.getParameterTypes()) sig.append('/').append(p.getName());
                bySignature.putIfAbsent(sig.toString(), m);
            }
        }
        return new ArrayList<>(bySignature.values());
    }

    private static Site requireSite(JSONObject request) {
        String siteKey = request.optString("siteKey", "");
        Site site = SITES.get(siteKey);
        if (site == null) {
            throw new IllegalStateException("site not initialized: " + siteKey);
        }
        return site;
    }

    private static void setField(Class<?> cls, Object target, String name, Object value) {
        for (Class<?> c = cls; c != null; c = c.getSuperclass()) {
            try {
                Field field = c.getDeclaredField(name);
                field.setAccessible(true);
                field.set(target, value);
                return;
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable e) {
                System.err.println("[JarHost] set field " + name + " failed: " + e);
                return;
            }
        }
    }

    private static List<String> toStringList(Object raw) {
        List<String> list = new ArrayList<>();
        if (raw instanceof JSONArray) {
            JSONArray array = (JSONArray) raw;
            for (int i = 0; i < array.length(); i++) {
                Object value = array.opt(i);
                list.add(value == null || value == JSONObject.NULL ? "" : String.valueOf(value));
            }
        } else if (raw != null && raw != JSONObject.NULL) {
            list.add(String.valueOf(raw));
        }
        return list;
    }

    private static byte[] readAll(InputStream in) throws Exception {
        try (InputStream stream = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = stream.read(buf)) != -1) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private static String decodeUtf8Strict(byte[] bytes) {
        try {
            return StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString();
        } catch (CharacterCodingException e) {
            return null;
        }
    }

    private static String md5(String text) throws Exception {
        byte[] digest = MessageDigest.getInstance("MD5")
                .digest(text.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    private static String rootMessage(Throwable e) {
        Throwable cause = e;
        while (cause.getCause() != null
                && (cause instanceof InvocationTargetException
                || cause.getCause() != cause)) {
            if (cause instanceof InvocationTargetException) {
                cause = cause.getCause();
            } else if (cause.getMessage() != null
                    && cause.getMessage().equals(String.valueOf(cause.getCause()))) {
                cause = cause.getCause();
            } else {
                break;
            }
        }
        String message = cause.getMessage();
        return cause.getClass().getSimpleName()
                + (message == null || message.isEmpty() ? "" : ": " + message);
    }

    private static void respondOk(JSONObject request, String result) {
        JSONObject response = new JSONObject();
        if (request.has("id")) response.put("id", request.opt("id"));
        response.put("ok", true);
        response.put("result", result == null ? "" : result);
        writeLine(response);
    }

    private static void respondError(JSONObject request, String error, boolean guarded) {
        JSONObject response = new JSONObject();
        if (request.has("id")) response.put("id", request.opt("id"));
        response.put("ok", false);
        response.put("error", error == null ? "unknown error" : error);
        response.put("guarded", guarded);
        writeLine(response);
    }

    private static void writeLine(JSONObject response) {
        PrintStream out = System.out;
        synchronized (out) {
            out.println(response.toString());
            out.flush();
        }
    }
}
