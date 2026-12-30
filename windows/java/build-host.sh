#!/usr/bin/env bash
# 编译 jar 爬虫宿主：host-src -> host.jar（同目录）。
# 用法：JAVA_HOME=/path/to/jdk ./build-host.sh
# 本地 Linux 与 CI（Git Bash）都能跑；产物 host.jar 不进仓库，CI 现场编译。
set -euo pipefail
cd "$(dirname "$0")"

if [ -n "${JAVA_HOME:-}" ]; then
  JAVAC="$JAVA_HOME/bin/javac"
  JAR="$JAVA_HOME/bin/jar"
  JAVA="$JAVA_HOME/bin/java"
else
  JAVAC="javac"
  JAR="jar"
  JAVA="java"
fi

# Windows Git Bash 下 classpath 分隔符是 ;
case "$(uname -s 2>/dev/null || echo unknown)" in
  MINGW*|MSYS*|CYGWIN*) SEP=';' ;;
  *) SEP=':' ;;
esac

CP=""
for dep in deps/*.jar; do
  CP="${CP:+$CP$SEP}$dep"
done

rm -rf host-classes
mkdir -p host-classes
find host-src -name '*.java' > host-classes/sources.txt
"$JAVAC" -encoding UTF-8 -cp "$CP" -d host-classes @host-classes/sources.txt
rm -f host-classes/sources.txt

# org.json getString 改安卓宽松语义（数字转字符串，金牌影视 vodId 数字报错），
# 补丁类进 host.jar 覆盖 deps 里的上游类；工具自带断言自检，失败构建停下。
mkdir -p host-classes/tools
"$JAVAC" -encoding UTF-8 -cp "$CP" -d host-classes/tools tools-src/orange/tools/PatchOrgJson.java
"$JAVA" -cp "host-classes/tools$SEP$CP" orange.tools.PatchOrgJson deps/json-20240303.jar host-classes
rm -rf host-classes/tools

printf 'Main-Class: orange.jarhost.JarHost\n' > host-classes/manifest.mf
"$JAR" cfm host.jar host-classes/manifest.mf -C host-classes .
rm -rf host-classes
echo "built host.jar"
