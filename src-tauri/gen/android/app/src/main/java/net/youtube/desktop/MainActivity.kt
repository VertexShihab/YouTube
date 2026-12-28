package net.youtube.desktop

import android.Manifest
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.Icon
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.net.Uri
import android.os.Looper
import android.provider.Settings
import android.provider.MediaStore
import android.content.ContentValues
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.io.FileInputStream
import android.util.Rational
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference

/**
 * YouTube Android Phase 1 native shell.
 *
 * Frontend bridge: window.__vertexNative (wrapper injected by
 * Rust, src-tauri/src/lib.rs; raw JavascriptInterface here is
 * VertexNativeNative): pip / setPipState / applyBranding /
 * setBrightness / setVolume / getVolume / setPlayerFullscreen /
 * requestNotificationPermission / start|update|stopBackgroundPlayback
 * / isColdLaunch. Kotlin -> JS: __vertexPipMode, __vertexPipToggle,
 * __vertexPipClose, __vertexMediaAction, __vertexNativeBack.
 * Feature toggles live in the frontend's "Vertex Settings".
 * PiP shape follows the proven VertexTV MainActivity.
 */
class MainActivity : TauriActivity() {
  @Volatile private var coldLaunch = true
  private var mainWebView: WebView? = null
  private var backCallbackAdded = false
  private var lastBackWarnAt = 0L
  private val mainHandler = Handler(Looper.getMainLooper())
  @Volatile private var pipActive = false
  @Volatile private var pipPlaying = false
  @Volatile private var pipAutoEnter = true
  @Volatile private var pipVideoWidth = 0
  @Volatile private var pipVideoHeight = 0
  private var activityResumed = false
  private var webViewPausedForPipDismiss = false
  @Volatile private var backgroundActive = false
  // While the Google sign-in overlay is up, system back belongs to
  // it (WebView history, then close), not to the app behind it.
  // Non-null also guards against opening a second sign-in overlay.
  private var signInBackHandler: (() -> Boolean)? = null
  // Real system-bar insets (CSS px) pushed to the frontend so
  // top bars sit below the status bar, RVX-style. Video 4 root
  // cause: enableEdgeToEdge() with no inset handling anywhere,
  // so the header rendered under the status icons.
  @Volatile private var insetTopDp = 0.0
  @Volatile private var insetBottomDp = 0.0
  @Volatile private var insetTopPx = 0
  @Volatile private var statusBarHidden = false

  override fun onCreate(savedInstanceState: Bundle?) {
    coldLaunch = savedInstanceState == null
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val filter = IntentFilter(ACTION_PIP_TOGGLE)
    if (Build.VERSION.SDK_INT >= 33) {
      registerReceiver(pipReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      registerReceiver(pipReceiver, filter)
    }
  }

  override fun onDestroy() {
    signInBackHandler = null
    try { unregisterReceiver(pipReceiver) } catch (_: Exception) {}
    if (webViewRef?.get() === mainWebView) webViewRef = null
    super.onDestroy()
  }

  override fun onWebViewCreate(webView: WebView) {
    mainWebView = webView
    webViewRef = WeakReference(webView)
    webView.setBackgroundColor(Color.BLACK)
    webView.setLayerType(View.LAYER_TYPE_NONE, null)
    window.decorView.setBackgroundColor(Color.BLACK)
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(NativeBridge(), "VertexNativeNative")
    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val density = resources.displayMetrics.density.toDouble()
      insetTopPx = bars.top
      insetTopDp = bars.top / density
      insetBottomDp = bars.bottom / density
      webView.evaluateJavascript(
        "window.__vertexInsets && window.__vertexInsets(" +
          insetTopDp + "," + insetBottomDp + ")", null)
      insets
    }
    ViewCompat.requestApplyInsets(webView)
    installBackCallback(webView)
  }

  inner class NativeBridge {
    @JavascriptInterface
    fun isColdLaunch(): Boolean = coldLaunch

    @JavascriptInterface
    fun setPipState(active: Boolean, playing: Boolean,
                    videoWidth: Int, videoHeight: Int) {
      val changed = pipActive != active || pipPlaying != playing ||
        (videoWidth > 0 && videoHeight > 0 &&
          (videoWidth != pipVideoWidth || videoHeight != pipVideoHeight))
      pipActive = active
      pipPlaying = playing
      if (videoWidth > 0 && videoHeight > 0) {
        pipVideoWidth = videoWidth
        pipVideoHeight = videoHeight
      }
      if (changed && Build.VERSION.SDK_INT >= 26) {
        runOnUiThread {
          try { setPictureInPictureParams(pipParams()) } catch (_: Exception) {}
        }
      }
    }

    /** RVX Player > Auto-enter PiP on home press. */
    @JavascriptInterface
    fun setPipAutoEnter(auto: Boolean) {
      pipAutoEnter = auto
      if (Build.VERSION.SDK_INT >= 26) {
        runOnUiThread {
          try { setPictureInPictureParams(pipParams()) } catch (_: Exception) {}
        }
      }
    }

    /** RVX Hook buttons: hand a watch/playlist URL to the
     * configured external downloader package. Returns false
     * when the package is missing / cannot handle it. */
    @JavascriptInterface
    fun openExternalDownloader(packageName: String, url: String): Boolean {
      val pkg = packageName.trim()
      if (pkg.isEmpty() || url.isBlank()) return false
      return try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        intent.setPackage(pkg)
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(intent)
        true
      } catch (_: Exception) {
        try {
          val send = Intent(Intent.ACTION_SEND)
          send.type = "text/plain"
          send.putExtra(Intent.EXTRA_TEXT, url)
          send.setPackage(pkg)
          send.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          startActivity(send)
          true
        } catch (_: Exception) { false }
      }
    }

    /** RVX Miscellaneous > Auto pause when device is locked:
     * wireless-audio exception check. */
    @JavascriptInterface
    fun isWirelessAudioConnected(): Boolean {
      return try {
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        if (Build.VERSION.SDK_INT >= 23) {
          am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { d ->
            d.type == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
              d.type == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
              (Build.VERSION.SDK_INT >= 31 &&
                d.type == android.media.AudioDeviceInfo.TYPE_BLE_HEADSET)
          }
        } else @Suppress("DEPRECATION") am.isBluetoothA2dpOn
      } catch (_: Exception) { false }
    }

    @JavascriptInterface
    fun pip(): Boolean {
      if (!pipSupported() || !pipActive) return false
      runOnUiThread { enterPipNow() }
      return true
    }

    /**
     * Launcher branding (Vertex Settings > app name / icon /
     * splash). JSON {name, icon, splashSize, splashStyle,
     * useSystemSplash, disableSystemSplash}; icon is the exact
     * preset id (Branding.ICONS, e.g. "revancify-red") and name
     * a Branding.NAMES key; missing/unknown keys keep the
     * current choice, falling back to revancify-red + youtube.
     *
     * Exactly one of the 390 activity-aliases (icon x name x
     * splash mode) ends up enabled, RVX-style:
     *  - useSystemSplash on: systemsplash alias, the selected
     *    icon's animation is the Android 12+ system splash
     *    (real animated-vector for revancify-red). With
     *    disableSystemSplash also on (the default pair) no
     *    static icon shows first -- the animation replaces it,
     *    matching RVX's separate system-splash / no_icon style
     *    families (no combined style exists in the APK).
     *  - useSystemSplash off, disableSystemSplash on:
     *    splashless alias, transparent system splash, in-app
     *    splash animation only.
     *  - both off: plain alias, static selected-icon system
     *    splash.
     * Splash style Disabled suppresses the animation, so it
     * falls through to the disable/static choice.
     * DONT_KILL_APP keeps the running activity alive; the
     * launcher picks the new icon/name up on its own schedule.
     */
    @JavascriptInterface
    fun applyBranding(json: String): Boolean {
      return try {
        val opts = JSONObject(json)
        val prefs = getSharedPreferences(BRANDING_PREFS, Context.MODE_PRIVATE)
        var name = opts.optString("name", prefs.getString("name", "youtube"))
        if (name !in Branding.NAMES) name = "youtube"
        var icon = opts.optString("icon",
          prefs.getString("icon", "revancify-red"))
        if (icon !in Branding.ICONS) icon = "revancify-red"
        val useSystemSplash = opts.optBoolean("useSystemSplash",
          prefs.getBoolean("useSystemSplash", true))
        val disableSystemSplash = opts.optBoolean("disableSystemSplash",
          prefs.getBoolean("disableSystemSplash", true))
        val splashStyle = opts.optString("splashStyle",
          prefs.getString("splashStyle", "Color"))
        val mode = when {
          useSystemSplash && splashStyle != "Disabled" -> ":systemsplash"
          disableSystemSplash -> ":splashless"
          else -> ""
        }
        val target = Branding.ALIASES["$icon:$name$mode"]
          ?: return false
        prefs.edit()
          .putString("name", name)
          .putString("icon", icon)
          .putInt("splashSize", opts.optInt("splashSize",
            prefs.getInt("splashSize", 100)))
          .putBoolean("useSystemSplash", useSystemSplash)
          .putBoolean("disableSystemSplash", disableSystemSplash)
          .putString("splashStyle", splashStyle)
          .apply()
        runOnUiThread {
          // Enable target first: never zero launcher aliases.
          // Only components whose state actually changes are
          // toggled (390 aliases; a no-op boot must stay cheap
          // and must not churn the launcher).
          fun setState(alias: String, enabled: Boolean) {
            val component = ComponentName(packageName, alias)
            val want = if (enabled) {
              PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            } else {
              PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            }
            try {
              val current =
                packageManager.getComponentEnabledSetting(component)
              // DEFAULT means the manifest state: only the
              // revancify-red/youtube/systemsplash alias is
              // enabled there, everything else is already
              // effectively off.
              val manifestEnabled = alias ==
                "net.youtube.desktop.branding.RevancifyRedYoutubeSystemSplash"
              val effectivelyEnabled = when (current) {
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> false
                else -> manifestEnabled
              }
              if (effectivelyEnabled != enabled) {
                packageManager.setComponentEnabledSetting(
                  component, want, PackageManager.DONT_KILL_APP)
              }
            } catch (_: Exception) {}
          }
          setState(target, true)
          for (alias in Branding.ALIASES.values) {
            if (alias != target) setState(alias, false)
          }
        }
        true
      } catch (_: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun setBrightness(value: Double) {
      runOnUiThread {
        val attrs = window.attributes
        attrs.screenBrightness =
          if (value < 0) -1f else value.toFloat().coerceIn(0.01f, 1f)
        window.attributes = attrs
      }
    }

    @JavascriptInterface
    fun setVolume(value: Double) {
      val audio = getSystemService(AudioManager::class.java) ?: return
      val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
      audio.setStreamVolume(AudioManager.STREAM_MUSIC,
        (value.coerceIn(0.0, 1.0) * max).toInt(), 0)
    }

    @JavascriptInterface
    fun getVolume(): Double {
      val audio = getSystemService(AudioManager::class.java) ?: return 0.0
      val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
      if (max <= 0) return 0.0
      return audio.getStreamVolume(AudioManager.STREAM_MUSIC).toDouble() / max
    }

    @JavascriptInterface
    fun setPlayerFullscreen(enabled: Boolean) {
      runOnUiThread {
        val controller =
          WindowCompat.getInsetsController(window, window.decorView)
        if (enabled) {
          requestedOrientation =
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
          controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
          controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
          controller.show(WindowInsetsCompat.Type.navigationBars())
          if (!statusBarHidden) {
            controller.show(WindowInsetsCompat.Type.statusBars())
          }
          requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
      }
    }

    @JavascriptInterface
    fun setPlayerFullscreenMode(enabled: Boolean, mode: String) {
      runOnUiThread {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (enabled) {
          requestedOrientation = if (mode == "portrait")
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
          else ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
          controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
          controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
          controller.show(WindowInsetsCompat.Type.navigationBars())
          if (!statusBarHidden) controller.show(WindowInsetsCompat.Type.statusBars())
          requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
      }
    }

    @JavascriptInterface
    fun isWifiConnected(): Boolean {
      return try {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        if (Build.VERSION.SDK_INT >= 23) {
          val caps = cm.getNetworkCapabilities(cm.activeNetwork)
          caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
        } else @Suppress("DEPRECATION") cm.activeNetworkInfo?.type == ConnectivityManager.TYPE_WIFI
      } catch (_: Exception) { false }
    }

    /** Copy a finished download into public Downloads/<folder>
     * (RVX video/audio folder settings) via MediaStore. */
    @JavascriptInterface
    fun exportDownload(path: String, folder: String, audio: Boolean): Boolean {
      return try {
        val file = File(path).canonicalFile
        val roots = listOf(filesDir, cacheDir).map { it.canonicalFile }
        if (!file.isFile || roots.none { file.path.startsWith(it.path + File.separator) }) return false
        val clean = folder.trim().trim('/').ifEmpty { if (audio) "RVX/Audio" else "RVX/Video" }
        if (clean.contains("..")) return false
        val mime = when {
          file.name.endsWith(".mp4") -> "video/mp4"
          file.name.endsWith(".webm") -> if (audio) "audio/webm" else "video/webm"
          file.name.endsWith(".m4a") -> "audio/mp4"
          file.name.endsWith(".jpg") -> "image/jpeg"
          file.name.endsWith(".srt") -> "application/x-subrip"
          file.name.endsWith(".vtt") -> "text/vtt"
          else -> "application/octet-stream"
        }
        if (Build.VERSION.SDK_INT >= 29) {
          val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, file.name)
            put(MediaStore.Downloads.MIME_TYPE, mime)
            put(MediaStore.Downloads.RELATIVE_PATH, "Download/" + clean)
            put(MediaStore.Downloads.IS_PENDING, 1)
          }
          val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
          contentResolver.openOutputStream(uri)?.use { out ->
            FileInputStream(file).use { it.copyTo(out) }
          } ?: return false
          values.clear(); values.put(MediaStore.Downloads.IS_PENDING, 0)
          contentResolver.update(uri, values, null, null)
          true
        } else false
      } catch (_: Exception) { false }
    }

    /** exportDownload with a chosen display name (title [videoId]). */
    @JavascriptInterface
    fun exportDownloadNamed(path: String, folder: String, audio: Boolean,
                            displayName: String): Boolean {
      val cleanName = displayName.trim().replace(Regex("[\\/:*?\"<>|]"), "_")
      if (cleanName.isEmpty()) return exportDownload(path, folder, audio)
      return try {
        val file = File(path).canonicalFile
        val roots = listOf(filesDir, cacheDir).map { it.canonicalFile }
        if (!file.isFile || roots.none { file.path.startsWith(it.path + File.separator) }) return false
        val clean = folder.trim().trim('/').ifEmpty { if (audio) "RVX/Audio" else "RVX/Video" }
        if (clean.contains("..")) return false
        val ext = file.name.substringAfterLast('.', "")
        val mime = when {
          file.name.endsWith(".mp4") -> "video/mp4"
          file.name.endsWith(".webm") -> if (audio) "audio/webm" else "video/webm"
          file.name.endsWith(".m4a") -> "audio/mp4"
          file.name.endsWith(".jpg") -> "image/jpeg"
          file.name.endsWith(".srt") -> "application/x-subrip"
          file.name.endsWith(".vtt") -> "text/vtt"
          else -> "application/octet-stream"
        }
        if (Build.VERSION.SDK_INT >= 29) {
          val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME,
              if (ext.isEmpty()) cleanName else "$cleanName.$ext")
            put(MediaStore.Downloads.MIME_TYPE, mime)
            put(MediaStore.Downloads.RELATIVE_PATH, "Download/" + clean)
            put(MediaStore.Downloads.IS_PENDING, 1)
          }
          val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
          contentResolver.openOutputStream(uri)?.use { out ->
            FileInputStream(file).use { it.copyTo(out) }
          } ?: return false
          values.clear(); values.put(MediaStore.Downloads.IS_PENDING, 0)
          contentResolver.update(uri, values, null, null)
          true
        } else false
      } catch (_: Exception) { false }
    }

    /** Android "Open by default" / app-details settings for this app. */
    @JavascriptInterface
    fun openDefaultAppSettings(): Boolean {
      return try {
        val intent = Intent(Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS,
          Uri.parse("package:$packageName"))
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(intent)
        true
      } catch (_: Exception) {
        try {
          val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:$packageName"))
          intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          startActivity(intent)
          true
        } catch (_: Exception) { false }
      }
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
      runOnUiThread {
        if (Build.VERSION.SDK_INT >= 33 &&
          checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED) {
          requestPermissions(
            arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4712)
        }
      }
    }

    @JavascriptInterface
    fun startBackgroundPlayback(title: String, artist: String) {
      backgroundActive = true
      PlaybackService.start(this@MainActivity, title, artist, true)
    }

    @JavascriptInterface
    fun updateBackgroundPlayback(title: String, artist: String,
                                 playing: Boolean) {
      if (!backgroundActive) return
      PlaybackService.start(this@MainActivity, title, artist, playing)
    }

    @JavascriptInterface
    fun stopBackgroundPlayback() {
      backgroundActive = false
      PlaybackService.stop(this@MainActivity)
    }

    /**
     * In-app update installer: open the Android package
     * installer for an APK the Rust side downloaded into
     * app-data/updates. Returns "ok" (installer opened),
     * "permission" (unknown-apps screen opened; JS keeps the
     * downloaded path and offers Install again), "missing"
     * (file gone / outside app storage) or "error:<msg>".
     * Only files under filesDir/cacheDir are ever handed out.
     */
    @JavascriptInterface
    fun installApk(path: String): String {
      return try {
        val file = File(path).canonicalFile
        val roots = listOf(filesDir, cacheDir).map { it.canonicalFile }
        if (!file.isFile || !file.name.endsWith(".apk") ||
            roots.none { file.path.startsWith(it.path + File.separator) }) {
          return "missing"
        }
        if (Build.VERSION.SDK_INT >= 26 &&
            !packageManager.canRequestPackageInstalls()) {
          val settings = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:$packageName"))
          settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          startActivity(settings)
          return "permission"
        }
        val uri = FileProvider.getUriForFile(
          this@MainActivity, "$packageName.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW)
        intent.setDataAndType(
          uri, "application/vnd.android.package-archive")
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_GRANT_READ_URI_PERMISSION)
        startActivity(intent)
        "ok"
      } catch (e: Exception) {
        "error:" + (e.message ?: e.javaClass.simpleName)
      }
    }

    @JavascriptInterface
    fun exitApp() { runOnUiThread { finish() } }

    @JavascriptInterface
    fun getInsetsTop(): Double = insetTopDp

    @JavascriptInterface
    fun getInsetsBottom(): Double = insetBottomDp

    /** RVX Navigation bar settings: hide status bar, icon
     * contrast for the app theme, translucency. Default keeps
     * the bar visible, transparent over the app background
     * strip the CSS paints; Opaque paints the window colour. */
    @JavascriptInterface
    fun setStatusBar(hide: Boolean, darkIcons: Boolean,
                     translucency: String, bg: String) {
      statusBarHidden = hide
      runOnUiThread {
        val controller =
          WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = darkIcons
        controller.isAppearanceLightNavigationBars = darkIcons
        if (translucency == "OPAQUE") {
          try { window.statusBarColor = Color.parseColor(bg) }
          catch (_: Exception) {}
        } else {
          window.statusBarColor = Color.TRANSPARENT
        }
        if (hide) {
          controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
          controller.hide(WindowInsetsCompat.Type.statusBars())
        } else if (!pipActive) {
          controller.show(WindowInsetsCompat.Type.statusBars())
        }
      }
    }

    /** Google sign-in in a separate WebView; on reaching a
     * signed-in YouTube page, hand cookies to JS
     * (__vertexSignInCookie) for Rust validation/storage, then
     * wipe this WebView's cookies. Cookie never logged.
     *
     * Root cause of "Google mail says signed in, app does not"
     * (v1.3.21): the old check used
     * `url.contains("youtube.com")`, which is already true on
     * accounts.google.com because the login URL carries
     * `continue=https://www.youtube.com/`. The 1s poll therefore
     * finished the moment Google set its .google.com SAPISID —
     * before the CheckConnection chain minted the .youtube.com
     * cookies (LOGIN_INFO, youtube SAPISID/__Secure-1PSID) — and
     * destroying the WebView aborted that chain. Rust accepted
     * the google-only cookie (SAPISID present), saved it, and
     * YouTube then answered account calls as signed out.
     *
     * Fix: parse the URL host, finish only on a www/m.youtube.com
     * host whose page finished loading, with youtube-jar cookies
     * minted (LOGIN_INFO or a youtube auth cookie) plus an auth
     * cookie in the merged jar, stable across ~1s of polling.
     * Merge google+youtube jars with youtube winning per name,
     * but an empty value never overwrites a real one. Auth names
     * match Rust `has_auth_cookie`: SAPISID, __Secure-1PAPISID,
     * __Secure-3PAPISID. */
    @JavascriptInterface
    fun signIn() {
      runOnUiThread {
        if (signInBackHandler != null) return@runOnUiThread
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        val signWeb = WebView(this@MainActivity)
        signWeb.settings.javaScriptEnabled = true
        signWeb.settings.domStorageEnabled = true
        // Desktop-like UA: Google blocks embedded WebView UA
        // (disallowed_useragent); same strategy as desktop login.
        signWeb.settings.userAgentString =
          "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"
        cm.setAcceptThirdPartyCookies(signWeb, true)
        val overlay = FrameLayout(this@MainActivity)
        overlay.setBackgroundColor(Color.WHITE)
        overlay.setPadding(0, insetTopPx, 0, 0)
        overlay.addView(signWeb, FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.MATCH_PARENT))
        val decor = window.decorView as ViewGroup
        decor.addView(overlay, FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.MATCH_PARENT))
        var done = false
        var sentToYoutube = false
        var youtubeFinished = false
        var readySince = 0L
        var youtubeSince = 0L
        var pollPending = false
        val startedAt = System.currentTimeMillis()
        var authSince = 0L
        val authNames = listOf(
          "SAPISID", "__Secure-1PAPISID", "__Secure-3PAPISID")
        fun jar(hosts: List<String>): LinkedHashMap<String, String> {
          val map = LinkedHashMap<String, String>()
          for (host in hosts) {
            val raw = cm.getCookie(host) ?: continue
            for (part in raw.split(";")) {
              val kv = part.trim()
              val eq = kv.indexOf('=')
              if (eq > 0) {
                val value = kv.substring(eq + 1)
                // An empty/deleted cookie must not erase a real
                // value from another jar.
                if (value.isNotEmpty()) map[kv.substring(0, eq)] = value
              }
            }
          }
          return map
        }
        fun googleJar() = jar(listOf(
          "https://www.google.com", "https://accounts.google.com"))
        fun youtubeJar() = jar(listOf(
          "https://www.youtube.com", "https://m.youtube.com",
          "https://youtube.com", "https://accounts.youtube.com"))
        fun hasAuth(map: Map<String, String>): Boolean =
          authNames.any { !map[it].isNullOrEmpty() }
        fun hostOf(url: String?): String = try {
          android.net.Uri.parse(url ?: "").host?.lowercase() ?: ""
        } catch (_: Exception) { "" }
        fun isYoutubeHost(host: String): Boolean =
          host == "www.youtube.com" || host == "m.youtube.com" ||
            host == "youtube.com"
        // Deliver to the app WebView and confirm the JS handler
        // actually ran; retry briefly if the page is not ready.
        // Only retries when the handler did not run, so the
        // cookie is never handed over twice.
        fun deliver(cookie: String?, attempt: Int) {
          val arg = if (cookie.isNullOrEmpty()) "null"
            else org.json.JSONObject.quote(cookie)
          val js = "(function(){if(window.__vertexSignInCookie){" +
            "window.__vertexSignInCookie(" + arg + ");return true;}" +
            "return false;})()"
          val target = mainWebView
          if (target == null) {
            if (attempt < 10) {
              mainHandler.postDelayed({ deliver(cookie, attempt + 1) }, 500)
            } else {
              Toast.makeText(this@MainActivity,
                "Sign-in finished but could not reach the app. " +
                  "Please try sign-in again.",
                Toast.LENGTH_LONG).show()
            }
            return
          }
          target.evaluateJavascript(js) { result ->
            if (result != "true") {
              if (attempt < 10) {
                mainHandler.postDelayed({ deliver(cookie, attempt + 1) }, 500)
              } else {
                // Handler never ran: say so natively instead of
                // silently dropping a completed sign-in.
                Toast.makeText(this@MainActivity,
                  "Sign-in finished but could not reach the app. " +
                    "Please try sign-in again.",
                  Toast.LENGTH_LONG).show()
              }
            }
          }
        }
        // Error surface for a sign-in that gave up (timeout /
        // stuck page): JS records it in diagnostics and shows a
        // dialog; Toast is the fallback if JS is unreachable.
        fun deliverError(reason: String) {
          val js = "(function(){if(window.__vertexSignInError){" +
            "window.__vertexSignInError(" +
            org.json.JSONObject.quote(reason) + ");return true;}" +
            "return false;})()"
          val target = mainWebView
          if (target == null) {
            Toast.makeText(this@MainActivity, reason,
              Toast.LENGTH_LONG).show()
            return
          }
          target.evaluateJavascript(js) { result ->
            if (result != "true") {
              Toast.makeText(this@MainActivity, reason,
                Toast.LENGTH_LONG).show()
            }
          }
        }
        fun finishSignIn(cookie: String?, error: String? = null) {
          if (done) return; done = true
          signInBackHandler = null
          decor.removeView(overlay)
          signWeb.destroy()
          cm.removeAllCookies(null); cm.flush()
          if (error != null) deliverError(error) else deliver(cookie, 0)
        }
        signInBackHandler = {
          if (signWeb.canGoBack()) { signWeb.goBack(); true }
          else { finishSignIn(null); true }
        }
        // Close button so a stuck/blocked page can be left.
        val closeBtn = android.widget.Button(this@MainActivity)
        closeBtn.text = "\u2715"
        closeBtn.setOnClickListener { finishSignIn(null) }
        overlay.addView(closeBtn, FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT,
          ViewGroup.LayoutParams.WRAP_CONTENT,
          android.view.Gravity.TOP or android.view.Gravity.END))
        // check/scheduleCheck call each other; go through a var
        // so neither needs the other declared first.
        var checkFn: (() -> Unit)? = null
        fun scheduleCheck() {
          if (pollPending || done) return
          pollPending = true
          mainHandler.postDelayed({
            pollPending = false
            checkFn?.invoke()
          }, 1000)
        }
        checkFn = check@{
          if (done) return@check
          val nowMs = System.currentTimeMillis()
          // Overall cap: a stuck/blocked page must end with a
          // visible reason, not an overlay that never finishes
          // (the user closing it read as "login fails").
          if (nowMs - startedAt > 5 * 60 * 1000) {
            finishSignIn(null,
              "Sign-in timed out after 5 minutes on " +
                (hostOf(signWeb.url).ifEmpty { "a blank page" }) +
                ". Check the connection and try again.")
            return@check
          }
          val host = hostOf(signWeb.url)
          val google = googleJar()
          val youtube = youtubeJar()
          // google first, youtube overrides per name.
          val merged = LinkedHashMap(google)
          merged.putAll(youtube)
          val auth = hasAuth(merged)
          if (auth && authSince == 0L) authSince = nowMs
          if (!auth) authSince = 0L
          val minted = !youtube["LOGIN_INFO"].isNullOrEmpty() ||
            hasAuth(youtube)
          val cookie = merged.entries
            .joinToString("; ") { "${it.key}=${it.value}" }
          if (isYoutubeHost(host)) {
            if (youtubeSince == 0L) {
              youtubeSince = System.currentTimeMillis()
            }
            if (youtubeFinished && auth && minted) {
              if (readySince == 0L) {
                readySince = System.currentTimeMillis()
              } else if (System.currentTimeMillis() - readySince >= 1000) {
                finishSignIn(cookie); return@check
              }
            } else {
              readySince = 0L
            }
            // Fallback: YouTube page loaded and a Google session
            // exists, but the youtube jar never minted in 15s.
            // Hand the merged cookie over anyway; Rust validates
            // it online and reports honestly instead of hanging.
            if (youtubeFinished && auth &&
              System.currentTimeMillis() - youtubeSince > 15000) {
              finishSignIn(cookie); return@check
            }
            // Page never reports finished (redirect loop / SPA
            // churn resets youtubeFinished) but the cookies are
            // minted and stable: hand over after 20s on-host.
            if (!youtubeFinished && auth && minted &&
              System.currentTimeMillis() - youtubeSince > 20000) {
              finishSignIn(cookie); return@check
            }
          } else {
            youtubeSince = 0L
            readySince = 0L
            // Google session exists but we landed elsewhere
            // (mail/myaccount/consent done): go mint the YouTube
            // cookies. Never hijack accounts.google.com —
            // login/2FA may still be in progress there — and
            // give consent pages a minute for the user's tap
            // before treating them as stuck.
            val consent = host.startsWith("consent.")
            val authStableMs = if (authSince == 0L) 0L
              else System.currentTimeMillis() - authSince
            if (auth && !sentToYoutube &&
              host != "accounts.google.com" && host.isNotEmpty() &&
              (!consent && authStableMs > 3000 ||
                consent && authStableMs > 60000)) {
              sentToYoutube = true
              youtubeFinished = false
              signWeb.loadUrl("https://www.youtube.com/")
              scheduleCheck(); return@check
            }
          }
          scheduleCheck()
        }
        signWeb.webViewClient = object : WebViewClient() {
          override fun onPageStarted(
            view: WebView?, url: String?,
            favicon: android.graphics.Bitmap?
          ) {
            if (isYoutubeHost(hostOf(url))) youtubeFinished = false
          }
          override fun onPageFinished(view: WebView?, url: String?) {
            if (isYoutubeHost(hostOf(url))) youtubeFinished = true
            checkFn?.invoke()
          }
        }
        // Clear any stale session first, then start (async wipe
        // must finish before the login page loads). Continue URL
        // encoded exactly like desktop login.rs START_URL.
        cm.removeAllCookies {
          cm.flush()
          runOnUiThread {
            signWeb.loadUrl(
              "https://accounts.google.com/ServiceLogin?service=youtube" +
              "&continue=https%3A%2F%2Fwww.youtube.com%2F")
            scheduleCheck()
          }
        }
      }
    }
  }

  private fun pipSupported(): Boolean =
    Build.VERSION.SDK_INT >= 26 &&
      packageManager.hasSystemFeature(
        PackageManager.FEATURE_PICTURE_IN_PICTURE)

  private fun pipParams(): PictureInPictureParams {
    val aspect = if (pipVideoWidth > 0 && pipVideoHeight > 0) {
      val ratio = pipVideoWidth.toDouble() / pipVideoHeight
      when {
        ratio > 2.39 -> Rational(239, 100)
        ratio < 100.0 / 239 -> Rational(100, 239)
        else -> Rational(pipVideoWidth, pipVideoHeight)
      }
    } else Rational(16, 9)
    val intent = Intent(ACTION_PIP_TOGGLE).setPackage(packageName)
    val pending = PendingIntent.getBroadcast(
      this, ACTION_PIP_TOGGLE.hashCode(), intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val action = RemoteAction(
      Icon.createWithResource(this,
        if (pipPlaying) R.drawable.ic_pip_pause else R.drawable.ic_pip_play),
      if (pipPlaying) "Pause" else "Play",
      if (pipPlaying) "Pause" else "Play", pending)
    val builder = PictureInPictureParams.Builder()
      .setAspectRatio(aspect)
      .setActions(listOf(action))
    if (Build.VERSION.SDK_INT >= 31) {
      builder.setAutoEnterEnabled(pipActive && pipAutoEnter)
      builder.setSeamlessResizeEnabled(true)
    }
    return builder.build()
  }

  private fun enterPipNow() {
    if (!pipSupported() || !pipActive || isInPictureInPictureMode) return
    try { enterPictureInPictureMode(pipParams()) } catch (_: Exception) {}
  }

  private val pipReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == ACTION_PIP_TOGGLE) {
        mainWebView?.evaluateJavascript(
          "window.__vertexPipToggle && window.__vertexPipToggle()", null)
      }
    }
  }

  override fun onUserLeaveHint() {
    if (pipActive && pipAutoEnter && Build.VERSION.SDK_INT < 31) enterPipNow()
    super.onUserLeaveHint()
  }

  override fun onPictureInPictureModeChanged(
    isInPictureInPictureMode: Boolean,
    newConfig: android.content.res.Configuration
  ) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    mainWebView?.evaluateJavascript(
      "window.__vertexPipMode && window.__vertexPipMode($isInPictureInPictureMode)",
      null)
    if (!isInPictureInPictureMode && pipActive && !backgroundActive) {
      mainHandler.postDelayed({
        if (!activityResumed && !isInPictureInPictureMode && pipActive) {
          pipActive = false
          mainWebView?.evaluateJavascript(
            "window.__vertexPipClose && window.__vertexPipClose()", null)
          mainWebView?.onPause()
          mainWebView?.pauseTimers()
          webViewPausedForPipDismiss = true
        }
      }, 800)
    }
  }

  override fun onPause() {
    activityResumed = false
    super.onPause()
    if ((Build.VERSION.SDK_INT >= 26 && isInPictureInPictureMode) ||
        backgroundActive) {
      // Undo Wry's WebView pause so the player keeps running
      // under the foreground service (phone-verdict gate:
      // screen-off WebView playback).
      mainWebView?.onResume()
    }
  }

  override fun onResume() {
    super.onResume()
    activityResumed = true
    if (webViewPausedForPipDismiss) {
      webViewPausedForPipDismiss = false
      mainWebView?.resumeTimers()
      mainWebView?.onResume()
    }
  }

  /**
   * System back: renderer first (window.__vertexNativeBack ->
   * "handled" | "exit"); before it boots, native double-back
   * warning. Single back never exits.
   */
  private fun installBackCallback(webView: WebView) {
    if (backCallbackAdded) return
    backCallbackAdded = true
    onBackPressedDispatcher.addCallback(this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          // Sign-in overlay first: back walks its history, then
          // closes it — never the app hidden behind it.
          if (signInBackHandler?.invoke() == true) return
          webView.evaluateJavascript(
            "window.__vertexNativeBack ? window.__vertexNativeBack() : 'unhandled'"
          ) { result ->
            when {
              result != null && result.contains("exit") -> finish()
              result != null && result.contains("handled") -> Unit
              else -> {
                val now = System.currentTimeMillis()
                if (now - lastBackWarnAt < 2000) {
                  lastBackWarnAt = 0L
                  finish()
                } else {
                  lastBackWarnAt = now
                  Toast.makeText(this@MainActivity,
                    "Press back again to exit", Toast.LENGTH_SHORT).show()
                }
              }
            }
          }
        }
      })
  }

  companion object {
    private const val ACTION_PIP_TOGGLE = "net.youtube.desktop.PIP_TOGGLE"
    private const val BRANDING_PREFS = "branding"
    @Volatile private var webViewRef: WeakReference<WebView>? = null

    /** Notification / MediaSession actions -> frontend. */
    fun dispatchMediaAction(action: String) {
      val webView = webViewRef?.get() ?: return
      webView.post {
        webView.evaluateJavascript(
          "window.__vertexMediaAction && window.__vertexMediaAction('$action')",
          null)
      }
    }
  }
}
