package net.youtube.desktop

import android.app.Activity
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Rational
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.source.SingleSampleMediaSource
import androidx.media3.session.MediaSession
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native RVX-style player (Phase 1 of the native shell).
 *
 * Why native: the WebView player could not reproduce RVX
 * behaviour — separate dash_pair audio drifted/silent, tap
 * gestures fought the page scroll, fullscreen rotation broke,
 * PiP/mini were approximations. Media3 merges the video+audio
 * pair into one timeline (audio fix), owns rotation/PiP, and
 * gestures here never scroll a page.
 *
 * Contract (JS -> here): MainActivity bridge
 * openNativePlayer(json) with {videoId,title,channel,poster,
 * streams:[{kind,url,audioUrl,height,label}],startHeight,
 * startAt,speed,captionsOn,subtitles:[{label,lang,url}],
 * segments:[{start,end,category,action}],related:[{id,title,
 * channel,metaText,durationText,thumbUrl}],dark,
 * mini:{enabled,type,widthDip},channelId,channelAvatar,
 * subscriberCount,subscribed,liked,disliked,likeCountText,
 * dislikeCountText,metaText,description,commentsTitle,
 * commentsState:loaded|empty|loading|off,
 * comments:[{id,author,publishedTime,text,likeCountText,
 * avatarUrl}],showActions:{like,dislike,share,save,download,
 * subscribe}}. Streams are the direct InnerTube URLs the Rust
 * backend resolved (no localhost proxy needed natively).
 * Every watch-body field is real JS state; commentsState
 * loading/off renders an honest line, never fake comments.
 *
 * Contract (here -> JS): companion lastState JSON, read via
 * bridge nativePlayerState(); MainActivity also pushes
 * window.__vertexNativePlayerState(json) on resume (and never
 * clears it, so action carries a one-shot at timestamp JS
 * dedupes). Fields: position/duration/playing/ended/height/
 * label/speed/captionsOn/nextVideoId/error/at, plus
 * mini+closed for the in-activity miniplayer and
 * action:{kind:like|dislike|subscribe|save|share|download|
 * comment|channel,on,commentId,at} for watch-body taps. JS
 * runs the same handlers as the WebView watch page.
 *
 * Player rules (Shihab, standing): single tap anywhere on
 * the player surface (buttons/seekbar excluded) toggles
 * chrome clean on/off immediately; tap never pauses/resumes
 * and never goes prev/next — those are button-only.
 * Settings sheet is ours (Quality/Speed/Captions).
 */
class NativePlayerActivity : Activity() {

  private lateinit var player: ExoPlayer
  private var mediaSession: MediaSession? = null
  private lateinit var playerView: PlayerView
  private lateinit var root: FrameLayout
  private lateinit var playerBox: FrameLayout
  private lateinit var belowBox: ScrollView
  private lateinit var chrome: FrameLayout
  private lateinit var playBtn: ImageView
  private var collapseBtn: ImageView? = null
  private var aspectBtnView: ImageView? = null
  private var fsBtnView: ImageView? = null
  private lateinit var timeLabel: TextView
  private lateinit var titleLabel: TextView
  private lateinit var seekBar: SeekBar
  private lateinit var spinner: ProgressBar
  private lateinit var hud: TextView
  private lateinit var sheet: LinearLayout
  private lateinit var column: LinearLayout
  private lateinit var miniBox: LinearLayout
  private lateinit var miniPlayBtn: ImageView
  private lateinit var miniProgressFill: View
  private var likeChip: TextView? = null
  private var dislikeChip: TextView? = null
  private var subscribeBtn: TextView? = null

  private var payload = JSONObject()
  private var streams = JSONArray()
  private var streamIndex = 0
  private var fullscreen = false
  private var controlsVisible = true
  private var scrubbing = false
  private var captionsOn = false
  private var subtitleIndex = 0
  private var aspectMode = "Fit"
  private var speed = 1f
  private var ended = false
  private var inPip = false
  private var insetTop = 0
  private var insetBottom = 0
  private var errorRetries = 0
  private var darkTheme = true
  private var liked = false
  private var disliked = false
  private var subscribed = false
  private var miniMode = false
  private var miniClosed = false
  private var pendingAction: JSONObject? = null
  private val imagePool = Executors.newFixedThreadPool(3)
  private val imageCache = mutableMapOf<String, Bitmap>()
  private var noAudioWarned = false
  private var lastKnownPositionMs = 0L
  private val handler = Handler(Looper.getMainLooper())
  private val skippedOnce = mutableSetOf<String>()

  private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.statusBarColor = Color.BLACK
    window.navigationBarColor = Color.BLACK
    if (Build.VERSION.SDK_INT >= 30) {
      // targetSdk 36 is edge-to-edge whether we ask or not;
      // own the insets so the portrait player sits below the
      // status row instead of under its icons.
      window.setDecorFitsSystemWindows(false)
      window.insetsController?.setSystemBarsAppearance(
        0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
          WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
    }
    payload = try {
      JSONObject(intent.getStringExtra(EXTRA_PAYLOAD) ?: "{}")
    } catch (_: Exception) { JSONObject() }
    streams = payload.optJSONArray("streams") ?: JSONArray()
    captionsOn = payload.optBoolean("captionsOn", false)
    subtitleIndex = payload.optInt("captionIndex", 0).coerceAtLeast(0)
    aspectMode = payload.optString("aspectMode", "Fit")
      .takeIf { it in listOf("Fit", "Stretch", "Crop") } ?: "Fit"
    speed = payload.optDouble("speed", 1.0).toFloat().coerceIn(0.1f, 8f)
    darkTheme = payload.optBoolean("dark", true)
    liked = payload.optBoolean("liked", false)
    disliked = payload.optBoolean("disliked", false)
    subscribed = payload.optBoolean("subscribed", false)
    val startHeight = payload.optInt("startHeight", 0)
    streamIndex = pickIndex(startHeight)

    buildUi()
    buildPlayer()
    loadStream(streamIndex, (payload.optDouble("startAt", 0.0) * 1000).toLong(),
      payload.optBoolean("miniPlaying", true))
    pokeControls()
    registerPipReceiver()
    handler.post(tick)
  }

  /* ---------------- UI (RVX portrait / fullscreen) ---------------- */

  private fun textBtn(label: String, size: Float): TextView =
    TextView(this).apply {
      text = label
      textSize = size
      setTextColor(Color.WHITE)
      gravity = Gravity.CENTER
      setShadowLayer(6f, 0f, 1f, Color.BLACK)
      layoutParams = FrameLayout.LayoutParams(dp(48), dp(48))
    }

  // RVX exact control icons extracted from the APK layouts
  // (youtube_controls_layout): 48dp button, 12dp padding,
  // 24dp white glyph. No text glyphs / emoji rendering.
  private fun iconBtn(res: Int, padDp: Int = 12): ImageView =
    ImageView(this).apply {
      setImageResource(res)
      scaleType = ImageView.ScaleType.FIT_CENTER
      setPadding(dp(padDp), dp(padDp), dp(padDp), dp(padDp))
      layoutParams = FrameLayout.LayoutParams(dp(48), dp(48))
    }

  private fun circleBg(): GradientDrawable = GradientDrawable().apply {
    shape = GradientDrawable.OVAL
    setColor(0x66000000)
  }

  private fun buildUi() {
    root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }

    playerBox = FrameLayout(this).apply {
      setBackgroundColor(Color.BLACK)
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    playerView = PlayerView(this).apply {
      useController = false
      setBackgroundColor(Color.BLACK)
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    }
    playerBox.addView(playerView)

    spinner = ProgressBar(this).apply {
      layoutParams = FrameLayout.LayoutParams(dp(48), dp(48), Gravity.CENTER)
    }
    playerBox.addView(spinner)

    hud = TextView(this).apply {
      textSize = 15f
      setTextColor(Color.WHITE)
      gravity = Gravity.CENTER
      setBackgroundColor(0x99000000.toInt())
      setPadding(dp(14), dp(8), dp(14), dp(8))
      visibility = View.GONE
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.CENTER)
    }
    playerBox.addView(hud)

    chrome = FrameLayout(this).apply {
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    }
    // RVX controls sit on top/bottom gradient scrims, not bare
    // glyphs over the video.
    chrome.addView(View(this).apply {
      background = GradientDrawable(
        GradientDrawable.Orientation.TOP_BOTTOM,
        intArrayOf(0x99000000.toInt(), 0x00000000))
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(72), Gravity.TOP)
    })
    chrome.addView(View(this).apply {
      background = GradientDrawable(
        GradientDrawable.Orientation.BOTTOM_TOP,
        intArrayOf(0x99000000.toInt(), 0x00000000))
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(72), Gravity.BOTTOM)
    })
    // Top row: collapse (portrait) / title (fullscreen) left,
    // settings gear right — RVX portrait layout.
    // No PiP/mini button in the player (user order
    // 2026-12-28): back or the collapse chevron goes to the
    // miniplayer over the previous page; PiP activates only
    // when the app itself is minimized while playing.
    // No captions button in either player (user order
    // 2026-12-28): captions live in the settings sheet.
    // Fullscreen gets an aspect-ratio button instead, in
    // the bottom row level with the fullscreen button.
    val collapse = iconBtn(R.drawable.player_collapse).apply {
      collapseBtn = this
      layoutParams = FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP or Gravity.START)
      setOnClickListener { enterMini() }
    }
    titleLabel = TextView(this).apply {
      text = payload.optString("title")
      textSize = 15f
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
      setTextColor(Color.WHITE)
      setShadowLayer(6f, 0f, 1f, Color.BLACK)
      visibility = View.GONE
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(48), Gravity.TOP or Gravity.START).apply {
        leftMargin = dp(12); rightMargin = dp(56); topMargin = dp(10)
      }
    }
    val gear = iconBtn(R.drawable.player_settings).apply {
      layoutParams = FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP or Gravity.END)
      setOnClickListener { showSheet() }
    }
    chrome.addView(collapse); chrome.addView(titleLabel)
    chrome.addView(gear)

    // Centre: prev / play / next.
    val centre = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.CENTER)
    }
    val prev = iconBtn(R.drawable.player_prev, 6).apply {
      background = circleBg()
      layoutParams = LinearLayout.LayoutParams(dp(48), dp(48)).apply {
        rightMargin = dp(18)
      }
      setOnClickListener {
        // RVX prev = previous video (history), restart if none.
        val prevId = payload.optString("prevVideoId")
        if (prevId.isNotEmpty() && player.currentPosition < 3000) {
          saveState(nextVideoId = prevId); finish()
        } else { player.seekTo(0); pokeControls() }
      }
    }
    playBtn = iconBtn(R.drawable.player_pause, 8).apply {
      background = circleBg()
      layoutParams = LinearLayout.LayoutParams(dp(56), dp(56))
      setOnClickListener { togglePlay() }
    }
    val next = iconBtn(R.drawable.player_next, 6).apply {
      background = circleBg()
      layoutParams = LinearLayout.LayoutParams(dp(48), dp(48)).apply {
        leftMargin = dp(18)
      }
      setOnClickListener {
        // RVX next = queue / next related, not +10s seek.
        val nextId = payload.optString("nextVideoId").ifEmpty {
          payload.optJSONArray("related")?.optJSONObject(0)
            ?.optString("id") ?: ""
        }
        if (nextId.isNotEmpty()) {
          saveState(nextVideoId = nextId); finish()
        } else showHud("No next video")
      }
    }
    centre.addView(prev); centre.addView(playBtn); centre.addView(next)
    chrome.addView(centre)

    // Bottom: time left, fullscreen right, seekbar bottom edge.
    timeLabel = TextView(this).apply {
      text = "0:00 / 0:00"
      textSize = 12f
      setTextColor(Color.WHITE)
      setShadowLayer(6f, 0f, 1f, Color.BLACK)
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, dp(32),
        Gravity.BOTTOM or Gravity.START).apply {
        leftMargin = dp(12); bottomMargin = dp(26)
      }
    }
    val fsBtn = iconBtn(R.drawable.player_fullscreen).apply {
      fsBtnView = this
      layoutParams = FrameLayout.LayoutParams(dp(48), dp(40),
        Gravity.BOTTOM or Gravity.END).apply { bottomMargin = dp(22) }
      setOnClickListener { setFullscreen(!fullscreen) }
    }
    // Aspect-ratio button: fullscreen only, bottom row level
    // with the fullscreen button (user order 2026-12-28).
    val aspectBtn = iconBtn(R.drawable.player_aspect).apply {
      aspectBtnView = this
      visibility = View.GONE
      layoutParams = FrameLayout.LayoutParams(dp(48), dp(40),
        Gravity.BOTTOM or Gravity.END).apply {
        rightMargin = dp(48); bottomMargin = dp(22)
      }
      setOnClickListener { cycleAspect() }
    }
    seekBar = SeekBar(this).apply {
      max = 1000
      progressDrawable.setTint(0xFFCC0000.toInt()) // APK inline_time_bar_played_not_highlighted_color
      thumb.setTint(Color.WHITE) // APK play_progress_bar_thumb_color
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(24),
        Gravity.BOTTOM).apply { bottomMargin = 0 }
      setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
        override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
          if (fromUser && player.duration > 0) {
            timeLabel.text = fmt(p.toLong() * player.duration / 1000) +
              " / " + fmt(player.duration)
          }
        }
        override fun onStartTrackingTouch(sb: SeekBar?) { scrubbing = true }
        override fun onStopTrackingTouch(sb: SeekBar?) {
          scrubbing = false
          if (player.duration > 0) {
            player.seekTo((sb?.progress ?: 0).toLong() * player.duration / 1000)
          }
          pokeControls()
        }
      })
    }
    chrome.addView(timeLabel); chrome.addView(aspectBtn)
    chrome.addView(fsBtn); chrome.addView(seekBar)
    applyAspect()
    playerBox.addView(chrome)

    // Settings sheet (ours): Quality / Speed / Captions.
    sheet = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(0xFF212121.toInt())
      setPadding(dp(8), dp(8), dp(8), dp(8))
      visibility = View.GONE
      layoutParams = FrameLayout.LayoutParams(dp(280),
        ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.END or Gravity.TOP).apply {
        topMargin = dp(52); rightMargin = dp(8)
      }
    }
    playerBox.addView(sheet)

    installGestures()

    // Below the player (portrait): native watch body —
    // title/meta, channel + subscribe, action row, expandable
    // description, comments, Up next. All from the JS payload
    // (real state only); taps return via lastState.action.
    belowBox = ScrollView(this).apply {
      setBackgroundColor(bgColor())
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    }
    val below = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(16), dp(14), dp(16), dp(32))
    }
    buildWatchBody(below)
    belowBox.addView(below)

    column = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    }
    column.addView(playerBox)
    column.addView(belowBox)
    root.addView(column)
    buildMiniBox()
    root.addView(miniBox)
    root.setOnApplyWindowInsetsListener { _, insets ->
      if (Build.VERSION.SDK_INT >= 30) {
        val bars = insets.getInsets(WindowInsets.Type.systemBars())
        insetTop = bars.top
        insetBottom = bars.bottom
      } else {
        @Suppress("DEPRECATION")
        insetTop = insets.systemWindowInsetTop
        @Suppress("DEPRECATION")
        insetBottom = insets.systemWindowInsetBottom
      }
      applyRootInsets()
      WindowInsets.CONSUMED
    }
    setContentView(root)
    root.requestApplyInsets()
    layoutPlayerBox()
  }

  /* ---------------- native watch body ---------------- */

  private fun bgColor(): Int =
    if (darkTheme) 0xFF0F0F0F.toInt() else Color.WHITE
  private fun surfaceColor(): Int =
    if (darkTheme) 0xFF212121.toInt() else Color.WHITE
  private fun textColor(): Int =
    if (darkTheme) Color.WHITE else 0xFF0F0F0F.toInt()
  private fun subColor(): Int =
    if (darkTheme) 0xFFAAAAAA.toInt() else 0xFF606060.toInt()
  private fun chipColor(): Int =
    if (darkTheme) 0xFF272727.toInt() else 0xFFF2F2F2.toInt()

  private fun roundedBg(color: Int, radiusDp: Int): GradientDrawable =
    GradientDrawable().apply {
      shape = GradientDrawable.RECTANGLE
      cornerRadius = dp(radiusDp).toFloat()
      setColor(color)
    }

  private fun bodyText(label: String, size: Float, color: Int,
      bold: Boolean = false): TextView = TextView(this).apply {
    text = label
    textSize = size
    setTextColor(color)
    if (bold) typeface = Typeface.DEFAULT_BOLD
  }

  private fun avatarView(url: String, sizeDp: Int): ImageView =
    ImageView(this).apply {
      layoutParams = LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp))
      scaleType = ImageView.ScaleType.CENTER_CROP
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(chipColor())
      }
      clipToOutline = true
      loadImage(url, this)
    }

  // No image library in the shell: small pooled loader with an
  // in-memory cache. Failures leave the themed placeholder —
  // never a broken-image glyph.
  private fun loadImage(url: String, view: ImageView) {
    if (url.isEmpty()) return
    synchronized(imageCache) { imageCache[url] }?.let {
      view.setImageBitmap(it); return
    }
    view.tag = url
    try {
      imagePool.execute {
        try {
          val conn = URL(url).openConnection() as HttpURLConnection
          conn.connectTimeout = 8000
          conn.readTimeout = 8000
          conn.setRequestProperty("User-Agent",
            "Mozilla/5.0 (Linux; Android 14)")
          val bmp = conn.inputStream.use {
            BitmapFactory.decodeStream(it)
          }
          if (bmp != null) {
            synchronized(imageCache) { imageCache[url] = bmp }
            handler.post {
              if (!isDestroyed && view.tag == url) {
                view.setImageBitmap(bmp)
              }
            }
          }
        } catch (_: Exception) {}
      }
    } catch (_: Exception) {}
  }

  // Watch-body tap -> JS. One pending action, carried in every
  // saveState until this activity ends; JS dedupes by at.
  private fun recordAction(kind: String, on: Boolean? = null,
      commentId: String = "") {
    val action = JSONObject()
      .put("kind", kind)
      .put("at", System.currentTimeMillis())
    if (on != null) action.put("on", on)
    if (commentId.isNotEmpty()) action.put("commentId", commentId)
    pendingAction = action
    saveState()
  }

  private fun paintSubscribe() {
    val btn = subscribeBtn ?: return
    btn.text = if (subscribed) "Subscribed" else "Subscribe"
    if (subscribed) {
      btn.background = roundedBg(chipColor(), 18)
      btn.setTextColor(textColor())
    } else {
      btn.background = roundedBg(textColor(), 18)
      btn.setTextColor(bgColor())
    }
  }

  private fun paintLikeChips() {
    likeChip?.let {
      it.background = roundedBg(if (liked) textColor() else chipColor(), 16)
      it.setTextColor(if (liked) bgColor() else textColor())
    }
    dislikeChip?.let {
      it.background = roundedBg(if (disliked) textColor() else chipColor(), 16)
      it.setTextColor(if (disliked) bgColor() else textColor())
    }
  }

  private fun actionChip(label: String, small: Boolean = false,
      onTap: () -> Unit): TextView =
    TextView(this).apply {
      text = label
      textSize = if (small) 12.5f else 14f
      setTextColor(textColor())
      background = roundedBg(chipColor(), if (small) 16 else 18)
      if (small) setPadding(dp(10), dp(6), dp(10), dp(6))
      else setPadding(dp(14), dp(8), dp(14), dp(8))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        rightMargin = dp(8)
      }
      setOnClickListener { onTap() }
    }

  private fun buildWatchBody(below: LinearLayout) {
    val show = payload.optJSONObject("showActions") ?: JSONObject()
    fun shown(key: String): Boolean = show.optBoolean(key, true)

    below.addView(bodyText(payload.optString("title"), 18f,
      textColor(), bold = true))
    val meta = payload.optString("metaText")
    if (meta.isNotEmpty()) {
      below.addView(bodyText(meta, 13f, subColor()).apply {
        setPadding(0, dp(6), 0, 0)
      })
    }

    // Channel row + Subscribe state.
    val channelRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(14), 0, dp(14))
    }
    channelRow.addView(avatarView(payload.optString("channelAvatar"), 40))
    val channelText = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = LinearLayout.LayoutParams(0,
        ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
        leftMargin = dp(12); rightMargin = dp(12)
      }
      // Channel page lives in the WebView: hand the tap back
      // and finish so the page is what the user sees.
      setOnClickListener {
        recordAction("channel")
        finish()
      }
    }
    channelText.addView(bodyText(payload.optString("channel"),
      15f, textColor(), bold = true).apply {
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
    })
    val subs = payload.optString("subscriberCount")
    if (subs.isNotEmpty()) {
      channelText.addView(bodyText(subs, 12f, subColor()))
    }
    channelRow.addView(channelText)
    if (shown("subscribe")) {
      subscribeBtn = TextView(this).apply {
        textSize = 14f
        typeface = Typeface.DEFAULT_BOLD
        setPadding(dp(16), dp(8), dp(16), dp(8))
        setOnClickListener {
          subscribed = !subscribed
          paintSubscribe()
          recordAction("subscribe", on = subscribed)
        }
      }
      paintSubscribe()
      channelRow.addView(subscribeBtn)
    }
    below.addView(channelRow)

    // Action row: compact Like/Dislike, then Download, Share,
    // Save. Counts only when the payload really has them.
    val actions = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    if (shown("like")) {
      val count = payload.optString("likeCountText")
      likeChip = actionChip(
        if (count.isNotEmpty()) "▲ $count" else "▲ Like",
        small = true) {
        liked = !liked
        if (liked) disliked = false
        paintLikeChips()
        recordAction("like", on = liked)
      }
      actions.addView(likeChip)
    }
    if (shown("dislike")) {
      val count = payload.optString("dislikeCountText")
      dislikeChip = actionChip(
        if (count.isNotEmpty()) "▼ $count" else "▼",
        small = true) {
        disliked = !disliked
        if (disliked) liked = false
        paintLikeChips()
        recordAction("dislike", on = disliked)
      }
      actions.addView(dislikeChip)
    }
    paintLikeChips()
    if (shown("download")) {
      actions.addView(actionChip("↓ Download") {
        recordAction("download")
        Toast.makeText(this, "Download starts in the app",
          Toast.LENGTH_SHORT).show()
      })
    }
    if (shown("share")) {
      actions.addView(actionChip("↗ Share") { recordAction("share") })
    }
    if (shown("save")) {
      actions.addView(actionChip("＋ Save") { recordAction("save") })
    }
    below.addView(HorizontalScrollView(this).apply {
      isHorizontalScrollBarEnabled = false
      addView(actions)
    })

    // Description, collapsed to 3 lines, tap to expand.
    val description = payload.optString("description")
    if (description.isNotEmpty()) {
      var expanded = false
      val desc = bodyText(description, 14f, textColor()).apply {
        background = roundedBg(chipColor(), 12)
        setPadding(dp(12), dp(10), dp(12), dp(10))
        maxLines = 3
        ellipsize = android.text.TextUtils.TruncateAt.END
        layoutParams = LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          topMargin = dp(14)
        }
      }
      desc.setOnClickListener {
        expanded = !expanded
        desc.maxLines = if (expanded) Int.MAX_VALUE else 3
      }
      below.addView(desc)
    }

    // Comments: native list from the payload. Loading/off/empty
    // are honest lines; a tap hands back to the WebView panel.
    below.addView(bodyText(
      payload.optString("commentsTitle").ifEmpty { "Comments" },
      16f, textColor(), bold = true).apply {
      setPadding(0, dp(20), 0, dp(8))
      setOnClickListener {
        recordAction("comment")
        finish()
      }
    })
    val comments = payload.optJSONArray("comments") ?: JSONArray()
    when {
      comments.length() > 0 -> {
        for (i in 0 until min(comments.length(), 20)) {
          val c = comments.optJSONObject(i) ?: continue
          below.addView(commentRow(c))
        }
      }
      payload.optString("commentsState") == "loading" ->
        below.addView(bodyText("Loading comments…", 14f, subColor()))
      payload.optString("commentsState") == "empty" ->
        below.addView(bodyText("No comments yet.", 14f, subColor()))
      else -> below.addView(bodyText(
        "Comments are turned off or unavailable.", 14f, subColor()))
    }

    // Up next.
    val related = payload.optJSONArray("related") ?: JSONArray()
    if (related.length() > 0) {
      below.addView(bodyText("Up next", 16f, textColor(),
        bold = true).apply {
        setPadding(0, dp(20), 0, dp(8))
      })
      for (i in 0 until min(related.length(), 20)) {
        val r = related.optJSONObject(i) ?: continue
        below.addView(relatedRow(r))
      }
    }
  }

  private fun commentRow(c: JSONObject): LinearLayout {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      setPadding(0, dp(10), 0, dp(10))
      setOnClickListener {
        recordAction("comment", commentId = c.optString("id"))
        finish()
      }
    }
    row.addView(avatarView(c.optString("avatarUrl"), 32))
    val text = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = LinearLayout.LayoutParams(0,
        ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
        leftMargin = dp(12)
      }
    }
    val who = listOf(c.optString("author"),
      c.optString("publishedTime")).filter { it.isNotEmpty() }
      .joinToString(" · ")
    if (who.isNotEmpty()) text.addView(bodyText(who, 12f, subColor()))
    text.addView(bodyText(c.optString("text"), 14f, textColor()).apply {
      maxLines = 4
      ellipsize = android.text.TextUtils.TruncateAt.END
      setPadding(0, dp(2), 0, dp(4))
    })
    val likes = c.optString("likeCountText")
    text.addView(bodyText(
      if (likes.isNotEmpty()) "▲ $likes   Reply" else "Reply",
      12f, subColor()))
    row.addView(text)
    return row
  }

  private fun relatedRow(r: JSONObject): LinearLayout {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      setPadding(0, dp(8), 0, dp(8))
      setOnClickListener {
        // Hand the pick back to the WebView watch flow, which
        // resolves streams and reopens native.
        saveState(nextVideoId = r.optString("id"))
        finish()
      }
    }
    val thumbBox = FrameLayout(this).apply {
      layoutParams = LinearLayout.LayoutParams(dp(160), dp(90))
    }
    thumbBox.addView(ImageView(this).apply {
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT)
      scaleType = ImageView.ScaleType.CENTER_CROP
      background = roundedBg(chipColor(), 8)
      clipToOutline = true
      loadImage(r.optString("thumbUrl"), this)
    })
    val duration = r.optString("durationText")
    if (duration.isNotEmpty()) {
      thumbBox.addView(TextView(this).apply {
        text = duration
        textSize = 11f
        setTextColor(Color.WHITE)
        background = roundedBg(0xCC000000.toInt(), 4)
        setPadding(dp(4), dp(1), dp(4), dp(1))
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT,
          ViewGroup.LayoutParams.WRAP_CONTENT,
          Gravity.BOTTOM or Gravity.END).apply {
          rightMargin = dp(4); bottomMargin = dp(4)
        }
      })
    }
    row.addView(thumbBox)
    val text = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = LinearLayout.LayoutParams(0,
        ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
        leftMargin = dp(12)
      }
    }
    text.addView(bodyText(r.optString("title"), 14f, textColor()).apply {
      maxLines = 2
      ellipsize = android.text.TextUtils.TruncateAt.END
    })
    val channel = r.optString("channel")
    if (channel.isNotEmpty()) {
      text.addView(bodyText(channel, 12f, subColor()).apply {
        setPadding(0, dp(4), 0, 0)
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
      })
    }
    val meta = r.optString("metaText")
    if (meta.isNotEmpty()) {
      text.addView(bodyText(meta, 12f, subColor()).apply {
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
      })
    }
    row.addView(text)
    return row
  }

  /* ---------------- in-activity miniplayer ----------------
   * Collapse shrinks the player into a floating mini box over
   * the watch body (RVX MODERN_4-ish: width from the
   * miniplayer_width_dip setting, default 192dp, video on top,
   * title/channel + play/close bar, progress line). Drag moves
   * it, swipe down/side dismisses, tap expands. Playback keeps
   * running in background (onStop never pauses). Honest limit:
   * Collapse now hands off to MainActivity (enterMini), which
   * hosts the mini over Home; the in-activity box below is
   * kept only as the PiP-transition surface. State returns
   * mini:true + miniOverHome so JS hides its web mini. */

  private fun miniWidthPx(): Int {
    val dip = payload.optJSONObject("mini")?.optInt("widthDip", 192) ?: 192
    val screenDip = resources.displayMetrics.widthPixels /
      resources.displayMetrics.density
    return dp(dip.coerceIn(170, max(170, (screenDip - 24).toInt())))
  }

  private fun buildMiniBox() {
    val width = miniWidthPx()
    miniBox = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(surfaceColor())
      elevation = dp(8).toFloat()
      visibility = View.GONE
      layoutParams = FrameLayout.LayoutParams(
        width, ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.BOTTOM or Gravity.END).apply {
        rightMargin = dp(12); bottomMargin = dp(12)
      }
      setOnTouchListener { _, ev -> miniTouch(ev) }
    }
    val track = FrameLayout(this).apply {
      setBackgroundColor(chipColor())
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(2))
    }
    miniProgressFill = View(this).apply {
      setBackgroundColor(0xFFCC0000.toInt())
      layoutParams = FrameLayout.LayoutParams(0,
        ViewGroup.LayoutParams.MATCH_PARENT)
    }
    track.addView(miniProgressFill)
    // Video slot is index 0 (playerBox moves in on collapse);
    // progress + bar are appended after it in enterMini order:
    // keep placeholders so indices stay stable.
    miniBox.addView(View(this).apply {
      layoutParams = LinearLayout.LayoutParams(width, 0)
    })
    miniBox.addView(track)
    val bar = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(10), dp(6), dp(4), dp(6))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    val titles = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = LinearLayout.LayoutParams(0,
        ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }
    // Name off by default: RVX modern mini is video only.
    if (payload.optJSONObject("mini")
        ?.optBoolean("hideTitle", true) != false) {
      titles.visibility = View.GONE
    }
    titles.addView(bodyText(payload.optString("title"), 13f,
      textColor(), bold = true).apply {
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
    })
    titles.addView(bodyText(payload.optString("channel"), 11f,
      subColor()).apply {
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
    })
    bar.addView(titles)
    miniPlayBtn = iconBtn(R.drawable.player_pause, 8).apply {
      layoutParams = LinearLayout.LayoutParams(dp(40), dp(40))
      setOnClickListener { togglePlay() }
    }
    bar.addView(miniPlayBtn)
    bar.addView(iconBtn(R.drawable.player_mini_close, 8).apply {
      layoutParams = LinearLayout.LayoutParams(dp(40), dp(40))
      setOnClickListener { closeMini() }
    })
    miniBox.addView(bar)
  }

  private fun enterMini() {
    if (miniMode) return
    if (fullscreen) setFullscreen(false)
    // Mini over Home: hand playback to MainActivity, which
    // hosts the native mini above the tab screens (Home /
    // Subscriptions / You). This activity finishes; the
    // handoff carries the full payload at the current
    // position so Main's mini and a later expand reopen the
    // exact stream/quality/speed/captions state.
    miniMode = true
    miniClosed = false
    val cur = streams.optJSONObject(streamIndex)
    val handoff = JSONObject(payload.toString())
      .put("startAt", player.currentPosition / 1000.0)
      .put("startHeight", cur?.optInt("height", 0) ?: 0)
      .put("speed", speed.toDouble())
      .put("captionsOn", captionsOn)
      .put("captionIndex", subtitleIndex)
      .put("aspectMode", aspectMode)
      .put("miniPlaying", player.playWhenReady)
    miniHandoff = handoff.toString()
    saveState()
    finish()
  }

  private fun exitMini() {
    if (!miniMode) return
    miniMode = false
    miniBox.removeView(playerBox)
    miniBox.addView(View(this).apply {
      layoutParams = LinearLayout.LayoutParams(miniWidthPx(), 0)
    }, 0)
    miniBox.visibility = View.GONE
    column.addView(playerBox, 0)
    playerBox.layoutParams = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT)
    layoutPlayerBox()
    pokeControls()
    saveState()
  }

  private fun closeMini() {
    miniClosed = true
    saveState()
    finish()
  }

  private var miniDownRawX = 0f
  private var miniDownRawY = 0f
  private var miniStartTx = 0f
  private var miniStartTy = 0f
  private var miniMoved = false

  private fun miniTouch(ev: MotionEvent): Boolean {
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        miniDownRawX = ev.rawX; miniDownRawY = ev.rawY
        miniStartTx = miniBox.translationX
        miniStartTy = miniBox.translationY
        miniMoved = false
      }
      MotionEvent.ACTION_MOVE -> {
        val dx = ev.rawX - miniDownRawX
        val dy = ev.rawY - miniDownRawY
        if (abs(dx) > dp(6) || abs(dy) > dp(6)) miniMoved = true
        if (miniMoved) {
          miniBox.translationX = miniStartTx + dx
          // Down is dismiss; up travel is capped so the mini
          // cannot be parked over the status bar.
          miniBox.translationY = max(miniStartTy + dy, -dp(240).toFloat())
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (!miniMoved) {
          if (ev.actionMasked == MotionEvent.ACTION_UP) exitMini()
        } else if (miniBox.translationY > dp(120) ||
          abs(miniBox.translationX) > miniWidthPx() * 0.6f) {
          closeMini()
        } else {
          // Stay where dropped, clamped on screen (anchored
          // bottom-end: left/up are negative translations).
          val maxLeft = -(resources.displayMetrics.widthPixels -
            miniWidthPx() - dp(24)).toFloat()
          val maxUp = -(resources.displayMetrics.heightPixels -
            miniBox.height - dp(48)).toFloat()
          miniBox.animate()
            .translationX(miniBox.translationX
              .coerceIn(min(0f, maxLeft), 0f))
            .translationY(miniBox.translationY
              .coerceIn(min(0f, maxUp), 0f))
            .setDuration(180).start()
        }
        miniMoved = false
      }
    }
    return true
  }

  private fun applyRootInsets() {
    if (!::root.isInitialized) return
    val pad = !fullscreen && !inPip
    root.setPadding(0, if (pad) insetTop else 0, 0,
      if (pad) insetBottom else 0)
  }

  private fun layoutPlayerBox() {
    if (miniMode) return // mini sizing owns playerBox
    val w = resources.displayMetrics.widthPixels
    val h = resources.displayMetrics.heightPixels
    val lp = playerBox.layoutParams
    if (fullscreen || inPip) {
      lp.height = ViewGroup.LayoutParams.MATCH_PARENT
      belowBox.visibility = View.GONE
      titleLabel.visibility =
        if (fullscreen) View.VISIBLE else View.GONE
      // Fullscreen RVX top row is title + gear only:
      // collapse belongs to the portrait player. The
      // aspect button belongs to fullscreen only.
      collapseBtn?.visibility =
        if (fullscreen || inPip) View.GONE else View.VISIBLE
      aspectBtnView?.visibility =
        if (fullscreen && !inPip) View.VISIBLE else View.GONE
      fsBtnView?.setImageResource(
        if (fullscreen) R.drawable.player_fullscreen_exit
        else R.drawable.player_fullscreen)
    } else {
      // 16:9 portrait player, RVX style.
      lp.height = if (w < h) w * 9 / 16 else h
      belowBox.visibility = View.VISIBLE
      titleLabel.visibility = View.GONE
      collapseBtn?.visibility = View.VISIBLE
      aspectBtnView?.visibility = View.GONE
    }
    playerBox.layoutParams = lp
  }

  /* ---------------- gestures ---------------- */

  private var downX = 0f
  private var downY = 0f
  private var downAt = 0L
  private var swipeMode = 0 // 0 none, 1 brightness, 2 volume
  private var startBrightness = 0.5f
  private var startVolume = 0.5f
  private var longPressSpeed = false

  private fun installGestures() {
    playerBox.setOnTouchListener { _, ev ->
      if (miniMode) return@setOnTouchListener miniTouch(ev)
      val w = playerBox.width.toFloat().coerceAtLeast(1f)
      when (ev.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = ev.x; downY = ev.y; downAt = ev.eventTime
          swipeMode = 0
          startBrightness = window.attributes.screenBrightness.let {
            if (it >= 0) it else try {
              Settings.System.getInt(contentResolver,
                Settings.System.SCREEN_BRIGHTNESS) / 255f
            } catch (_: Exception) { 0.5f }
          }
          val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
          val maxV = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
          startVolume = am.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat() / maxV
          handler.postDelayed(longPressCheck, 450)
          true
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = ev.x - downX
          val dy = ev.y - downY
          if (abs(dx) > dp(12) || abs(dy) > dp(12)) {
            handler.removeCallbacks(longPressCheck)
          }
          if (swipeMode == 0 && abs(dy) > dp(24) && abs(dy) > abs(dx)) {
            swipeMode = if (downX < w / 2) 1 else 2
            handler.removeCallbacks(longPressCheck)
          }
          if (swipeMode != 0) {
            val frac = (-dy / playerBox.height.coerceAtLeast(1)).toFloat()
            if (swipeMode == 1) {
              val v = (startBrightness + frac).coerceIn(0.01f, 1f)
              val attrs = window.attributes
              attrs.screenBrightness = v
              window.attributes = attrs
              showHud("Brightness " + (v * 100).toInt() + "%")
            } else {
              val v = (startVolume + frac).coerceIn(0f, 1f)
              val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
              val maxV = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
              am.setStreamVolume(AudioManager.STREAM_MUSIC,
                (v * maxV).roundToInt().coerceIn(0, maxV), 0)
              showHud("Volume " + (v * 100).toInt() + "%")
            }
          }
          true
        }
        MotionEvent.ACTION_CANCEL -> {
          // A cancel (PiP transition, parent intercept) is not
          // a tap: clean up only, never toggle or seek.
          handler.removeCallbacks(longPressCheck)
          if (longPressSpeed) {
            longPressSpeed = false
            player.setPlaybackSpeed(speed)
            hideHud()
          }
          swipeMode = 0
          true
        }
        MotionEvent.ACTION_UP -> {
          handler.removeCallbacks(longPressCheck)
          if (longPressSpeed) {
            longPressSpeed = false
            player.setPlaybackSpeed(speed)
            hideHud()
          } else if (swipeMode == 0 &&
            ev.eventTime - downAt < 300 &&
            abs(ev.x - downX) < dp(16) && abs(ev.y - downY) < dp(16)) {
            // Single tap anywhere except buttons/seekbar
            // (those consume their own touches): toggle
            // chrome clean immediately. Never pause/resume,
            // never prev/next, no double-tap seek wait.
            toggleControls()
          }
          swipeMode = 0
          true
        }
        else -> false
      }
    }
  }

  private val longPressCheck = Runnable {
    if (player.isPlaying && sheet.visibility != View.VISIBLE) {
      longPressSpeed = true
      player.setPlaybackSpeed(2f)
      showHud("2x")
    }
  }

  /* ---------------- player ---------------- */

  // 0 muxed progressive, 1 dash_pair with audio, 2 hls,
  // 3 dash_pair with NO audioUrl (silent: last resort only).
  private fun streamRank(stream: JSONObject): Int =
    when (stream.optString("kind")) {
      "dash_pair" ->
        if (stream.optString("audioUrl").isNotEmpty()) 1 else 3
      "hls" -> 2
      else -> 0
    }

  private fun pickIndex(height: Int): Int {
    var best = 0
    var bestKey: Triple<Int, Int, Int>? = null
    for (i in 0 until streams.length()) {
      val stream = streams.optJSONObject(i) ?: continue
      val h = stream.optInt("height", 0)
      val diff = if (height > 0) abs(h - height) else -h
      val rank = streamRank(stream)
      val key = Triple(if (rank == 3) 1 else 0, diff, rank)
      val cur = bestKey
      if (cur == null || key.first < cur.first ||
        (key.first == cur.first && (key.second < cur.second ||
          (key.second == cur.second && key.third < cur.third)))) {
        bestKey = key; best = i
      }
    }
    return best
  }

  private fun buildPlayer() {
    player = ExoPlayer.Builder(this)
      // Without audio attributes + focus handling ExoPlayer
      // never requests audio focus: other apps talk over it,
      // no ducking, and some OEMs route it as non-media.
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(C.USAGE_MEDIA)
          .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
          .build(),
        true)
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .setLoadControl(
        DefaultLoadControl.Builder()
          // Defaults wait for 2.5s buffered before first frame
          // (5s after a rebuffer): slow start on phone data,
          // worse with dash_pair's two competing downloads.
          .setBufferDurationsMs(20_000, 60_000, 1_000, 2_000)
          .build())
      .build()
    playerView.player = player
    player.volume = 1f
    player.setPlaybackSpeed(speed)
    mediaSession = MediaSession.Builder(this, player).build()
    player.addListener(object : Player.Listener {
      override fun onIsPlayingChanged(isPlaying: Boolean) {
        playBtn.setImageResource(
          if (isPlaying) R.drawable.player_pause
          else R.drawable.player_play)
        if (::miniPlayBtn.isInitialized) {
          miniPlayBtn.setImageResource(
            if (isPlaying) R.drawable.player_pause
            else R.drawable.player_mini_play)
        }
        updatePipParams()
        saveState()
      }
      override fun onPlaybackStateChanged(state: Int) {
        spinner.visibility =
          if (state == Player.STATE_BUFFERING) View.VISIBLE else View.GONE
        if (state == Player.STATE_READY) errorRetries = 0
        if (state == Player.STATE_ENDED) {
          ended = true
          playBtn.setImageResource(R.drawable.player_play)
          saveState()
        }
      }
      override fun onTracksChanged(tracks: Tracks) {
        // Merged dash_pair that still selects no audio track
        // is the silent-video case: say so instead of letting
        // it look like a volume problem.
        val cur = streams.optJSONObject(streamIndex) ?: return
        val expectsAudio = streamRank(cur) != 3
        val hasAudio = tracks.groups.any {
          it.type == C.TRACK_TYPE_AUDIO && it.isSelected
        }
        if (expectsAudio && !hasAudio && !noAudioWarned &&
          player.playbackState != Player.STATE_IDLE) {
          noAudioWarned = true
          showHud("No audio track")
          saveState(error = "no-audio-track")
        }
      }
      override fun onPlayerError(error: PlaybackException) {
        // One bad leg (expired audioUrl, undecodable variant)
        // kills the merged source. Fall back to the best
        // audible stream at/below this height, twice, keeping
        // position, before giving up with a toast.
        if (errorRetries < 2) {
          val curH = streams.optJSONObject(streamIndex)
            ?.optInt("height", 0) ?: 0
          var fallback = -1
          var fallbackKey: Triple<Int, Int, Int>? = null
          for (i in 0 until streams.length()) {
            if (i == streamIndex) continue
            val st = streams.optJSONObject(i) ?: continue
            val rank = streamRank(st)
            if (rank == 3) continue
            val h = st.optInt("height", 0)
            val key = Triple(if (h in 1..curH || curH == 0) 0 else 1,
              -h, rank)
            val cur = fallbackKey
            if (cur == null || key.first < cur.first ||
              (key.first == cur.first && (key.second < cur.second ||
                (key.second == cur.second && key.third < cur.third)))) {
              fallbackKey = key; fallback = i
            }
          }
          if (fallback >= 0) {
            errorRetries++
            loadStream(fallback,
              max(lastKnownPositionMs, player.currentPosition),
              player.playWhenReady)
            return
          }
        }
        spinner.visibility = View.GONE
        Toast.makeText(this@NativePlayerActivity,
          "Playback error: " + (error.errorCodeName),
          Toast.LENGTH_LONG).show()
        saveState(error = error.errorCodeName)
      }
    })
  }

  private fun httpFactory(): DefaultHttpDataSource.Factory =
    DefaultHttpDataSource.Factory()
      .setUserAgent("com.google.android.youtube/21.45.90 (Linux; U; Android 14) gzip")
      .setAllowCrossProtocolRedirects(true)

  private fun sourceFor(stream: JSONObject): MediaSource {
    val factory = httpFactory()
    val kind = stream.optString("kind")
    val url = stream.optString("url")
    val videoSource: MediaSource = if (kind == "hls") {
      HlsMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(url))
    } else {
      ProgressiveMediaSource.Factory(factory)
        .createMediaSource(MediaItem.fromUri(url))
    }
    val parts = mutableListOf(videoSource)
    val audioUrl = stream.optString("audioUrl")
    if (kind != "hls" && audioUrl.isNotEmpty() && audioUrl != url) {
      // The no-audio fix: video+audio merged on one timeline,
      // no synced hidden element to drift or stay silent.
      parts.add(ProgressiveMediaSource.Factory(factory)
        .createMediaSource(MediaItem.fromUri(audioUrl)))
    }
    if (captionsOn) {
      val subs = payload.optJSONArray("subtitles") ?: JSONArray()
      val sub = subs.optJSONObject(subtitleIndex)
      val subUrl = sub?.optString("url") ?: ""
      if (subUrl.isNotEmpty()) {
        val config = MediaItem.SubtitleConfiguration.Builder(Uri.parse(subUrl))
          .setMimeType(MimeTypes.TEXT_VTT)
          .setLanguage(sub?.optString("lang") ?: "en")
          .setSelectionFlags(C.SELECTION_FLAG_DEFAULT)
          .build()
        parts.add(SingleSampleMediaSource.Factory(factory)
          .createMediaSource(config, C.TIME_UNSET))
      }
    }
    return if (parts.size == 1) parts[0]
      else MergingMediaSource(*parts.toTypedArray())
  }

  private fun loadStream(index: Int, startAtMs: Long, play: Boolean) {
    if (streams.length() == 0) {
      Toast.makeText(this, "No playable stream", Toast.LENGTH_LONG).show()
      return
    }
    streamIndex = index.coerceIn(0, streams.length() - 1)
    val stream = streams.optJSONObject(streamIndex) ?: return
    ended = false
    noAudioWarned = false
    lastKnownPositionMs = startAtMs
    spinner.visibility = View.VISIBLE
    player.setMediaSource(sourceFor(stream), startAtMs)
    player.prepare()
    player.playWhenReady = play
    player.setPlaybackSpeed(speed)
    saveState()
  }

  private fun togglePlay() {
    if (ended) {
      player.seekTo(0)
      ended = false
      player.play()
    } else if (player.isPlaying) player.pause() else player.play()
    pokeControls()
  }

  private fun seekBy(ms: Long) {
    val dur = if (player.duration > 0) player.duration else Long.MAX_VALUE
    player.seekTo((player.currentPosition + ms).coerceIn(0, dur))
    pokeControls()
  }

  /* ---------------- chrome / sheet ---------------- */

  private fun toggleControls() {
    if (controlsVisible) {
      controlsVisible = false
      handler.removeCallbacks(hideControls)
      sheet.visibility = View.GONE
      chrome.visibility = View.GONE
    } else pokeControls()
  }

  private fun pokeControls() {
    if (miniMode) { chrome.visibility = View.GONE; return }
    controlsVisible = true
    chrome.visibility = View.VISIBLE
    handler.removeCallbacks(hideControls)
    handler.postDelayed(hideControls, 2600)
  }

  private val hideControls = object : Runnable {
    override fun run() {
      if (sheet.visibility == View.VISIBLE) {
        // Repost: returning here left chrome up forever after
        // the sheet closed.
        handler.postDelayed(this, 1200); return
      }
      if (player.isPlaying) {
        controlsVisible = false
        chrome.visibility = View.GONE
      } else if (player.playWhenReady &&
        player.playbackState == Player.STATE_BUFFERING) {
        // Still loading: check again instead of leaving chrome
        // up for the whole video.
        handler.postDelayed(this, 1200)
      }
    }
  }

  private fun showHud(label: String) {
    hud.text = label
    hud.visibility = View.VISIBLE
    handler.removeCallbacks(hideHudRun)
    handler.postDelayed(hideHudRun, 900)
  }

  private fun hideHud() { hud.visibility = View.GONE }
  private val hideHudRun = Runnable { hideHud() }

  private fun sheetRow(label: String, value: String, onTap: () -> Unit): TextView =
    TextView(this).apply {
      text = if (value.isEmpty()) label else "$label    $value"
      textSize = 15f
      setTextColor(Color.WHITE)
      setPadding(dp(14), dp(12), dp(14), dp(12))
      setOnClickListener { onTap() }
    }

  /* Aspect ratio: Fit never cuts, Stretch fills, Crop is
     the only cut mode. Video surface only. */
  private fun applyAspect() {
    if (!::playerView.isInitialized) return
    playerView.resizeMode = when (aspectMode) {
      "Stretch" -> AspectRatioFrameLayout.RESIZE_MODE_FILL
      "Crop" -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
      else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
    }
  }

  private fun cycleAspect() {
    val modes = listOf("Fit", "Stretch", "Crop")
    aspectMode = modes[(modes.indexOf(aspectMode) + 1) % modes.size]
    applyAspect()
    showHud("Aspect: $aspectMode")
    pokeControls()
    saveState()
  }

  private fun showSheet() {
    sheet.removeAllViews()
    val cur = streams.optJSONObject(streamIndex)
    sheet.addView(sheetRow("Quality", cur?.optString("label") ?: "") {
      sheet.removeAllViews()
      val bestByLabel = linkedMapOf<String, Int>()
      for (i in 0 until streams.length()) {
        val s = streams.optJSONObject(i) ?: continue
        val label = s.optString("label").ifEmpty { s.optInt("height").toString() + "p" }
        val prev = bestByLabel[label]
        if (prev == null || streamRank(s) <
          streamRank(streams.optJSONObject(prev) ?: s)) {
          bestByLabel[label] = i
        }
      }
      for ((label, idx) in bestByLabel) {
        sheet.addView(sheetRow(label, if (idx == streamIndex) "✓" else "") {
          sheet.visibility = View.GONE
          if (idx != streamIndex) {
            loadStream(idx, player.currentPosition, player.playWhenReady)
            showHud("Quality: $label")
          }
        })
      }
    })
    sheet.addView(sheetRow("Speed", speed.toString().trimEnd('0').trimEnd('.') + "x") {
      sheet.removeAllViews()
      for (v in listOf(0.25f, 0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f, 2.5f)) {
        sheet.addView(sheetRow(v.toString().trimEnd('0').trimEnd('.') + "x",
          if (v == speed) "✓" else "") {
          speed = v
          player.setPlaybackSpeed(speed)
          sheet.visibility = View.GONE
          saveState()
        })
      }
    })
    val subs = payload.optJSONArray("subtitles") ?: JSONArray()
    if (subs.length() > 0) {
      sheet.addView(sheetRow("Captions", if (captionsOn) "On" else "Off") {
        sheet.removeAllViews()
        sheet.addView(sheetRow("Off", if (!captionsOn) "✓" else "") {
          captionsOn = false
          sheet.visibility = View.GONE
          loadStream(streamIndex, player.currentPosition, player.playWhenReady)
        })
        for (i in 0 until min(subs.length(), 12)) {
          val s = subs.optJSONObject(i) ?: continue
          val idx = i
          sheet.addView(sheetRow(s.optString("label").ifEmpty { s.optString("lang") },
            if (captionsOn && idx == subtitleIndex) "✓" else "") {
            captionsOn = true
            subtitleIndex = idx
            sheet.visibility = View.GONE
            loadStream(streamIndex, player.currentPosition, player.playWhenReady)
          })
        }
      })
    }
    sheet.addView(sheetRow("Aspect ratio", aspectMode) {
      cycleAspect()
      showSheet()
    })
    sheet.visibility = View.VISIBLE
    pokeControls()
  }

  /* ---------------- fullscreen / PiP / lifecycle ---------------- */

  private fun setFullscreen(on: Boolean) {
    fullscreen = on
    requestedOrientation = if (on) {
      ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
    } else {
      ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }
    if (Build.VERSION.SDK_INT >= 30) {
      val controller = window.insetsController
      if (on) {
        controller?.hide(WindowInsets.Type.systemBars())
        controller?.systemBarsBehavior =
          WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      } else {
        controller?.show(WindowInsets.Type.systemBars())
      }
    } else {
      @Suppress("DEPRECATION")
      window.decorView.systemUiVisibility = if (on) {
        View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
          View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
      } else View.SYSTEM_UI_FLAG_VISIBLE
    }
    applyRootInsets()
    root.requestApplyInsets()
    layoutPlayerBox()
    pokeControls()
  }

  private fun pipSupported(): Boolean =
    Build.VERSION.SDK_INT >= 26 &&
      packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

  private fun pipParams(): PictureInPictureParams {
    val w = player.videoSize.width
    val h = player.videoSize.height
    val aspect = if (w > 0 && h > 0) {
      val ratio = w.toDouble() / h
      when {
        ratio > 2.39 -> Rational(239, 100)
        ratio < 100.0 / 239 -> Rational(100, 239)
        else -> Rational(w, h)
      }
    } else Rational(16, 9)
    val intent = Intent(ACTION_PIP_TOGGLE).setPackage(packageName)
    val pending = PendingIntent.getBroadcast(
      this, 7, intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val action = RemoteAction(
      Icon.createWithResource(this,
        if (player.isPlaying) R.drawable.ic_pip_pause else R.drawable.ic_pip_play),
      if (player.isPlaying) "Pause" else "Play",
      if (player.isPlaying) "Pause" else "Play", pending)
    val builder = PictureInPictureParams.Builder()
      .setAspectRatio(aspect)
      .setActions(listOf(action))
    // Source rect = video only, so the PiP transition does not
    // shrink the whole watch page (title/body) into the window.
    if (::playerBox.isInitialized && playerBox.width > 0 &&
        playerBox.height > 0) {
      val loc = IntArray(2)
      playerBox.getLocationOnScreen(loc)
      builder.setSourceRectHint(android.graphics.Rect(
        loc[0], loc[1], loc[0] + playerBox.width,
        loc[1] + playerBox.height))
    }
    if (Build.VERSION.SDK_INT >= 31) {
      // No PiP auto-enter from mini: the PiP window would show
      // the whole watch page with a small mini in the corner.
      // Background audio continues instead.
      builder.setAutoEnterEnabled(player.isPlaying && !miniMode)
      builder.setSeamlessResizeEnabled(true)
    }
    return builder.build()
  }

  private fun updatePipParams() {
    if (pipSupported()) {
      try { setPictureInPictureParams(pipParams()) } catch (_: Exception) {}
    }
  }

  private var pipReceiver: BroadcastReceiver? = null
  private fun registerPipReceiver() {
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context?, intent: Intent?) {
        if (player.isPlaying) player.pause() else player.play()
      }
    }
    pipReceiver = receiver
    val filter = IntentFilter(ACTION_PIP_TOGGLE)
    if (Build.VERSION.SDK_INT >= 33) {
      registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      registerReceiver(receiver, filter)
    }
  }

  override fun onUserLeaveHint() {
    if (Build.VERSION.SDK_INT < 31 && pipSupported() &&
      player.isPlaying && !miniMode) {
      try { enterPictureInPictureMode(pipParams()) } catch (_: Exception) {}
    }
    super.onUserLeaveHint()
  }

  override fun onPictureInPictureModeChanged(
    isInPictureInPictureMode: Boolean,
    newConfig: android.content.res.Configuration
  ) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    inPip = isInPictureInPictureMode
    if (inPip) sheet.visibility = View.GONE
    chrome.visibility = if (isInPictureInPictureMode || miniMode) {
      View.GONE
    } else if (controlsVisible) View.VISIBLE else View.GONE
    applyRootInsets()
    layoutPlayerBox()
  }

  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
    super.onConfigurationChanged(newConfig)
    layoutPlayerBox()
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    // Back = miniplayer over the previous page (user order
    // 2026-12-28), fullscreen included: enterMini leaves
    // fullscreen first, then hands off and finishes.
    when {
      sheet.visibility == View.VISIBLE -> sheet.visibility = View.GONE
      miniMode -> exitMini()
      else -> enterMini()
    }
  }

  override fun onStop() {
    saveState()
    // Background audio: keep playing when not in PiP either
    // (screen off / home). MediaSession keeps controls alive.
    super.onStop()
  }

  override fun onDestroy() {
    imagePool.shutdownNow()
    handler.removeCallbacksAndMessages(null)
    saveState()
    pipReceiver?.let { try { unregisterReceiver(it) } catch (_: Exception) {} }
    mediaSession?.release()
    player.release()
    super.onDestroy()
  }

  /* ---------------- tick: seekbar, SponsorBlock, state ---------------- */

  private val tick = object : Runnable {
    override fun run() {
      if (player.currentPosition > 0) {
        lastKnownPositionMs = player.currentPosition
      }
      if (!scrubbing && player.duration > 0) {
        seekBar.progress =
          (player.currentPosition * 1000 / player.duration).toInt()
        timeLabel.text = fmt(player.currentPosition) + " / " + fmt(player.duration)
        if (miniMode && ::miniProgressFill.isInitialized) {
          val lp = miniProgressFill.layoutParams
          lp.width = (miniWidthPx() * player.currentPosition /
            player.duration).toInt()
          miniProgressFill.layoutParams = lp
        }
      }
      sponsorSkip()
      handler.postDelayed(this, 500)
    }
  }

  private fun sponsorSkip() {
    if (!player.isPlaying) return
    val segs = payload.optJSONArray("segments") ?: return
    val pos = player.currentPosition / 1000.0
    for (i in 0 until segs.length()) {
      val s = segs.optJSONObject(i) ?: continue
      val action = s.optString("action")
      if (action != "Skip automatically" &&
        action != "Skip automatically once") continue
      val start = s.optDouble("start", -1.0)
      val end = s.optDouble("end", -1.0)
      if (start < 0 || end <= start) continue
      val key = s.optString("category") + ":" + start
      if (pos >= start && pos < end - 0.3) {
        if (action == "Skip automatically once" && key in skippedOnce) continue
        skippedOnce.add(key)
        player.seekTo((end * 1000).toLong())
        showHud("Skipped " + s.optString("category"))
        return
      }
    }
  }

  private fun fmt(ms: Long): String {
    val total = max(0, ms / 1000)
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s)
      else "%d:%02d".format(m, s)
  }

  private fun saveState(nextVideoId: String = "", error: String = "") {
    if (!::player.isInitialized) return
    val cur = streams.optJSONObject(streamIndex)
    lastState = JSONObject()
      .put("videoId", payload.optString("videoId"))
      .put("position", player.currentPosition / 1000.0)
      .put("duration", if (player.duration > 0) player.duration / 1000.0 else 0)
      .put("playing", player.isPlaying)
      .put("ended", ended)
      .put("height", cur?.optInt("height", 0) ?: 0)
      .put("label", cur?.optString("label") ?: "")
      .put("speed", speed.toDouble())
      .put("captionsOn", captionsOn)
      .put("aspectMode", aspectMode)
      .put("nextVideoId", nextVideoId)
      .put("mini", miniMode)
      .put("miniOverHome", miniMode && !miniClosed)
      .put("closed", miniClosed)
      .put("liked", liked)
      .put("disliked", disliked)
      .put("subscribed", subscribed)
      .put("action", pendingAction ?: JSONObject.NULL)
      .put("error", error)
      .put("at", System.currentTimeMillis())
      .toString()
  }

  companion object {
    const val EXTRA_PAYLOAD = "payload"
    private const val ACTION_PIP_TOGGLE = "net.youtube.desktop.NATIVE_PIP_TOGGLE"
    @Volatile var lastState: String = "{}"
    /** Collapse handoff: full player payload at the collapse
     * position; MainActivity consumes it on resume and hosts
     * the mini over Home. Null when no mini is pending. */
    @Volatile var miniHandoff: String? = null
  }
}
