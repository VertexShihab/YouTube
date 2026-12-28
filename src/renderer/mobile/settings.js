// Vertex Settings schema + persistence.
//
// Exact RVX settings from docs/rvx-apk/rvx-app-anddea-v21.45.90.apk:
// assets/reseam/rvx-patches/settings.json (1,094,875 B) plus the
// default.json string tables (YouTubeSettingsStrings,
// SharedSettingsStrings, YouTubePatchStrings).
// Entries carry the APK title, summary, default, options and type.
// Normally-unused features were pruned 2026-12-28 (Gemini, Voice Over
// Translation, Return YouTube Username, custom filter, explore menu,
// glass menus, account/settings/snackbar/toolbar hide pages, AI
// channel filter, flyout/post button pages, debugging/QUIC, and
// assorted single toggles; see docs/android-rvx-plan.md). PoToken
// provider, Spoof video streams (with Default client) and GmsCore
// sign-in/settings were removed 2026-12-28 at the user's word: the
// backend has no PoToken/BotGuard or GmsCore helper and the proven
// stream client order must not change.
// Must-only simplification 2026-12-28 (user order): keep RVX
// theme, player/video, ads, SponsorBlock and must-haves only;
// everything else removed from visual + schema. Remaining:
// 11 categories (8 top-level + 3 child), 107 items. Moderate/Low
// round 2026-12-28: settings whose surface this shell never renders
// (ambient, casting, haptics, live-chat translation, channel-page /
// community-post / channel-bar pages, most hide-component toggles
// for buttons and description sections that do not exist here) were
// removed instead of fake-wired; the rest were wired to real
// surfaces. Theme settings
// stay full, including custom DPI and the Vertex Settings name/icon.
// Mapping to
// this shell: choice -> select (def/options are the APK labels,
// optionValues/apkDefault keep the APK values), number -> range
// (min/max/unit/step from the APK slider), color def is #rrggbb for
// the color input with argb/apkDefault keeping the exact ARGB,
// note -> action with apkType "note". Toggle summaryOn/summaryOff, restart and
// enabledBy are kept where the APK sets them. Two swipe-preview
// notes have title/summary null in the APK; they keep a readable
// label and apkTitle: null.
//
// Shell keys app.js reads are kept (apkKey names the APK entry):
// theme/branding keys, navAnimations, homepage, quality, download
// hook (openDownloads + Hook buttons override toggles), etc.
// "Vertex Settings" stays the settings name (vertexSettingsName,
// default "Vertex Settings"); navLabels stays the inverse of APK
// revanced_hide_navigation_label so app.js label logic is unchanged.
// Theme settings keep the full dark/light/icon option lists.
// Values persist in localStorage (vertex.settings.v1); stored values
// for keys no longer in the schema are dropped on load/import, so
// pruned features do not linger or re-export. Branding
// values are handed to the native side through
// window.__vertexNative.applyBranding (see app.js).
(function () {
  "use strict";
  window.VX = window.VX || {};

  // Stock/Original and Custom were the same stock YouTube icon as
  // the "youtube" preset (identical PNG), so only "youtube" stays.
  var ICON_PRESETS = [
    { id: "afn-blue", label: "AFN Blue", color: "#1e88e5" },
    { id: "afn-red", label: "AFN Red", color: "#e62117" },
    { id: "mmt", label: "MMT", color: "#ff4081" },
    { id: "mmt-blue", label: "MMT Blue", color: "#2979ff" },
    { id: "mmt-green", label: "MMT Green", color: "#00c853" },
    { id: "mmt-orange", label: "MMT Orange", color: "#ff6d00" },
    { id: "mmt-pink", label: "MMT Pink", color: "#f500a5" },
    { id: "mmt-turquoise", label: "MMT Turquoise", color: "#00b8a9" },
    { id: "mmt-yellow", label: "MMT Yellow", color: "#ffd600" },
    { id: "revancify-blue", label: "Revancify Blue", color: "#1e88e5" },
    { id: "revancify-red", label: "Revancify Red", color: "#e62117" },
    { id: "squid-game", label: "Squid Game", color: "#ff2e88" },
    { id: "vanced-black", label: "Vanced Black", color: "#212121" },
    { id: "vanced-light", label: "Vanced Light", color: "#eeeeee" },
    { id: "xisr-aurora", label: "Xisr Aurora", color: "#7c4dff" },
    { id: "xisr-evergreen", label: "Xisr Evergreen", color: "#00897b" },
    { id: "xisr-special", label: "Xisr Special", color: "#c51162" },
    { id: "xisr-white", label: "Xisr White", color: "#fafafa" },
    { id: "xisr-winter", label: "Xisr Winter", color: "#4fc3f7" },
    { id: "xisr-yellow", label: "Xisr Yellow", color: "#ffea00" },
    { id: "youtube", label: "YouTube", color: "#ff0000" },
    { id: "youtube-black", label: "YouTube Black", color: "#000000" },
    { id: "vertex-red", label: "Vertex Red", color: "#ff0033" },
    { id: "vertex-black", label: "Vertex Black", color: "#111111" }
  ];
  window.VX.iconPresets = ICON_PRESETS;
  window.VX.iconPreset = function (id) {
    if (id === "original" || id === "custom") id = "youtube";
    return ICON_PRESETS.find(function (p) { return p.id === id; }) ||
      ICON_PRESETS.find(function (p) { return p.id === "youtube"; });
  };

  var CATEGORIES = [
    {"id": "general", "title": "General", "icon": "sliders", "items": [
      {"key": "themeSettings", "label": "Theme settings", "type": "action", "icon": "palette", "desc": "Customize the app theme, appearance, and branding"},
      {"key": "page:general-hook-buttons", "label": "Hook buttons", "type": "action", "icon": "download", "desc": "Overrides the click action of in-app buttons"},
      {"key": "revanced_force_original_audio", "label": "Force original audio language", "type": "toggle", "def": true, "desc": "Always plays the video's original audio track instead of a dubbed version", "summaryOn": "Using original audio language", "summaryOff": "Using default audio", "restart": true},
      {"key": "doubleBackExitMs", "label": "Double-back exit timeout", "type": "range", "def": 2000, "min": 500, "max": 5000, "unit": " ms", "desc": ""},
    ]},
    {"id": "ads", "title": "Ads", "icon": "eyeOff", "items": [
      {"key": "revanced_hide_creator_store_shelf", "label": "Hide creator store shelf", "type": "toggle", "def": true, "desc": "Creator store shelf under videos is hidden", "summaryOff": "Creator store shelf under videos is shown"},
      {"key": "revanced_hide_end_screen_store_banner", "label": "Hide end screen store banner", "type": "toggle", "def": true, "desc": "End screen store banner is hidden", "summaryOff": "End screen store banner is shown", "restart": true},
      {"key": "hideFullscreenAds", "apkKey": "revanced_hide_fullscreen_ads", "label": "Hide fullscreen ads", "type": "toggle", "def": true, "desc": "Hides fullscreen ads", "summaryOn": "Fullscreen ads are hidden", "summaryOff": "Fullscreen ads are shown", "restart": true},
      {"key": "revanced_hide_general_ads", "label": "Hide general ads", "type": "toggle", "def": true, "desc": "General ads are hidden", "summaryOff": "General ads are shown"},
      {"key": "hideMerchandise", "apkKey": "revanced_hide_merchandise_shelf", "label": "Hide merchandise shelves", "type": "toggle", "def": true, "desc": "Merchandise shelves are hidden", "summaryOff": "Merchandise shelves are shown"},
      {"key": "hidePaidPromotion", "apkKey": "revanced_hide_paid_promotion_label", "label": "Hide paid promotion label", "type": "toggle", "def": true, "desc": "Paid promotion label is hidden", "summaryOff": "Paid promotion label is shown"},
      {"key": "revanced_hide_player_popup_ads", "label": "Hide player popup ads", "type": "toggle", "def": true, "desc": "Player popup ads are hidden", "summaryOff": "Player popup ads are shown"},
      {"key": "revanced_hide_promotion_alert_banner", "label": "Hide promotion alert banner", "type": "toggle", "def": true, "desc": "Hides the promotion alert banner", "summaryOn": "Promotion alert banner is hidden", "summaryOff": "Promotion alert banner is shown"},
      {"key": "revanced_hide_self_sponsor_cards", "label": "Hide self sponsored cards", "type": "toggle", "def": true, "desc": "Self sponsored cards are hidden", "summaryOff": "Self sponsored cards are shown"},
      {"key": "revanced_hide_shopping_links", "label": "Hide shopping links", "type": "toggle", "def": true, "desc": "Shopping links in video description are hidden", "summaryOff": "Shopping links in video description are shown"},
      {"key": "hideVideoAds", "apkKey": "revanced_hide_video_ads", "label": "Hide video ads", "type": "toggle", "def": true, "desc": "Video ads are hidden", "summaryOff": "Video ads are shown", "restart": true},
      {"key": "revanced_hide_view_products", "label": "Hide view products banner", "type": "toggle", "def": true, "desc": "View products banner in video overlay is hidden", "summaryOff": "View products banner in video overlay is shown"},
      {"key": "revanced_hide_web_search_results", "label": "Hide web search results", "type": "toggle", "def": true, "desc": "Web search results are hidden", "summaryOff": "Web search results are shown"},
      {"key": "hidePremiumPromotion", "apkKey": "revanced_hide_youtube_premium_promotion", "label": "Hide YouTube Premium promotion", "type": "toggle", "def": true, "desc": "YouTube Premium promotion is hidden\n\nKnown issue: When this setting is enabled, YouTube Doodles are not clickable", "summaryOff": "YouTube Premium promotion is shown", "restart": true},
    ]},
    {"id": "dearrow", "title": "DeArrow", "icon": "eyeOff", "items": [
      {"key": "dearrowTitles", "apkKey": "revanced_dearrow_titles", "label": "DeArrow titles", "type": "toggle", "def": false, "desc": "Replaces video titles with the crowdsourced titles submitted to DeArrow", "restart": true},
      {"key": "revanced_dearrow_clean_up_titles", "label": "Clean up titles", "type": "toggle", "def": false, "desc": "Cleans up the titles of videos without a DeArrow title. Words in capitals are changed to normal case, and emojis, fancy text and repeated exclamation marks are removed", "restart": true},
      {"key": "revanced_dearrow_casual_mode", "label": "Casual mode", "type": "toggle", "def": false, "desc": "Shows the original title instead of the DeArrow title if DeArrow users voted they like the original title", "restart": true, "enabledBy": "revanced_dearrow_titles"},
      {"key": "revanced_alt_thumbnail_home", "label": "Home tab", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_alt_thumbnail_player", "label": "Player playlists & recommendations", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_alt_thumbnail_search", "label": "Search results", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_alt_thumbnail_subscriptions", "label": "Subscriptions tab", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_alt_thumbnail_library", "label": "You tab", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
    ]},
    {"id": "player", "title": "Player", "icon": "play", "items": [
      {"key": "page:player-captions", "label": "Captions", "type": "action", "icon": "caption", "desc": "Manage automatic captions and caption cookies"},
      {"key": "backgroundPlayback", "label": "Background playback", "type": "toggle", "def": true, "desc": "Keep playing with the screen off or app minimized"},
      {"key": "pipEnabled", "label": "Picture-in-picture", "type": "toggle", "def": true, "desc": "Floating window when leaving the app"},
      {"key": "pipAutoEnter", "label": "Auto-enter PiP on home press", "type": "toggle", "def": true, "desc": ""},
      {"key": "pressToSwipe", "label": "Press and hold to speed up", "type": "toggle", "def": true, "desc": ""},
    ]},
    {"id": "shorts", "title": "Shorts", "icon": "shorts", "items": [
      {"key": "hideShortsShelf", "apkKey": "revanced_hide_shorts_shelf", "label": "Enable hiding Shorts shelves", "type": "toggle", "def": false, "desc": "Enables hiding Shorts shelves", "restart": true},
      {"key": "revanced_hide_shorts_shelf_channel", "label": "Hide in channel page", "type": "toggle", "def": false, "desc": "Hidden in channel page\n\nInfo: Only shelves with the Shorts header on the Home tab are hidden", "summaryOff": "Shown in channel page", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_home_related_videos", "label": "Hide in Home feed and related videos", "type": "toggle", "def": true, "desc": "Hidden in Home feed and related videos", "summaryOff": "Shown in Home feed and related videos", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_subscriptions", "label": "Hide in Subscriptions feed", "type": "toggle", "def": true, "desc": "Hidden in Subscriptions feed", "summaryOff": "Shown in Subscriptions feed", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_video_description", "label": "Hide in video description", "type": "toggle", "def": true, "desc": "Hidden in video description", "summaryOff": "Shown in video description", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_search", "label": "Hide in search results", "type": "toggle", "def": true, "desc": "Hidden in search results\n\nSide effect: Official headers in search results will be hidden", "summaryOff": "Shown in search results", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_history", "label": "Hide in watch history", "type": "toggle", "def": false, "desc": "Hidden in watch history\n\nSide effect: Watch history shelf in the You tab may be hidden", "summaryOff": "Shown in watch history", "enabledBy": "revanced_hide_shorts_shelf"},
    ]},
    {"id": "downloads", "title": "Video & speed", "icon": "play", "items": [
      {"key": "qualityWifi", "apkKey": "revanced_default_video_quality_wifi", "label": "Default video quality on Wi-Fi network", "type": "select", "def": "Auto", "options": ["Auto", "144p", "240p", "360p", "480p", "720p", "1080p", "1440p", "2160p", "4320p"], "optionValues": ["-2", "144", "240", "360", "480", "720", "1080", "1440", "2160", "4320"], "apkDefault": "-2", "desc": ""},
      {"key": "qualityMobile", "apkKey": "revanced_default_video_quality_mobile", "label": "Default video quality on mobile network", "type": "select", "def": "Auto", "options": ["Auto", "144p", "240p", "360p", "480p", "720p", "1080p", "1440p", "2160p", "4320p"], "optionValues": ["-2", "144", "240", "360", "480", "720", "1080", "1440", "2160", "4320"], "apkDefault": "-2", "desc": ""},
      {"key": "rememberQuality", "apkKey": "revanced_remember_video_quality_last_selected", "label": "Remember video quality changes", "type": "toggle", "def": true, "desc": "Quality changes apply to all videos", "summaryOff": "Quality changes only apply to the current video"},
      {"key": "revanced_default_playback_speed_dialog", "label": "Default playback speed", "type": "action", "apkType": "action", "desc": ""},
      {"key": "revanced_enable_custom_playback_speed", "label": "Enable custom playback speed", "type": "toggle", "def": true, "desc": "Custom playback speed is enabled", "summaryOff": "Custom playback speed is disabled", "restart": true},
      {"key": "customSpeeds", "apkKey": "revanced_custom_playback_speeds", "label": "Edit custom playback speeds", "type": "text", "def": "0.25\n0.5\n0.75\n1.0\n1.25\n1.5\n1.75\n2.0\n2.25\n2.5", "multiline": true, "showValue": false, "desc": "Add or change available playback speeds", "restart": true, "enabledBy": "revanced_enable_custom_playback_speed"},
      {"key": "rememberSpeed", "apkKey": "revanced_remember_playback_speed_last_selected", "label": "Remember playback speed changes", "type": "toggle", "def": true, "desc": "Playback speed changes apply to all videos", "summaryOff": "Playback speed changes only apply to the current video"},
      {"key": "revanced_video_codec", "label": "Video codec", "type": "select", "def": "Auto", "options": ["Auto", "Default", "VP9"], "optionValues": ["AUTO", "DEFAULT", "VP9"], "apkDefault": "AUTO", "desc": "Auto: Disables AV1 if the device has no hardware AV1 decoder\nVP9: Always disables AV1\nDefault: Lets YouTube choose the video codec\n\nVideos can still use AVC (H.264).\n\nDisabling AV1 may improve playback smoothness, but can use more data", "restart": true},
      {"key": "hdrOff", "apkKey": "revanced_disable_hdr_video", "label": "Disable HDR video", "type": "toggle", "def": false, "desc": "HDR video is disabled", "summaryOff": "HDR video is enabled", "restart": true},
      {"key": "revanced_force_hdr_video", "label": "Force HDR video", "type": "toggle", "def": false, "desc": "Forces app to recognize this device as HDR‑capable", "restart": true},
      {"key": "revanced_disable_vp9_codec", "label": "Disable VP9 codec", "type": "toggle", "def": false, "desc": "VP9 codec is disabled\n\nInfo:\n• Maximum resolution is 1080p\n• Video playback will use more internet data than VP9\n• VP9 codec is still used for HDR video", "summaryOff": "VP9 codec is enabled", "restart": true},
      {"key": "revanced_enable_opus_codec", "label": "Enable OPUS codec", "type": "toggle", "def": true, "desc": "Enables the OPUS codec if the player response includes it", "restart": true},
      {"key": "revanced_playback_buffer_size", "label": "Playback buffer size", "type": "select", "def": "Default", "options": ["Default", "Low", "Medium", "Maximum"], "optionValues": ["DEFAULT", "LOW", "MEDIUM", "MAXIMUM"], "apkDefault": "DEFAULT", "desc": "", "restart": true},
      {"key": "defaultSpeed", "label": "Default playback speed", "type": "select", "def": "1x", "options": ["0.5x", "0.75x", "1x", "1.25x", "1.5x", "1.75x", "2x"], "desc": ""},
      {"key": "aspectMode", "label": "Default aspect ratio", "type": "select", "def": "Fit", "options": ["Fit", "Stretch", "Crop"], "desc": "Video only; Fit never cuts the picture"},
    ]},
    {"id": "ryd", "title": "Return YouTube Dislike", "icon": "dislike", "items": [
      {"key": "returnDislike", "apkKey": "ryd_enabled", "label": "Enable Return YouTube Dislike", "type": "toggle", "def": true, "desc": "Dislikes are shown", "summaryOff": "Dislikes are not shown"},
    ]},
    {"id": "sponsorblock", "title": "SponsorBlock", "icon": "shield", "items": [
      {"key": "sbEnabled", "apkKey": "sb_enabled", "label": "Enable SponsorBlock", "type": "toggle", "def": true, "desc": "SponsorBlock is a crowdsourced system for skipping annoying parts of YouTube videos"},
      {"key": "sbOfflineInclude", "apkKey": "sb_offline_segments", "label": "Offline segments", "type": "toggle", "def": true, "desc": "Save SponsorBlock segments for downloaded videos", "enabledBy": "sb_enabled"},
      {"key": "sb_sponsor_color", "label": "Sponsor", "type": "color", "def": "#00d400", "argb": "#cc00d400", "apkDefault": 3422606336, "opacity": true, "choice": {"key": "sb_sponsor", "def": "Skip automatically once", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "skip-once"}, "desc": "Paid promotion, paid referrals, and direct advertisements. Not for self-promotion or free shout-outs to causes / creators / websites / products they like", "enabledBy": "sb_enabled"},
      {"key": "sb_selfpromo_color", "label": "Unpaid / Self Promotion", "type": "color", "def": "#ffff00", "argb": "#ccffff00", "apkDefault": 3439329024, "opacity": true, "choice": {"key": "sb_selfpromo", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip"}, "desc": "Similar to Sponsor, except for unpaid or self promotion. Includes sections about merchandise, donations, or information about who they collaborated with", "enabledBy": "sb_enabled"},
      {"key": "sb_interaction_color", "label": "Interaction Reminder (Subscribe)", "type": "color", "def": "#cc00ff", "argb": "#cccc00ff", "apkDefault": 3435921663, "opacity": true, "choice": {"key": "sb_interaction", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip"}, "desc": "A short reminder to like, subscribe, or follow them in the middle of content. If it is long or about something specific, it should instead be under self promotion", "enabledBy": "sb_enabled"},
      {"key": "sb_highlight_color", "label": "Highlight", "type": "color", "def": "#ff1684", "argb": "#ccff1684", "apkDefault": 3439269508, "opacity": true, "choice": {"key": "sb_highlight", "def": "Show a skip button", "options": ["Skip automatically", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip"}, "desc": "The part of the video that most people are looking for", "enabledBy": "sb_enabled"},
      {"key": "sb_intro_color", "label": "Intermission / Intro Animation", "type": "color", "def": "#00ffff", "argb": "#cc00ffff", "apkDefault": 3422617599, "opacity": true, "choice": {"key": "sb_intro", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip"}, "desc": "An interval without actual content. Could be a pause, static frame, or repeating animation. Does not include transitions containing information", "enabledBy": "sb_enabled"},
      {"key": "sb_outro_color", "label": "Endcards / Credits", "type": "color", "def": "#0202ed", "argb": "#cc0202ed", "apkDefault": 3422683885, "opacity": true, "choice": {"key": "sb_outro", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip"}, "desc": "Credits or when the YouTube endcards appear. Not for conclusions with information", "enabledBy": "sb_enabled"},
      {"key": "sb_preview_color", "label": "Preview / Recap", "type": "color", "def": "#008fd6", "argb": "#cc008fd6", "apkDefault": 3422588886, "opacity": true, "choice": {"key": "sb_preview", "def": "Disable", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "ignore"}, "desc": "Collection of clips that show what is coming up or what happened in the video or in other videos of a series, where all information is repeated elsewhere", "enabledBy": "sb_enabled"},
      {"key": "sb_hook_color", "label": "Hook / Greetings", "type": "color", "def": "#395699", "argb": "#cc395699", "apkDefault": 3426309785, "opacity": true, "choice": {"key": "sb_hook", "def": "Disable", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "ignore"}, "desc": "Narrated trailers for the upcoming video, greetings and goodbyes. Does not include sections that add additional content", "enabledBy": "sb_enabled"},
      {"key": "sb_filler_color", "label": "Tangent / Jokes", "type": "color", "def": "#7300ff", "argb": "#cc7300ff", "apkDefault": 3430088959, "opacity": true, "choice": {"key": "sb_filler", "def": "Disable", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "ignore"}, "desc": "Tangential scenes or jokes that are not required to understand the main content of the video. Does not include sections providing context or background details", "enabledBy": "sb_enabled"},
      {"key": "sb_music_offtopic_color", "label": "Music: Non-Music Section", "type": "color", "def": "#ff9900", "argb": "#ccff9900", "apkDefault": 3439302912, "opacity": true, "choice": {"key": "sb_music_offtopic", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip"}, "desc": "Only for use in music videos. Sections of music videos without music, that aren't already covered by another category", "enabledBy": "sb_enabled"},
    ]},
    {"id": "theme", "title": "Theme settings", "icon": "palette", "parent": "general", "hideInList": true, "items": [
      {"type": "head", "label": "Vertex Settings"},
      {"key": "useAppThemeColor", "apkKey": "rvx_settings_use_app_theme", "label": "Use app theme color", "type": "toggle", "def": true, "desc": "Match the Vertex Settings background to the app theme color"},
      {"key": "settingsAccentColor", "apkKey": "rvx_settings_accent_color", "label": "Settings accent color", "type": "color", "def": "#9be40b", "desc": "Choose a color for the Vertex Settings accents and surfaces"},
      {"key": "settingsCardShading", "apkKey": "rvx_settings_card_shading", "label": "Settings card shading", "type": "range", "def": 100, "min": 0, "max": 100, "unit": "%", "desc": "0% matches the page background; 100% uses the default shading"},
      {"key": "winterStyle", "apkKey": "rvx_settings_winter_style", "label": "Winter style", "type": "toggle", "def": true, "desc": "Show the winter logo and snowfall in Vertex Settings during December and January"},
      {"type": "head", "label": "App Theme"},
      {"key": "appName", "apkKey": "revanced_custom_branding_name", "label": "App name", "type": "select", "def": "YouTube", "options": ["YouTube", "ReVanced Extended", "RVX", "YouTube RVX", "Custom"], "desc": "", "optionValues": ["1", "2", "3", "4", "5"], "apkDefault": "5"},
      {"key": "vertexSettingsName", "apkKey": "revanced_settings_name", "label": "Vertex Settings name", "type": "select", "def": "Vertex Settings", "options": ["Vertex Settings", "Default", "ReVanced Extended", "Extras", "Tweaks", "Premium", "Custom"], "desc": ""},
      {"key": "launcherIcon", "apkKey": "revanced_custom_branding_icon", "label": "App icon", "type": "iconpicker", "def": "revancify-red", "desc": "Launcher icon preset", "apkDefault": "revancify_red"},
      {"key": "splashAnimationSizePct", "apkKey": "revanced_custom_branding_splash_animation_size", "label": "Splash animation size", "type": "range", "def": 100, "min": 25, "max": 200, "unit": "%", "desc": "Sets the size of the custom splash animation", "step": 5},
      {"key": "useAsSystemSplash", "apkKey": "revanced_custom_branding_use_as_system_splash", "label": "Use as system splash", "type": "toggle", "def": true, "desc": "Uses the selected animation as Android's system splash"},
      {"key": "useIconInVertexSettings", "apkKey": "revanced_custom_branding_apply_to_rvx_settings", "label": "Use icon in Vertex Settings", "type": "toggle", "def": true, "desc": "Selected app icon on the Vertex Settings entry"},
      {"key": "darkTheme", "apkKey": "revanced_dark_theme", "label": "Dark theme", "type": "select", "def": "Stock", "options": ["Stock", "Amoled Black", "Material You (Neutral)", "Material You - Primary", "Material You - Secondary", "Material You - Tertiary", "Modern YouTube", "Classic (Old YouTube)", "Catppuccin (Mocha)", "Dark Pink", "Dark Blue", "Dark Green", "Dark Yellow", "Dark Orange", "Dark Red", "Custom"], "desc": ""},
      {"key": "customDarkColor", "apkKey": "revanced_dark_theme_custom_color", "label": "Custom dark theme color", "type": "color", "def": "#000000", "desc": "Used when Dark theme is Custom"},
      {"key": "lightTheme", "apkKey": "revanced_light_theme", "label": "Light theme", "type": "select", "def": "White", "options": ["White", "Material You (Neutral)", "Material You - Primary", "Material You - Secondary", "Material You - Tertiary", "Catppuccin (Latte)", "Light Pink", "Light Blue", "Light Green", "Light Yellow", "Light Orange", "Light Red", "Pale Blue", "Pale Green", "Pale Yellow", "Custom"], "desc": ""},
      {"key": "customLightColor", "apkKey": "revanced_light_theme_custom_color", "label": "Custom light theme color", "type": "color", "def": "#ffffff", "desc": "Used when Light theme is Custom"},
      {"key": "notificationDotColor", "apkKey": "revanced_notification_dot_color", "label": "Notification dot color", "type": "color", "def": "#ff0000", "desc": "Changes the color of notification dots"},
      {"key": "changeForegroundColor", "apkKey": "revanced_theme_color_change_foreground", "label": "Change foreground color", "type": "toggle", "def": false, "desc": "Use a theme colour for text and icons"},
      {"key": "splashStyle", "apkKey": "revanced_splash_screen_animation_style", "label": "Splash screen style", "type": "select", "def": "Color", "options": ["Disabled", "Color", "Monochrome"], "desc": ""},
      {"key": "disableSystemSplash", "apkKey": "revanced_disable_system_splash", "label": "Disable system splash", "type": "toggle", "def": true, "desc": "Makes the static system splash icon transparent"},
      {"key": "customDpi", "apkKey": "revanced_custom_dpi", "label": "Custom DPI", "type": "range", "def": 0, "min": 0, "max": 1000, "unit": " dpi", "desc": "0 = system default"},
      {"key": "themeMode", "label": "Appearance", "type": "select", "def": "AMOLED black", "options": ["AMOLED black", "Dark", "Light", "System", "Material You"], "desc": ""},
      {"key": "customAppName", "label": "Custom app name", "type": "text", "def": "", "desc": "Used when App name is Custom. Shows in the app; the launcher label stays YouTube"},
      {"key": "customVertexSettingsName", "label": "Custom settings name", "type": "text", "def": "", "desc": "Used when the settings name is Custom"},
      {"key": "headerLogo", "label": "Header logo", "type": "select", "def": "Regular", "options": ["Regular", "Premium", "Vertex", "Custom branding"], "desc": "Logo in the home top bar"},
      {"key": "splashLogo", "label": "Splash logo", "type": "select", "def": "Launcher icon", "options": ["Launcher icon", "Original", "Custom"], "desc": ""},
      {"key": "foregroundColor", "label": "Foreground color", "type": "color", "def": "#ffffff", "desc": ""},
      {"key": "accentColor", "label": "Accent color", "type": "color", "def": "#7fb800", "desc": "Links, selected states and the seekbar"},
    ]},
    {"id": "general-hook-buttons", "title": "Downloads", "icon": "download", "parent": "general", "hideInList": true, "items": [
      {"key": "revanced_override_video_download_button", "label": "Override video download button", "type": "toggle", "def": false, "desc": "Native video download button opens your external downloader", "summaryOff": "Native video download button opens the native in-app downloader", "restart": true},
      {"key": "revanced_native_downloads", "label": "Native downloads", "type": "toggle", "def": true, "desc": "Save videos and playlists using YouTube downloads. Disable to use the configured downloader"},
      {"key": "revanced_in_app_downloader", "label": "Built-in downloader", "type": "toggle", "def": false, "desc": "Video download buttons download with the built-in downloader and save to Movies/RVX\n\nThe quality picker is shown for every download", "summaryOff": "Video download buttons use your external downloader"},
      {"key": "openDownloads", "apkKey": "revanced_open_offline_library", "label": "Open offline library", "type": "action", "apkType": "action", "desc": "Videos downloaded with the built-in downloader"},
      {"key": "downloadQuality", "label": "Download quality", "type": "select", "def": "720p", "options": ["2160p", "1440p", "1080p", "720p", "480p", "360p", "Audio only"], "desc": ""},
      {"key": "downloadAudioBitrate", "label": "Audio bitrate", "type": "select", "def": "Best", "options": ["Best", "256 kbps", "160 kbps", "128 kbps", "64 kbps"], "desc": ""},
      {"key": "downloadSubtitles", "apkKey": "revanced_offline_subtitles_include", "label": "Include subtitles", "type": "toggle", "def": false, "desc": ""},
      {"key": "downloadWifiOnly", "label": "Download on Wi-Fi only", "type": "toggle", "def": false, "desc": ""},
    ]},
    {"id": "player-captions", "title": "Captions", "icon": "caption", "parent": "player", "hideInList": true, "items": [
      {"key": "captionSizePct", "apkKey": "revanced_caption_scale", "label": "Caption size", "type": "range", "def": 100, "min": 30, "max": 150, "unit": "%", "step": 5, "sliderDialog": true, "desc": "Applies to single-language and bilingual captions", "restart": true},
      {"key": "captionsDefaultOn", "label": "Captions on by default", "type": "toggle", "def": false, "desc": ""},
      {"key": "captionLanguage", "label": "Preferred language", "type": "select", "def": "Auto", "options": ["Auto", "English", "Bangla", "Hindi", "Arabic"], "desc": ""},
      {"key": "captionDelayMs", "label": "Caption delay", "type": "range", "def": 0, "min": -5000, "max": 5000, "unit": " ms", "desc": ""},
    ]},
  ];
  window.VX.categories = CATEGORIES;
  window.VX.pages = CATEGORIES;

  window.VX.settingCounts = { categories: 11, topLevel: 8, childPages: 3, items: 106, keyed: 104, placeholder: 0 };

  var KEY = "vertex.settings.v1";
  var defaults = {};
  var knownKeys = {};
  CATEGORIES.forEach(function (c) {
    c.items.forEach(function (i) {
      if (!i.key) return;
      knownKeys[i.key] = true;
      if ("def" in i) defaults[i.key] = i.def;
    });
  });
  // Core behaviour whose settings were removed in the must-only
  // simplification: fixed defaults, not shown/exported.
  Object.assign(defaults, {
    homepage: "Home", navLabels: true, navAnimations: true,
    revanced_fix_status_bar_layout: true,
    revanced_status_bar_translucency: "Default",
    revanced_hide_status_bar: false,
    revanced_miniplayer_hide_title: true,
    revanced_miniplayer_width_dip: 192,
    revanced_miniplayer_type: "Default",
    seekbarTapSeek: true, seekbarThumbnail: true,
    swipeBrightness: true, swipeVolume: true, swipeOverlay: true,
    hideFeedChips: false, revanced_hide_chips_shelf: false,
    hideCreateButton: true,
    // Bottom nav is must-have: Home, Shorts, Subscriptions,
    // Notifications, You. Notifications takes Create's slot.
    revanced_hide_navigation_notifications_button: false,
    revanced_switch_create_with_notifications_button: true
  });
  window.VX.settingDefaults = defaults;

  function knownOnly(obj) {
    var out = {};
    Object.keys(obj || {}).forEach(function (k) {
      if (knownKeys[k]) out[k] = obj[k];
    });
    return out;
  }
  function load() {
    var out = Object.assign({}, defaults);
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) Object.assign(out, knownOnly(JSON.parse(raw)));
    } catch (e) { /* fresh install / private mode */ }
    return out;
  }
  var values = load();
  window.VX.settings = {
    get: function (k) { return values[k]; },
    all: function () { return Object.assign({}, values); },
    set: function (k, v) {
      values[k] = v;
      try { localStorage.setItem(KEY, JSON.stringify(values)); } catch (e) {}
      document.dispatchEvent(new CustomEvent("vertex-setting", { detail: { key: k, value: v } }));
    },
    replace: function (obj) {
      values = Object.assign({}, defaults, knownOnly(obj));
      try { localStorage.setItem(KEY, JSON.stringify(values)); } catch (e) {}
    },
    reset: function () { this.replace({}); }
  };

  // ---- RVX settings surface enhancer (video 3 frames, 360dp) ----
  // app.js renders rows/dialogs; the pieces it does not render live
  // here so app.js stays untouched: the HSV color dialog (Hue /
  // Saturation / Brightness + color code + reset, Cancel/Save),
  // slider current-value row with -/+ steppers and schema step,
  // toggle summaryOn/summaryOff text, and enabledBy disabled rows
  // (greyed, inert) including the theme custom-color rows.
  var itemByKey = {}, keyByApk = {};
  CATEGORIES.forEach(function (c) {
    c.items.forEach(function (i) {
      if (!i.key) return;
      itemByKey[i.key] = i;
      if (i.apkKey) keyByApk[i.apkKey] = i.key;
    });
  });
  function settingValue(k) { return window.VX.settings.get(keyByApk[k] || k); }
  function rowDisabled(item) {
    if (!item) return false;
    if (item.enabledBy && !settingValue(item.enabledBy)) return true;
    if (item.key === "customDarkColor") return settingValue("darkTheme") !== "Custom";
    if (item.key === "customLightColor") return settingValue("lightTheme") !== "Custom";
    if (item.key === "foregroundColor") return !settingValue("changeForegroundColor");
    return false;
  }
  function fmtRange(item, v) {
    var n = Number(v);
    var s = item.step && item.step < 1 ? n.toFixed(1) : String(Math.round(n * 100) / 100);
    return s + String(item.unit || "").trim();
  }
  function paintRange(input) {
    var item = itemByKey[input.getAttribute("data-range")];
    if (!item) return;
    var min = Number(input.min), max = Number(input.max), v = Number(input.value);
    var pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
    input.style.setProperty("--fill", pct.toFixed(1) + "%");
    var row = input.closest(".range-row");
    var val = row && row.querySelector(".range-val");
    if (val) val.textContent = fmtRange(item, v);
  }
  function enhance(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll(".set-card").forEach(function (card) {
      var ctl = card.querySelector("[data-toggle],[data-select],[data-color],[data-range],[data-text],[data-iconpicker],[data-action-setting]");
      if (!ctl) return;
      var key = ctl.getAttribute("data-toggle") || ctl.getAttribute("data-select") ||
        ctl.getAttribute("data-color") || ctl.getAttribute("data-range") ||
        ctl.getAttribute("data-text") || ctl.getAttribute("data-iconpicker") ||
        ctl.getAttribute("data-action-setting");
      var item = itemByKey[key];
      if (!item) return;
      card.classList.toggle("set-disabled", rowDisabled(item));
      // Highlight new settings: first-seen tracking per key;
      // a dot shows for the configured number of days.
      try {
        var seenRaw = localStorage.getItem("vertex.settings-first-seen");
        var seen = seenRaw ? JSON.parse(seenRaw) : null;
        var now = Date.now();
        if (!seen) {
          seen = {};
          Object.keys(itemByKey).forEach(function (k) { seen[k] = now - 86400000 * 365; });
          localStorage.setItem("vertex.settings-first-seen", JSON.stringify(seen));
        } else if (!seen[key]) {
          seen[key] = now;
          localStorage.setItem("vertex.settings-first-seen", JSON.stringify(seen));
        }
        var days = Number(window.VX.settings.get("revanced_settings_new_indicator_days"));
        var titleEl = card.querySelector(".set-row .t");
        if (titleEl) {
          var dot = titleEl.querySelector(".set-new-dot");
          var isNew = days > 0 && seen[key] &&
            now - seen[key] < days * 86400000;
          if (isNew && !dot) {
            dot = document.createElement("span");
            dot.className = "set-new-dot";
            titleEl.appendChild(dot);
          } else if (!isNew && dot) dot.remove();
        }
      } catch (e) {}
      if (item.type === "toggle") {
        var on = !!window.VX.settings.get(key);
        var text = on ? (item.summaryOn || item.desc) : (item.summaryOff || item.desc);
        var sub = card.querySelector(".set-row .s");
        if (text) {
          if (!sub) {
            sub = document.createElement("div"); sub.className = "s";
            card.querySelector(".set-row .grow").appendChild(sub);
          }
          if (sub.textContent !== text) sub.textContent = text;
          sub.style.display = "";
        } else if (sub) sub.style.display = "none";
      }
      if (item.type === "range") {
        var input = card.querySelector("[data-range]");
        if (item.step) input.step = item.step;
        var labels = card.querySelectorAll(".range-labels span");
        if (labels[0]) labels[0].textContent = fmtRange(item, item.min);
        if (labels[1]) labels[1].textContent = fmtRange(item, item.max);
        var row = card.querySelector(".range-row");
        if (row && !row.querySelector(".range-stepper")) {
          var st = document.createElement("div");
          st.className = "range-stepper";
          st.innerHTML = '<button type="button" class="range-step" data-range-step="-1" data-range-key="' +
            key + '" aria-label="Decrease">\u2212</button><span class="range-val"></span>' +
            '<button type="button" class="range-step" data-range-step="1" data-range-key="' +
            key + '" aria-label="Increase">+</button>';
          row.appendChild(st);
        }
        paintRange(input);
        var showSummaries = !!window.VX.settings.get(
          "revanced_settings_show_slider_summaries");
        var rangeVal = card.querySelector(".range-val");
        if (rangeVal) rangeVal.style.display = showSummaries ? "" : "none";
        var rangeSub = card.querySelector(".set-row .s");
        if (rangeSub) rangeSub.style.display = showSummaries ? "" : "none";
      }
    });
  }
  function enhanceAll() {
    ["category-body", "vertex-body", "vertex-search-results", "settings-body"].forEach(function (id) {
      enhance(document.getElementById(id));
    });
  }

  // HSV color dialog, measured from video 3 (dialog 288dp wide,
  // radius 24, preview circle 56, sliders with 20dp thumb).
  function hexToHsv(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
    var n = m ? parseInt(m[1], 16) : 0;
    var r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, h = 0;
    if (d) {
      if (mx === r) h = ((g - b) / d) % 6;
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h: h, s: mx ? d / mx * 100 : 0, v: mx * 100 };
  }
  function hsvToHex(h, s, v) {
    s /= 100; v /= 100;
    var c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c, rgb;
    if (h < 60) rgb = [c, x, 0]; else if (h < 120) rgb = [x, c, 0];
    else if (h < 180) rgb = [0, c, x]; else if (h < 240) rgb = [0, x, c];
    else if (h < 300) rgb = [x, 0, c]; else rgb = [c, 0, x];
    return "#" + rgb.map(function (q) {
      return ("0" + Math.round((q + m) * 255).toString(16)).slice(-2);
    }).join("");
  }
  function openColorDialog(item, input) {
    var dlg = document.getElementById("dialog-body");
    var wrap = document.getElementById("dialog-wrap");
    if (!dlg || !wrap) return;
    var hsv = hexToHsv(window.VX.settings.get(item.key) || item.def);
    dlg.classList.remove("icon-dialog");
    dlg.classList.add("color-dialog");
    dlg.innerHTML = "<h3>" + item.label + "</h3>" +
      (item.desc ? '<div class="color-desc">' + item.desc + "</div>" : "") +
      '<div class="color-preview"></div>' +
      [["Hue", "h", 360], ["Saturation", "s", 100], ["Brightness", "v", 100]].map(function (r) {
        return '<label class="color-slider"><span>' + r[0] + '</span>' +
          '<input type="range" min="0" max="' + r[2] + '" step="1" data-hsv="' + r[1] +
          '" value="' + Math.round(hsv[r[1]]) + '" aria-label="' + r[0] + '"></label>';
      }).join("") +
      '<div class="color-code"><label for="color-code-input">Color code</label>' +
      '<input id="color-code-input" type="text" spellcheck="false" autocomplete="off">' +
      '<button type="button" class="color-reset" aria-label="Reset to default">' +
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 3v4h-4"/></svg></button></div>' +
      '<div class="color-actions"><button type="button" class="cancel" data-dialog-cancel>Cancel</button>' +
      '<button type="button" class="save">Save</button></div>';
    wrap.classList.add("on");
    var preview = dlg.querySelector(".color-preview");
    var code = dlg.querySelector("#color-code-input");
    function paint(fromCode) {
      var hex = hsvToHex(hsv.h, hsv.s, hsv.v);
      preview.style.background = hex;
      if (!fromCode) code.value = hex.toUpperCase();
      dlg.querySelectorAll("[data-hsv]").forEach(function (s) {
        var pct = Number(s.value) / Number(s.max) * 100;
        s.style.setProperty("--fill", pct.toFixed(1) + "%");
      });
      return hex;
    }
    paint(false);
    dlg.querySelectorAll("[data-hsv]").forEach(function (s) {
      s.addEventListener("input", function () {
        hsv[s.getAttribute("data-hsv")] = Number(s.value);
        paint(false);
      });
    });
    code.addEventListener("input", function () {
      var raw = code.value.trim();
      if (/^#?[0-9a-f]{6}$/i.test(raw)) {
        hsv = hexToHsv(raw);
        dlg.querySelectorAll("[data-hsv]").forEach(function (s) {
          s.value = hsv[s.getAttribute("data-hsv")];
        });
        paint(true);
      }
    });
    dlg.querySelector(".color-reset").addEventListener("click", function () {
      hsv = hexToHsv(item.def);
      dlg.querySelectorAll("[data-hsv]").forEach(function (s) {
        s.value = hsv[s.getAttribute("data-hsv")];
      });
      paint(false);
    });
    dlg.querySelector(".save").addEventListener("click", function () {
      var hex = paint(false);
      wrap.classList.remove("on");
      dlg.classList.remove("color-dialog");
      if (input) {
        input.value = hex;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        window.VX.settings.set(item.key, hex);
      }
      enhanceAll();
    });
  }

  if (typeof document !== "undefined" && document.addEventListener) {
    // Child-page navigation without touching app.js: a page(...) row
    // is an action button; intercept it and click a temporary
    // [data-category] button so app.js renderCategory opens the page.
    document.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest && e.target.closest("[data-action-setting]");
      if (!btn) return;
      var key = btn.getAttribute("data-action-setting") || "";
      if (key.indexOf("page:") !== 0) return;
      var id = key.slice(5);
      if (!CATEGORIES.some(function (c) { return c.id === id; })) return;
      var proxy = document.createElement("button");
      proxy.setAttribute("data-category", id);
      proxy.style.display = "none";
      document.body.appendChild(proxy);
      proxy.click();
      proxy.remove();
    });
    // Color rows open the RVX HSV dialog, not the native picker.
    document.addEventListener("click", function (e) {
      if (!e.target.closest) return;
      var row = e.target.closest(".set-row");
      var input = row && row.querySelector("[data-color]");
      if (!input) return;
      e.preventDefault(); e.stopPropagation();
      var item = itemByKey[input.getAttribute("data-color")];
      if (item && !rowDisabled(item)) openColorDialog(item, input);
    }, true);
    // Slider -/+ steppers.
    document.addEventListener("click", function (e) {
      var btn = e.target.closest && e.target.closest("[data-range-step]");
      if (!btn) return;
      var key = btn.getAttribute("data-range-key");
      var item = itemByKey[key];
      var input = document.querySelector('[data-range="' + key + '"]');
      if (!item || !input || rowDisabled(item)) return;
      var step = Number(item.step) || 1;
      var v = Math.min(item.max, Math.max(item.min,
        Number(input.value) + step * Number(btn.getAttribute("data-range-step"))));
      input.value = Math.round(v * 1000) / 1000;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      paintRange(input);
    });
    document.addEventListener("input", function (e) {
      if (e.target.matches && e.target.matches("[data-range]")) paintRange(e.target);
    });
    document.addEventListener("vertex-setting", function () { enhanceAll(); });
    var startEnhancer = function () {
      enhanceAll();
      if (typeof MutationObserver !== "undefined") {
        var queued = false;
        var mo = new MutationObserver(function () {
          if (queued) return; queued = true;
          requestAnimationFrame(function () { queued = false; enhanceAll(); });
        });
        ["category-body", "vertex-body", "vertex-search-results"].forEach(function (id) {
          var el = document.getElementById(id);
          if (el) mo.observe(el, { childList: true });
        });
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startEnhancer);
    } else startEnhancer();
  }
})();

