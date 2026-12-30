package orange.tools;

import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.InsnList;
import org.objectweb.asm.tree.InsnNode;
import org.objectweb.asm.tree.JumpInsnNode;
import org.objectweb.asm.tree.LabelNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;
import org.objectweb.asm.tree.TypeInsnNode;
import org.objectweb.asm.tree.VarInsnNode;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.jar.JarFile;
import java.util.zip.ZipEntry;

/**
 * 构建期工具：把 org.json 上游 jar 里 JSONObject/JSONArray 的 getString
 * 改成安卓系统 org.json 的宽松语义，产物写进 host.jar（classpath 在 deps 前，
 * 运行时覆盖上游类，其余 org.json API 原样保留）。
 *
 * 上游 getString 只接受 String，值是数字就抛
 * JSONException: JSONObject["vodId"] is not a string (class java.lang.Integer)。
 * 安卓版 getString 对非 String 值做 String.valueOf 转换，爬虫（金牌影视等）
 * 按安卓语义写，vodId 是数字 148825 时手机能跑、电脑版报错。照安卓改：
 *   Object o = get(key/index);
 *   return o instanceof String ? (String) o : String.valueOf(o);
 * get() 在键缺失/下标越界时本身抛 JSONException，行为不变。
 *
 * 用法：java -cp deps/*:tools-classes orange.tools.PatchOrgJson <json.jar> <输出classes目录>
 * 写完自检：加载打补丁后的类，断言数字/布尔 getString 转字符串成功，失败抛错让构建停下。
 */
public final class PatchOrgJson {
    private PatchOrgJson() {
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 2) {
            throw new IllegalArgumentException("usage: PatchOrgJson <json.jar> <outClassesDir>");
        }
        Path jsonJar = Path.of(args[0]);
        Path outDir = Path.of(args[1]);
        patch(jsonJar, outDir, "org/json/JSONObject", "(Ljava/lang/String;)Ljava/lang/String;",
                "get", "(Ljava/lang/String;)Ljava/lang/Object;", Opcodes.ALOAD);
        patch(jsonJar, outDir, "org/json/JSONArray", "(I)Ljava/lang/String;",
                "get", "(I)Ljava/lang/Object;", Opcodes.ILOAD);
        verify(jsonJar, outDir);
        System.out.println("org.json getString patched (Android-lenient) into " + outDir);
    }

    private static void patch(Path jsonJar, Path outDir, String owner, String getStringDesc,
                              String getName, String getDesc, int argLoad) throws Exception {
        byte[] original;
        try (JarFile jar = new JarFile(jsonJar.toFile())) {
            ZipEntry entry = jar.getEntry(owner + ".class");
            if (entry == null) {
                throw new IllegalStateException(jsonJar + " missing " + owner + ".class");
            }
            original = jar.getInputStream(entry).readAllBytes();
        }
        ClassNode node = new ClassNode();
        new ClassReader(original).accept(node, 0);
        int found = 0;
        for (MethodNode method : node.methods) {
            if (!method.name.equals("getString") || !method.desc.equals(getStringDesc)) {
                continue;
            }
            found++;
            InsnList body = new InsnList();
            LabelNode notString = new LabelNode();
            body.add(new VarInsnNode(Opcodes.ALOAD, 0));
            body.add(new VarInsnNode(argLoad, 1));
            body.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, owner, getName, getDesc, false));
            body.add(new VarInsnNode(Opcodes.ASTORE, 2));
            body.add(new VarInsnNode(Opcodes.ALOAD, 2));
            body.add(new TypeInsnNode(Opcodes.INSTANCEOF, "java/lang/String"));
            body.add(new JumpInsnNode(Opcodes.IFEQ, notString));
            body.add(new VarInsnNode(Opcodes.ALOAD, 2));
            body.add(new TypeInsnNode(Opcodes.CHECKCAST, "java/lang/String"));
            body.add(new InsnNode(Opcodes.ARETURN));
            body.add(notString);
            body.add(new VarInsnNode(Opcodes.ALOAD, 2));
            body.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "java/lang/String", "valueOf",
                    "(Ljava/lang/Object;)Ljava/lang/String;", false));
            body.add(new InsnNode(Opcodes.ARETURN));
            method.instructions = body;
            method.tryCatchBlocks.clear();
            method.localVariables = null;
            method.maxStack = 2;
            method.maxLocals = 3;
        }
        if (found != 1) {
            throw new IllegalStateException(owner + " getString" + getStringDesc
                    + " found " + found + " (expected 1), org.json dep changed?");
        }
        ClassWriter writer = new ClassWriter(ClassWriter.COMPUTE_FRAMES | ClassWriter.COMPUTE_MAXS);
        node.accept(writer);
        Path target = outDir.resolve(owner + ".class");
        Files.createDirectories(target.getParent());
        Files.write(target, writer.toByteArray());
    }

    /** 加载补丁类自检：数字 vodId、布尔、字符串、数组数字都应转成字符串。 */
    private static void verify(Path jsonJar, Path outDir) throws Exception {
        URL[] urls = {outDir.toUri().toURL(), jsonJar.toUri().toURL()};
        try (URLClassLoader loader = new URLClassLoader(urls, ClassLoader.getPlatformClassLoader())) {
            Class<?> jsonObject = Class.forName("org.json.JSONObject", true, loader);
            Constructor<?> objCtor = jsonObject.getConstructor(String.class);
            Method objGetString = jsonObject.getMethod("getString", String.class);
            Object obj = objCtor.newInstance("{\"vodId\":148825,\"ok\":true,\"name\":\"金牌\"}");
            assertEquals("148825", objGetString.invoke(obj, "vodId"), "JSONObject.getString(number)");
            assertEquals("true", objGetString.invoke(obj, "ok"), "JSONObject.getString(boolean)");
            assertEquals("金牌", objGetString.invoke(obj, "name"), "JSONObject.getString(string)");

            Class<?> jsonArray = Class.forName("org.json.JSONArray", true, loader);
            Object arr = jsonArray.getConstructor(String.class).newInstance("[148825,\"x\"]");
            Method arrGetString = jsonArray.getMethod("getString", int.class);
            assertEquals("148825", arrGetString.invoke(arr, 0), "JSONArray.getString(number)");
            assertEquals("x", arrGetString.invoke(arr, 1), "JSONArray.getString(string)");
        }
    }

    private static void assertEquals(String expected, Object actual, String what) {
        if (!expected.equals(actual)) {
            throw new IllegalStateException(what + " expected [" + expected + "] got [" + actual + "]");
        }
    }
}
