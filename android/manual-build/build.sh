#!/bin/bash
# Manual APK pipeline for Maker Place (universal BOOX + phone shell).
# Sandbox Gradle workers can't use loopback TCP here, so the APK is
# assembled with CLI tools directly.
# The Gradle files in ../ remain the source of truth for Android Studio.
# Usage: build.sh [versionCode] [versionName]
set -e
VC=${1:-1}; VN=${2:-0.1.0}
AND=~/workspace/Maker-Place/android
WEB=~/workspace/Maker-Place
MB=$AND/manual-build
BT=~/android-sdk/build-tools/34.0.0
AJ=~/android-sdk/platforms/android-34/android.jar
KOTLINC=~/workspace/tools-kotlin/kotlinc/bin/kotlinc
STDLIB=~/workspace/tools-kotlin/kotlinc/lib/kotlin-stdlib.jar
export JAVA_HOME=${JAVA_HOME:-$HOME/workspace/tools-jdk}
export PATH="$JAVA_HOME/bin:$PATH"

# 0. Stage the web app into assets/www (copied at build time, never
#    hand-duplicated into the source tree).
rm -rf $MB/assets
mkdir -p $MB/assets/www
cp $WEB/index.html $WEB/style.css $WEB/manifest.webmanifest $MB/assets/www/
cp -r $WEB/js $WEB/vendor $WEB/icons $MB/assets/www/

# 1. Resources + assets
rm -rf $MB/res-compiled $MB/gen $MB/classes $MB/dex
mkdir -p $MB/res-compiled $MB/gen $MB/classes $MB/dex
$BT/aapt2 compile --dir $AND/app/src/main/res -o $MB/res-compiled/app.zip
# Gradle injects the package from the namespace; aapt2 needs it inline.
sed 's/<manifest /<manifest package="app.makerplace.boox" /' \
  $AND/app/src/main/AndroidManifest.xml > $MB/AndroidManifest.xml
$BT/aapt2 link -o $MB/base.apk -I $AJ --manifest $MB/AndroidManifest.xml \
  -A $MB/assets \
  --java $MB/gen --min-sdk-version 29 --target-sdk-version 34 \
  --version-code $VC --version-name $VN $MB/res-compiled/app.zip

# 2. Compile Kotlin (app sources against android.jar + SDK/dependency jars).
#    The toolchain's own kotlin-stdlib is dexed below; never dex a second copy.
LIBS_JARS=$(ls $MB/libs/*.jar 2>/dev/null | grep -v 'kotlin-stdlib' || true)
LIBS_CP=$(echo "$LIBS_JARS" | tr '\n' ':' | sed 's/:$//')
find $AND/app/src/main/java -name "*.kt" > $MB/sources.txt
if [ -n "$LIBS_CP" ]; then CP="$AJ:$LIBS_CP"; else CP="$AJ"; fi
# aapt2 generated R.java into gen/; kotlinc needs it on the source
# path to resolve R.* (widget layout/ids), and javac emits its class
# (kotlinc reads Java sources but does not compile them to bytecode).
GEN_JAVA=$(find $MB/gen -name "*.java")
$KOTLINC -Xmetadata-version=1.9.0 -cp "$CP" -d $MB/classes @$MB/sources.txt $GEN_JAVA
javac -encoding UTF-8 -cp "$AJ" -d $MB/classes $GEN_JAVA

# 3. Dex (app classes + Kotlin stdlib + SDK/dependency jars).
#    The Onyx SDK 1.5.9 jars are Java 17 bytecode; build-tools 34's d8
#    (R8 8.2) NPEs on them, so dex with the newer R8 in tools/ when present
#    (com.android.tools:r8:8.7.18 from Google Maven, fetched Dec 11, 2026).
cd $MB/classes && zip -qr $MB/app-classes.jar . && cd $MB
if [ -f $MB/tools/r8-8.7.18.jar ]; then
  java -cp $MB/tools/r8-8.7.18.jar com.android.tools.r8.D8 \
    --release --min-api 29 --lib $AJ --output $MB/dex \
    $MB/app-classes.jar $STDLIB $LIBS_JARS
else
  $BT/d8 --release --min-api 29 --lib $AJ --output $MB/dex \
    $MB/app-classes.jar $STDLIB $LIBS_JARS
fi

# 4. Package, align, sign. The keystore and its password live only in this
#    folder (gitignored); the same key signs every version so updates
#    install over the top.
if [ ! -f $MB/makerplace-boox.keystore ]; then
  PW=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 24)
  printf 'storePassword=%s\nkeyPassword=%s\nkeyAlias=makerplace\n' "$PW" "$PW" \
    > $MB/keystore.properties
  chmod 600 $MB/keystore.properties
  keytool -genkeypair -keystore $MB/makerplace-boox.keystore -alias makerplace \
    -keyalg RSA -keysize 2048 -validity 10950 \
    -storepass "$PW" -keypass "$PW" -dname "CN=Maker Place" >/dev/null 2>&1
fi
STORE_PW=$(sed -n 's/^storePassword=//p' $MB/keystore.properties)
KEY_PW=$(sed -n 's/^keyPassword=//p' $MB/keystore.properties)
cp $MB/base.apk $MB/unsigned.apk
cd $MB/dex && zip -q $MB/unsigned.apk classes*.dex && cd ~
# Native libraries from SDK AARs, if any were staged under libs/jni/<abi>/.
if [ -d $MB/libs/jni ]; then
  # Pack as lib/<abi>/*.so (APK layout), stored uncompressed for mmap.
  rm -rf $MB/libstage && mkdir -p $MB/libstage
  cp -r $MB/libs/jni $MB/libstage/lib
  (cd $MB/libstage && zip -q -0 -r $MB/unsigned.apk lib)
fi
$BT/zipalign -p -f 4 $MB/unsigned.apk $MB/aligned.apk
OUT=$AND/Maker-Place-v$VN.apk
$BT/apksigner sign --ks $MB/makerplace-boox.keystore --ks-pass pass:$STORE_PW \
  --key-pass pass:$KEY_PW --out $OUT $MB/aligned.apk
$BT/apksigner verify $OUT
echo "BUILT $OUT (versionCode $VC, versionName $VN)"
ls -la $OUT
