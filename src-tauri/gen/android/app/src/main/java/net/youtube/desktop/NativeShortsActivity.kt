package net.youtube.desktop

import android.app.Activity
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.PagerSnapHelper
import androidx.recyclerview.widget.RecyclerView
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.abs

/**
 * Native Shorts pager (Phase 2 of the native shell).
 *
 * Vertical full-screen pager, one short per page, swipe
 * up/down for next/previous (RecyclerView + PagerSnapHelper;
 * no ViewPager2 dependency in build.gradle.kts, RecyclerView
 * arrives transitively via Material / media3-ui).
 *
 * One shared ExoPlayer is re-attached to the current page's
 * PlayerView on every page change: one decoder, no drift,
 * dash_pair video+audio merged on one timeline exactly like
 * NativePlayerActivity (MergingMediaSource). Playback loops.
 *
 * Shorts gestures (RVX): single tap play/pause, double tap
 * like (heart burst). This differs from the watch player,
 * where tap only toggles chrome.
 *
 * Contract (JS -> here), either form:
 *   EXTRA_PAYLOAD ("payload"): JSON string
 *     {"shorts":[{id,title,channel,videoUrl,audioUrl,poster,
 *                 likeCount,commentCount}],
 *      "startIndex":0,"muted":false}
 *   or EXTRA_SHORTS ("shorts"): JSON array string of the same
 *     items, plus EXTRA_START_INDEX (Int) / EXTRA_MUTED (Boolean).
 *   videoUrl may be a progressive/dash_pair video URL (with
 *   audioUrl for the merged audio track) or an .m3u8 HLS URL.
 *   likeCount/commentCount are optional display strings.
 *
 * Contract (here -> JS): companion lastState JSON (same
 * pattern as NativePlayerActivity.lastState) and, on finish,
 * setResult(RESULT_OK) with EXTRA_RESULT ("result") holding
 * the same JSON:
 *   {index,id,position,muted,likedIds,dislikedIds,
 *    actions:[{type:"like|dislike|share|comment",id,at}],error}
 * Like/dislike/share/comment are local state + recorded
 * actions for the shell to apply; share also opens the system
 * share sheet with the shorts URL. Comment has no native
 * sheet yet, so it records the action and toasts.
 *
 * Manifest (parent to add, mirroring NativePlayerActivity):
 *   <activity android:name=".NativeShortsActivity"
 *     android:exported="false" android:launchMode="singleTop"
 *     android:screenOrientation="portrait"
 *     android:configChanges="orientation|keyboardHidden|keyboard|screenSize|smallestScreenSize|screenLayout|uiMode|density|fontScale|navigation|touchscreen"
 *     android:theme="@android:style/Theme.Material.NoActionBar" />
 */
class NativeShortsActivity : Activity() {

  private data class ShortItem(
    val id: String,
    val title: String,
    val channel: String,
    val videoUrl: String,
    val audioUrl: String,
    val poster: String,
    val likeCount: String,
    val commentCount: String
  )

  private lateinit var recycler: RecyclerView
  private lateinit var adapter: ShortsAdapter
  private lateinit var player: ExoPlayer
  private val handler = Handler(Looper.getMainLooper())

  private var items: List<ShortItem> = emptyList()
  private var currentIndex = 0
  private var attachedIndex = -1
  private var loadedIndex = -1
  private var muted = false
  private var wasPlayingBeforePause = false
  private var lastError = ""
  private val likedIds = linkedSetOf<String>()
  private val dislikedIds = linkedSetOf<String>()
  private val actions = JSONArray()

  private var statusInset = 0
  private var navInset = 0
  private var insetsApplied = false

  private var audioManager: AudioManager? = null
  private var focusRequest: AudioFocusRequest? = null
  private var resumeOnFocusGain = false

  private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.statusBarColor = Color.TRANSPARENT
    window.navigationBarColor = Color.TRANSPARENT
    @Suppress("DEPRECATION")
    window.decorView.systemUiVisibility =
      View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
        View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
        View.SYSTEM_UI_FLAG_LAYOUT_STABLE

    parseIntent()
    if (savedInstanceState != null) {
      currentIndex = savedInstanceState.getInt(STATE_INDEX, currentIndex)
      muted = savedInstanceState.getBoolean(STATE_MUTED, muted)
      savedInstanceState.getStringArrayList(STATE_LIKED)?.let { likedIds.addAll(it) }
      savedInstanceState.getStringArrayList(STATE_DISLIKED)?.let { dislikedIds.addAll(it) }
    }
    if (items.isNotEmpty()) {
      currentIndex = currentIndex.coerceIn(0, items.size - 1)
    }

    buildPlayer()
    buildUi()
    requestAudioFocus()

    if (items.isEmpty()) {
      Toast.makeText(this, "No Shorts to play", Toast.LENGTH_LONG).show()
    } else {
      recycler.post {
        recycler.scrollToPosition(currentIndex)
        recycler.post { setCurrentPage(currentIndex, force = true) }
      }
    }
    handler.post(tick)
    saveState()
  }

  /* ---------------- input ---------------- */

  private fun parseIntent() {
    var shortsJson: JSONArray? = null
    var startIndex = intent.getIntExtra(EXTRA_START_INDEX, 0)
    muted = intent.getBooleanExtra(EXTRA_MUTED, false)

    val payloadRaw = intent.getStringExtra(EXTRA_PAYLOAD)
    if (!payloadRaw.isNullOrEmpty()) {
      try {
        val payload = JSONObject(payloadRaw)
        shortsJson = payload.optJSONArray("shorts")
          ?: payload.optJSONArray("items")
        if (payload.has("startIndex")) startIndex = payload.optInt("startIndex", 0)
        if (payload.has("muted")) muted = payload.optBoolean("muted", false)
      } catch (_: Exception) { /* fall through to EXTRA_SHORTS */ }
    }
    if (shortsJson == null) {
      val raw = intent.getStringExtra(EXTRA_SHORTS)
      if (!raw.isNullOrEmpty()) {
        shortsJson = try { JSONArray(raw) } catch (_: Exception) { null }
      }
    }

    val parsed = mutableListOf<ShortItem>()
    if (shortsJson != null) {
      for (i in 0 until shortsJson.length()) {
        val o = shortsJson.optJSONObject(i) ?: continue
        val videoUrl = o.optString("videoUrl").ifEmpty { o.optString("url") }
        if (videoUrl.isEmpty()) continue
        parsed.add(
          ShortItem(
            id = o.optString("id"),
            title = o.optString("title"),
            channel = o.optString("channel"),
            videoUrl = videoUrl,
            audioUrl = o.optString("audioUrl"),
            poster = o.optString("poster"),
            likeCount = o.optString("likeCount"),
            commentCount = o.optString("commentCount")
          )
        )
      }
    }
    items = parsed
    currentIndex = startIndex
  }

  /* ---------------- UI ---------------- */

  private fun buildUi() {
    val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }

    recycler = RecyclerView(this).apply {
      layoutManager = LinearLayoutManager(
        this@NativeShortsActivity, LinearLayoutManager.VERTICAL, false)
      setBackgroundColor(Color.BLACK)
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      // One page at a time; no fling past neighbours.
      setHasFixedSize(true)
    }
    adapter = ShortsAdapter()
    recycler.adapter = adapter
    PagerSnapHelper().attachToRecyclerView(recycler)
    recycler.addOnScrollListener(object : RecyclerView.OnScrollListener() {
      override fun onScrollStateChanged(rv: RecyclerView, newState: Int) {
        if (newState == RecyclerView.SCROLL_STATE_IDLE) {
          val lm = rv.layoutManager as LinearLayoutManager
          val pos = lm.findFirstCompletelyVisibleItemPosition()
            .takeIf { it != RecyclerView.NO_POSITION }
            ?: lm.findFirstVisibleItemPosition()
          if (pos != RecyclerView.NO_POSITION && pos != currentIndex) {
            setCurrentPage(pos, force = false)
          } else if (pos != RecyclerView.NO_POSITION && attachedIndex != pos) {
            setCurrentPage(pos, force = true)
          }
        }
      }
    })
    root.addView(recycler)

    if (items.isEmpty()) {
      root.addView(TextView(this).apply {
        text = "No Shorts"
        textSize = 16f
        setTextColor(Color.WHITE)
        gravity = Gravity.CENTER
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          Gravity.CENTER)
      })
    }

    // Edge-to-edge: pages are full-bleed, per-page chrome is
    // padded by the system bar insets captured here.
    root.setOnApplyWindowInsetsListener { _, insets ->
      @Suppress("DEPRECATION")
      val top = insets.systemWindowInsetTop
      @Suppress("DEPRECATION")
      val bottom = insets.systemWindowInsetBottom
      if (top != statusInset || bottom != navInset) {
        statusInset = top
        navInset = bottom
        if (!insetsApplied) {
          insetsApplied = true
          // Rebind so chrome padding picks the insets up; the
          // player surface is re-attached right after.
          adapter.notifyDataSetChanged()
          recycler.post { setCurrentPage(currentIndex, force = true) }
        }
      }
      insets
    }

    setContentView(root)
  }

  private fun circleBg(): GradientDrawable = GradientDrawable().apply {
    shape = GradientDrawable.OVAL
    setColor(0x66000000)
  }

  private fun shadowed(tv: TextView): TextView = tv.apply {
    setTextColor(Color.WHITE)
    setShadowLayer(6f, 0f, 1f, Color.BLACK)
  }

  /* ---------------- adapter / page ---------------- */

  private inner class PageHolder(val root: FrameLayout) :
    RecyclerView.ViewHolder(root) {
    lateinit var playerView: PlayerView
    lateinit var posterView: ImageView
    lateinit var spinner: ProgressBar
    lateinit var centreIcon: TextView
    lateinit var heartBurst: TextView
    lateinit var channelLabel: TextView
    lateinit var titleLabel: TextView
    lateinit var likeBtn: TextView
    lateinit var likeLabel: TextView
    lateinit var dislikeBtn: TextView
    lateinit var commentLabel: TextView
    lateinit var muteBtn: TextView
    lateinit var progressFill: View
    lateinit var progressTrack: FrameLayout
    var boundId: String = ""
    var boundIndex: Int = -1
  }

  private inner class ShortsAdapter : RecyclerView.Adapter<PageHolder>() {

    override fun getItemCount(): Int = items.size

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PageHolder {
      val page = FrameLayout(this@NativeShortsActivity).apply {
        setBackgroundColor(Color.BLACK)
        layoutParams = RecyclerView.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          if (parent.height > 0) parent.height
          else ViewGroup.LayoutParams.MATCH_PARENT)
      }
      val holder = PageHolder(page)

      holder.posterView = ImageView(this@NativeShortsActivity).apply {
        scaleType = ImageView.ScaleType.CENTER_CROP
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      }
      page.addView(holder.posterView)

      holder.playerView = PlayerView(this@NativeShortsActivity).apply {
        useController = false
        // Page tap must reach the page click listener.
        isClickable = false
        isFocusable = false
        resizeMode = AspectRatioFrameLayout.RESIZE_MODE_ZOOM
        setBackgroundColor(Color.TRANSPARENT)
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      }
      page.addView(holder.playerView)

      // Tap play/pause, double-tap like. Click (not raw touch)
      // so RecyclerView vertical scroll still wins on drag.
      var lastTapAt = 0L
      val singleTap = Runnable { togglePlay(holder) }
      page.setOnClickListener {
        val now = System.currentTimeMillis()
        if (now - lastTapAt < 280) {
          handler.removeCallbacks(singleTap)
          lastTapAt = 0L
          doubleTapLike(holder)
        } else {
          lastTapAt = now
          handler.postDelayed(singleTap, 290)
        }
      }

      holder.spinner = ProgressBar(this@NativeShortsActivity).apply {
        layoutParams = FrameLayout.LayoutParams(dp(48), dp(48), Gravity.CENTER)
        visibility = View.GONE
      }
      page.addView(holder.spinner)

      holder.centreIcon = shadowed(TextView(this@NativeShortsActivity)).apply {
        text = "▶"
        textSize = 64f
        gravity = Gravity.CENTER
        visibility = View.GONE
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          Gravity.CENTER)
      }
      page.addView(holder.centreIcon)

      holder.heartBurst = shadowed(TextView(this@NativeShortsActivity)).apply {
        text = "♥"
        textSize = 96f
        gravity = Gravity.CENTER
        visibility = View.GONE
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          Gravity.CENTER)
      }
      page.addView(holder.heartBurst)

      // Top bar: back left, mute right, below the status bar.
      val topBar = FrameLayout(this@NativeShortsActivity).apply {
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, dp(52),
          Gravity.TOP).apply { topMargin = statusInset }
      }
      topBar.addView(shadowed(TextView(this@NativeShortsActivity)).apply {
        text = "‹"
        textSize = 34f
        gravity = Gravity.CENTER
        layoutParams = FrameLayout.LayoutParams(dp(52), dp(52), Gravity.START)
        setOnClickListener { finishWithResult() }
      })
      topBar.addView(shadowed(TextView(this@NativeShortsActivity)).apply {
        text = "Shorts"
        textSize = 17f
        typeface = Typeface.DEFAULT_BOLD
        gravity = Gravity.CENTER_VERTICAL
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, dp(52), Gravity.START).apply {
          leftMargin = dp(48)
        }
      })
      holder.muteBtn = shadowed(TextView(this@NativeShortsActivity)).apply {
        textSize = 13f
        gravity = Gravity.CENTER
        setPadding(dp(12), dp(6), dp(12), dp(6))
        background = GradientDrawable().apply {
          cornerRadius = dp(16).toFloat()
          setColor(0x66000000)
        }
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          Gravity.END or Gravity.CENTER_VERTICAL).apply { rightMargin = dp(12) }
        setOnClickListener { toggleMute() }
      }
      topBar.addView(holder.muteBtn)
      page.addView(topBar)

      // Right rail: like / dislike / comment / share.
      val rail = LinearLayout(this@NativeShortsActivity).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        layoutParams = FrameLayout.LayoutParams(
          dp(72), ViewGroup.LayoutParams.WRAP_CONTENT,
          Gravity.END or Gravity.BOTTOM).apply {
          bottomMargin = navInset + dp(84)
          rightMargin = dp(4)
        }
      }
      fun railButton(glyph: String): TextView =
        shadowed(TextView(this@NativeShortsActivity)).apply {
          text = glyph
          textSize = 24f
          gravity = Gravity.CENTER
          background = circleBg()
          layoutParams = LinearLayout.LayoutParams(dp(48), dp(48)).apply {
            topMargin = dp(14)
          }
        }
      fun railLabel(): TextView =
        shadowed(TextView(this@NativeShortsActivity)).apply {
          textSize = 12f
          gravity = Gravity.CENTER
          layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }

      holder.likeBtn = railButton("♥")
      holder.likeLabel = railLabel()
      holder.dislikeBtn = railButton("♥").apply { scaleY = -1f }
      val dislikeLabel = railLabel().apply { text = "Dislike" }
      val commentBtn = railButton("≡")
      holder.commentLabel = railLabel()
      val shareBtn = railButton("↗")
      val shareLabel = railLabel().apply { text = "Share" }

      holder.likeBtn.setOnClickListener {
        items.getOrNull(holder.boundIndex)?.let { toggleLike(it, holder) }
      }
      holder.dislikeBtn.setOnClickListener {
        items.getOrNull(holder.boundIndex)?.let { toggleDislike(it, holder) }
      }
      commentBtn.setOnClickListener {
        items.getOrNull(holder.boundIndex)?.let { onComment(it) }
      }
      shareBtn.setOnClickListener {
        items.getOrNull(holder.boundIndex)?.let { onShare(it) }
      }

      rail.addView(holder.likeBtn); rail.addView(holder.likeLabel)
      rail.addView(holder.dislikeBtn); rail.addView(dislikeLabel)
      rail.addView(commentBtn); rail.addView(holder.commentLabel)
      rail.addView(shareBtn); rail.addView(shareLabel)
      page.addView(rail)

      // Bottom-left: channel + title, clear of rail/progress.
      val info = LinearLayout(this@NativeShortsActivity).apply {
        orientation = LinearLayout.VERTICAL
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          Gravity.BOTTOM or Gravity.START).apply {
          leftMargin = dp(12)
          rightMargin = dp(84)
          bottomMargin = navInset + dp(22)
        }
      }
      holder.channelLabel = shadowed(TextView(this@NativeShortsActivity)).apply {
        textSize = 15f
        typeface = Typeface.DEFAULT_BOLD
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
      }
      holder.titleLabel = shadowed(TextView(this@NativeShortsActivity)).apply {
        textSize = 14f
        maxLines = 2
        ellipsize = android.text.TextUtils.TruncateAt.END
        setPadding(0, dp(4), 0, 0)
      }
      info.addView(holder.channelLabel)
      info.addView(holder.titleLabel)
      page.addView(info)

      // Progress: thin red bar on the bottom edge; tap seeks.
      holder.progressTrack = FrameLayout(this@NativeShortsActivity).apply {
        setBackgroundColor(0x44FFFFFF)
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, dp(3), Gravity.BOTTOM).apply {
          bottomMargin = navInset
        }
      }
      holder.progressFill = View(this@NativeShortsActivity).apply {
        // APK inline_time_bar_played_not_highlighted_color
        setBackgroundColor(0xFFCC0000.toInt())
        layoutParams = FrameLayout.LayoutParams(0, dp(3), Gravity.START)
      }
      holder.progressTrack.addView(holder.progressFill)
      page.addView(holder.progressTrack)
      // Wider invisible seek target above the thin bar.
      page.addView(View(this@NativeShortsActivity).apply {
        layoutParams = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, dp(24), Gravity.BOTTOM).apply {
          bottomMargin = navInset
        }
        setOnTouchListener { v, ev ->
          if (ev.actionMasked == android.view.MotionEvent.ACTION_UP &&
            holder.boundIndex == currentIndex && player.duration > 0 &&
            v.width > 0) {
            val frac = (ev.x / v.width).coerceIn(0f, 1f)
            player.seekTo((frac * player.duration).toLong())
          }
          true
        }
      })

      return holder
    }

    override fun onBindViewHolder(holder: PageHolder, position: Int) {
      val item = items[position]
      holder.boundIndex = position
      holder.boundId = item.id
      // Keep page height pinned to the pager height.
      val lp = holder.root.layoutParams
      if (recycler.height > 0 && lp.height != recycler.height) {
        lp.height = recycler.height
        holder.root.layoutParams = lp
      }
      holder.channelLabel.text =
        if (item.channel.startsWith("@") || item.channel.isEmpty()) item.channel
        else "@" + item.channel
      holder.titleLabel.text = item.title
      holder.likeLabel.text = item.likeCount.ifEmpty { "Like" }
      holder.commentLabel.text = item.commentCount.ifEmpty { "Comments" }
      holder.muteBtn.text = if (muted) "Sound off" else "Sound on"
      refreshLikeUi(holder, item)
      holder.centreIcon.visibility = View.GONE
      holder.spinner.visibility =
        if (position == currentIndex && player.isLoading) View.VISIBLE else View.GONE
      if (position != attachedIndex && holder.playerView.player === player) {
        holder.playerView.player = null
      }
      loadPoster(holder, item)
    }

    override fun onViewRecycled(holder: PageHolder) {
      if (holder.playerView.player === player) holder.playerView.player = null
      holder.boundId = ""
      holder.boundIndex = -1
      super.onViewRecycled(holder)
    }
  }

  private fun refreshLikeUi(holder: PageHolder, item: ShortItem) {
    holder.likeBtn.setTextColor(
      if (item.id in likedIds) 0xFFFF0033.toInt() else Color.WHITE)
    holder.dislikeBtn.setTextColor(
      if (item.id in dislikedIds) 0xFFFF0033.toInt() else Color.WHITE)
  }

  /** Poster behind the video until the first frame renders.
   *  No image-loader dependency, so a plain fetch + decode. */
  private fun loadPoster(holder: PageHolder, item: ShortItem) {
    holder.posterView.setImageDrawable(null)
    holder.posterView.visibility = View.VISIBLE
    if (item.poster.isEmpty()) return
    val boundId = item.id
    Thread {
      try {
        val conn = URL(item.poster).openConnection() as HttpURLConnection
        conn.connectTimeout = 8000
        conn.readTimeout = 8000
        conn.setRequestProperty(
          "User-Agent",
          "com.google.android.youtube/21.45.90 (Linux; U; Android 14) gzip")
        conn.inputStream.use { input ->
          val bmp = BitmapFactory.decodeStream(input)
          if (bmp != null) {
            handler.post {
              if (holder.boundId == boundId) holder.posterView.setImageBitmap(bmp)
            }
          }
        }
      } catch (_: Exception) { /* poster is best-effort */ }
    }.start()
  }

  /* ---------------- player ---------------- */

  private fun buildPlayer() {
    player = ExoPlayer.Builder(this).build()
    player.repeatMode = Player.REPEAT_MODE_ONE
    player.volume = if (muted) 0f else 1f
    player.addListener(object : Player.Listener {
      override fun onIsPlayingChanged(isPlaying: Boolean) {
        currentHolder()?.let { holder ->
          holder.centreIcon.visibility = if (isPlaying) View.GONE else View.VISIBLE
          holder.centreIcon.text = "▶"
        }
        saveState()
      }

      override fun onPlaybackStateChanged(state: Int) {
        currentHolder()?.spinner?.visibility =
          if (state == Player.STATE_BUFFERING) View.VISIBLE else View.GONE
      }

      override fun onRenderedFirstFrame() {
        currentHolder()?.posterView?.visibility = View.GONE
      }

      override fun onPlayerError(error: PlaybackException) {
        lastError = error.errorCodeName
        currentHolder()?.spinner?.visibility = View.GONE
        Toast.makeText(
          this@NativeShortsActivity,
          "Playback error: " + error.errorCodeName,
          Toast.LENGTH_LONG
        ).show()
        saveState()
      }
    })
  }

  private fun httpFactory(): DefaultHttpDataSource.Factory =
    DefaultHttpDataSource.Factory()
      .setUserAgent("com.google.android.youtube/21.45.90 (Linux; U; Android 14) gzip")
      .setAllowCrossProtocolRedirects(true)

  private fun sourceFor(item: ShortItem): MediaSource {
    val factory = httpFactory()
    val isHls = item.videoUrl.contains(".m3u8")
    val videoSource: MediaSource = if (isHls) {
      HlsMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(item.videoUrl))
    } else {
      ProgressiveMediaSource.Factory(factory)
        .createMediaSource(MediaItem.fromUri(item.videoUrl))
    }
    // dash_pair: separate audio merged on one timeline, the
    // same no-audio fix as NativePlayerActivity.
    return if (!isHls && item.audioUrl.isNotEmpty()) {
      val audioSource = ProgressiveMediaSource.Factory(factory)
        .createMediaSource(MediaItem.fromUri(item.audioUrl))
      MergingMediaSource(videoSource, audioSource)
    } else {
      videoSource
    }
  }

  private fun currentHolder(): PageHolder? =
    recycler.findViewHolderForAdapterPosition(currentIndex) as? PageHolder

  private var attachRetries = 0

  private fun setCurrentPage(index: Int, force: Boolean) {
    if (items.isEmpty()) return
    val target = index.coerceIn(0, items.size - 1)
    if (!force && target == currentIndex && attachedIndex == target) return
    currentIndex = target

    val holder = recycler.findViewHolderForAdapterPosition(target) as? PageHolder
    if (holder == null) {
      // Holder not laid out yet (first open / inset rebind).
      if (attachRetries < 10) {
        attachRetries++
        recycler.postDelayed({ setCurrentPage(target, force = true) }, 60)
      }
      return
    }
    attachRetries = 0

    // Detach from the previous page, attach here.
    for (i in 0 until recycler.childCount) {
      val h = recycler.getChildViewHolder(recycler.getChildAt(i)) as? PageHolder
      if (h != null && h !== holder && h.playerView.player === player) {
        h.playerView.player = null
        h.centreIcon.visibility = View.GONE
        h.spinner.visibility = View.GONE
      }
    }
    if (holder.playerView.player !== player) holder.playerView.player = player
    holder.posterView.visibility = View.VISIBLE
    holder.spinner.visibility = View.VISIBLE
    holder.centreIcon.visibility = View.GONE
    holder.muteBtn.text = if (muted) "Sound off" else "Sound on"
    refreshLikeUi(holder, items[target])

    attachedIndex = target
    lastError = ""
    // Inset rebind / surface re-attach of the same page must
    // not restart the short from zero.
    if (loadedIndex != target || player.playbackState == Player.STATE_IDLE) {
      loadedIndex = target
      player.setMediaSource(sourceFor(items[target]))
      player.prepare()
    }
    player.volume = if (muted) 0f else 1f
    player.playWhenReady = true
    saveState()
  }

  private fun togglePlay(holder: PageHolder) {
    if (holder.boundIndex != currentIndex) return
    if (player.isPlaying) {
      player.pause()
      holder.centreIcon.text = "▶"
      holder.centreIcon.visibility = View.VISIBLE
    } else {
      player.play()
      holder.centreIcon.visibility = View.GONE
    }
    saveState()
  }

  private fun toggleMute() {
    muted = !muted
    player.volume = if (muted) 0f else 1f
    currentHolder()?.muteBtn?.text = if (muted) "Sound off" else "Sound on"
    saveState()
  }

  /* ---------------- rail actions ---------------- */

  private fun recordAction(type: String, item: ShortItem) {
    actions.put(
      JSONObject()
        .put("type", type)
        .put("id", item.id)
        .put("at", System.currentTimeMillis())
    )
  }

  private fun toggleLike(item: ShortItem, holder: PageHolder) {
    if (item.id in likedIds) {
      likedIds.remove(item.id)
      recordAction("unlike", item)
    } else {
      likedIds.add(item.id)
      dislikedIds.remove(item.id)
      recordAction("like", item)
    }
    refreshLikeUi(holder, item)
    saveState()
  }

  private fun toggleDislike(item: ShortItem, holder: PageHolder) {
    if (item.id in dislikedIds) {
      dislikedIds.remove(item.id)
      recordAction("undislike", item)
    } else {
      dislikedIds.add(item.id)
      likedIds.remove(item.id)
      recordAction("dislike", item)
    }
    refreshLikeUi(holder, item)
    saveState()
  }

  private fun doubleTapLike(holder: PageHolder) {
    val item = items.getOrNull(holder.boundIndex) ?: return
    if (item.id !in likedIds) {
      likedIds.add(item.id)
      dislikedIds.remove(item.id)
      recordAction("like", item)
      refreshLikeUi(holder, item)
      saveState()
    }
    holder.heartBurst.visibility = View.VISIBLE
    holder.heartBurst.alpha = 1f
    holder.heartBurst.scaleX = 0.4f
    holder.heartBurst.scaleY = 0.4f
    holder.heartBurst.animate()
      .scaleX(1.15f).scaleY(1.15f).alpha(0f)
      .setDuration(650)
      .withEndAction { holder.heartBurst.visibility = View.GONE }
      .start()
  }

  private fun onComment(item: ShortItem) {
    recordAction("comment", item)
    saveState()
    // No native comments sheet yet; the shell applies this
    // from lastState / the finish result.
    Toast.makeText(this, "Comments", Toast.LENGTH_SHORT).show()
  }

  private fun onShare(item: ShortItem) {
    recordAction("share", item)
    saveState()
    val url = if (item.id.isNotEmpty()) {
      "https://www.youtube.com/shorts/" + item.id
    } else {
      item.videoUrl
    }
    val send = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      putExtra(Intent.EXTRA_TEXT, url)
      if (item.title.isNotEmpty()) putExtra(Intent.EXTRA_SUBJECT, item.title)
    }
    try {
      startActivity(Intent.createChooser(send, "Share"))
    } catch (_: Exception) { /* no share target */ }
  }

  /* ---------------- audio focus ---------------- */

  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    when (change) {
      AudioManager.AUDIOFOCUS_LOSS -> {
        resumeOnFocusGain = false
        if (player.isPlaying) player.pause()
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
        resumeOnFocusGain = player.isPlaying
        if (player.isPlaying) player.pause()
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
        if (!muted) player.volume = 0.2f
      }
      AudioManager.AUDIOFOCUS_GAIN -> {
        player.volume = if (muted) 0f else 1f
        if (resumeOnFocusGain) {
          resumeOnFocusGain = false
          player.play()
        }
      }
    }
  }

  private fun requestAudioFocus() {
    val am = getSystemService(AUDIO_SERVICE) as? AudioManager ?: return
    audioManager = am
    if (Build.VERSION.SDK_INT >= 26) {
      val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
        .build()
      val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(attrs)
        .setOnAudioFocusChangeListener(focusListener, handler)
        .build()
      focusRequest = req
      am.requestAudioFocus(req)
    } else {
      @Suppress("DEPRECATION")
      am.requestAudioFocus(
        focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
    }
  }

  private fun abandonAudioFocus() {
    val am = audioManager ?: return
    if (Build.VERSION.SDK_INT >= 26) {
      focusRequest?.let { am.abandonAudioFocusRequest(it) }
    } else {
      @Suppress("DEPRECATION")
      am.abandonAudioFocus(focusListener)
    }
  }

  /* ---------------- progress tick / state ---------------- */

  private val tick = object : Runnable {
    override fun run() {
      val holder = if (::recycler.isInitialized) currentHolder() else null
      if (holder != null && ::player.isInitialized) {
        val trackW = holder.progressTrack.width
        val frac = if (player.duration > 0) {
          (player.currentPosition.toDouble() / player.duration).coerceIn(0.0, 1.0)
        } else 0.0
        val lp = holder.progressFill.layoutParams
        val w = (trackW * frac).toInt()
        if (abs(lp.width - w) > 1) {
          lp.width = w
          holder.progressFill.layoutParams = lp
        }
      }
      handler.postDelayed(this, 250)
    }
  }

  private fun stateJson(): String {
    val item = items.getOrNull(currentIndex)
    return JSONObject()
      .put("index", currentIndex)
      .put("id", item?.id ?: "")
      .put(
        "position",
        if (::player.isInitialized) player.currentPosition / 1000.0 else 0
      )
      .put("muted", muted)
      .put("likedIds", JSONArray(likedIds.toList()))
      .put("dislikedIds", JSONArray(dislikedIds.toList()))
      .put("actions", actions)
      .put("error", lastError)
      .put("at", System.currentTimeMillis())
      .toString()
  }

  private fun saveState() {
    lastState = stateJson()
  }

  private fun finishWithResult() {
    saveState()
    setResult(
      RESULT_OK,
      Intent().putExtra(EXTRA_RESULT, lastState)
    )
    finish()
  }

  /* ---------------- lifecycle ---------------- */

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putInt(STATE_INDEX, currentIndex)
    outState.putBoolean(STATE_MUTED, muted)
    outState.putStringArrayList(STATE_LIKED, ArrayList(likedIds))
    outState.putStringArrayList(STATE_DISLIKED, ArrayList(dislikedIds))
  }

  override fun onPause() {
    wasPlayingBeforePause = ::player.isInitialized && player.isPlaying
    if (::player.isInitialized && player.isPlaying) player.pause()
    saveState()
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    requestAudioFocus()
    if (wasPlayingBeforePause && ::player.isInitialized) {
      wasPlayingBeforePause = false
      player.play()
    }
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    finishWithResult()
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    saveState()
    abandonAudioFocus()
    if (::player.isInitialized) player.release()
    super.onDestroy()
  }

  companion object {
    const val EXTRA_PAYLOAD = "payload"
    const val EXTRA_SHORTS = "shorts"
    const val EXTRA_START_INDEX = "startIndex"
    const val EXTRA_MUTED = "muted"
    const val EXTRA_RESULT = "result"
    private const val STATE_INDEX = "stateIndex"
    private const val STATE_MUTED = "stateMuted"
    private const val STATE_LIKED = "stateLiked"
    private const val STATE_DISLIKED = "stateDisliked"
    @Volatile var lastState: String = "{}"
  }
}
