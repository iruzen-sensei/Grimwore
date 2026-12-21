#!/bin/bash
# Drive the desktop apk-host with a real keiyoushi extension end-to-end.
# Usage: run-host.sh <apk-file> <workdir>
set -e
APK="$1"; WORK="$2"; cd /home/z/my-project/hibiki
GRADLE_ARGS=""; [ -x /tmp/jdk21/bin/javac ] || GRADLE_ARGS="-PDO_NOT_BOOTSTRAP_JDK=1"
: > /tmp/host-run.log
JAVA_HOME=/tmp/jdk21 ./gradlew -p apk-host :installDist -q --no-daemon >> /tmp/host-run.log 2>&1
echo "build ok"
