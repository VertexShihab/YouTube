# RVX feature list — Android APK er jonno bachai

Source: age probe kora `rvx-app-anddea-v21.45.90.apk` (docs/youtube-apk-probe.md,
2026-12-25) + RVX settings feature list (github.com/TeaqariaWTF/RVX-Features).
rvxapp.com theke notun APK download domain policy te block hoiche, tai ei list
oi site er latest build theke na — feature set RVX er standard set.

Removed 2026-12-28 (unused, settings.js pruned 54 categories/1,036
items → 37/779): Gemini, Voice Over Translation, Return YouTube
Username, custom filter, explore menu, glass menus, gradient
loading, form-factor/refresh-rate force, post image download, Music
button override, settings menu filter, snackbar/toolbar hide, Shorts
dimming, transcript cookies, AI channel filter, account menu hide,
separate label hides, playlist drag/reorder, player overlay opacity,
seekbar thumb image/GIF + custom colour, livestream DVR expand,
fullscreen quick-actions individual hides (master kept), settings
icon/name outside Theme, preference icons, Shorts button icon style,
launcher shortcuts hide, QUIC/debug, experimental layout/spoof app
version, DeArrow submitting, flyout/post button components, ungroup
notifications. Theme full (custom DPI + settings name/icon inside
Theme), icon/name/splash, nav animation, ads, SponsorBlock,
player/video core, swipe, Shorts core, DeArrow title/thumb, RYD,
backup, download hook — kept.

## Must-have (core)
1. Ads hide — video ads, general/feed ads, image shelf, merchandise, paid
   promotion banner, self-sponsored cards, Premium promotion, fullscreen ads,
   player popup ads
2. SponsorBlock — category onujayi auto-skip / skip button / seekbar mark,
   toast, segment colour, create segment, offline include
3. Return YouTube Dislike — dislike count, Shorts eo, percentage option
4. Background playback + minimized playback (screen off / onno app)
5. PiP (picture-in-picture)
6. Default quality Wi-Fi / mobile alada, quality mone rakha
7. Default playback speed, custom speed list, speed mone rakha
8. Swipe controls — left brightness, right volume, threshold/overlay settings,
   save/restore brightness fullscreen e
9. DeArrow alternative thumbnails/titles (clickbait komano) + still frame thumb
10. Download button (external downloader hook — amader app e built-in hobe)

## Player
11. Overlay buttons: autorepeat/loop, copy timestamp URL, copy video URL,
    speed dialog, external download
12. Hide player jinish: endscreen cards, info cards, channel watermark,
    suggested actions, autoplay/captions/cast button, player overlay dark filter
13. Seekbar: tap-to-seek, thumbnail preview, time er pase speed,
    haptic feedback off (chapters/scrub/seek/zoom alada)
14. Fullscreen: hide autoplay preview, end screen overlay, fullscreen panels,
    quick actions (like/dislike/comment/playlist alada hide), compact controls
15. Disable forced auto captions, disable HDR, VP9 force, Opus codec
16. Double-tap seek, press-to-swipe gesture

## Home / feed / navigation
17. Hide Shorts shelf / Shorts button / create button, nav label hide,
    subscriptions/home/library button hide, create↔notifications swap
18. Homepage change: subscriptions ba library diye app open
19. Hide category/chips bar (feed/related/search alada), mix playlists,
    community posts, suggestions shelf (breaking news, shopping, watch again),
    trending searches, latest videos button, channel avatar section (subs feed)
20. Hide layout components: album cards, join button, info/medical panels,
    movies/ticket shelf, feed surveys
21. Tablet mini player, tablet navigation bar

## Watch page / comments
22. Action buttons hide alada alada (clip, thanks, download, like/dislike,
    playlist, rewards), button container hide
23. Comments: hide section/preview/emoji picker/thanks/channel guidelines
24. Description sections hide: chapters, game, music, info cards, transcript
25. Old style quality layout

## Shorts
27. Shorts player: app startup e Shorts auto-play off, hide like/dislike/share/
    remix/comments/thanks/join/subscribe button, hide info panels,
    hide navigation bar/toolbar, new comment popup panel

## Custom branding — MUST HAVE, in-app thekei change (deep check 2026-12-28)

**Shihab er order: app icon change, app name change, splash animation — must have, bad deya jabe na.**

Source: anddea/revanced-patches current README (`Custom branding for YouTube`:
"Adds in-app app-name, launcher-icon, header, and splash selection", target 21.45.90 ~ 19.28.42) + v4.3.0 release notes + RVX settings
keys. Age egula alada patch chilo (Custom branding icon / name / Custom
header), ekhn ek patch e in-app settings diye change hoy:
Settings → RVX → General → Theme settings.

36. **App name change in-app** — preset name: YouTube / ReVanced Extended /
    RVX / YouTube RVX, ar Custom (nijer lekha name). Launcher e name bodlay.
37. **Launcher icon change in-app** — onek variant: Original (stock YouTube),
    YouTube Black, ReVanced, ReVanced minimal, ReVanced scaled, MMT variants,
    Revancify variants (red/blue...), Vanced variants, Xisr variants
    (jemon xisr_yellow), Squid Game, ar Custom — user nijer icon folder dile
    setao ney (dynamic optional files support). Icon change korle recent-apps
    screen eo thik thake.
38. **Header logo change** — app er vitore top-left header logo alada select
    kora jay (regular / Premium / custom branding logo), launcher icon theke
    alada.
39. **Splash selection** — splash screen e kon logo/icon dekhabe select kora
    jay; "Use as system splash" option e selected icon tai Android system
    splash (Android 12+) hishebe boshe.
40. **Splash animation** — purano splash animation restore (YT 18.19.36+ e
    sorano chilo, Android 12+ e chole), `Splash screen style` setting
    (age chilo Disable splash animation on/off), `Splash animation size`
    (size % set, jemon 80), `Disable system splash` alada option. Custom
    icon select korleo splash style kaj kore.
42. **Theme deep** — pure black / AMOLED black, dark theme variants, Material
    You (Theme patch ei merge), custom background/foreground colour
    (`Change foreground color`), `Notification dot color`, splash screen eo
    theme apply hoy, in-app theme settings (patch option charai), legacy theme
    precompile option.

Amader Android APK te implementation note: launcher icon/name change native
Android e `activity-alias` diye hoy (prottek icon/name combo ekta alias,
in-app select korle alias enable/disable). Splash Android 12+ SplashScreen
API + nijer splash activity; header logo app er vitorei
theme/branding setting. Mane RVX er motoi in-app theke sob change somvob,
reinstall lagbe na.

## Aro patch ja ager list e chilo na (anddea current list theke)

47. Captions deep: preferred + secondary caption language (bilingual),
    auto-translate language beshi, stable caption blocks, forced auto
    captions off
48. Casting: Cast session connected rakha, ad chara cast
49. Copy text: video title/comments copy, description/post text select
52. Feed video actions: thumbnail e Watch later button, long-press e video menu
53. Save to Watch later player/feed menu theke
54. Miniplayer modern style + size/position options, startup e miniplayer/
    Shorts resume off kora
55. Offline library: built-in downloader + downloaded video library/player
    (Hook download actions), offline codec choice (H.264/AV1/AAC setting)
56. Playlist improvements: remove confirmation hide; playlist autoplay off
57. Reload video button player e; livestream position mone rakha
58. Restore original titles/descriptions (auto-translate bad diye)
60. Search comments: loaded comments er vitore search
61. Skip silence: audio te silent pause auto-skip
62. Translate live chat + replay
65. Unlock queue: YouTube er video queue unlock
67. Change share sheet: system share sheet use; open links externally
68. Disable auto feed refresh, scrolling speed limit off, layout updates off,
    sign-in-to-TV popup off
71. Playback buffer size change; Playback in feeds setting sobsomoy available
74. Spoof watch history domain/status; PoToken provider (playback fix backend)
76. Navigation bar animations, auto-hide navigation bar off

## General / misc
28. Theme: pure black, Material You, custom colour; splash animation;
    custom branding icon/name (deep list upore 36–42)
29. Import/export settings
30. Sanitize sharing links (tracking param bad), open links directly
    (redirect skip), external browser e link khola
31. Double back to exit timeout set, hide tooltip
32. Player parameters spoof (playback fix er jonno — backend e
    amader already VISIONOS/WEB spoof ache)
33. Language switch in-app, header switch (regular/Premium logo)
34. Ambient mode restrictions bypass (battery saver eo)

## Amader desktop app e already ache (Android e port hobe)
Ads hide, SponsorBlock, background/mini/PiP, quality/speed default+custom,
download built-in, DeArrow, dislike count?, chapters/heatmap/storyboard,
subtitle style/delay, aspect ratio modes, theme presets.

## Android e notun lagbe
Swipe brightness/volume, background play (foreground service + media session),
PiP native, double-tap seek, haptic settings, RYD Shorts, homepage change,
Shorts component hide, nav customize, settings import/export, sanitize links,
custom branding in-app (activity-alias icon/name, splash style/size/animation,
header logo), bilingual captions, skip silence, search
comments, copy text, navigation bar animations (76, keep).
