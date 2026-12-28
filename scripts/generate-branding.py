#!/usr/bin/env python3
"""Generate launcher branding assets from the RVX APK.

Source of truth: docs/rvx-apk/rvx-app-anddea-v21.45.90.apk
  - 21 revanced_launcher_* adaptive icons (bg/fg png per density,
    monochrome vector where the APK has one)
  - stock ic_launcher adaptive layers (original / youtube / custom
    presets; in the APK all three alias sets use ic_launcher)
Vertex Red / Vertex Black are recolours of the existing Vertex icon
(src-tauri/.../mipmap-xxxhdpi/ic_brand_vertex.png, captured before
the old 5-icon set is removed; falls back to the generated
vertex-red picker asset on re-runs).

Outputs (all committed, regenerate with: python3 scripts/generate-branding.py):
  src/renderer/mobile/assets/icons/<preset>.png   picker / splash art
  res/mipmap-anydpi-v26/ic_brand_<preset>{,_round}.xml  adaptive icon
  res/mipmap-<density>/ic_brand_<preset>{,_round,_background,_foreground}.png
  res/drawable/ic_brand_<preset>_monochrome.xml   (where available)
  res/drawable-xxxhdpi/splash_brand_<preset>.png  system splash icon
  res/drawable/splash_background_<preset>.xml     window background
  res/values/branding_themes.xml                  per-icon splash themes
  AndroidManifest.xml alias block (between branding markers)
  Branding.kt alias map

Aliases: 26 icons x 5 names x 2 splash modes (system splash /
splashless for the in-app splash animation) = 260, mirroring the
RVX APK's alias scheme. Default enabled: revancify-red + YouTube,
splashless (useAsSystemSplash defaults off).
"""
import colorsys
import io
import os
import re
import struct
import sys
import zipfile

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APK = os.path.join(ROOT, "docs/rvx-apk/rvx-app-anddea-v21.45.90.apk")
RES = os.path.join(ROOT, "src-tauri/gen/android/app/src/main/res")
MANIFEST = os.path.join(ROOT, "src-tauri/gen/android/app/src/main/AndroidManifest.xml")
BRANDING_KT = os.path.join(
    ROOT, "src-tauri/gen/android/app/src/main/java/net/youtube/desktop/Branding.kt")
PICKER_DIR = os.path.join(ROOT, "src/renderer/mobile/assets/icons")

# JS preset id -> APK adaptive-icon suffix (None = stock ic_launcher)
APK_PRESETS = [
    "afn-blue", "afn-red", "mmt", "mmt-blue", "mmt-green", "mmt-orange",
    "mmt-pink", "mmt-turquoise", "mmt-yellow", "revancify-blue",
    "revancify-red", "squid-game", "vanced-black", "vanced-light",
    "xisr-aurora", "xisr-evergreen", "xisr-special", "xisr-white",
    "xisr-winter", "xisr-yellow", "youtube-black",
]
STOCK_PRESETS = ["original", "youtube", "custom"]
VERTEX_PRESETS = ["vertex-red", "vertex-black"]
# Picker order matches settings.js ICON_PRESETS.
PRESETS = (["original"] + APK_PRESETS[:11] + APK_PRESETS[11:21][:0] +
           ["squid-game", "vanced-black", "vanced-light", "xisr-aurora",
            "xisr-evergreen", "xisr-special", "xisr-white", "xisr-winter",
            "xisr-yellow", "youtube", "youtube-black"] +
           VERTEX_PRESETS + ["custom"])
assert len(PRESETS) == 26 and len(set(PRESETS)) == 26, PRESETS

NAMES = [  # key, launcher label, PascalCase
    ("youtube", "YouTube", "Youtube"),
    ("revanced-extended", "ReVanced Extended", "RevancedExtended"),
    ("rvx", "RVX", "Rvx"),
    ("youtube-rvx", "YouTube RVX", "YoutubeRvx"),
    # Custom name text cannot be a launcher label (alias labels are
    # fixed in the manifest); the custom text shows in-app and the
    # launcher falls back to YouTube.
    ("custom", "YouTube", "Custom"),
]
DENSITIES = [("mdpi", 108, 48), ("hdpi", 162, 72), ("xhdpi", 216, 96),
             ("xxhdpi", 324, 144), ("xxxhdpi", 432, 192)]

# Stock ic_launcher layers in the APK (resource names
# adaptiveproduct_youtube_2024_q4_{background,foreground}_color_108;
# file names are obfuscated, density by pixel size 108..432).
STOCK_BG = {108: "res/b5J.png", 162: "res/LYP.png", 216: "res/lqg.png",
            324: "res/wDF.png", 432: "res/W_K.png"}
STOCK_FG = {108: "res/N5z.png", 162: "res/wI5.png", 216: "res/Eo-.png",
            324: "res/9Gt.png", 432: "res/_nh.png"}
STOCK_LEGACY = {48: "res/9wU.png", 72: "res/ynk.png", 96: "res/FSV.png",
                144: "res/RJS.png", 192: "res/o-_.png"}
STOCK_ROUND = {48: "res/zRY.png", 72: "res/8cS.png", 96: "res/wbD.png",
               144: "res/fOp.png", 192: "res/Gc2.png"}
STOCK_MONO = "res/o9F.xml"  # drawable/adaptive_monochrome_ic_youtube_launcher

z = zipfile.ZipFile(APK)


def apk_img(name):
    return Image.open(io.BytesIO(z.read(name))).convert("RGBA")


def under(preset):
    return preset.replace("-", "_")


def pascal(preset):
    return "".join(w.capitalize() for w in preset.split("-"))


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    mode = "wb" if isinstance(data, bytes) else "w"
    with open(path, mode) as f:
        f.write(data)


def save_png(im, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path, optimize=True)


# ---------- binary XML (monochrome vectors) ----------
def parse_strings(data, off):
    _, hs, size, sc, _, flags, ss, _ = struct.unpack_from("<HHIIIIII", data, off)
    offsets = [struct.unpack_from("<I", data, off + hs + 4 * i)[0]
               for i in range(sc)]
    utf8 = bool(flags & 0x100)
    out, base = [], off + ss
    for o in offsets:
        p = base + o
        if utf8:
            def readlen(p):
                b = data[p]
                return (((b & 0x7f) << 8) | data[p + 1], p + 2) if b & 0x80 \
                    else (b, p + 1)
            _, p = readlen(p)
            blen, p = readlen(p)
            out.append(data[p:p + blen].decode("utf-8", "replace"))
        else:
            ln = struct.unpack_from("<H", data, p)[0]
            p += 2
            if ln & 0x8000:
                ln = ((ln & 0x7fff) << 16) | struct.unpack_from("<H", data, p)[0]
                p += 2
            out.append(data[p:p + ln * 2].decode("utf-16-le", "replace"))
    return out


def parse_axml(data):
    strings, events, off = [], [], 8
    while off + 8 <= len(data):
        typ, hs, size = struct.unpack_from("<HHI", data, off)
        if size <= 0:
            break
        if typ == 0x0001:
            strings = parse_strings(data, off)
        elif typ == 0x0102:
            _, name = struct.unpack_from("<iI", data, off + 16)
            astart, asize, acount = struct.unpack_from("<HHH", data, off + 24)
            attrs = {}
            for i in range(acount):
                ao = off + 16 + astart + i * asize
                _, aname, _ = struct.unpack_from("<iIi", data, ao)
                _, _, vtype, vdata = struct.unpack_from("<HBBI", data, ao + 12)
                an = strings[aname]
                if vtype == 0x03:
                    val = strings[vdata]
                elif vtype == 0x04:
                    val = repr(struct.unpack("<f", struct.pack("<I", vdata))[0])
                elif vtype == 0x05:  # dimension; these vectors are 108dp
                    val = "108dp"
                elif vtype == 0x10:
                    val = str(vdata)
                elif vtype >= 0x1c:
                    val = "#%08x" % vdata
                else:
                    val = str(vdata)
                attrs[an] = val
            events.append((strings[name], attrs))
        off += size
    return events


def mono_vector_xml(apk_name):
    lines = ['<?xml version="1.0" encoding="utf-8"?>',
             '<!-- Extracted from the RVX APK monochrome adaptive layer. -->']
    for el, attrs in parse_axml(z.read(apk_name)):
        if el == "vector":
            lines.append(
                '<vector xmlns:android="http://schemas.android.com/apk/res/android"'
                ' android:width="108dp" android:height="108dp"'
                ' android:viewportWidth="%s" android:viewportHeight="%s">'
                % (attrs.get("viewportWidth", "108"),
                   attrs.get("viewportHeight", "108")))
        elif el == "path":
            parts = []
            for k in ("name", "fillColor", "fillAlpha", "fillType",
                      "strokeColor", "strokeWidth", "pathData"):
                if k not in attrs:
                    continue
                v = attrs[k]
                if k == "fillType":
                    v = "evenOdd" if v == "1" else "nonZero"
                parts.append('android:%s="%s"' % (k, v))
            lines.append("    <path %s />" % " ".join(parts))
    lines.append("</vector>")
    return "\n".join(lines) + "\n"


# ---------- vertex recolour ----------
def vertex_source():
    old = os.path.join(RES, "mipmap-xxxhdpi/ic_brand_vertex.png")
    if os.path.exists(old):
        return Image.open(old).convert("RGBA")
    # Re-run after the old set was removed: vertex-red picker art is
    # already the red recolour; derive black from it.
    return Image.open(os.path.join(PICKER_DIR, "vertex-red.png")).convert("RGBA")


def recolour_vertex(src, mode):
    im = src.copy()
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            if mode == "red":
                if s > 0.08:  # purple artwork -> red family
                    h = 0.985
                    s = min(1.0, s * 1.15)
                else:  # near-black background -> warm near-black
                    r, g, b = int(v * 255), int(v * 200), int(v * 210)
                    px[x, y] = (r, g, b, a)
                    continue
            else:  # black: desaturate, darken, keep play readable
                s = 0.0
                v = v * 0.72 if v > 0.25 else v * 0.8
            r, g, b = colorsys.hsv_to_rgb(h, s, v)
            px[x, y] = (int(r * 255), int(g * 255), int(b * 255), a)
    return im


def vertex_layers(art, size):
    """art is crop-style (bg + rounded rect). Split into adaptive
    bg (solid corner colour) + fg (artwork scaled into safe zone)."""
    corner = art.getpixel((2, 2))
    fg_src = art.copy()
    px = fg_src.load()
    for y in range(fg_src.height):
        for x in range(fg_src.width):
            r, g, b, a = px[x, y]
            dist = max(abs(r - corner[0]), abs(g - corner[1]),
                       abs(b - corner[2]))
            if dist < 14:
                px[x, y] = (r, g, b, 0)
            elif dist < 42:
                px[x, y] = (r, g, b, int(255 * (dist - 14) / 28))
    bg = Image.new("RGBA", (size, size), corner)
    inner = int(size * 72 / 108)
    fg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    fg.alpha_composite(fg_src.resize((inner, inner), Image.LANCZOS),
                       ((size - inner) // 2, (size - inner) // 2))
    return bg, fg


# ---------- shared image helpers ----------
def crop72(comp):
    w = comp.width
    m = int(w * 18 / 108)
    return comp.crop((m, m, w - m, w - m))


def rounded_mask(im, radius_frac=0.22):
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, im.width - 1, im.height - 1],
        radius=int(im.width * radius_frac), fill=255)
    out = im.copy()
    out.putalpha(mask)
    return out


def circle_mask(im):
    mask = Image.new("L", (im.width * 4, im.height * 4), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, mask.width - 1, mask.height - 1],
                                 fill=255)
    out = im.copy()
    out.putalpha(mask.resize(im.size, Image.LANCZOS))
    return out


def main():
    vertex_art = {p: recolour_vertex(vertex_source(),
                                     "red" if p == "vertex-red" else "black")
                  for p in VERTEX_PRESETS}
    mono = {}  # preset -> apk vector name
    for p in APK_PRESETS:
        name = "res/drawable/revanced_adaptive_monochrome_%s.xml" % under(p)
        if name in z.namelist():
            mono[p] = name
    for p in STOCK_PRESETS:
        mono[p] = STOCK_MONO

    for preset in PRESETS:
        u = under(preset)
        # layers per density: (bg, fg) images
        layers = {}
        for dname, lsize, legacy in DENSITIES:
            if preset in APK_PRESETS:
                bg = apk_img("res/mipmap-%s/revanced_adaptive_background_%s.png"
                             % (dname, u))
                fg = apk_img("res/mipmap-%s/revanced_adaptive_foreground_%s.png"
                             % (dname, u))
            elif preset in STOCK_PRESETS:
                bg, fg = apk_img(STOCK_BG[lsize]), apk_img(STOCK_FG[lsize])
            else:
                bg, fg = vertex_layers(vertex_art[preset], lsize)
            layers[dname] = (bg, fg)
            save_png(bg, os.path.join(
                RES, "mipmap-%s/ic_brand_%s_background.png" % (dname, u)))
            save_png(fg, os.path.join(
                RES, "mipmap-%s/ic_brand_%s_foreground.png" % (dname, u)))
            # legacy (<26) + round
            if preset in STOCK_PRESETS:
                write(os.path.join(RES, "mipmap-%s/ic_brand_%s.png" % (dname, u)),
                      z.read(STOCK_LEGACY[legacy]))
                write(os.path.join(
                    RES, "mipmap-%s/ic_brand_%s_round.png" % (dname, u)),
                    z.read(STOCK_ROUND[legacy]))
            else:
                comp = bg.copy()
                comp.alpha_composite(fg)
                leg = crop72(comp).resize((legacy, legacy), Image.LANCZOS)
                save_png(leg, os.path.join(
                    RES, "mipmap-%s/ic_brand_%s.png" % (dname, u)))
                save_png(circle_mask(leg), os.path.join(
                    RES, "mipmap-%s/ic_brand_%s_round.png" % (dname, u)))

        # adaptive icon xml (v26+)
        mono_line = ('\n    <monochrome android:drawable="@drawable/ic_brand_%s_monochrome" />'
                     % u) if preset in mono else ""
        adaptive = ('<?xml version="1.0" encoding="utf-8"?>\n'
                    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                    '    <background android:drawable="@mipmap/ic_brand_%s_background" />\n'
                    '    <foreground android:drawable="@mipmap/ic_brand_%s_foreground" />%s\n'
                    '</adaptive-icon>\n' % (u, u, mono_line))
        write(os.path.join(RES, "mipmap-anydpi-v26/ic_brand_%s.xml" % u), adaptive)
        write(os.path.join(RES, "mipmap-anydpi-v26/ic_brand_%s_round.xml" % u),
              adaptive)
        if preset in mono:
            write(os.path.join(RES, "drawable/ic_brand_%s_monochrome.xml" % u),
                  mono_vector_xml(mono[preset]))

        # picker art + system splash art: centre-crop composite, the
        # way a launcher mask shows the adaptive icon.
        if preset in VERTEX_PRESETS:
            art = vertex_art[preset]
        else:
            bg, fg = layers["xxxhdpi"]
            comp = bg.copy()
            comp.alpha_composite(fg)
            art = crop72(comp)
        save_png(art.resize((256, 256), Image.LANCZOS),
                 os.path.join(PICKER_DIR, preset + ".png"))
        save_png(rounded_mask(art.resize((432, 432), Image.LANCZOS)),
                 os.path.join(RES, "drawable-xxxhdpi/splash_brand_%s.png" % u))
        write(os.path.join(RES, "drawable/splash_background_%s.xml" % u),
              '<?xml version="1.0" encoding="utf-8"?>\n'
              '<layer-list xmlns:android="http://schemas.android.com/apk/res/android">\n'
              '    <item android:drawable="@color/splash_bg" />\n'
              '    <item android:drawable="@drawable/splash_brand_%s"\n'
              '        android:gravity="center" android:width="108dp"\n'
              '        android:height="108dp" />\n'
              '</layer-list>\n' % u)

    write(os.path.join(RES, "drawable/splash_transparent.xml"),
          '<?xml version="1.0" encoding="utf-8"?>\n'
          '<shape xmlns:android="http://schemas.android.com/apk/res/android"\n'
          '    android:shape="rectangle">\n'
          '    <solid android:color="@android:color/transparent" />\n'
          '</shape>\n')

    # per-icon splash themes + splashless theme
    themes = ['<?xml version="1.0" encoding="utf-8"?>',
              '<!-- Generated by scripts/generate-branding.py. The enabled',
              '     launcher alias carries the theme for its icon, so the',
              '     Android 12+ system splash and the pre-12 window',
              '     background show the selected icon. Splashless aliases',
              '     (in-app splash animation) get a transparent splash. -->',
              '<resources>']
    for preset in PRESETS:
        u = under(preset)
        themes += [
            '    <style name="Theme.Branding.%s" parent="Theme.youtube_tauri">'
            % pascal(preset),
            '        <item name="android:windowBackground">'
            '@drawable/splash_background_%s</item>' % u,
            '        <item name="android:windowSplashScreenAnimatedIcon">'
            '@drawable/splash_brand_%s</item>' % u,
            '    </style>']
    themes += [
        '    <style name="Theme.Branding.Splashless" parent="Theme.youtube_tauri">',
        '        <item name="android:windowBackground">@color/splash_bg</item>',
        '        <item name="android:windowSplashScreenAnimatedIcon">'
        '@drawable/splash_transparent</item>',
        '    </style>',
        '</resources>', '']
    write(os.path.join(RES, "values/branding_themes.xml"), "\n".join(themes))

    # manifest aliases + Branding.kt
    aliases = []
    kt_entries = []
    for preset in PRESETS:
        u, pc = under(preset), pascal(preset)
        for key, label, npc in NAMES:
            for splashless in (False, True):
                suffix = "Splashless" if splashless else ""
                cls = "%s%s%s" % (pc, npc, suffix)
                enabled = (preset == "revancify-red" and key == "youtube"
                           and splashless)
                theme = ("@style/Theme.Branding.Splashless" if splashless
                         else "@style/Theme.Branding.%s" % pc)
                aliases.append(
                    '        <activity-alias\n'
                    '            android:name=".branding.%s"\n'
                    '            android:targetActivity=".MainActivity"\n'
                    '            android:label="%s"\n'
                    '            android:icon="@mipmap/ic_brand_%s"\n'
                    '            android:roundIcon="@mipmap/ic_brand_%s_round"\n'
                    '            android:theme="%s"\n'
                    '            android:enabled="%s"\n'
                    '            android:exported="true">\n'
                    '            <intent-filter>\n'
                    '                <action android:name="android.intent.action.MAIN" />\n'
                    '                <category android:name="android.intent.category.LAUNCHER" />\n'
                    '            </intent-filter>\n'
                    '        </activity-alias>'
                    % (cls, label, u, u, theme,
                       "true" if enabled else "false"))
                kt_key = "%s:%s%s" % (preset, key,
                                      ":splashless" if splashless else "")
                kt_entries.append('    "%s" to "net.youtube.desktop.branding.%s"'
                                  % (kt_key, cls))

    block = ("        <!-- branding-aliases:start (generated by "
             "scripts/generate-branding.py; do not edit by hand) -->\n"
             + "\n".join(aliases) +
             "\n        <!-- branding-aliases:end -->")
    manifest = open(MANIFEST).read()
    if "branding-aliases:start" in manifest:
        manifest = re.sub(
            r"        <!-- branding-aliases:start.*?<!-- branding-aliases:end -->",
            lambda m: block, manifest, flags=re.S)
    else:
        manifest = re.sub(
            r"        <activity-alias.*?</activity-alias>\n(?=\n        <service)",
            lambda m: block + "\n", manifest, flags=re.S, count=1)
        # first run only: the block above replaced just the last alias
        # if the lookahead matched late; drop any remaining old aliases
        # outside the generated block.
        head, _, tail = manifest.partition("<!-- branding-aliases:start")
        head = re.sub(r"        <activity-alias.*?</activity-alias>\n", "",
                      head, flags=re.S)
        manifest = head + "<!-- branding-aliases:start" + tail
    manifest = manifest.replace(
        'android:icon="@mipmap/ic_launcher"',
        'android:icon="@mipmap/ic_brand_revancify_red"')
    manifest = manifest.replace(
        'android:roundIcon="@mipmap/ic_launcher_round"',
        'android:roundIcon="@mipmap/ic_brand_revancify_red_round"')
    write(MANIFEST, manifest)

    kt = """package net.youtube.desktop

/**
 * Launcher branding aliases (Vertex Settings > app name / icon).
 * Generated by scripts/generate-branding.py from the RVX APK:
 * every icon x name x splash-mode combo has one activity-alias in
 * AndroidManifest.xml; exactly one is enabled at a time (default
 * revancify-red:youtube:splashless). The splashless set carries a
 * transparent system splash for the in-app splash animation; the
 * plain set's alias theme shows the selected icon as the Android
 * 12+ system splash. Keep this map, the manifest aliases and the
 * mipmap/ic_brand_* icons in sync by re-running the generator.
 */
object Branding {
  val ICONS = listOf(
%s
  )
  val NAMES = listOf(%s)
  val ALIASES: Map<String, String> = mapOf(
%s
  )
}
""" % (",\n".join('    "%s"' % p for p in PRESETS),
       ", ".join('"%s"' % n[0] for n in NAMES),
       ",\n".join(kt_entries))
    write(BRANDING_KT, kt)

    # remove the old 5-bucket icon set
    removed = 0
    for dname, _, _ in DENSITIES:
        for old in ("classic", "dark", "white", "vertex", "music"):
            for suffix in ("", "_round"):
                p = os.path.join(RES, "mipmap-%s/ic_brand_%s%s.png"
                                 % (dname, old, suffix))
                if os.path.exists(p):
                    os.remove(p)
                    removed += 1
    print("presets=%d aliases=%d mono=%d removed_old=%d"
          % (len(PRESETS), len(aliases), len(mono), removed))


if __name__ == "__main__":
    main()
