# YouTube Android APK — RVX deep analysis + build plan

Date: 2026-12-28. Folder: `~/workspace/YouTube` (same repo, desktop + Android).
Reference: RVX (anddea v21.45.90 probe + feature list in
`docs/rvx-feature-list.md`). rvxapp.com latest APK download blocked earlier,
so exact latest-build settings keys are from the probed APK + RVX settings
list, not that site's current build.

## Shihab's decisions locked in

- Homepage/player: **RVX theme, not PC/AniFam glass theme.** Pure black
  AMOLED dark, white light, neutral chips, red only logo/badge.
- **Must have: in-app app icon change, app name change, splash animation.**
- Navigation bar animations: keep.
- Deleted as not needed: settings icon/name outside Theme (Theme keeps
  the Vertex Settings name/icon and custom DPI — theme stays full),
  gradient loading, preference icons, Shorts button icon style, hide
  launcher shortcuts, refresh-rate/form-factor force, Gemini, glass
  menus, ungroup notifications, post image download, Music button
  override, settings menu filter, snackbar/toolbar hide, Shorts
  dimming hide, QUIC/debug.
- Also pruned 2026-12-28 from `src/renderer/mobile/settings.js`
  (54 categories/1,036 items → 37/779): Voice Over Translation,
  Return YouTube Username, custom filter, explore menu choose,
  account menu hide, AI channel filter, flyout/post button component
  pages, transcript cookies, separate label hides, playlist
  drag/reorder, player overlay opacity, seekbar thumb image/GIF +
  custom colour, livestream DVR expand, fullscreen quick-actions
  individual hide list (master container toggle kept), experimental
  layout/spoof-app-version, DeArrow submitting side (title/thumbnail
  stay). Kept: theme full, icon/name/splash, nav animation, ads,
  SponsorBlock, player/video core, swipe, Shorts core, DeArrow
  title/thumb, Return YouTube Dislike, backup, download hook.
- Everything else in the RVX list stays; some land in later phases.
- **RVX settings are a separate section** (like RVX: Settings → RVX → …),
  not mixed into normal app settings. All feature toggles live there.

## Architecture decision

Reuse this repo, do not fork a second codebase:

- `youtube-core` (Rust): InnerTube, streams (VISIONOS H.264 + WEB VP9/AV1
  merge), SponsorBlock, DeArrow, downloads, comments, shorts, account.
  Already platform-neutral; Android compiles it through Tauri mobile.
- Tauri v2 Android target (`src-tauri/gen/android`): same Rust commands,
  WebView frontend. Desktop identifier `net.youtube.desktop` stays;
  Android gets its own applicationId (proposed `net.youtube.android`,
  final name Shihab's call) so installs/settings never collide with PC.
- Frontend: **new mobile shell** in `src/renderer/mobile/` (RVX theme),
  sharing data/bridge modules (`yt-bridge.js`, `yt-data.js`, player engine
  `yt-player.js`/`yt-mse.js`) with desktop. Desktop shell untouched.
  Mobile activation from a native injected flag, never UA sniffing.
- Native Kotlin plugins (Tauri plugin / gen/android code) for what WebView
  cannot do reliably:
  1. Background playback: foreground service + MediaSession + notification.
  2. System PiP: `enterPictureInPictureMode`, aspect ratio, actions.
  3. Branding: `activity-alias` per icon/name combo, enable/disable at
     runtime; header logo + splash selection in-app.
  4. Splash: Android 12+ SplashScreen API + own splash activity for
     animation style/size; single splash surface, logo only.
  5. Gestures/system: brightness (window attributes), volume (AudioManager),
     haptics, keep-screen-on, orientation/fullscreen, double-back exit.
  6. Downloads storage: app-specific dir + optional SAF folder; offline
     playback from local files.
  7. Sign-in: embedded WebView cookie handover like desktop/Aeri; token
     storage Android Keystore (desktop uses DPAPI).
- Signing: release keystore outside repo, recorded location; APK installs
  over previous build. GitHub Actions tag build publishes APK direct to
  Release, no Actions artifacts (standing rule). Desktop workflow stays.

Risk notes: WebView MSE/VP9 support varies by device WebView version —
H.264 fallback ladder already exists; manual quality lock + no-black switch
rules carry over. Background play in WebView needs the native service to
keep the process alive; verify on Shihab's phone first phase, because if
WebView playback dies screen-off on his device, player moves to native
Media3 (ExoPlayer) behind the same bridge — decision gate after Phase 1.

## RVX settings section (separate, all features)

Entry: You tab → Settings → **RVX** (own screen, search inside).
Categories mirror RVX so muscle memory transfers. Full key schema with
defaults: `docs/rvx-settings-schema.json`.

1. **General** — homepage change (Home/Subscriptions/Library), language,
   double-back exit timeout, sanitize sharing links, open links externally,
   system share sheet, disable auto feed refresh, sign-in-to-TV popup off,
   ambient bypass, import/export settings.
2. **Theme & branding (must-have)** — theme (AMOLED black / dark / light /
   Material You / custom fg-bg colour), notification dot colour,
   **app name** (preset + custom), **launcher icon** (preset variants +
   custom), header logo, **splash logo / use as system splash / splash
   animation style / animation size % / disable system splash**.
3. **Ads** — hide video ads, feed/general ads, image shelf, merchandise,
   paid promotion, Premium promotion, fullscreen/popup ads.
4. **SponsorBlock** — enable, per-category behaviour (auto-skip / skip
   button / mark only / ignore), toast, segment colours, create segment,
   offline include.
5. **Player** — background/minimized playback, PiP, default quality
   Wi-Fi/mobile + remember quality, default/custom speed + remember speed,
   swipe brightness/volume (+threshold, overlay, fullscreen restore),
   double-tap seek, press-to-swipe, overlay buttons (loop, copy timestamp,
   copy URL, speed dialog), hide endscreen/info cards/watermark/suggested
   actions, seekbar tap-to-seek + thumbnail preview + speed label,
   haptics per action, fullscreen hide panels/quick actions/compact,
   forced captions off, HDR off, VP9 force, Opus, buffer size, reload
   button, livestream position memory, skip silence, aspect modes
   (Fit/Stretch/Crop, video only).
6. **Captions** — preferred + secondary (bilingual), auto-translate
   language, stable blocks, subtitle style/delay (desktop rules carry).
7. **Home / feed / navigation** — hide Shorts shelf/button, create button,
   nav labels, nav customize, **navigation bar animations**, hide chips
   (feed/related/search), mix/community/suggestions/trending hide, layout
   components hide, tablet mini/nav, feed Watch-later button + long-press
   menu, playback in feeds.
8. **Watch / comments** — action buttons hide individually, comments
   section/preview hide, description sections hide,
   Return Dislike (+Shorts, percentage), search comments,
   copy title/comments, original titles restore.
9. **Shorts** — startup autoplay off, hide buttons/info/nav/toolbar,
   new comment panel, RYD in Shorts.
10. **Downloads / offline** — built-in downloader (quality/audio bitrates/
    subtitle switch, desktop rules), offline library/player, codec choice.
11. **Misc** — DeArrow thumbnails/titles + still frame, queue unlock,
    playlist autoplay off, translate live chat, casting ad-free.

Normal (non-RVX) Settings keep only: account, downloads folder, storage/
cache, about/update. Everything feature-shaped lives under RVX.

## Screens (RVX theme)

- Bottom nav: Home, Shorts, +, Subscriptions, You. Nav animation on switch.
- Home: top bar logo+RVX badge, cast/bell/search; chips row; full-width
  16:9 cards; Shorts shelf; infinite feed (desktop dedupe rules).
- Watch portrait: player top, title/channel row one line (Subscribe/Like/
  Dislike/Share/Save/Download scale, desktop rule), description, comments,
  Up next. Landscape: fullscreen player, swipe controls, double-tap ±10s.
- Mini player: bottom bar above nav, swipe down to close, tap expand.
  One surface rule: Watch / Mini / PiP, exactly one holds video.
- Shorts: vertical pager, action rail, comments sheet.
- Search, Channel, Playlist, Library/Downloads, History.
- Settings + RVX section (above), branding picker screens with previews.

Player transition table (portrait/fullscreen/mini/PiP × back/minimize/tap/
close/expand) gets written before player code and tested cell by cell.

## Phases

- **Phase 1 (first APK)**: Tauri Android shell + RVX-theme home/watch/
  mini/PiP + sign-in + streams + RVX settings skeleton (General, Theme &
  branding incl. icon/name/splash, Ads, SponsorBlock, Player core:
  background, PiP, quality/speed, swipe, double-tap). Phone verdict gate:
  background screen-off playback + PiP + branding change on Shihab's phone.
- **Phase 2**: Shorts, search/channel/playlist/library, downloads/offline,
  comments, DeArrow/RYD, home/feed hide options, nav customize.
- **Phase 3**: captions bilingual, skip silence, live-chat translate,
  casting, queue unlock, remaining hide options, import/export.

No build/release without Shihab's word. Versioning: Android versionName
tracks desktop line or own 0.1.x — Shihab's call before first release.
