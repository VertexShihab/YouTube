# Native Android shell — phases (2026-12-28, Shihab order)

Direction: Home / Subscriptions / You stay ours. Everything else
RVX native behaviour. The WebView shell approximated RVX and
failed on phone (video 6): splash animation, status-bar insets,
page drag/scroll, player tap/pause, fullscreen rotation, slow /
silent playback. RVX is native views over stock YouTube; copying
its icons/settings/tokens into HTML cannot reproduce that.

## Phase 1 — native player (started 2026-12-28, local, unbuilt)

- `NativePlayerActivity.kt`: Media3 ExoPlayer, RVX portrait
  (collapse left, PiP + gear right, prev/play/next centre, time
  left, fullscreen right, seekbar bottom edge #ff0033) and
  fullscreen landscape (title top-left, immersive).
- dash_pair video+audio merged (`MergingMediaSource`) — the
  no-audio / drift fix. HLS + progressive supported.
- Tap = chrome toggle only, never pause (standing rule).
  Double-tap sides seek 10s, long-press 2x, left swipe
  brightness, right swipe volume, HUD labels.
- Settings sheet ours: Quality (real stream list), Speed,
  Captions (VTT single-sample source merged in).
- SponsorBlock auto-skip from segments passed by JS.
- PiP: collapse button, auto-enter (API 31+), play/pause
  RemoteAction. Background audio: player keeps running on
  stop + MediaSession.
- Below player: title, channel, Up next (tap hands the pick
  back to the WebView watch flow, which reopens native).
  Comments/full watch body still WebView behind; back returns
  with position synced via `__vertexNativePlayerState`.
- JS hook: `openWatch` launches native for non-Shorts when the
  bridge exists; Shorts stay WebView this phase.
- Splash fix: branding themes now also in `values-v31/`
  (generator updated); parent v31 theme no longer forces the
  plain red `splash_icon`.

Not proven until phone test: Media3 compile (CI), direct
InnerTube URL playback + audio, PiP, rotation, splash AVD.

## Phase 2 — native watch body + miniplayer

- Native title/actions/comments/Up next (Rust InnerTube data
  via bridge JSON), in-app miniplayer (drag/dismiss), queue.
- Shorts native player (vertical pager + Media3).

## Phase 3 — native shell surfaces

- Native bottom nav + insets (status bar exact), Vertex
  Settings native list, sign-in native flow polish + session
  restore speed, Home/Subscriptions/You stay our design on
  native views.

## Phase 2-3 round (2026-12-28, local, unbuilt)

- Native Shorts: `NativeShortsActivity.kt` vertical pager
  (RecyclerView + PagerSnapHelper), one Media3 player,
  dash_pair merged audio, tap play/pause, double-tap like,
  rail, mute, progress, insets, audio focus. JS resolves
  streams for first 12 feed items and launches it; WebView
  Shorts remain fallback. RecyclerView dep explicit.
- Native Vertex Settings list: `NativeSettingsActivity.kt`
  search + category cards (RVX geometry), pick returns to JS
  which opens that category page. Child setting pages still
  WebView (562 wired items) — not yet native.
- Scroll lock: document no longer scrolls/pull-drags; only
  active screen scrolls, nav/topbar fixed, overscroll none.
  JS scroll helpers moved to active screen.
- Player audio: silent-variant ranking, audio focus/attrs,
  merge whenever audioUrl present, faster start buffers,
  dead-leg retry, no-audio HUD. Tap chrome-only fixes,
  insets portrait, PiP sizing/auto-enter only while playing.
- Login: account paints instantly from verify result + cache;
  loadYou refreshes behind instead of 5-10s blank.
- Bridge bug fixed: native player payload now JSON.stringify
  (was raw object to a String interface).
- Tests: mobile 20/20, node --check, git diff --check,
  manifest XML parse. No JDK locally: Kotlin compile and
  phone behaviour (playback/audio/PiP/Shorts/splash/rotation)
  proven only by CI build + Shihab phone test.
- Still WebView: watch body/comments, in-app miniplayer,
  bottom nav rendering, Home/Subs/You, settings child pages.

## Watch body + miniplayer + nav/settings contracts (2026-12-28, local, unbuilt)

- Native watch body in `NativePlayerActivity`: title/meta,
  channel row (avatar, subscriber count) + Subscribe state,
  action row (Like/Dislike with counts when the payload has
  them, Share, Download, Save; hide settings respected),
  description collapsed to 3 lines with tap expand, comments
  list from payload (avatar/author/time/text/likes), Up next
  with thumbnails + duration badges. Dark/light from payload.
  Images via a small pooled loader + cache (no image library
  in the shell); failures leave themed placeholders.
- Payload (`openNativePlayer`): JS sends only real state —
  channelId/avatar/subscriberCount/subscribed/liked/disliked,
  like/dislike count text (dislike from Return YouTube Dislike
  when already loaded), metaText, cleaned description,
  commentsTitle, commentsState loaded|empty|loading|off,
  comments (max 50), related with meta/duration/thumb,
  showActions, dark, mini {enabled,type,widthDip}. Comments
  still loading at open show "Loading comments…"; off shows
  the turned-off line. No fake comments or counts.
- Action taps return in `lastState.action`
  {kind: like|dislike|subscribe|save|share|download|comment|
  channel, on, commentId, at}. MainActivity re-pushes
  lastState on every resume without clearing it, so JS runs
  each action key (videoId+kind+at) exactly once, through the
  same handlers as the WebView watch page (bridgeAction,
  startDownload, comments panel, channel page). Channel and
  comment taps finish the native activity so the WebView page
  behind is what shows; download may open the quality sheet
  in the WebView for when the user returns.
- Miniplayer: collapse now enters an in-activity mini (when
  minimized playback is on and type is not Disabled; else the
  old PiP/finish). Floating box over the watch body, width
  from miniplayer_width_dip (default 192dp), video + progress
  line + title/channel/play/close bar, drag to move (stays
  where dropped, clamped), swipe down/side dismisses, tap
  expands, back expands. Background audio continues; PiP
  auto-enter is suppressed from mini (it would show the whole
  page). State returns mini:true (+closed on dismiss) and JS
  mirrors it on the WebView mini surface; mini play reopens
  native at the synced position. Honest limit: this mini
  lives in the player activity, not over Home — over-Home
  needs MainActivity to host the player. Reopening native
  while a mini instance still lives in the background can
  stack a second player activity; MainActivity launch mode /
  bring-to-front is the fix, not done here.
- Bottom-nav contract (JS side): `window.__vertexNativeNav(tab)`
  runs the web nav-tap path (close overlay, minimize watch,
  show tab; false for unknown tab). JS reports
  `__vertexNative.setNativeNav(tab, visible, dark)` on tab
  change, theme change, watch open/close and init; visible is
  false only in watch mode. `body.native-nav` is set while
  the bridge method exists so CSS can hide the web nav.
- Settings contract (JS side): `openNativeSettings` payload
  categories now carry every category (29: 12 top-level + 17
  child pages flattened with parent + hideInList) with items
  {key,label,sub,type,value,options,optionValues,min,max,
  step,unit,enabled,action,restart} from the VX schema +
  current values (enabled mirrors enabledBy and the custom
  colour rows; conditional rows hidden exactly like the
  WebView category page). Return accepts old {categoryId}
  and new {changes:{key:value}, actions:[key|{key}]}:
  changes are validated against the schema (toggle coerced,
  range clamped, select must be an option, unknown/action
  keys skipped) then applied via S.set + onSettingChanged;
  action rows run settingAction, "page:<id>" opens that
  child category. WebView fallback unchanged when the bridge
  is absent or returns false.
- Tests: mobile 26/26 (6 new: watch-body payload, settings
  payload shape over the real schema, pick validation, nav /
  action keys, bridge wiring, Kotlin markers), node --check,
  git diff --check. No JDK on the VM: Kotlin compile unproven
  until CI; watch body, mini drag/dismiss, image loading and
  action round-trips proven only by Shihab's phone test.

## Remaining-surfaces round (2026-12-28, local, unbuilt)

- Native watch body + comments + action row in
  NativePlayerActivity; action taps return via lastState.action,
  JS dedupes and runs existing handlers. In-activity native
  miniplayer (drag/dismiss/expand, width setting); mini over
  Home still needs MainActivity hosting — not done.
- Native bottom nav in MainActivity (52dp, RVX outline/fill
  icons copied to drawable-nodpi, inset padding, hidden in
  fullscreen/PiP/watch). JS reports via setNativeNav; web nav
  hidden under body.native-nav. You avatar + nav customization
  (order/hide/glass) not native yet.
- Native settings child pages: toggle/select/slider/color HSV/
  text/action/head rendered natively from schema payload;
  changes/actions return via lastResult, JS validates+applies.
- Bridge fix: lib.rs wrapper gained openNativeShorts /
  openNativeSettings / setNativeNav delegates (were missing, so
  native Shorts/Settings could never open) and openNativePlayer
  no longer double-stringifies the JS payload.
- Verify: mobile tests 26/26, node --check, git diff --check.
  No JDK: Kotlin compile + all phone behaviour unproven until
  Android build + Shihab phone test. Build not ordered.

## Final-surfaces round (2026-12-28, local, unbuilt)

- Mini over Home: collapse in NativePlayerActivity hands the
  full payload at the collapse position to MainActivity
  (companion miniHandoff); MainActivity hosts a Media3 mini
  (dash_pair merged audio, SponsorBlock skip, drag/swipe
  dismiss, play/close, progress) above the tab screens and
  above the native nav. Tap expands back to the native watch
  activity at the mini position; close reports mini+closed
  to JS. JS hides its WebView mini under body.native-mini so
  the two never double. Opening native player/Shorts
  releases the mini first.
- You avatar native: JS reports avatarUrl/avatarLetter in
  the nav config (accountPhoto, GIF/PNG-preserving URL);
  native loads the photo async, circle-crops it, selected
  ring; letter disc until loaded/failed, person icon signed
  out.
- Nav customization native: JS nativeNavConfig mirrors
  paintNavVisibility (saved order, hide toggles, Search/
  Create/Watch later items, swap Create/Notifications,
  labels, narrow, style translucency, glass capsule with
  opacity/round/edge/height/width/gap/bottom spacing).
  Native rebuilds cells on config change; hide-bar and
  scroll auto-hide fold into reported visibility. Search/
  Watch later/Create taps route through __vertexNativeNav.
- Verify: mobile tests 27/27 (nav config order/hide/swap/
  glass/avatar + Kotlin markers), node --check, git diff
  --check. No JDK: Kotlin compile + mini/avatar/glass phone
  behaviour unproven until Android build + Shihab test.
