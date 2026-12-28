# RVX measured shell (no guess)
Sources: Shihab videos frames 360x800 (f1/005 home, f1/013 Vertex settings, f2/017 theme), anddea revanced-integrations ReVancedPreferenceFragment (AndroidX PreferenceFragment, revanced_prefs.xml), anddea patches settings strings.
Measured colours: bg #0e100d, card #1e201d, hero pill #cfeac1, section green ~#7d9b3a, toggle on ~#5c7a00.
Geometry dp=px at 360 width: header 48, chips 40, thumbnail 360x202, bottom nav 52, settings toolbar 48, search 40 radius20 margin12, hero/category card margin12 radius16/12, category row 56, setting row min64.
Gap: upstream anddea code is older than RVX App 5.0.0-dev.2 card UI in video; card UI exact source not in anddea repo, so dimensions/colours taken from frames, structure/order from video+code. Player/watch frames not in videos (settings only + home), player exactness cannot be proven from these videos.

## v4 APK-exact tokens (2026-12-28)
Sources: docs/rvx-apk-resources-analysis.md (arsc exact) + docs/rvx-apk-settings-analysis.md (reseam settings.json exact, bundle 5.0.0-dev.5).
Shell stock dark bg yt_black3 #0f0f0f, surface black1 #212121, surface2 black0 #282828, muted grey2 #aaa; topbar 48dp, nav measured 52.
Vertex Settings reseam: dark surface #10150a container #1d2115 secondaryContainer #364d2e onSecondary #cfebc1 primary #94db00; light surface #f7fce8 container #ecf0dc secondary #cfebc1 primary #456900; accent default #9be40b.
Theme defaults fixed to APK: use-app-theme false, accent #9be40b, card shading added 100%, use-as-system-splash false, splash style Disabled/Color/Monochrome, dark 16 choices, light 16 choices, notification dot #ff0000, icon presets APK 23 order/set (+Vertex/Custom extra at end, customize pore), app-name choices APK set (default YouTube kept, Vertex Settings name kept per Shihab).
Player RVX family: flyout sheet #212121 radius12, rows label+value-right+chevron, Quality/Speed sub-sheet selectable (quality 144p-4320p, speed 0.25-2.5x), seek 48dp skip icons, seekbar primary #ff0033.
Intentional deviations (Shihab): Vertex Settings name, nav animation on, download hook built-in, Home/Subscriptions/You own pages, app name default YouTube.
Gap: 865 APK settings vs mobile subset; child pages (39) not yet pages; player exactness from APK tokens+YT flyout pattern, no player video frame yet; phone verdict pending.
Update 2026-12-28: unused Vertex Settings features pruned in settings.js (54 categories/1,036 items → 37/779; theme full kept) — see docs/android-rvx-plan.md deleted list.
