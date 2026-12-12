#!/usr/bin/env bash
# Build the EmberChute Android app (release APK, signed with the Android debug key).
#
# Needs: Node.js 20+, JDK 21, and the Android SDK (ANDROID_HOME set, platform 36+ and build-tools installed).
# Optional environment:
#   EC_ENV=<file>      sourced first (a place to put PATH/ANDROID_HOME/JAVA_HOME for your machine)
#   BUILD_DIR=<dir>    disposable Capacitor build tree (default: app/.build)
#   ANDROID_USER_HOME  where the debug signing key lives (default ~/.android). Keep that key:
#                      Android only installs an update that is signed with the same key.
# Usage: ./build-android.sh [versionName]   -> dist/emberchute-<version>.apk
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
VER="${1:-0.3.0}"
[ -n "${EC_ENV:-}" ] && . "$EC_ENV"
P="${BUILD_DIR:-$SRC/.build}"
mkdir -p "$P"; cd "$P"
if [ ! -f package.json ]; then
  cat > package.json <<'J'
{ "name": "emberchute-app", "version": "1.0.0", "private": true,
  "dependencies": { "@capacitor/android": "^9.1.0", "@capacitor/cli": "^9.1.0", "@capacitor/core": "^9.1.0" } }
J
fi
[ -d node_modules/@capacitor/android ] || npm install --no-audit --no-fund
rm -rf www && cp -r "$SRC/www" www && cp "$SRC/capacitor.config.json" .
sed -i "s#@VER@#$VER#" www/app.js
[ -d android ] || npx cap add android
npx cap sync android
# Launcher / activity label follows capacitor.config.json appName (cap sync does not rewrite strings.xml)
NAME=$(python3 -c 'import json;print(json.load(open("capacitor.config.json"))["appName"])')
sed -i -E "s#(<string name=\"(app_name|title_activity_main)\">)[^<]*#\1$NAME#" android/app/src/main/res/values/strings.xml

M=android/app/src/main/AndroidManifest.xml
grep -q 'POST_NOTIFICATIONS' "$M" || sed -i 's#<uses-permission android:name="android.permission.INTERNET" />#&\n    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />\n    <uses-permission android:name="android.permission.WAKE_LOCK" />\n    <uses-permission android:name="android.permission.VIBRATE" />#' "$M"
grep -q 'CHANGE_WIFI_STATE' "$M" || sed -i 's#<uses-permission android:name="android.permission.INTERNET" />#&\n    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />\n    <uses-permission android:name="android.permission.CHANGE_NETWORK_STATE" />\n    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />\n    <uses-permission android:name="android.permission.CHANGE_WIFI_STATE" />#' "$M"
grep -q '.GrillService' "$M" || sed -i 's#</application>#    <service android:name=".GrillService" android:exported="false" android:foregroundServiceType="specialUse"><property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="Logs a barbecue cook from the grill on the local network and alerts when food is done" /></service>\n    </application>#' "$M"
grep -q 'usesCleartextTraffic' "$M" || sed -i 's#<application#<application android:usesCleartextTraffic="true"#' "$M"
G=android/app/build.gradle
grep -q 'abiFilters' "$G" || sed -i 's#^        testInstrumentationRunner#        ndk { abiFilters "arm64-v8a", "armeabi-v7a", "x86_64" }\n        testInstrumentationRunner#' "$G"
APPID=$(python3 -c 'import json;print(json.load(open("capacitor.config.json"))["appId"])')
J=android/app/src/main/java/$(echo "$APPID" | tr . /)
cp "$SRC"/android/*.java "$J/"
cp -r "$SRC"/android/res/. android/app/src/main/res/
CODE=$(date +%y%j%H%M)
sed -i -E "s/versionCode [0-9]+/versionCode $CODE/; s/versionName \"[^\"]*\"/versionName \"$VER\"/" "$G"
python3 "$SRC/icon/icons.py" "$SRC/icon-src.png" android/app/src/main/res
# Release build (not debuggable), signed with the same key as before so it installs over older versions.
# No minifying: Capacitor finds the plugin classes by name.
grep -q 'signingConfig signingConfigs.debug' "$G" || sed -i 's#minifyEnabled true#minifyEnabled false\n            signingConfig signingConfigs.debug#' "$G"
cd android && ./gradlew --no-daemon -q assembleRelease
mkdir -p "$SRC/dist"
cp app/build/outputs/apk/release/app-release.apk "$SRC/dist/emberchute-$VER.apk"
echo "built $SRC/dist/emberchute-$VER.apk (versionCode $CODE)"
