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
import android.os.Looper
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
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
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
  @Volatile private var pipVideoWidth = 0
  @Volatile private var pipVideoHeight = 0
  private var activityResumed = false
  private var webViewPausedForPipDismiss = false
  @Volatile private var backgroundActive = false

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

    @JavascriptInterface
    fun pip(): Boolean {
      if (!pipSupported() || !pipActive) return false
      runOnUiThread { enterPipNow() }
      return true
    }

    /**
     * Launcher branding (Vertex Settings > app name / icon /
     * splash). JSON {name, icon, splashSize, useSystemSplash,
     * disableSystemSplash}; name/icon keys are Branding.NAMES /
     * Branding.ICONS, missing keys keep the current choice.
     * Exactly one activity-alias ends up enabled; the running
     * activity is not restarted (DONT_KILL_APP). Splash fields
     * are persisted; the Android 12+ system splash is the static
     * theme icon and cannot be resized/removed at runtime —
     * Phase 1 limit, stated not hidden.
     */
    @JavascriptInterface
    fun applyBranding(json: String): Boolean {
      return try {
        val opts = JSONObject(json)
        val prefs = getSharedPreferences(BRANDING_PREFS, Context.MODE_PRIVATE)
        val name = opts.optString("name", prefs.getString("name", "youtube"))
        val icon = opts.optString("icon", prefs.getString("icon", "classic"))
        val target = Branding.ALIASES["$icon:$name"] ?: return false
        prefs.edit()
          .putString("name", name)
          .putString("icon", icon)
          .putInt("splashSize", opts.optInt("splashSize",
            prefs.getInt("splashSize", 100)))
          .putBoolean("useSystemSplash", opts.optBoolean("useSystemSplash",
            prefs.getBoolean("useSystemSplash", true)))
          .putBoolean("disableSystemSplash",
            opts.optBoolean("disableSystemSplash",
              prefs.getBoolean("disableSystemSplash", false)))
          .apply()
        runOnUiThread {
          // Enable target first: never zero launcher aliases.
          try { packageManager.setComponentEnabledSetting(
            ComponentName(packageName, target),
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
            PackageManager.DONT_KILL_APP) } catch (_: Exception) {}
          for (alias in Branding.ALIASES.values) {
            val state = if (alias == target) {
              PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            } else {
              PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            }
            try {
              packageManager.setComponentEnabledSetting(
                ComponentName(packageName, alias), state,
                PackageManager.DONT_KILL_APP)
            } catch (_: Exception) {}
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
          controller.show(WindowInsetsCompat.Type.systemBars())
          requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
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

    @JavascriptInterface
    fun exitApp() { runOnUiThread { finish() } }

    /** Google sign-in in a separate WebView; on reaching a
     * signed-in YouTube page, hand cookies to JS
     * (__vertexSignInCookie) for Rust validation/storage, then
     * wipe this WebView's cookies. Cookie never logged.
     *
     * Cookie domains matter: SAPISID/__Secure-1PAPISID (what Rust
     * `has_auth_cookie` requires) live on .google.com, while
     * youtube.com only carries LOGIN_INFO etc. Reading only the
     * youtube.com jar therefore handed over a cookie Rust always
     * rejected. Merge both jars (youtube wins per name), require
     * a real SAPISID, and poll: onPageFinished can fire before
     * the cookies land, and Google may land on mail/myaccount
     * instead of the continue URL — then navigate to YouTube
     * ourselves once the Google session exists. */
    @JavascriptInterface
    fun signIn() {
      runOnUiThread {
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
        overlay.addView(signWeb, FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.MATCH_PARENT))
        val decor = window.decorView as ViewGroup
        decor.addView(overlay, FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.MATCH_PARENT))
        var done = false
        var sentToYoutube = false
        fun mergedCookie(): String {
          val map = LinkedHashMap<String, String>()
          // google first, youtube overrides per name.
          for (host in listOf("https://www.google.com",
                              "https://accounts.google.com",
                              "https://www.youtube.com",
                              "https://m.youtube.com")) {
            val raw = cm.getCookie(host) ?: continue
            for (part in raw.split(";")) {
              val kv = part.trim()
              val eq = kv.indexOf('=')
              if (eq > 0) map[kv.substring(0, eq)] = kv.substring(eq + 1)
            }
          }
          return map.entries.joinToString("; ") { "${it.key}=${it.value}" }
        }
        fun hasSapisid(cookie: String): Boolean =
          cookie.split(";").any {
            val kv = it.trim()
            (kv.startsWith("SAPISID=") && kv.length > 8) ||
              (kv.startsWith("__Secure-1PAPISID=") && kv.length > 19)
          }
        fun finishSignIn(cookie: String?) {
          if (done) return; done = true
          decor.removeView(overlay)
          signWeb.destroy()
          cm.removeAllCookies(null); cm.flush()
          val js = if (cookie.isNullOrEmpty())
            "window.__vertexSignInCookie && window.__vertexSignInCookie(null)"
          else "window.__vertexSignInCookie && window.__vertexSignInCookie(" +
            org.json.JSONObject.quote(cookie) + ")"
          mainWebView?.evaluateJavascript(js, null)
        }
        // Close button so a stuck/blocked page can be left.
        val closeBtn = android.widget.Button(this@MainActivity)
        closeBtn.text = "\u2715"
        closeBtn.setOnClickListener { finishSignIn(null) }
        overlay.addView(closeBtn, FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT,
          ViewGroup.LayoutParams.WRAP_CONTENT,
          android.view.Gravity.TOP or android.view.Gravity.END))
        fun check() {
          if (done) return
          val cookie = mergedCookie()
          val url = signWeb.url ?: ""
          if (hasSapisid(cookie)) {
            if (url.contains("youtube.com")) {
              finishSignIn(cookie); return
            }
            if (!sentToYoutube && !url.contains("accounts.google")) {
              // Google session exists but we landed elsewhere
              // (mail/myaccount): go mint the YouTube cookies.
              sentToYoutube = true
              signWeb.loadUrl("https://www.youtube.com/")
              return
            }
          }
          mainHandler.postDelayed({ check() }, 1000)
        }
        signWeb.webViewClient = object : WebViewClient() {
          override fun onPageFinished(view: WebView?, url: String?) { check() }
        }
        // Clear any stale session first, then start (async wipe
        // must finish before the login page loads).
        cm.removeAllCookies {
          cm.flush()
          runOnUiThread {
            signWeb.loadUrl(
              "https://accounts.google.com/ServiceLogin?service=youtube" +
              "&continue=https://www.youtube.com/")
            mainHandler.postDelayed({ check() }, 1500)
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
      builder.setAutoEnterEnabled(pipActive)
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
    if (pipActive && Build.VERSION.SDK_INT < 31) enterPipNow()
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
