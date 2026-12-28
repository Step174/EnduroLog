#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
EnduroLog APK builder (manual Android SDK pipeline, standard library only).

Flow: aapt2 compile -> aapt2 link -> javac -> d8 -> assemble (dex+assets) ->
zipalign -> apksigner (v1+v2+v3) -> verify.

Auto-detects the Android SDK and a real JDK (Android Studio JBR) on Windows.
Usage: python build_apk.py
"""
import os
import sys
import glob
import shutil
import zipfile
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SDK = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or r"C:\Users\Step\AppData\Local\Android\Sdk"
BUILD = os.path.join(ROOT, "build")
OUT_DIR = os.path.join(ROOT, "dist")
APK_NAME = "EnduroLog_v1.2.14-beta.apk"
KS = os.path.join(ROOT, "keystore", "endurolog.keystore")
KS_ALIAS = "endurolog"
KS_PASS = "endurolog123"
MIN_API = "29"


def find_first(pattern):
    hits = glob.glob(pattern)
    return hits[0] if hits else None


def detect_build_tools():
    bt_root = os.path.join(SDK, "build-tools")
    vers = sorted(os.listdir(bt_root)) if os.path.isdir(bt_root) else []
    for v in reversed(vers):
        if os.path.isfile(os.path.join(bt_root, v, "aapt2.exe")):
            return os.path.join(bt_root, v)
    return None


def detect_platform():
    p_root = os.path.join(SDK, "platforms")
    names = sorted(os.listdir(p_root)) if os.path.isdir(p_root) else []
    # prefer android-34, else the highest available
    for want in ("android-34", "android-35", "android-36"):
        for n in names:
            if n == want and os.path.isfile(os.path.join(p_root, n, "android.jar")):
                return os.path.join(p_root, n, "android.jar")
    for n in reversed(names):
        j = os.path.join(p_root, n, "android.jar")
        if os.path.isfile(j):
            return j
    return None


def detect_java_home():
    # JAVA_HOME from env
    jh = os.environ.get("JAVA_HOME")
    if jh and os.path.isfile(os.path.join(jh, "bin", "javac.exe")):
        return jh
    # Android Studio bundled JBR
    for cand in [
        r"C:\Program Files\Android\Android Studio\jbr",
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Android Studio\jbr"),
        r"C:\Program Files\Android\Android Studio1\jbr",
    ]:
        if os.path.isfile(os.path.join(cand, "bin", "javac.exe")):
            return cand
    # any JDK on disk
    hit = find_first(r"C:\Program Files\*\bin\javac.exe") or find_first(r"C:\Program Files\Eclipse Adoptium\*\bin\javac.exe")
    return os.path.dirname(os.path.dirname(hit)) if hit else None


def run(cmd, env=None, cwd=ROOT):
    if cmd and cmd[0].lower().endswith(".bat"):
        cmd = ["cmd", "/c"] + cmd
    print("  $ " + " ".join(cmd))
    p = subprocess.run(cmd, env=env, cwd=cwd)
    if p.returncode != 0:
        raise SystemExit("Command failed (exit %d): %s" % (p.returncode, " ".join(cmd)))
    return p


def main():
    bt = detect_build_tools()
    platform_jar = detect_platform()
    java_home = detect_java_home()
    print("Project root :", ROOT)
    print("SDK          :", SDK)
    print("build-tools  :", bt)
    print("android.jar  :", platform_jar)
    print("JAVA_HOME    :", java_home)
    if not (os.path.isdir(SDK) and bt and platform_jar and java_home and os.path.isfile(KS)):
        missing = [k for k, v in {"SDK": SDK, "build-tools": bt, "android.jar": platform_jar, "JAVA_HOME": java_home, "keystore": KS}.items() if not v]
        raise SystemExit("Missing build prerequisites: " + ", ".join(missing))

    aapt2 = os.path.join(bt, "aapt2.exe")
    d8 = os.path.join(bt, "d8.bat")
    zipalign = os.path.join(bt, "zipalign.exe")
    apksigner = os.path.join(bt, "apksigner.bat")
    javac = os.path.join(java_home, "bin", "javac.exe")

    env = dict(os.environ)
    env["JAVA_HOME"] = java_home
    env["PATH"] = os.path.join(java_home, "bin") + os.pathsep + bt + os.pathsep + env.get("PATH", "")

    if os.path.isdir(BUILD):
        shutil.rmtree(BUILD)
    os.makedirs(os.path.join(BUILD, "gen"))
    os.makedirs(os.path.join(BUILD, "obj"))
    os.makedirs(os.path.join(BUILD, "dex"))
    os.makedirs(OUT_DIR, exist_ok=True)

    print("\n[1/7] aapt2 compile resources")
    run([aapt2, "compile", "--dir", os.path.join(ROOT, "res"), "-o", os.path.join(BUILD, "res.zip")], env)

    print("\n[2/7] aapt2 link")
    base_apk = os.path.join(BUILD, "base.apk")
    run([aapt2, "link", "-o", base_apk, "-I", platform_jar,
         "--manifest", os.path.join(ROOT, "AndroidManifest.xml"),
         "--java", os.path.join(BUILD, "gen"),
         "--auto-add-overlay", os.path.join(BUILD, "res.zip")], env)

    print("\n[3/7] javac")
    rjava = glob.glob(os.path.join(BUILD, "gen", "**", "*.java"), recursive=True)
    srcs = glob.glob(os.path.join(ROOT, "src", "**", "*.java"), recursive=True)
    sources = rjava + srcs
    compiled = False
    for level in ("8", "11", "17"):
        cmd = [javac, "-encoding", "UTF-8", "-source", level, "-target", level,
               "-classpath", platform_jar, "-d", os.path.join(BUILD, "obj")] + sources
        print("  trying -source/-target", level)
        p = subprocess.run(cmd, env=env, cwd=ROOT)
        if p.returncode == 0:
            compiled = True
            break
    if not compiled:
        raise SystemExit("javac failed for all source levels")

    print("\n[4/7] d8 (dex)")
    classes = glob.glob(os.path.join(BUILD, "obj", "**", "*.class"), recursive=True)
    run([d8, "--lib", platform_jar, "--release", "--min-api", MIN_API,
         "--output", os.path.join(BUILD, "dex")] + classes, env)

    print("\n[5/7] assemble APK (dex + assets)")
    unsigned = os.path.join(BUILD, "unsigned.apk")
    shutil.copyfile(base_apk, unsigned)
    dex = os.path.join(BUILD, "dex", "classes.dex")
    if not os.path.isfile(dex):
        raise SystemExit("classes.dex not produced")
    with zipfile.ZipFile(unsigned, "a", zipfile.ZIP_DEFLATED) as z:
        z.write(dex, "classes.dex")
        assets_dir = os.path.join(ROOT, "assets")
        for f in glob.glob(os.path.join(assets_dir, "**", "*"), recursive=True):
            if os.path.isfile(f):
                arc = "assets/" + os.path.relpath(f, assets_dir).replace("\\", "/")
                z.write(f, arc)

    print("\n[6/7] zipalign")
    aligned = os.path.join(BUILD, "aligned.apk")
    run([zipalign, "-p", "-f", "4", unsigned, aligned], env)

    print("\n[7/7] apksigner (v1+v2+v3)")
    final = os.path.join(OUT_DIR, APK_NAME)
    if os.path.isfile(final):
        os.remove(final)
    run([apksigner, "sign", "--ks", KS, "--ks-key-alias", KS_ALIAS,
         "--ks-pass", "pass:" + KS_PASS, "--key-pass", "pass:" + KS_PASS,
         "--v1-signing-enabled", "true", "--v2-signing-enabled", "true", "--v3-signing-enabled", "true",
         "--out", final, aligned], env)
    run([apksigner, "verify", "--print-certs", final], env)

    # Auto-publish to the Wi-Fi distribution folder (releases/) so the freshly
    # signed APK is immediately served by serve_apk.py (HTTP 8080 + FTP 2121).
    rel_dir = os.path.join(ROOT, "releases")
    try:
        os.makedirs(rel_dir, exist_ok=True)
        published = os.path.join(rel_dir, APK_NAME)
        shutil.copyfile(final, published)
        print("Published to releases/ for download:", published)
    except Exception as e:
        print("WARNING: could not copy APK into releases/:", e)

    size = os.path.getsize(final)
    print("\nBUILD OK")
    print("APK:", final, "(%d bytes)" % size)


if __name__ == "__main__":
    main()
