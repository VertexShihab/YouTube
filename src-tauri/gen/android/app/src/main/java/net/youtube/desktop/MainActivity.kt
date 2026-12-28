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
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Outline
import android.graphics.drawable.GradientDrawable
import android.graphics.PorterDuff
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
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
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewOutlineProvider
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.ui.PlayerView
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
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
 * / isColdLaunch / setNativeNav(tab, visible, dark).
 * Kotlin -> JS: __vertexPipMode, __vertexPipToggle,
 * __vertexPipClose, __vertexMediaAction, __vertexNativeBack,
 * __vertexNativeNav(tab) on native bottom-nav tap.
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
  private var pipFromMini = false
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
  @Volatile private var insetBottomPx = 0
  @Volatile private var statusBarHidden = false

  // Native bottom nav (RVX pivot bar) overlaying the WebView
  // bottom in the decor view, above the gesture inset. Hidden
  // until JS first reports state via setNativeNav, so it never
  // covers boot or watch; JS owns visibility (watch / overlay /
  // hide-nav settings), native additionally force-hides it in
  // player fullscreen and PiP. Geometry mirrors the web nav it
  // replaces (mobile.css v11): 52dp bar, 5 equal cells (72dp at
  // 360dp wide), 24dp icon, 10sp label, 3dp gap, selected =
  // fill icon, no pill. You shows the signed-in avatar
  // (letter disc until the photo loads, person icon signed
  // out); order/hide/glass/labels come from JS config.
  private data class NativeNavTab(
    val id: String, val label: String,
    val outline: Int, val fill: Int, val glyph: String = "")
  private val nativeNavTabs = listOf(
    NativeNavTab("home", "Home",
      R.drawable.nav_home_outline, R.drawable.nav_home_fill),
    NativeNavTab("shorts", "Shorts",
      R.drawable.nav_shorts_outline, R.drawable.nav_shorts_fill),
    NativeNavTab("subs", "Subscriptions",
      R.drawable.nav_subs_outline, R.drawable.nav_subs_fill),
    NativeNavTab("notifications", "Notifications",
      R.drawable.nav_bell_outline, R.drawable.nav_bell_fill),
    NativeNavTab("you", "You",
      R.drawable.nav_you_outline, R.drawable.nav_you_fill),
    // Custom items have no RVX drawable in the shell; plain
    // text glyphs (no emoji in UI, standing rule).
    NativeNavTab("search", "Search", 0, 0, "⌕"),
    NativeNavTab("create", "Create", 0, 0, "+"),
    NativeNavTab("watchlater", "Watch later", 0, 0, "◷"))
  // Nav customization + You avatar, reported by JS as JSON
  // (nativeNavConfig in app.js mirrors paintNavVisibility).
  @Volatile private var nativeNavConfigJson = ""
  @Volatile private var nativeNavItems: List<String> =
    listOf("home", "shorts", "subs", "notifications", "you")
  @Volatile private var nativeNavLabels = true
  @Volatile private var nativeNavNarrow = false
  @Volatile private var nativeNavStyle = "Default"
  @Volatile private var nativeNavGlass = false
  @Volatile private var nativeNavGlassOpacity = 20
  @Volatile private var nativeNavGlassRound = true
  @Volatile private var nativeNavGlassEdge = true
  @Volatile private var nativeNavGlassHeight = 100
  @Volatile private var nativeNavGlassWidth = 100
  @Volatile private var nativeNavGlassGap = 48
  @Volatile private var nativeNavGlassBottom = 14
  @Volatile private var nativeNavAvatarUrl = ""
  @Volatile private var nativeNavAvatarLetter = ""
  private var nativeNavAvatarBitmap: Bitmap? = null
  private var nativeNavAvatarLoadedFor = ""
  private val navImagePool = Executors.newSingleThreadExecutor()
  private var nativeNavBar: LinearLayout? = null
  private val nativeNavCells = mutableMapOf<String, LinearLayout>()
  private val nativeNavIcons = mutableMapOf<String, ImageView>()
  private val nativeNavGlyphs = mutableMapOf<String, TextView>()
  private val nativeNavLabelViews = mutableMapOf<String, TextView>()
  @Volatile private var nativeNavTab = "home"
  @Volatile private var nativeNavVisible = false
  @Volatile private var nativeNavDark = true
  @Volatile private var playerFullscreen = false

  // Native mini over Home: collapse in NativePlayerActivity
  // hands the payload here (miniHandoff); this activity hosts
  // a Media3 mini above the tab screens so Home/Subscriptions/
  // You stay usable under it, RVX-style. Tap expands back to
  // the native watch activity at the mini position.
  private var nativeMiniBox: FrameLayout? = null
  private var nativeMiniPlayer: ExoPlayer? = null
  private var nativeMiniPayload: JSONObject? = null
  private var nativeMiniPlayBtn: ImageView? = null
  private var nativeMiniProgress: View? = null
  private var nativeMiniTitle: TextView? = null
  private var nativeMiniChannel: TextView? = null
  private val nativeMiniSkippedOnce = mutableSetOf<String>()
  private val nativeMiniTick = object : Runnable {
    override fun run() {
      val player = nativeMiniPlayer ?: return
      val box = nativeMiniBox ?: return
      if (box.visibility != View.VISIBLE) return
      if (player.duration > 0) {
        val lp = nativeMiniProgress?.layoutParams
        if (lp != null) {
          lp.width = (box.width * player.currentPosition /
            player.duration).toInt()
          nativeMiniProgress?.layoutParams = lp
        }
      }
      nativeMiniSponsorSkip(player)
      mainHandler.postDelayed(this, 500)
    }
  }

  /**
   * Register the selected icon's splash theme with the system.
   * android:theme on an activity-alias is silently ignored by
   * Android (only the target activity's theme counts), so the
   * per-icon animated splash never played from the alias theme.
   * SplashScreen.setSplashScreenTheme (API 31+) is the real
   * route: the system stores it and uses it on the next cold
   * start, whichever launcher alias starts the app.
   */
  private fun applySplashTheme(icon: String, mode: String) {
    if (Build.VERSION.SDK_INT < 31) return
    val theme = Branding.THEMES[icon + mode] ?: return
    try { splashScreen.setSplashScreenTheme(theme) } catch (_: Exception) {}
  }

  private fun applyStoredSplashTheme() {
    val prefs = getSharedPreferences(BRANDING_PREFS, Context.MODE_PRIVATE)
    var icon = prefs.getString("icon", "revancify-red") ?: "revancify-red"
    if (icon !in Branding.ICONS) icon = "revancify-red"
    val useSystemSplash = prefs.getBoolean("useSystemSplash", true)
    val disableSystemSplash = prefs.getBoolean("disableSystemSplash", true)
    val splashStyle = prefs.getString("splashStyle", "Color")
    val mode = when {
      useSystemSplash && splashStyle != "Disabled" -> ":systemsplash"
      disableSystemSplash -> ":splashless"
      else -> ""
    }
    applySplashTheme(icon, mode)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    coldLaunch = savedInstanceState == null
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Existing installs: register the stored icon's splash
    // animation for the next cold start even if settings are
    // never opened again.
    applyStoredSplashTheme()
    val filter = IntentFilter(ACTION_PIP_TOGGLE)
    if (Build.VERSION.SDK_INT >= 33) {
      registerReceiver(pipReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      registerReceiver(pipReceiver, filter)
    }
  }

  override fun onDestroy() {
    releaseNativeMini()
    signInBackHandler = null
    nativeNavBar = null
    nativeNavCells.clear()
    nativeNavIcons.clear()
    nativeNavLabelViews.clear()
    nativeNavGlyphs.clear()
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
    installNativeNav()
    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val density = resources.displayMetrics.density.toDouble()
      insetTopPx = bars.top
      insetBottomPx = bars.bottom
      insetTopDp = bars.top / density
      insetBottomDp = bars.bottom / density
      // Native nav sits above the gesture/nav inset: its
      // bottom padding is the real inset, bar painted through.
      updateNativeNav()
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
          applySplashTheme(icon, mode)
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
        playerFullscreen = enabled
        updateNativeNav()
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
        playerFullscreen = enabled
        updateNativeNav()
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
     * downloaded path and offers Install again),
     * "missing-file" / "not-apk" / "outside-storage" or
     * "error:<msg>".
     *
     * Root cause of the v1.3.23 "missing" report: Tauri's
     * Android app_data_dir is dataDir/<identifier>, i.e.
     * /data/user/0/<pkg>/net.youtube.desktop/updates — NOT
     * under filesDir or cacheDir, so the old filesDir/cacheDir
     * allowlist rejected every downloaded update, and the
     * FileProvider roots (files-path/cache-path) cannot serve
     * that folder either. Fix: accept any APK inside the
     * app's private storage (dataDir and below), then copy it
     * into cacheDir/update-install, which cache-path serves,
     * and hand the installer that copy.
     */
    @JavascriptInterface
    fun installApk(path: String): String {
      return try {
        val file = File(path).canonicalFile
        if (!file.isFile) return "missing-file"
        if (!file.name.endsWith(".apk")) return "not-apk"
        val roots = listOfNotNull(
          dataDir, filesDir, cacheDir,
          getExternalFilesDir(null), externalCacheDir
        ).map { it.canonicalFile }
        if (roots.none { file.path.startsWith(it.path + File.separator) }) {
          return "outside-storage"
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
        val installDir = File(cacheDir, "update-install")
        if (!installDir.isDirectory && !installDir.mkdirs()) {
          return "error:cannot create install folder"
        }
        val staged = File(installDir, file.name).canonicalFile
        if (staged.path != file.path) {
          // Drop stale staged copies so cache does not grow
          // one APK per release.
          installDir.listFiles()?.forEach {
            if (it.isFile && it.name != file.name) it.delete()
          }
          file.inputStream().use { input ->
            staged.outputStream().use { output -> input.copyTo(output) }
          }
          if (staged.length() != file.length()) {
            staged.delete()
            return "error:staged copy size mismatch"
          }
        }
        val uri = FileProvider.getUriForFile(
          this@MainActivity, "$packageName.fileprovider", staged)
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

    /** Native Media3 player (RVX shell phase 1). */
    @JavascriptInterface
    fun openNativePlayer(json: String): Boolean {
      runOnUiThread { hideNativeMini(release = true) }
      return try {
        val intent = Intent(this@MainActivity, NativePlayerActivity::class.java)
        intent.putExtra(NativePlayerActivity.EXTRA_PAYLOAD, json)
        runOnUiThread { startActivity(intent) }
        true
      } catch (_: Exception) { false }
    }

    @JavascriptInterface
    fun nativePlayerState(): String = NativePlayerActivity.lastState

    /** Native Shorts pager (phase 2). */
    @JavascriptInterface
    fun openNativeShorts(json: String): Boolean {
      runOnUiThread { hideNativeMini(release = true) }
      return try {
        val intent = Intent(this@MainActivity, NativeShortsActivity::class.java)
        intent.putExtra(NativeShortsActivity.EXTRA_PAYLOAD, json)
        runOnUiThread { startActivity(intent) }
        true
      } catch (_: Exception) { false }
    }

    /** Native Vertex Settings list (phase 3); category pick
     * returns via NativeSettingsActivity.lastPick polled on
     * resume and pushed to JS. */
    @JavascriptInterface
    fun openNativeSettings(json: String): Boolean {
      return try {
        val o = JSONObject(json)
        val intent = Intent(this@MainActivity, NativeSettingsActivity::class.java)
        intent.putExtra(NativeSettingsActivity.EXTRA_CATEGORIES,
          o.optJSONArray("categories")?.toString() ?: "[]")
        if (o.has("dark")) intent.putExtra(
          NativeSettingsActivity.EXTRA_DARK, o.optBoolean("dark", true))
        intent.putExtra(NativeSettingsActivity.EXTRA_TITLE,
          o.optString("title", "Vertex Settings"))
        o.optString("accent").takeIf { it.isNotEmpty() }?.let {
          intent.putExtra(NativeSettingsActivity.EXTRA_ACCENT, it) }
        runOnUiThread { startActivity(intent) }
        true
      } catch (_: Exception) { false }
    }

    /**
     * Native bottom nav state. tab is one of home / shorts /
     * subs / notifications / you (the web nav's data-tab ids);
     * an unknown tab clears the selection. visible is JS-owned
     * (false on boot until ready, watch, overlays, hide-nav
     * settings); dark picks white-on-#0f0f0f vs #0f0f0f-on-
     * white, matching the CSS --bg/--text tokens. Tap goes
     * back as window.__vertexNativeNav(tab). The Rust
     * __vertexNative wrapper does not expose this yet, so JS
     * calls VertexNativeNative.setNativeNav directly (or the
     * wrapper gains a setNativeNav delegate in lib.rs).
     */
    @JavascriptInterface
    fun setNativeNav(tab: String, visible: Boolean, dark: Boolean,
                     configJson: String) {
      nativeNavTab = tab
      nativeNavVisible = visible
      nativeNavDark = dark
      val changed = configJson != nativeNavConfigJson
      if (changed) {
        nativeNavConfigJson = configJson
        try {
          val c = JSONObject(configJson)
          val arr = c.optJSONArray("items") ?: JSONArray()
          val ids = mutableListOf<String>()
          for (i in 0 until arr.length()) {
            val id = arr.optJSONObject(i)?.optString("id") ?: ""
            if (nativeNavTabs.any { it.id == id } && id !in ids) ids.add(id)
          }
          if (ids.isNotEmpty()) nativeNavItems = ids
          nativeNavLabels = c.optBoolean("labels", true)
          nativeNavNarrow = c.optBoolean("narrow", false)
          nativeNavStyle = c.optString("style", "Default")
          nativeNavGlass = c.optBoolean("glass", false)
          nativeNavGlassOpacity = c.optInt("glassOpacity", 20)
          nativeNavGlassRound = c.optBoolean("glassRound", true)
          nativeNavGlassEdge = c.optBoolean("glassEdge", true)
          nativeNavGlassHeight = c.optInt("glassHeight", 100)
          nativeNavGlassWidth = c.optInt("glassWidth", 100)
          nativeNavGlassGap = c.optInt("glassGap", 48)
          nativeNavGlassBottom = c.optInt("glassBottom", 14)
          nativeNavAvatarUrl = c.optString("avatarUrl", "")
          nativeNavAvatarLetter = c.optString("avatarLetter", "")
        } catch (_: Exception) {}
      }
      runOnUiThread {
        if (changed) rebuildNativeNavCells()
        updateNativeNav()
        loadNativeNavAvatar()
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

  private fun dp(value: Int): Int =
    (value * resources.displayMetrics.density + 0.5f).toInt()

  /**
   * Build the native bottom nav once, as the decor view's
   * bottom overlay (same layer the sign-in overlay uses; that
   * overlay is added later, so it covers the nav while up).
   * Icons are the exact RVX PNGs from the renderer assets
   * (drawable-nodpi copies, black-on-transparent), tinted
   * SRC_IN like the CSS mask + currentColor they replace.
   */
  private fun installNativeNav() {
    if (nativeNavBar != null) {
      updateNativeNav()
      return
    }
    val bar = LinearLayout(this)
    bar.orientation = LinearLayout.HORIZONTAL
    bar.gravity = Gravity.CENTER
    bar.visibility = View.GONE
    nativeNavBar = bar
    rebuildNativeNavCells()
    val decor = window.decorView as ViewGroup
    decor.addView(bar, FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
      Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL))
    updateNativeNav()
  }

  /** (Re)build nav cells from the JS-reported customization:
   * saved order, hidden items removed, Search/Create/Watch
   * later glyph items, You avatar slot. */
  private fun rebuildNativeNavCells() {
    val bar = nativeNavBar ?: return
    bar.removeAllViews()
    nativeNavCells.clear()
    nativeNavIcons.clear()
    nativeNavGlyphs.clear()
    nativeNavLabelViews.clear()
    for (id in nativeNavItems) {
      val tab = nativeNavTabs.firstOrNull { it.id == id } ?: continue
      val cell = LinearLayout(this)
      cell.orientation = LinearLayout.VERTICAL
      cell.gravity = Gravity.CENTER
      cell.isClickable = true
      cell.isFocusable = true
      cell.contentDescription = tab.label
      cell.background = RippleDrawable(
        ColorStateList.valueOf(0x26808080), null, null)
      val icon = ImageView(this)
      icon.scaleType = ImageView.ScaleType.CENTER_CROP
      icon.importantForAccessibility =
        View.IMPORTANT_FOR_ACCESSIBILITY_NO
      // You avatar is a circle; other icons are square masks.
      if (tab.id == "you") {
        icon.clipToOutline = true
        icon.outlineProvider = object : ViewOutlineProvider() {
          override fun getOutline(view: View, outline: Outline) {
            outline.setOval(0, 0, view.width, view.height)
          }
        }
      }
      val glyph = TextView(this)
      glyph.text = tab.glyph
      glyph.textSize = 24f
      glyph.gravity = Gravity.CENTER
      glyph.includeFontPadding = false
      glyph.importantForAccessibility =
        View.IMPORTANT_FOR_ACCESSIBILITY_NO
      glyph.visibility = if (tab.glyph.isEmpty()) View.GONE else View.VISIBLE
      icon.visibility = if (tab.glyph.isEmpty()) View.VISIBLE else View.GONE
      val label = TextView(this)
      label.text = tab.label
      label.textSize = 10f
      label.typeface = Typeface.create("sans-serif", Typeface.NORMAL)
      label.gravity = Gravity.CENTER
      label.maxLines = 1
      label.ellipsize = TextUtils.TruncateAt.END
      label.includeFontPadding = false
      label.importantForAccessibility =
        View.IMPORTANT_FOR_ACCESSIBILITY_NO
      cell.addView(icon, LinearLayout.LayoutParams(dp(24), dp(24)))
      cell.addView(glyph, LinearLayout.LayoutParams(dp(24), dp(24)))
      val labelParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
      labelParams.topMargin = dp(3)
      cell.addView(label, labelParams)
      cell.setOnClickListener {
        if (tab.id in listOf("home", "shorts", "subs",
            "notifications", "you")) {
          nativeNavTab = tab.id
          updateNativeNav()
        }
        mainWebView?.evaluateJavascript(
          "window.__vertexNativeNav && " +
            "window.__vertexNativeNav('" + tab.id + "')", null)
      }
      nativeNavCells[tab.id] = cell
      nativeNavIcons[tab.id] = icon
      nativeNavGlyphs[tab.id] = glyph
      nativeNavLabelViews[tab.id] = label
      val cellHeight = if (nativeNavGlass)
        dp(nativeNavGlassHeight.coerceIn(44, 160)) else dp(52)
      val lp = if (nativeNavNarrow && !nativeNavGlass)
        LinearLayout.LayoutParams(dp(56), cellHeight)
      else LinearLayout.LayoutParams(0, cellHeight, 1f)
      if (nativeNavGlass) {
        val m = dp(min(nativeNavGlassGap, 16) / 2)
        lp.leftMargin = m; lp.rightMargin = m
      }
      bar.addView(cell, lp)
    }
  }

  private fun loadNativeNavAvatar() {
    val url = nativeNavAvatarUrl
    if (url.isEmpty() || url == nativeNavAvatarLoadedFor) return
    nativeNavAvatarLoadedFor = url
    navImagePool.execute {
      try {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 8000
        conn.readTimeout = 8000
        conn.setRequestProperty("User-Agent",
          "com.google.android.youtube/21.45.90 (Linux; U; Android 14) gzip")
        val bmp = conn.inputStream.use { BitmapFactory.decodeStream(it) }
        if (bmp != null && url == nativeNavAvatarUrl) {
          nativeNavAvatarBitmap = bmp
          runOnUiThread { updateNativeNav() }
        }
      } catch (_: Exception) {
        // Letter disc / person icon stays; never a blank slot.
        if (url == nativeNavAvatarLoadedFor) nativeNavAvatarLoadedFor = ""
      }
    }
  }

  /** UI thread only (bridge hops via runOnUiThread). */
  private fun updateNativeNav() {
    val bar = nativeNavBar ?: return
    val show = nativeNavVisible && !playerFullscreen &&
      !isInPictureInPictureMode
    bar.visibility = if (show) View.VISIBLE else View.GONE
    val fg = if (nativeNavDark) Color.WHITE
      else Color.rgb(15, 15, 15)
    val baseBg = if (nativeNavDark) Color.rgb(15, 15, 15) else Color.WHITE
    // Glass capsule / style translucency, mirroring the web
    // nav CSS variables paintNavVisibility sets.
    val alpha = when {
      nativeNavGlass ->
        (nativeNavGlassOpacity.coerceIn(0, 100) * 255 / 100)
      nativeNavStyle == "Transparent" -> 0
      nativeNavStyle == "Translucent" -> 184
      else -> 255
    }
    val bgColor = Color.argb(alpha, Color.red(baseBg),
      Color.green(baseBg), Color.blue(baseBg))
    if (nativeNavGlass) {
      val h = dp(nativeNavGlassHeight.coerceIn(44, 160))
      bar.background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = if (nativeNavGlassRound) h / 2f else dp(16).toFloat()
        setColor(bgColor)
        if (nativeNavGlassEdge) setStroke(dp(1),
          Color.argb(64, Color.red(fg), Color.green(fg), Color.blue(fg)))
      }
      val lp = bar.layoutParams as? FrameLayout.LayoutParams
      if (lp != null) {
        val screenW = resources.displayMetrics.widthPixels
        lp.width = (screenW * nativeNavGlassWidth.coerceIn(50, 100) / 100)
        lp.bottomMargin = insetBottomPx + dp(nativeNavGlassBottom)
        lp.gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
        bar.layoutParams = lp
      }
      bar.setPadding(dp(8), 0, dp(8), 0)
    } else {
      bar.background = null
      bar.setBackgroundColor(bgColor)
      val lp = bar.layoutParams as? FrameLayout.LayoutParams
      if (lp != null) {
        lp.width = ViewGroup.LayoutParams.MATCH_PARENT
        lp.bottomMargin = 0
        bar.layoutParams = lp
      }
      // Bar height = 52dp cells + gesture inset padding.
      bar.setPadding(0, 0, 0, insetBottomPx)
    }
    for (id in nativeNavItems) {
      val tab = nativeNavTabs.firstOrNull { it.id == id } ?: continue
      val selected = tab.id == nativeNavTab
      nativeNavCells[tab.id]?.isSelected = selected
      nativeNavGlyphs[tab.id]?.let { glyph ->
        glyph.setTextColor(fg)
        if (tab.id == "you") {
          // Signed in but photo not loaded/failed: letter disc
          // (web nav twin), never a blank or broken slot.
          val letterMode = nativeNavAvatarBitmap == null &&
            nativeNavAvatarLetter.isNotEmpty()
          glyph.text = if (letterMode) nativeNavAvatarLetter else tab.glyph
          glyph.textSize = if (letterMode) 13f else 24f
          glyph.visibility = if (letterMode) View.VISIBLE else View.GONE
          nativeNavIcons[tab.id]?.visibility =
            if (letterMode) View.GONE else View.VISIBLE
          if (letterMode) glyph.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(if (nativeNavDark) Color.rgb(40, 40, 40)
              else Color.rgb(242, 242, 242))
            if (selected) setStroke(dp(2), fg)
          } else glyph.background = null
        }
      }
      nativeNavLabelViews[tab.id]?.let { label ->
        label.setTextColor(fg)
        label.visibility = if (nativeNavLabels) View.VISIBLE else View.GONE
      }
      nativeNavIcons[tab.id]?.let { icon ->
        if (tab.id == "you" && nativeNavAvatarBitmap != null &&
            nativeNavAvatarUrl.isNotEmpty()) {
          // Signed-in avatar replaces the person icon (RVX);
          // selected gets a ring, no tint on the photo.
          icon.setImageBitmap(nativeNavAvatarBitmap)
          icon.clearColorFilter()
          icon.background = if (selected) GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.TRANSPARENT)
            setStroke(dp(2), fg)
          } else null
          icon.setPadding(if (selected) dp(2) else 0,
            if (selected) dp(2) else 0,
            if (selected) dp(2) else 0,
            if (selected) dp(2) else 0)
        } else if (tab.outline != 0) {
          icon.setImageResource(if (selected) tab.fill else tab.outline)
          icon.setColorFilter(fg,
            android.graphics.PorterDuff.Mode.SRC_IN)
          icon.background = null
          icon.setPadding(0, 0, 0, 0)
        }
      }
    }
    // Keep the mini above the nav bar height it sits over.
    layoutNativeMini()
  }


  /* ---------------- native mini over Home ---------------- */

  private fun nativeMiniWidthPx(payload: JSONObject): Int {
    val dip = payload.optJSONObject("mini")?.optInt("widthDip", 192) ?: 192
    val screenDip = resources.displayMetrics.widthPixels /
      resources.displayMetrics.density
    return dp(dip.coerceIn(170, max(170, (screenDip - 24).toInt())))
  }

  private fun installNativeMini() {
    if (nativeMiniBox != null) return
    // RVX modern miniplayer: video only, no title/channel bar.
    // Play + close overlay the video (bottom-right, like the
    // web floating mini); progress sits on the bottom edge.
    // Title/channel render only when the Hide title and
    // channel setting is off (payload mini.hideTitle).
    val box = FrameLayout(this).apply {
      elevation = dp(8).toFloat()
      visibility = View.GONE
      setBackgroundColor(Color.BLACK)
      setOnTouchListener { _, ev -> nativeMiniTouch(ev) }
    }
    val playerView = PlayerView(this).apply {
      useController = false
      isClickable = false
      isFocusable = false
      setBackgroundColor(Color.BLACK)
      tag = "native-mini-player-view"
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT)
    }
    box.addView(playerView)
    val titles = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      tag = "native-mini-titles"
      visibility = View.GONE
      setPadding(dp(8), dp(14), dp(76), dp(6))
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM)
    }
    nativeMiniTitle = TextView(this).apply {
      textSize = 12f
      typeface = Typeface.DEFAULT_BOLD
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      setTextColor(Color.WHITE)
      setShadowLayer(6f, 0f, 1f, Color.BLACK)
    }
    nativeMiniChannel = TextView(this).apply {
      textSize = 11f
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      setTextColor(Color.rgb(220, 220, 220))
      setShadowLayer(6f, 0f, 1f, Color.BLACK)
    }
    titles.addView(nativeMiniTitle)
    titles.addView(nativeMiniChannel)
    box.addView(titles)
    // RVX modern_miniplayer_controls_overlay: expand top-start,
    // close top-end, play centre (48dp, 4dp padding).
    box.addView(ImageView(this).apply {
      setImageResource(R.drawable.player_mini_expand)
      setColorFilter(Color.WHITE)
      scaleType = ImageView.ScaleType.FIT_CENTER
      setPadding(dp(8), dp(8), dp(8), dp(8))
      isClickable = false
      layoutParams = FrameLayout.LayoutParams(dp(36), dp(36),
        Gravity.TOP or Gravity.START)
    })
    nativeMiniPlayBtn = ImageView(this).apply {
      setImageResource(R.drawable.player_pause)
      scaleType = ImageView.ScaleType.FIT_CENTER
      setPadding(dp(4), dp(4), dp(4), dp(4))
      layoutParams = FrameLayout.LayoutParams(dp(48), dp(48),
        Gravity.CENTER)
      setOnClickListener {
        val player = nativeMiniPlayer ?: return@setOnClickListener
        if (player.playbackState == Player.STATE_ENDED) {
          player.seekTo(0); player.play()
        } else if (player.isPlaying) player.pause() else player.play()
        setImageResource(if (player.playWhenReady)
          R.drawable.player_pause else R.drawable.player_mini_play)
      }
    }
    box.addView(nativeMiniPlayBtn)
    box.addView(ImageView(this).apply {
      setImageResource(R.drawable.player_mini_close)
      scaleType = ImageView.ScaleType.FIT_CENTER
      setPadding(dp(8), dp(8), dp(8), dp(8))
      tag = "native-mini-close"
      layoutParams = FrameLayout.LayoutParams(dp(36), dp(36),
        Gravity.TOP or Gravity.END)
      setOnClickListener { closeNativeMini() }
    })
    val track = FrameLayout(this).apply {
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(2), Gravity.BOTTOM)
    }
    nativeMiniProgress = View(this).apply {
      setBackgroundColor(0xFFCC0000.toInt())
      layoutParams = FrameLayout.LayoutParams(0,
        ViewGroup.LayoutParams.MATCH_PARENT)
    }
    track.addView(nativeMiniProgress)
    box.addView(track)
    nativeMiniBox = box
    val decor = window.decorView as ViewGroup
    decor.addView(box, FrameLayout.LayoutParams(
      dp(192), dp(108), Gravity.BOTTOM or Gravity.END))
  }

  private fun layoutNativeMini() {
    val box = nativeMiniBox ?: return
    val payload = nativeMiniPayload ?: return
    val width = nativeMiniWidthPx(payload)
    val lp = box.layoutParams as? FrameLayout.LayoutParams ?: return
    lp.width = width
    lp.height = width * 9 / 16
    lp.rightMargin = dp(12)
    // Sit above the native nav (52dp + inset, or glass height
    // + bottom spacing) so it never covers the tab bar.
    val navH = if (!nativeNavVisible) 0
      else if (nativeNavGlass)
        dp(nativeNavGlassHeight.coerceIn(44, 160)) +
          dp(nativeNavGlassBottom) + insetBottomPx
      else dp(52) + insetBottomPx
    lp.bottomMargin = navH + dp(12)
    lp.gravity = Gravity.BOTTOM or Gravity.END
    box.layoutParams = lp
    // Name off by default (RVX modern mini / Shihab order).
    val hideTitle = payload.optJSONObject("mini")
      ?.optBoolean("hideTitle", true) ?: true
    box.findViewWithTag<View>("native-mini-titles")?.visibility =
      if (hideTitle) View.GONE else View.VISIBLE
  }

  private fun nativeMiniSource(stream: JSONObject): MediaSource {
    val factory = DefaultHttpDataSource.Factory()
      .setUserAgent(
        "com.google.android.youtube/21.45.90 (Linux; U; Android 14) gzip")
      .setAllowCrossProtocolRedirects(true)
    val kind = stream.optString("kind")
    val url = stream.optString("url")
    val video: MediaSource = if (kind == "hls") {
      HlsMediaSource.Factory(factory)
        .createMediaSource(MediaItem.fromUri(url))
    } else {
      ProgressiveMediaSource.Factory(factory)
        .createMediaSource(MediaItem.fromUri(url))
    }
    val audioUrl = stream.optString("audioUrl")
    // dash_pair merged on one timeline: the no-audio fix,
    // same as the native watch player.
    return if (kind != "hls" && audioUrl.isNotEmpty() &&
        audioUrl != url) {
      MergingMediaSource(video,
        ProgressiveMediaSource.Factory(factory)
          .createMediaSource(MediaItem.fromUri(audioUrl)))
    } else video
  }

  /** Consume a collapse handoff and show the mini over the
   * current tab screen. UI thread only. */
  private fun showNativeMini(handoffJson: String) {
    val payload = try { JSONObject(handoffJson) }
      catch (_: Exception) { return }
    val streams = payload.optJSONArray("streams") ?: JSONArray()
    if (streams.length() == 0) return
    installNativeMini()
    nativeMiniPayload = payload
    nativeMiniSkippedOnce.clear()
    nativeMiniTitle?.text = payload.optString("title")
    nativeMiniChannel?.text = payload.optString("channel")
    val startHeight = payload.optInt("startHeight", 0)
    // Same rank as the native player: a silent dash_pair twin
    // (no audioUrl) is last resort, never first pick.
    fun rank(st: JSONObject): Int = when (st.optString("kind")) {
      "dash_pair" ->
        if (st.optString("audioUrl").isNotEmpty()) 1 else 3
      "hls" -> 2
      else -> 0
    }
    var stream = streams.optJSONObject(0)
    var bestKey: Triple<Int, Int, Int>? = null
    for (i in 0 until streams.length()) {
      val st = streams.optJSONObject(i) ?: continue
      val h = st.optInt("height", 0)
      val diff = if (startHeight > 0) abs(h - startHeight) else -h
      val r = rank(st)
      val key = Triple(if (r == 3) 1 else 0, diff, r)
      val cur = bestKey
      if (cur == null || key.first < cur.first ||
        (key.first == cur.first && (key.second < cur.second ||
          (key.second == cur.second && key.third < cur.third)))) {
        bestKey = key; stream = st
      }
    }
    if (stream == null) return
    val player = nativeMiniPlayer ?: ExoPlayer.Builder(this)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(C.USAGE_MEDIA)
          .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
          .build(), true)
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .setLoadControl(DefaultLoadControl.Builder()
        .setBufferDurationsMs(20_000, 60_000, 1_000, 2_000)
        .build())
      .build().also { p ->
        nativeMiniPlayer = p
        p.addListener(object : Player.Listener {
          override fun onIsPlayingChanged(isPlaying: Boolean) {
            nativeMiniPlayBtn?.setImageResource(if (isPlaying) R.drawable.player_pause else R.drawable.player_mini_play)
            syncMiniPipState()
          }
          override fun onPlaybackStateChanged(state: Int) {
            if (state == Player.STATE_ENDED) {
              nativeMiniPlayBtn?.setImageResource(R.drawable.player_mini_play)
            }
            syncMiniPipState()
          }
        })
      }
    val pv = nativeMiniBox?.getChildAt(0) as? PlayerView
    pv?.player = player
    player.setMediaSource(nativeMiniSource(stream),
      (payload.optDouble("startAt", 0.0) * 1000).toLong())
    player.prepare()
    player.setPlaybackSpeed(
      payload.optDouble("speed", 1.0).toFloat().coerceIn(0.1f, 8f))
    player.playWhenReady = payload.optBoolean("miniPlaying", true)
    nativeMiniPlayBtn?.setImageResource(
      if (player.playWhenReady) R.drawable.player_pause
      else R.drawable.player_mini_play)
    nativeMiniBox?.translationX = 0f
    nativeMiniBox?.translationY = 0f
    nativeMiniBox?.visibility = View.VISIBLE
    layoutNativeMini()
    syncMiniPipState()
    mainHandler.removeCallbacks(nativeMiniTick)
    mainHandler.post(nativeMiniTick)
  }

  /** App minimized while the mini is playing -> PiP (user
   * order 2026-12-28). No PiP button anywhere; auto-enter
   * only, driven by the mini player's real state. */
  private fun syncMiniPipState() {
    val p = nativeMiniPlayer
    val active = p != null && nativeMiniBox?.visibility == View.VISIBLE &&
      p.playWhenReady && p.playbackState != Player.STATE_ENDED
    pipActive = active
    pipPlaying = p?.isPlaying == true
    val vs = p?.videoSize
    if (vs != null && vs.width > 0 && vs.height > 0) {
      pipVideoWidth = vs.width
      pipVideoHeight = vs.height
    }
    if (Build.VERSION.SDK_INT >= 26) {
      try { setPictureInPictureParams(pipParams()) } catch (_: Exception) {}
    }
  }

  private fun hideNativeMini(release: Boolean) {
    mainHandler.removeCallbacks(nativeMiniTick)
    nativeMiniBox?.visibility = View.GONE
    if (release) releaseNativeMini()
    else { nativeMiniPlayer?.pause(); syncMiniPipState() }
  }

  private fun releaseNativeMini() {
    mainHandler.removeCallbacks(nativeMiniTick)
    try { nativeMiniPlayer?.release() } catch (_: Exception) {}
    nativeMiniPlayer = null
    nativeMiniPayload = null
    nativeMiniBox?.visibility = View.GONE
    pipFromMini = false
    syncMiniPipState()
  }

  private fun closeNativeMini() {
    val videoId = nativeMiniPayload?.optString("videoId") ?: ""
    releaseNativeMini()
    val state = JSONObject()
      .put("videoId", videoId)
      .put("mini", true)
      .put("closed", true)
      .put("miniOverHome", false)
      .put("position", 0)
      .put("playing", false)
      .put("at", System.currentTimeMillis())
      .toString()
    mainWebView?.evaluateJavascript(
      "window.__vertexNativePlayerState && " +
        "window.__vertexNativePlayerState(" +
        JSONObject.quote(state) + ")", null)
  }

  private fun expandNativeMini() {
    val payload = nativeMiniPayload ?: return
    val player = nativeMiniPlayer
    val pos = if (player != null) player.currentPosition / 1000.0
      else payload.optDouble("startAt", 0.0)
    val playing = player?.playWhenReady ?: true
    val reopen = JSONObject(payload.toString())
      .put("startAt", pos)
      .put("miniPlaying", playing)
    releaseNativeMini()
    mainWebView?.evaluateJavascript(
      "window.__vertexNativeMiniExpand && " +
        "window.__vertexNativeMiniExpand()", null)
    try {
      val intent = Intent(this, NativePlayerActivity::class.java)
      intent.putExtra(NativePlayerActivity.EXTRA_PAYLOAD,
        reopen.toString())
      startActivity(intent)
    } catch (_: Exception) {}
  }

  private fun nativeMiniSponsorSkip(player: ExoPlayer) {
    if (!player.isPlaying) return
    val segs = nativeMiniPayload?.optJSONArray("segments") ?: return
    val pos = player.currentPosition / 1000.0
    for (i in 0 until segs.length()) {
      val seg = segs.optJSONObject(i) ?: continue
      val action = seg.optString("action")
      if (action != "Skip automatically" &&
        action != "Skip automatically once") continue
      val start = seg.optDouble("start", -1.0)
      val end = seg.optDouble("end", -1.0)
      if (start < 0 || end <= start) continue
      val key = seg.optString("category") + ":" + start
      if (pos >= start && pos < end - 0.3) {
        if (action == "Skip automatically once" &&
          key in nativeMiniSkippedOnce) continue
        nativeMiniSkippedOnce.add(key)
        player.seekTo((end * 1000).toLong())
        return
      }
    }
  }

  private var nativeMiniDownX = 0f
  private var nativeMiniDownY = 0f
  private var nativeMiniStartTx = 0f
  private var nativeMiniStartTy = 0f
  private var nativeMiniMoved = false

  private fun nativeMiniTouch(ev: MotionEvent): Boolean {
    val box = nativeMiniBox ?: return false
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        nativeMiniDownX = ev.rawX; nativeMiniDownY = ev.rawY
        nativeMiniStartTx = box.translationX
        nativeMiniStartTy = box.translationY
        nativeMiniMoved = false
      }
      MotionEvent.ACTION_MOVE -> {
        val dx = ev.rawX - nativeMiniDownX
        val dy = ev.rawY - nativeMiniDownY
        if (abs(dx) > dp(6) || abs(dy) > dp(6)) nativeMiniMoved = true
        if (nativeMiniMoved) {
          box.translationX = nativeMiniStartTx + dx
          box.translationY = max(nativeMiniStartTy + dy,
            -dp(240).toFloat())
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (!nativeMiniMoved) {
          if (ev.actionMasked == MotionEvent.ACTION_UP) expandNativeMini()
        } else if (box.translationY > dp(120) ||
          abs(box.translationX) > box.width * 0.6f) {
          closeNativeMini()
        } else {
          val maxLeft = -(resources.displayMetrics.widthPixels -
            box.width - dp(24)).toFloat()
          val maxUp = -(resources.displayMetrics.heightPixels -
            box.height - dp(48)).toFloat()
          box.animate()
            .translationX(box.translationX
              .coerceIn(min(0f, maxLeft), 0f))
            .translationY(box.translationY
              .coerceIn(min(0f, maxUp), 0f))
            .setDuration(180).start()
        }
        nativeMiniMoved = false
      }
    }
    return true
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
    // Mini -> PiP transition shrinks the mini box only, not
    // the whole Home page behind it.
    val miniBox = nativeMiniBox
    if (miniBox != null && miniBox.visibility == View.VISIBLE &&
        miniBox.width > 0 && miniBox.height > 0) {
      val loc = IntArray(2)
      miniBox.getLocationOnScreen(loc)
      builder.setSourceRectHint(android.graphics.Rect(
        loc[0], loc[1], loc[0] + miniBox.width,
        loc[1] + miniBox.height))
    }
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
        val mini = nativeMiniPlayer
        if (mini != null && nativeMiniBox?.visibility == View.VISIBLE) {
          if (mini.isPlaying) mini.pause() else mini.play()
          syncMiniPipState()
        } else {
          mainWebView?.evaluateJavascript(
            "window.__vertexPipToggle && window.__vertexPipToggle()", null)
        }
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
    val miniBox = nativeMiniBox
    if (isInPictureInPictureMode && miniBox != null &&
        miniBox.visibility == View.VISIBLE && nativeMiniPlayer != null) {
      // PiP from the mini: video only, no Home/nav behind it.
      pipFromMini = true
      mainWebView?.visibility = View.GONE
      nativeNavBar?.visibility = View.GONE
      miniBox.translationX = 0f
      miniBox.translationY = 0f
      val lp = miniBox.layoutParams as? FrameLayout.LayoutParams
      if (lp != null) {
        lp.width = ViewGroup.LayoutParams.MATCH_PARENT
        lp.height = ViewGroup.LayoutParams.MATCH_PARENT
        lp.rightMargin = 0
        lp.bottomMargin = 0
        lp.gravity = Gravity.CENTER
        miniBox.layoutParams = lp
      }
      for (i in 1 until miniBox.childCount) {
        miniBox.getChildAt(i).visibility = View.GONE
      }
    } else if (!isInPictureInPictureMode && pipFromMini) {
      pipFromMini = false
      mainWebView?.visibility = View.VISIBLE
      if (miniBox != null) {
        for (i in 1 until miniBox.childCount) {
          miniBox.getChildAt(i).visibility = View.VISIBLE
        }
        layoutNativeMini()
      }
    }
    updateNativeNav()
    mainWebView?.evaluateJavascript(
      "window.__vertexPipMode && window.__vertexPipMode($isInPictureInPictureMode)",
      null)
    if (!isInPictureInPictureMode && pipActive && !backgroundActive) {
      mainHandler.postDelayed({
        if (!activityResumed && !isInPictureInPictureMode && pipActive) {
          pipActive = false
          releaseNativeMini()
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
    // Collapse handoff: host the mini over the tab screens.
    val handoff = NativePlayerActivity.miniHandoff
    if (handoff != null) {
      NativePlayerActivity.miniHandoff = null
      showNativeMini(handoff)
    }
    // Native player may have returned position/next pick.
    val npState = NativePlayerActivity.lastState
    if (npState != "{}") {
      mainWebView?.evaluateJavascript(
        "window.__vertexNativePlayerState && " +
          "window.__vertexNativePlayerState(" +
          org.json.JSONObject.quote(npState) + ")", null)
    }
    val nsPick = NativeSettingsActivity.lastResult
    if (nsPick != "{}") {
      NativeSettingsActivity.lastResult = "{}"
      mainWebView?.evaluateJavascript(
        "window.__vertexNativeSettingsPick && " +
          "window.__vertexNativeSettingsPick(" +
          org.json.JSONObject.quote(nsPick) + ")", null)
    }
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
