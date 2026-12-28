package net.youtube.desktop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.IBinder

/**
 * Background playback (Phase 1): a mediaPlayback foreground
 * service + MediaSession + notification, so the process (and the
 * WebView player inside it) survives screen-off / app switch.
 * The service owns no player itself — play/pause/next/previous
 * from the notification, lock screen or headset are forwarded to
 * the frontend as window.__vertexMediaAction(action) through
 * MainActivity.dispatchMediaAction. Whether WebView playback
 * actually keeps painting/playing screen-off on a given device
 * is the Phase 1 phone-verdict gate (docs/android-rvx-plan.md);
 * if it dies there, the player moves to native Media3 behind
 * this same bridge.
 *
 * JS (via window.__vertexNative, see src-tauri/src/lib.rs):
 *   startBackgroundPlayback(title, artist)
 *   updateBackgroundPlayback(title, artist, playing)
 *   stopBackgroundPlayback()
 */
class PlaybackService : Service() {
  private var session: MediaSession? = null
  private var title: String = "YouTube"
  private var artist: String = ""
  private var playing: Boolean = true

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
    session = MediaSession(this, "YouTubePlayback").apply {
      setCallback(object : MediaSession.Callback() {
        override fun onPlay() = MainActivity.dispatchMediaAction("play")
        override fun onPause() = MainActivity.dispatchMediaAction("pause")
        override fun onSkipToNext() = MainActivity.dispatchMediaAction("next")
        override fun onSkipToPrevious() =
          MainActivity.dispatchMediaAction("previous")
        override fun onStop() = MainActivity.dispatchMediaAction("pause")
      })
      isActive = true
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent == null) { stopSelf(); return START_NOT_STICKY }
    when (intent.action) {
      ACTION_STOP -> {
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
        return START_NOT_STICKY
      }
      ACTION_PLAY -> { playing = true; MainActivity.dispatchMediaAction("play") }
      ACTION_PAUSE -> { playing = false; MainActivity.dispatchMediaAction("pause") }
      ACTION_NEXT -> MainActivity.dispatchMediaAction("next")
      ACTION_PREVIOUS -> MainActivity.dispatchMediaAction("previous")
      else -> {
        title = intent?.getStringExtra(EXTRA_TITLE)?.ifEmpty { "YouTube" }
          ?: title
        artist = intent?.getStringExtra(EXTRA_ARTIST) ?: artist
        if (intent?.hasExtra(EXTRA_PLAYING) == true) {
          playing = intent.getBooleanExtra(EXTRA_PLAYING, playing)
        }
      }
    }
    updateSession()
    val notification = buildNotification()
    if (Build.VERSION.SDK_INT >= 29) {
      startForeground(
        NOTIFICATION_ID, notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    stopForeground(STOP_FOREGROUND_REMOVE)
    session?.isActive = false
    session?.release()
    session = null
    super.onDestroy()
  }

  private fun updateSession() {
    session?.setMetadata(
      MediaMetadata.Builder()
        .putString(MediaMetadata.METADATA_KEY_TITLE, title)
        .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
        .build()
    )
    session?.setPlaybackState(
      PlaybackState.Builder()
        .setActions(
          PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
            PlaybackState.ACTION_SKIP_TO_NEXT or
            PlaybackState.ACTION_SKIP_TO_PREVIOUS or
            PlaybackState.ACTION_STOP
        )
        .setState(
          if (playing) PlaybackState.STATE_PLAYING
          else PlaybackState.STATE_PAUSED,
          PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f
        )
        .build()
    )
  }

  private fun actionIntent(action: String): PendingIntent {
    val intent = Intent(this, PlaybackService::class.java).setAction(action)
    return if (Build.VERSION.SDK_INT >= 26) PendingIntent.getForegroundService(
      this, action.hashCode(), intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    ) else PendingIntent.getService(
      this, action.hashCode(), intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun buildNotification(): Notification {
    val openIntent = PendingIntent.getActivity(
      this, 0,
      Intent(this, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION") Notification.Builder(this)
    }
    return builder
      .setContentTitle(title)
      .setContentText(artist)
      .setSmallIcon(R.drawable.ic_stat_play)
      .setContentIntent(openIntent)
      .setOngoing(playing)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addAction(
        Notification.Action.Builder(
          android.graphics.drawable.Icon.createWithResource(
            this, R.drawable.ic_media_previous
          ), "Previous", actionIntent(ACTION_PREVIOUS)
        ).build()
      )
      .addAction(
        Notification.Action.Builder(
          android.graphics.drawable.Icon.createWithResource(
            this,
            if (playing) R.drawable.ic_pip_pause else R.drawable.ic_pip_play
          ),
          if (playing) "Pause" else "Play",
          actionIntent(if (playing) ACTION_PAUSE else ACTION_PLAY)
        ).build()
      )
      .addAction(
        Notification.Action.Builder(
          android.graphics.drawable.Icon.createWithResource(
            this, R.drawable.ic_media_next
          ), "Next", actionIntent(ACTION_NEXT)
        ).build()
      )
      .setStyle(
        Notification.MediaStyle()
          .setMediaSession(session?.sessionToken)
          .setShowActionsInCompactView(0, 1, 2)
      )
      .build()
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < 26) return
    val manager = getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL_ID) == null) {
      manager.createNotificationChannel(
        NotificationChannel(
          CHANNEL_ID, "Playback", NotificationManager.IMPORTANCE_LOW
        ).apply { description = "Background playback controls" }
      )
    }
  }

  companion object {
    private const val CHANNEL_ID = "playback"
    private const val NOTIFICATION_ID = 4711
    const val ACTION_PLAY = "net.youtube.desktop.PLAYBACK_PLAY"
    const val ACTION_PAUSE = "net.youtube.desktop.PLAYBACK_PAUSE"
    const val ACTION_NEXT = "net.youtube.desktop.PLAYBACK_NEXT"
    const val ACTION_PREVIOUS = "net.youtube.desktop.PLAYBACK_PREVIOUS"
    const val ACTION_STOP = "net.youtube.desktop.PLAYBACK_STOP"
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_ARTIST = "artist"
    private const val EXTRA_PLAYING = "playing"

    fun start(context: Context, title: String, artist: String, playing: Boolean) {
      val intent = Intent(context, PlaybackService::class.java).apply {
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_ARTIST, artist)
        putExtra(EXTRA_PLAYING, playing)
      }
      try {
        if (Build.VERSION.SDK_INT >= 26) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (_: Exception) {
        // FGS start not allowed from current state; JS keeps
        // playing in-process, notification just won't show.
      }
    }

    fun stop(context: Context) {
      // stopService is safe from background (startService is not).
      context.stopService(Intent(context, PlaybackService::class.java))
    }
  }
}
