// Patches the Android project that `cargo tauri android init` generates
// (src-tauri/gen/android) right after it is created. Run with Node:
//
//   cargo tauri android init --ci --skip-targets-install
//   node scripts/android-postinit.cjs
//
// What it changes:
// 1. usesCleartextTraffic = true for release builds as well: the player
//    fetches its media through the loopback proxy (http://127.0.0.1) from
//    the https://tauri.localhost page.
// 2. A release signing config using the committed self-signed keystore
//    (src-tauri/android-signing/youtube-release.jks), so release APKs are
//    signed and upgradeable across CI runs.
// 3. Copies the RVX/YouTube launcher icons (src-tauri/icons/android) over
//    the generated template mipmaps when they exist.
// 4. RVX Theme settings app-icon switching: copies the per-icon adaptive
//    launcher icons (src-tauri/icons/android-branding), moves the launcher
//    intent-filter from MainActivity onto one <activity-alias> per icon
//    (BrandAliasStock + BrandAlias_<id>) and writes BrandingPlugin.kt next
//    to MainActivity so the renderer can enable one alias at runtime.
// 5. Android fullscreen video rotates the phone: writes OrientationPlugin.kt
//    next to MainActivity so the renderer can set the Activity's
//    requestedOrientation (landscape in fullscreen, portrait after).
// 6. Google sign-in: writes SignInPlugin.kt so the app WebView gets a
//    plain Chrome-on-Android UA, DOM storage and third-party cookies.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const gen = path.join(root, 'src-tauri', 'gen', 'android');
const gradlePath = path.join(gen, 'app', 'build.gradle.kts');

if (!fs.existsSync(gradlePath)) {
  console.error('android-postinit: ' + gradlePath + ' not found — run `cargo tauri android init` first');
  process.exit(1);
}

let gradle = fs.readFileSync(gradlePath, 'utf8');
let changed = 0;

// 1. cleartext loopback (release build type)
const cleartext = 'manifestPlaceholders["usesCleartextTraffic"] = "false"';
if (gradle.includes(cleartext)) {
  gradle = gradle.replace(cleartext, 'manifestPlaceholders["usesCleartextTraffic"] = "true"');
  changed++;
}

// 2. release signing
if (!gradle.includes('signingConfigs')) {
  const buildTypes = '    buildTypes {\n';
  if (!gradle.includes(buildTypes)) {
    console.error('android-postinit: buildTypes block not found in app/build.gradle.kts');
    process.exit(1);
  }
  gradle = gradle.replace(buildTypes,
`    signingConfigs {
        create("release") {
            storeFile = file("../../../android-signing/youtube-release.jks")
            storePassword = "youtube-release"
            keyAlias = "youtube"
            keyPassword = "youtube-release"
        }
    }
` + buildTypes);
  const releaseBlock = '        getByName("release") {\n';
  if (!gradle.includes(releaseBlock)) {
    console.error('android-postinit: release buildType block not found in app/build.gradle.kts');
    process.exit(1);
  }
  gradle = gradle.replace(releaseBlock,
`        getByName("release") {
            signingConfig = signingConfigs.getByName("release")
`);
  changed++;
}
// 2b. Java 17 compile options: the generated template still targets
// Java 8, which javac 21 warns is obsolete on every build. The app
// module only; Tauri's own library module keeps its template value.
const java8 = [
  [/JavaVersion\.VERSION_1_8/g, 'JavaVersion.VERSION_17'],
  [/jvmTarget\s*=\s*"1\.8"/g, 'jvmTarget = "17"'],
  [/jvmTarget\s*=\s*JvmTarget\.JVM_1_8/g, 'jvmTarget = JvmTarget.JVM_17'],
];
for (const [re, to] of java8) {
  if (re.test(gradle)) {
    gradle = gradle.replace(re, to);
    changed++;
  }
}
fs.writeFileSync(gradlePath, gradle);
console.log('android-postinit: patched app/build.gradle.kts (' + changed + ' changes)');

// 3. launcher icons
const iconSrc = path.join(root, 'src-tauri', 'icons', 'android');
const resDir = path.join(gen, 'app', 'src', 'main', 'res');
if (fs.existsSync(iconSrc) && fs.existsSync(resDir)) {
  let copied = 0;
  for (const dir of fs.readdirSync(iconSrc)) {
    const from = path.join(iconSrc, dir);
    if (!fs.statSync(from).isDirectory()) continue;
    const to = path.join(resDir, dir);
    if (!fs.existsSync(to)) continue;
    for (const f of fs.readdirSync(from)) {
      fs.copyFileSync(path.join(from, f), path.join(to, f));
      copied++;
    }
  }
  if (copied) console.log('android-postinit: copied ' + copied + ' launcher icon files');
}

// 4. RVX Theme settings: per-icon launcher aliases + BrandingPlugin.kt
const brandSrc = path.join(root, 'src-tauri', 'icons', 'android-branding');
const brandIds = [];
if (fs.existsSync(brandSrc) && fs.existsSync(resDir)) {
  let copied = 0;
  for (const dir of fs.readdirSync(brandSrc)) {
    const from = path.join(brandSrc, dir);
    if (!fs.statSync(from).isDirectory()) continue;
    const to = path.join(resDir, dir === 'anydpi-v26' ? 'mipmap-anydpi-v26' : dir);
    if (!fs.existsSync(to)) fs.mkdirSync(to, { recursive: true });
    for (const f of fs.readdirSync(from)) {
      fs.copyFileSync(path.join(from, f), path.join(to, f));
      copied++;
      const m = /^branding_([a-z0-9_]+)\.xml$/.exec(f);
      if (m && dir === 'anydpi-v26' && !brandIds.includes(m[1])) brandIds.push(m[1]);
    }
  }
  if (copied) console.log('android-postinit: copied ' + copied + ' branding icon files');

  // Manifest: one launcher <activity-alias> per icon. The stock alias is
  // enabled by default; BrandingPlugin flips the enabled one.
  const manifestPath = path.join(gen, 'app', 'src', 'main', 'AndroidManifest.xml');
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  if (!manifest.includes('BrandAliasStock')) {
    const activityRe = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>[\s\S]*?<\/activity>/;
    const actMatch = manifest.match(activityRe);
    const filterRe = /[ \t]*<intent-filter>[\s\S]*?<\/intent-filter>[ \t]*\r?\n?/g;
    let removedLauncher = false;
    if (actMatch) {
      const block = actMatch[0];
      let newBlock = block;
      for (const f of block.match(filterRe) || []) {
        if (/android\.intent\.category\.LAUNCHER\b/.test(f)) {
          newBlock = newBlock.replace(f, '');
          removedLauncher = true;
        }
      }
      if (removedLauncher) manifest = manifest.replace(block, () => newBlock);
    }
    if (removedLauncher) {
      const alias = (name, enabled, icon) =>
        `        <activity-alias\n` +
        `            android:name=".${name}"\n` +
        `            android:enabled="${enabled}"\n` +
        `            android:exported="true"\n` +
        `            android:icon="${icon}"\n` +
        `            android:label="@string/app_name"\n` +
        `            android:targetActivity=".MainActivity">\n` +
        `            <intent-filter>\n` +
        `                <action android:name="android.intent.action.MAIN" />\n` +
        `                <category android:name="android.intent.category.LAUNCHER" />\n` +
        `            </intent-filter>\n` +
        `        </activity-alias>`;
      // Default launcher icon = Revancify Red (matches DEFAULT_BRANDING.icon
      // in branding.js) so the installed APK opens with the ReVanced red
      // icon before the renderer has even run.
      const defaultIcon = brandIds.includes('revancify_red') ? 'revancify_red' : null;
      const aliases = [
        ...(defaultIcon
          ? [
              alias('BrandAlias_' + defaultIcon, 'true', `@mipmap/branding_${defaultIcon}`),
              alias('BrandAliasStock', 'false', '@mipmap/ic_launcher'),
            ]
          : [alias('BrandAliasStock', 'true', '@mipmap/ic_launcher')]),
        ...brandIds
          .filter((id) => id !== defaultIcon)
          .map((id) => alias('BrandAlias_' + id, 'false', `@mipmap/branding_${id}`)),
      ].join('\n');
      manifest = manifest.replace(
        '</application>',
        () =>
          '        <!-- RVX Theme settings app icons (scripts/android-postinit.cjs):\n' +
          '             BrandingPlugin enables exactly one alias. -->\n' +
          aliases +
          '\n    </application>'
      );
      // Application-level icon too: the install dialog and app
      // info read android:icon from <application>, not the
      // launcher alias, so they showed the stock teal/yellow
      // icon while the launcher showed Revancify Red.
      if (defaultIcon) {
        manifest = manifest.replace(/android:icon="@mipmap\/ic_launcher"/g, `android:icon="@mipmap/branding_${defaultIcon}"`);
        manifest = manifest.replace(/android:roundIcon="@mipmap\/ic_launcher_round"/g, `android:roundIcon="@mipmap/branding_${defaultIcon}"`);
      }
      fs.writeFileSync(manifestPath, manifest);
      console.log('android-postinit: added ' + (brandIds.length + 1) + ' launcher aliases to AndroidManifest.xml');
    } else {
      console.warn('android-postinit: launcher intent-filter not found in MainActivity — icon aliases skipped');
    }
  }

  // BrandingPlugin.kt next to MainActivity (same package).
  const findKt = (dir, name) => {
    if (!fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir)) {
      const p = path.join(dir, entry);
      if (fs.statSync(p).isDirectory()) {
        const hit = findKt(p, name);
        if (hit) return hit;
      } else if (entry === name) return p;
    }
    return null;
  };
  const mainKt = findKt(path.join(gen, 'app', 'src', 'main', 'java'), 'MainActivity.kt');
  if (mainKt) {
    const src = fs.readFileSync(mainKt, 'utf8');
    const pkg = (src.match(/^package\s+([\w.]+)/m) || [])[1] || 'net.youtube.desktop';
    const ids = brandIds.map((id) => `"${id}"`).join(', ');
    const kt =
`package ${pkg}

import android.app.Activity
import android.content.ComponentName
import android.content.pm.PackageManager
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class SetIconArgs {
    var icon: String = "original"
}

// Generated by scripts/android-postinit.cjs (RVX Theme settings).
// The manifest declares one launcher <activity-alias> per branding icon;
// setIcon enables the chosen alias and disables the rest.
@TauriPlugin
class BrandingPlugin(private val activity: Activity) : Plugin(activity) {
    private val brandIds = listOf(${ids})

    @Command
    fun setIcon(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SetIconArgs::class.java)
            val pkg = activity.packageName
            val pm = activity.packageManager
            val want = if (brandIds.contains(args.icon)) "BrandAlias_" + args.icon else "BrandAliasStock"
            val names = ArrayList<String>(brandIds.size + 1)
            names.add("BrandAliasStock")
            for (b in brandIds) names.add("BrandAlias_" + b)
            for (name in names) {
                val cn = ComponentName(pkg, pkg + "." + name)
                val state = if (name == want) {
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                } else {
                    PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                }
                pm.setComponentEnabledSetting(cn, state, PackageManager.DONT_KILL_APP)
            }
            val res = JSObject()
            res.put("supported", true)
            res.put("icon", want)
            invoke.resolve(res)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "could not switch the app icon")
        }
    }
}
`;
    fs.writeFileSync(path.join(path.dirname(mainKt), 'BrandingPlugin.kt'), kt);
    console.log('android-postinit: wrote BrandingPlugin.kt in package ' + pkg);
  } else {
    console.warn('android-postinit: MainActivity.kt not found — BrandingPlugin.kt skipped');
  }
}

// 5. Android fullscreen video orientation: OrientationPlugin.kt next to
// MainActivity (same package). The renderer's player calls setOrientation
// when fullscreen starts ("landscape") and ends ("portrait").
const findOrientationKt = (dir, name) => {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (fs.statSync(p).isDirectory()) {
      const hit = findOrientationKt(p, name);
      if (hit) return hit;
    } else if (entry === name) return p;
  }
  return null;
};
const mainForOrientation = findOrientationKt(path.join(gen, 'app', 'src', 'main', 'java'), 'MainActivity.kt');
if (mainForOrientation) {
  const src = fs.readFileSync(mainForOrientation, 'utf8');
  const pkg = (src.match(/^package\s+([\w.]+)/m) || [])[1] || 'net.youtube.desktop';
  const kt =
`package ${pkg}

import android.app.Activity
import android.content.pm.ActivityInfo
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class SetOrientationArgs {
    var orientation: String = "auto"
}

// Generated by scripts/android-postinit.cjs (Android fullscreen rotate).
// "landscape" = fullscreen video turns the phone sideways; "portrait" =
// back to the app; "auto" = follow the device rotation setting.
@TauriPlugin
class OrientationPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun setOrientation(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SetOrientationArgs::class.java)
            val value = when (args.orientation) {
                "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                "sensor" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR
                else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
            activity.runOnUiThread {
                activity.requestedOrientation = value
                val res = JSObject()
                res.put("supported", true)
                res.put("orientation", args.orientation)
                invoke.resolve(res)
            }
        } catch (e: Exception) {
            invoke.reject(e.message ?: "could not set the screen orientation")
        }
    }
}
`;
  fs.writeFileSync(path.join(path.dirname(mainForOrientation), 'OrientationPlugin.kt'), kt);
  console.log('android-postinit: wrote OrientationPlugin.kt in package ' + pkg);
} else {
  console.warn('android-postinit: MainActivity.kt not found — OrientationPlugin.kt skipped');
}

// 6. Google sign-in WebView setup: SignInPlugin.kt next to
// MainActivity (same package). Its load() runs when the app WebView
// is created and gives it a plain Chrome-on-Android User-Agent (no
// "; wv)" WebView marker, and not the desktop-Chrome UA from
// tauri.conf.json that Google refused as "not secure"), DOM storage
// and first- plus third-party cookies, so the full-screen Google
// sign-in page works in the app and the youtube.com cookie can be
// read back after login.
const findSignInKt = (dir, name) => {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (fs.statSync(p).isDirectory()) {
      const hit = findSignInKt(p, name);
      if (hit) return hit;
    } else if (entry === name) return p;
  }
  return null;
};
const mainForSignIn = findSignInKt(path.join(gen, 'app', 'src', 'main', 'java'), 'MainActivity.kt');
if (mainForSignIn) {
  const src = fs.readFileSync(mainForSignIn, 'utf8');
  const pkg = (src.match(/^package\s+([\w.]+)/m) || [])[1] || 'net.youtube.desktop';
  const kt =
`package ${pkg}

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class SessionArgs {
    var cookie: String = ""
}

// Generated by scripts/android-postinit.cjs (Google sign-in).
// Plain Chrome-on-Android UA (no WebView marker), DOM storage and
// third-party cookies on, so Google's sign-in page accepts this
// WebView and the youtube.com session cookie is stored. The cookie
// store is flushed on a timer: Android only writes it out
// eventually, and a process kill before that lost the Google
// sign-in, so the next cold start came up signed out.
@TauriPlugin
class SignInPlugin(private val activity: Activity) : Plugin(activity) {
    override fun load(webView: WebView) {
        super.load(webView)
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        // Real device in the UA, not a hard-coded model: Google's
        // sign-in alert names the device from this string, so a
        // hard-coded model made Google report the wrong phone.
        // Manufacturer + model (e.g. "vivo V2043"), real
        // Android release, and the WebView's own Chrome version.
        val clean = { s: String ->
            s.replace(Regex("[;()\\r\\n]"), " ").trim().replace(Regex("\\\\s+"), " ")
        }
        val manufacturer = clean(Build.MANUFACTURER ?: "")
        val model = clean(Build.MODEL ?: "")
        val device = when {
            model.isEmpty() -> manufacturer
            manufacturer.isEmpty() -> model
            model.startsWith(manufacturer, ignoreCase = true) -> model
            else -> "$manufacturer $model"
        }.ifEmpty { "Android" }
        val release = clean(Build.VERSION.RELEASE ?: "").ifEmpty { "14" }
        val chrome = Regex("Chrome/([0-9.]+)")
            .find(settings.userAgentString ?: "")?.groupValues?.get(1)
            ?: "131.0.0.0"
        settings.userAgentString =
            "Mozilla/5.0 (Linux; Android $release; $device) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/$chrome Mobile Safari/537.36"
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(webView, true)
        val handler = Handler(Looper.getMainLooper())
        handler.post(object : Runnable {
            override fun run() {
                CookieManager.getInstance().flush()
                handler.postDelayed(this, 5000)
            }
        })
    }

    // Session mirror: the Rust session file under the Tauri
    // app-data dir did not survive restart on the test phone, so
    // the cookie also lives in SharedPreferences (commit() is
    // synchronous) and startup restores from here.
    private fun prefs() =
        activity.getSharedPreferences("youtube-session", Context.MODE_PRIVATE)

    @Command
    fun saveSession(invoke: Invoke) {
        val args = invoke.parseArgs(SessionArgs::class.java)
        prefs().edit().putString("cookie", args.cookie).commit()
        invoke.resolve(JSObject())
    }

    @Command
    fun loadSession(invoke: Invoke) {
        val res = JSObject()
        res.put("cookie", prefs().getString("cookie", "") ?: "")
        invoke.resolve(res)
    }

    @Command
    fun clearSession(invoke: Invoke) {
        prefs().edit().remove("cookie").commit()
        invoke.resolve(JSObject())
    }
}
`;
  fs.writeFileSync(path.join(path.dirname(mainForSignIn), 'SignInPlugin.kt'), kt);
  console.log('android-postinit: wrote SignInPlugin.kt in package ' + pkg);
} else {
  console.warn('android-postinit: MainActivity.kt not found — SignInPlugin.kt skipped');
}
