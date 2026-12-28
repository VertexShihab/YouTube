// Vertex Settings schema + persistence.
//
// Exact RVX settings from docs/rvx-apk/rvx-app-anddea-v21.45.90.apk:
// assets/reseam/rvx-patches/settings.json (1,094,875 B) plus the
// default.json string tables (YouTubeSettingsStrings,
// SharedSettingsStrings, YouTubePatchStrings, GmsCoreStrings).
// Entries carry the APK title, summary, default, options and type.
// Normally-unused features were pruned 2026-12-28 (Gemini, Voice Over
// Translation, Return YouTube Username, custom filter, explore menu,
// glass menus, account/settings/snackbar/toolbar hide pages, AI
// channel filter, flyout/post button pages, debugging/QUIC, and
// assorted single toggles; see docs/android-rvx-plan.md). Remaining:
// 37 categories (12 top-level + 25 child), 779 items. Theme settings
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
      {"key": "page:general-navigation-bar", "label": "Navigation bar", "type": "action", "icon": "home", "desc": "Hide or show navigation bar components"},
      {"key": "homepage", "apkKey": "revanced_change_start_page", "label": "Change start page", "type": "select", "def": "Default", "options": ["Default", "All subscriptions", "Browse channels", "Courses / Learning", "Fashion & Beauty", "Gaming", "History", "Library", "Liked videos", "Live", "Movies", "Music", "Notifications", "Playlists", "Search", "Shorts", "Sports", "Subscriptions", "Trending", "Virtual Reality", "Watch later", "Your clips"], "optionValues": ["DEFAULT", "ALL_SUBSCRIPTIONS", "BROWSE", "COURSES", "FASHION", "GAMING", "HISTORY", "LIBRARY", "LIKED_VIDEO", "LIVE", "MOVIE", "MUSIC", "NOTIFICATIONS", "PLAYLISTS", "SEARCH", "SHORTS", "SPORTS", "SUBSCRIPTIONS", "TRENDING", "VIRTUAL_REALITY", "WATCH_LATER", "YOUR_CLIPS"], "apkDefault": "DEFAULT", "desc": "", "restart": true},
      {"key": "revanced_change_start_page_type", "label": "Change start page type", "type": "toggle", "def": false, "desc": "Start page always changes\n\nLimitation: Back button on the toolbar may not work", "summaryOff": "Start page changes only once", "restart": true},
      {"key": "revanced_force_original_audio", "label": "Force original audio language", "type": "toggle", "def": true, "desc": "Always plays the video's original audio track instead of a dubbed version", "summaryOn": "Using original audio language", "summaryOff": "Using default audio", "restart": true},
      {"key": "revanced_preferred_caption_language_dialog", "label": "Preferred caption language", "type": "action", "apkType": "action", "desc": ""},
      {"key": "revanced_auto_captions_style", "label": "Auto captions visibility", "type": "select", "def": "Always show", "options": ["Always show", "Never show", "Show when unmuted", "Show when muted"], "optionValues": ["BOTH_ENABLED", "BOTH_DISABLED", "WITH_VOLUME_ONLY", "WITHOUT_VOLUME_ONLY"], "apkDefault": "BOTH_ENABLED", "desc": "", "restart": true},
      {"key": "revanced_auto_translate_additional_languages", "label": "Add additional auto-translate languages", "type": "toggle", "def": true, "desc": "Adds more languages to the auto-translate menu"},
      {"key": "hideSignInToTvPopup", "apkKey": "revanced_disable_signin_to_tv_popup", "label": "Disable Sign in to TV popup", "type": "toggle", "def": false, "desc": "Sign in to TV popup is disabled", "summaryOff": "Sign in to TV popup is enabled"},
      {"key": "revanced_hide_floating_microphone", "label": "Hide floating microphone button", "type": "toggle", "def": true, "desc": "Floating microphone button is hidden", "summaryOff": "Floating microphone button is shown", "restart": true},
      {"key": "revanced_hide_visual_spacer", "label": "Hide visual spacer", "type": "toggle", "def": true, "desc": "Visual spacer is hidden", "summaryOff": "Visual spacer is shown", "restart": true},
      {"key": "revanced_remove_viewer_discretion_dialog", "label": "Remove viewer discretion dialog", "type": "toggle", "def": false, "desc": "Removes the viewer discretion dialog\nThis does not bypass the age restriction. It just accepts it automatically"},
      {"key": "revanced_search_comments", "label": "Search comments", "type": "toggle", "def": true, "desc": "Tap the search button in the comments to show only the loaded comments that contain all of the searched words. Put words in quotes to search for a phrase"},
      {"key": "copyTitle", "apkKey": "revanced_copy_video_title", "label": "Copy video title", "type": "toggle", "def": true, "desc": "Tap and hold the title of the video to copy it"},
      {"key": "revanced_copy_comments", "label": "Copy comments", "type": "toggle", "def": true, "desc": "Tap and hold a comment to copy it"},
      {"key": "revanced_copy_select_text", "label": "Select text of descriptions and posts", "type": "toggle", "def": true, "desc": "Tap and hold a video description or a post to select and copy any part of it"},
      {"key": "revanced_fix_transcript", "label": "Fix transcript", "type": "toggle", "def": true, "desc": "Transcript is available", "summaryOff": "Transcript may not be available due to a precondition check failure", "restart": true},
      {"key": "revanced_hide_sync_button", "label": "Hide 'Sync to video' button", "type": "toggle", "def": false, "desc": "", "restart": true},
      {"key": "queueUnlock", "apkKey": "revanced_unlock_queue", "label": "Unlock queue", "type": "toggle", "def": true, "desc": "Unlocks YouTube’s video queue"},
      {"key": "doubleBackExitMs", "label": "Double-back exit timeout", "type": "range", "def": 2000, "min": 500, "max": 5000, "unit": " ms", "desc": ""},
      {"key": "incognitoDefault", "label": "Start in incognito", "type": "toggle", "def": false, "desc": ""},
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
      {"key": "revanced_dearrow_titles_icon", "label": "Show DeArrow icon", "type": "toggle", "def": true, "desc": "Shows the DeArrow icon on crowdsourced video titles", "restart": true, "enabledBy": "revanced_dearrow_titles"},
      {"key": "revanced_dearrow_clean_up_titles", "label": "Clean up titles", "type": "toggle", "def": false, "desc": "Cleans up the titles of videos without a DeArrow title. Words in capitals are changed to normal case, and emojis, fancy text and repeated exclamation marks are removed", "restart": true},
      {"key": "revanced_dearrow_casual_mode", "label": "Casual mode", "type": "toggle", "def": false, "desc": "Shows the original title instead of the DeArrow title if DeArrow users voted they like the original title", "restart": true, "enabledBy": "revanced_dearrow_titles"},
      {"key": "revanced_dearrow_casual_mode_min_votes", "label": "Minimum casual votes to show original title", "type": "text", "def": "2", "showValue": false, "desc": "The number of casual votes in a single category, such as funny or creative, needed to show the original title", "restart": true},
      {"key": "revanced_alt_thumbnail_home", "label": "Home tab", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_alt_thumbnail_player", "label": "Player playlists & recommendations", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_alt_thumbnail_search", "label": "Search results", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_alt_thumbnail_subscriptions", "label": "Subscriptions tab", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_alt_thumbnail_library", "label": "You tab", "type": "select", "def": "Original thumbnails", "options": ["Original thumbnails", "DeArrow & original thumbnails", "DeArrow & still captures", "Still captures"], "optionValues": ["ORIGINAL", "DEARROW", "DEARROW_STILL_IMAGES", "STILL_IMAGES"], "apkDefault": "ORIGINAL", "desc": ""},
      {"key": "revanced_dearrow_about", "label": "DeArrow", "type": "action", "apkType": "action", "desc": "DeArrow provides crowdsourced titles and thumbnails for YouTube videos. These are often more relevant than those provided by YouTube\n\nIf enabled, video URLs will be sent to the API server and no other data is sent. If a video does not have DeArrow thumbnails, then the original or still captures are shown\n\nTap here to open DeArrow.ajay.app"},
      {"key": "revanced_alt_thumbnail_dearrow_connection_toast", "label": "Show a toast if API is unavailable", "type": "toggle", "def": false, "desc": "Toast is shown if DeArrow is unavailable", "summaryOff": "Toast is not shown if DeArrow is unavailable"},
      {"key": "revanced_alt_thumbnail_dearrow_api_url", "label": "DeArrow API endpoint", "type": "text", "def": "https://dearrow-thumb.ajay.app/api/v1/getThumbnail", "showValue": false, "desc": "The URL of the DeArrow thumbnail cache endpoint", "restart": true},
      {"key": "revanced_alt_thumbnail_stills_about", "label": "Still video captures", "type": "action", "apkType": "note", "desc": "Still captures are taken from the beginning, middle, or end of each video. These images are built into YouTube and no external API is used"},
      {"key": "revanced_alt_thumbnail_stills_time", "label": "Video time to take still captures from", "type": "select", "def": "Middle of video", "options": ["Beginning of video", "Middle of video", "End of video"], "optionValues": ["BEGINNING", "MIDDLE", "END"], "apkDefault": "MIDDLE", "desc": ""},
      {"type": "head", "label": "Image region restrictions"},
      {"key": "revanced_bypass_image_region_restrictions", "label": "Bypass image region restrictions", "type": "toggle", "def": false, "desc": "Bypasses the domain that is blocked in some regions so that playlist thumbnails, channel avatars, etc. can be received", "summaryOn": "Using image host yt4.ggpht.com", "summaryOff": "Using original image host\n\nEnabling this can fix missing images that are blocked in some regions", "restart": true},
    ]},
    {"id": "feed", "title": "Feed", "icon": "home", "items": [
      {"key": "page:feed-carousel-shelf", "label": "Carousel shelf", "type": "action", "icon": "home", "desc": "Hide or show carousel shelf in home, search results, and subscriptions"},
      {"key": "page:feed-category-bar", "label": "Category bar", "type": "action", "icon": "sliders", "desc": "Hide or show category bar in feeds, related videos, search results, and watch history"},
      {"key": "page:feed-channel-page", "label": "Channel page", "type": "action", "icon": "user", "desc": "Hide or show channel page components"},
      {"key": "page:feed-community-posts", "label": "Community posts", "type": "action", "icon": "comment", "desc": "Hide or show community posts in channel page, feeds, and related videos"},
      {"key": "page:feed-video-filter", "label": "Video filter", "type": "action", "icon": "eyeOff", "desc": "Hide videos by keywords or views"},
      {"key": "revanced_playback_in_feeds", "label": "Playback in feeds", "type": "select", "def": "Always on", "options": ["Always on", "Wi-Fi only", "Off"], "optionValues": ["2", "1", "0"], "apkDefault": "2", "desc": "", "restart": true},
      {"key": "disableAutoFeedRefresh", "apkKey": "revanced_disable_auto_feed_refresh", "label": "Disable auto feed refresh", "type": "toggle", "def": false, "desc": "Prevents feeds from refreshing automatically after they become outdated"},
      {"key": "revanced_hide_album_card", "label": "Hide album cards", "type": "toggle", "def": false, "desc": "Album cards are hidden", "summaryOff": "Album cards are shown"},
      {"key": "revanced_hide_feed_captions_button", "label": "Hide Captions button", "type": "toggle", "def": false, "desc": "Captions button is hidden", "summaryOff": "Captions button is shown", "restart": true},
      {"key": "revanced_hide_floating_button", "label": "Hide floating button", "type": "toggle", "def": false, "desc": "Floating button is hidden", "summaryOff": "Floating button is shown", "restart": true},
      {"key": "revanced_hide_image_shelf", "label": "Hide image shelves", "type": "toggle", "def": true, "desc": "Image shelves are hidden", "summaryOff": "Image shelves are shown"},
      {"key": "revanced_hide_channel_buttons", "label": "Hide channel buttons", "type": "toggle", "def": false, "desc": "Hides buttons such as Subscribe, View Channel, Community, and YouTube Music from channel profiles in search results"},
      {"key": "revanced_hide_invite_to_message_card", "label": "Hide 'Invite others to message' card", "type": "toggle", "def": true, "desc": "Hides the invite card shown in the Notifications tab Messages section"},
      {"key": "revanced_hide_chips_shelf", "label": "Hide chips shelf", "type": "toggle", "def": true, "desc": "Chips shelf is hidden", "summaryOff": "Chips shelf is shown"},
      {"key": "revanced_hide_expandable_card", "label": "Expandable cards under videos", "type": "select", "def": "Hide all", "options": ["Show all", "Hide product card only", "Hide summary card only", "Hide product and summary cards", "Hide all"], "optionValues": ["SHOW_ALL", "HIDE_PRODUCT_ONLY", "HIDE_SUMMARY_ONLY", "HIDE_PRODUCT_AND_SUMMARY", "HIDE_ALL"], "apkDefault": "HIDE_ALL", "desc": ""},
      {"key": "revanced_hide_expandable_shelf", "label": "Hide expandable shelves", "type": "toggle", "def": true, "desc": "Expandable shelves are hidden", "summaryOff": "Expandable shelves are shown"},
      {"key": "revanced_hide_latest_posts", "label": "Hide latest posts", "type": "toggle", "def": true, "desc": "Latest posts are hidden", "summaryOff": "Latest posts are shown"},
      {"key": "revanced_hide_latest_videos_button", "label": "Hide Latest videos button", "type": "toggle", "def": true, "desc": "Latest videos button is hidden", "summaryOff": "Latest videos button is shown"},
      {"key": "revanced_hide_live_streams", "label": "Hide live streams", "type": "toggle", "def": false, "desc": "Hides videos that are live now in the home feed and search results"},
      {"key": "hideMixPlaylists", "apkKey": "revanced_hide_mix_playlists", "label": "Hide mix playlists", "type": "toggle", "def": false, "desc": "Mix playlists are hidden", "summaryOff": "Mix playlists are shown"},
      {"key": "revanced_hide_movie_shelf", "label": "Hide movies shelves", "type": "toggle", "def": false, "desc": "Movies shelves are hidden", "summaryOff": "Movies shelves are shown"},
      {"key": "revanced_hide_notify_me_button", "label": "Hide Notify me button", "type": "toggle", "def": false, "desc": "Notify me button is hidden", "summaryOff": "Notify me button is shown"},
      {"key": "revanced_hide_playables", "label": "Hide Playables", "type": "toggle", "def": false, "desc": "Playables are hidden", "summaryOff": "Playables are shown"},
      {"key": "revanced_hide_feed_search_bar", "label": "Hide search bar", "type": "toggle", "def": false, "desc": "Search bar is hidden", "summaryOff": "Search bar is shown"},
      {"key": "revanced_hide_show_more_button", "label": "Hide Show more button", "type": "toggle", "def": false, "desc": "Show more button is hidden", "summaryOff": "Show more button is shown", "restart": true},
      {"key": "revanced_hide_subscribed_channels_bar", "label": "Hide subscribed channels bar", "type": "toggle", "def": false, "desc": "Subscribed channels bar is hidden", "summaryOff": "Subscribed channels bar is shown", "restart": true},
      {"key": "revanced_hide_section_header_in_feed", "label": "Hide subscriptions section header", "type": "toggle", "def": false, "desc": "Subscriptions section header is hidden\n\nThe Subscriptions section header includes 'Visit Community' and 'Visit Channel' buttons when clicking on a subscribed channel’s icon in the Subscriptions section", "summaryOn": "Subscriptions section header is hidden\n\nThe Subscriptions section header includes 'Visit Community' and 'Visit Channel' buttons when clicking on a subscribed channel\\’s icon in the Subscriptions section", "summaryOff": "Subscriptions section header is shown\n\nThe Subscriptions section header includes 'Visit Community' and 'Visit Channel' buttons when clicking on a subscribed channel\\’s icon in the Subscriptions section", "restart": true},
      {"key": "revanced_hide_surveys", "label": "Hide surveys", "type": "toggle", "def": true, "desc": "Surveys are hidden", "summaryOff": "Surveys are shown"},
      {"key": "revanced_hide_ticket_shelf", "label": "Hide ticket shelves", "type": "toggle", "def": true, "desc": "Ticket shelves are hidden", "summaryOff": "Ticket shelves are shown"},
      {"key": "revanced_open_channel_of_live_avatar", "label": "Open channel from live avatar", "type": "toggle", "def": false, "desc": "Prevents the live stream from opening when tapping the channel's avatar"},
      {"key": "originalTitles", "apkKey": "revanced_restore_original_titles", "label": "Restore original titles", "type": "toggle", "def": false, "desc": "Shows the original video titles, video descriptions and channel descriptions instead of the auto-translated ones", "restart": true},
      {"key": "revanced_feed_long_press_menu", "label": "Tap and hold to open video menu", "type": "toggle", "def": false, "desc": "Tapping and holding anywhere on a feed video opens its menu", "restart": true},
      {"key": "feedWatchLater", "apkKey": "revanced_feed_watch_later_button", "label": "Show Watch later button on thumbnails", "type": "toggle", "def": false, "desc": "A Watch later button is shown on the thumbnails of feed videos. Tapping and holding it opens Save to playlist", "restart": true},
      {"key": "revanced_playlist_hide_removal_snackbar", "label": "Hide playlist removal snackbar", "type": "toggle", "def": false, "desc": "The confirmation is not shown after a video is removed from a playlist"},
      {"key": "hideFeedChips", "label": "Hide feed filter chips", "type": "toggle", "def": false, "desc": ""},
    ]},
    {"id": "player", "title": "Player", "icon": "play", "items": [
      {"key": "page:player-action-buttons", "label": "Action buttons", "type": "action", "icon": "like", "desc": "Hide or show action buttons under videos"},
      {"key": "page:player-ambient-mode", "label": "Ambient mode", "type": "action", "icon": "sun", "desc": "Disable Ambient mode or bypass Ambient mode restrictions"},
      {"key": "page:player-captions", "label": "Captions", "type": "action", "icon": "caption", "desc": "Manage automatic captions and caption cookies"},
      {"key": "page:player-casting", "label": "Casting", "type": "action", "icon": "cast", "desc": "Keep the Cast session connected and cast without ads"},
      {"key": "page:player-channel-bar", "label": "Channel bar", "type": "action", "icon": "user", "desc": "Hide or show channel bar components under videos"},
      {"key": "page:player-comments", "label": "Comments", "type": "action", "icon": "comment", "desc": "Hide or show comments section components"},
      {"key": "page:player-fullscreen", "label": "Fullscreen", "type": "action", "icon": "full", "desc": "Hide or change fullscreen related components"},
      {"key": "page:player-haptic-feedback", "label": "Haptic feedback", "type": "action", "icon": "bolt", "desc": "Disable or enable haptic feedback"},
      {"key": "page:player-live-chat-translation", "label": "Live chat translation", "type": "action", "icon": "globe", "desc": "Translate live chat and live chat replay messages"},
      {"key": "page:player-miniplayer", "label": "Miniplayer", "type": "action", "icon": "pip", "desc": "Hide or change Miniplayer related components"},
      {"key": "page:player-player-buttons", "label": "Player buttons", "type": "action", "icon": "play", "desc": "Hide or show buttons in video player"},
      {"key": "page:player-seekbar", "label": "Seekbar", "type": "action", "icon": "sliders", "desc": "Hide or customize seekbar components"},
      {"key": "page:player-video-description", "label": "Video description", "type": "action", "icon": "comment", "desc": "Hide or show video description components"},
      {"key": "playlistAutoplayOff", "apkKey": "revanced_disable_playlist_autoplay", "label": "Disable playlist autoplay", "type": "toggle", "def": false, "desc": "Playlists are prevented from automatically advancing to the next video", "summaryOff": "Playlists automatically advance to the next video", "restart": true},
      {"key": "revanced_disable_auto_switch_mix_playlists", "label": "Disable auto switch mix playlists", "type": "toggle", "def": false, "desc": "Auto switch mix playlists is disabled", "summaryOff": "Auto switch mix playlists is enabled when autoplay is turned on\n\nAutoplay can be changed in YouTube settings:\nSettings → Autoplay / Playback → Autoplay next video", "restart": true},
      {"key": "revanced_disable_chapter_skip_double_tap", "label": "Disable double tap chapter skip", "type": "toggle", "def": false, "desc": "Double tap can never trigger a skip to the next / previous chapter", "summaryOff": "Double tap can occasionally trigger a skip to the next / previous chapter"},
      {"key": "revanced_disable_auto_player_popup_panels", "label": "Disable player popup panels", "type": "toggle", "def": true, "desc": "Auto player popup panels are disabled", "summaryOff": "Auto player popup panels are enabled", "restart": true},
      {"key": "revanced_disable_speed_overlay", "label": "Disable speed overlay", "type": "toggle", "def": false, "desc": "Disable '2x>>' while holding down\n\nNote:\n• Disabling the speed overlay restores the Slide to seek behavior of the old layout\n• Disabling this setting does not forcefully enable the speed overlay", "restart": true},
      {"key": "revanced_speed_overlay_value", "label": "Speed overlay value", "type": "range", "def": 2, "min": 0, "max": 8, "unit": "x", "step": 0.1, "desc": "Speed overlay value between 0-8.0", "restart": true},
      {"key": "hideWatermark", "apkKey": "revanced_hide_channel_watermark", "label": "Hide channel watermark", "type": "toggle", "def": true, "desc": "Channel watermark is hidden", "summaryOff": "Channel watermark is shown"},
      {"key": "revanced_hide_crowdfunding_box", "label": "Hide crowdfunding box", "type": "toggle", "def": true, "desc": "Crowdfunding box is hidden", "summaryOff": "Crowdfunding box is shown", "restart": true},
      {"key": "revanced_hide_double_tap_overlay_filter", "label": "Hide double-tap overlay filter", "type": "toggle", "def": false, "desc": "Double-tap overlay filter is hidden", "summaryOff": "Double-tap overlay filter is shown", "restart": true},
      {"key": "hideEndscreen", "apkKey": "revanced_hide_end_screen_cards", "label": "Hide end screen cards", "type": "toggle", "def": false, "desc": "End screen cards are hidden", "summaryOff": "End screen cards are shown", "restart": true},
      {"key": "revanced_hide_end_screen_suggested_video", "label": "Hide end screen suggested video", "type": "toggle", "def": true, "desc": "End screen suggested video is hidden when autoplay is turned off\n\nAutoplay can be changed in YouTube settings:\nSettings → Autoplay / Playback → Autoplay next video", "summaryOff": "End screen suggested video is shown", "restart": true},
      {"key": "revanced_skip_autoplay_countdown", "label": "Skip autoplay countdown", "type": "toggle", "def": false, "desc": "If autoplay is enabled, the next video will play immediately", "summaryOff": "If autoplay is enabled, the next video will play after the countdown ends", "restart": true, "enabledBy": "revanced_hide_end_screen_suggested_video"},
      {"key": "revanced_hide_filmstrip_overlay", "label": "Hide filmstrip overlay", "type": "toggle", "def": false, "desc": "Filmstrip overlay is hidden", "summaryOff": "Filmstrip overlay is shown", "restart": true},
      {"key": "hideInfoCards", "apkKey": "revanced_hide_info_cards", "label": "Hide info cards", "type": "toggle", "def": false, "desc": "Info cards are hidden", "summaryOff": "Info cards are shown", "restart": true},
      {"key": "revanced_hide_info_panel", "label": "Hide info panels", "type": "toggle", "def": true, "desc": "Info panels are hidden", "summaryOff": "Info panels are shown"},
      {"key": "revanced_hide_medical_panel", "label": "Hide medical panels", "type": "toggle", "def": true, "desc": "Medical panels are hidden", "summaryOff": "Medical panels are shown"},
      {"key": "revanced_hide_related_videos", "label": "Hide related videos", "type": "toggle", "def": false, "desc": "Related videos are hidden", "summaryOff": "Related videos are shown", "restart": true},
      {"key": "revanced_hide_seek_message", "label": "Hide seek message (Deprecated)", "type": "toggle", "def": false, "desc": "Seek message is hidden\n\nInfo:\n• This setting seems to be deprecated on the server\n• Use 'Hide filmstrip overlay' or 'Hide seek undo message' instead", "summaryOff": "Seek message is shown\n\nInfo:\n• This setting seems to be deprecated on the server\n• Use 'Hide filmstrip overlay' or 'Hide seek undo message' instead", "restart": true},
      {"key": "revanced_hide_seek_undo_message", "label": "Hide seek undo message", "type": "toggle", "def": false, "desc": "Seek undo message is hidden", "summaryOff": "Seek undo message is shown", "restart": true},
      {"key": "revanced_hide_suggested_actions", "label": "Hide suggested actions", "type": "toggle", "def": true, "desc": "Suggested actions are hidden", "summaryOff": "Suggested actions are shown", "restart": true},
      {"key": "revanced_hide_timed_reactions", "label": "Hide timed reactions", "type": "toggle", "def": true, "desc": "Timed reactions are hidden", "summaryOff": "Timed reactions are shown"},
      {"key": "revanced_hide_zoom_overlay", "label": "Hide zoom overlay", "type": "toggle", "def": false, "desc": "Zoom overlay is hidden", "summaryOff": "Zoom overlay is shown", "restart": true},
      {"key": "revanced_sanitize_video_subtitle", "label": "Sanitize video subtitle", "type": "toggle", "def": false, "desc": "Phrases like '#', 'Fundraiser', 'Shop' and 'products' are hidden from the video subtitles", "summaryOff": "Phrases like '#', 'Fundraiser', 'Shop' and 'products' are shown from the video subtitles"},
      {"key": "backgroundPlayback", "label": "Background playback", "type": "toggle", "def": true, "desc": "Keep playing with the screen off or app minimized"},
      {"key": "minimizedPlayback", "label": "Minimized playback", "type": "toggle", "def": true, "desc": ""},
      {"key": "pipEnabled", "label": "Picture-in-picture", "type": "toggle", "def": true, "desc": "Floating window when leaving the app"},
      {"key": "pipAutoEnter", "label": "Auto-enter PiP on home press", "type": "toggle", "def": true, "desc": ""},
      {"key": "doubleTapSeek", "label": "Double-tap to seek", "type": "select", "def": "10 seconds", "options": ["Off", "5 seconds", "10 seconds", "20 seconds", "30 seconds"], "desc": ""},
      {"key": "pressToSwipe", "label": "Press and hold to speed up", "type": "toggle", "def": true, "desc": ""},
    ]},
    {"id": "shorts", "title": "Shorts", "icon": "shorts", "items": [
      {"key": "page:shorts-player", "label": "Shorts player", "type": "action", "icon": "shorts", "desc": "Hide or show Shorts player components"},
      {"key": "revanced_disable_shorts_background_playback", "label": "Disable Shorts background play", "type": "toggle", "def": false, "desc": "Shorts background play is disabled", "summaryOff": "Shorts background play is enabled\n\nInfo: Shorts background playback is only available through Picture-in-picture mode"},
      {"key": "revanced_disable_resuming_shorts_player", "label": "Disable resuming Shorts player", "type": "toggle", "def": true, "desc": "Shorts player will not resume on app startup", "summaryOff": "Shorts player will resume on app startup"},
      {"key": "revanced_hide_shorts_floating_button", "label": "Hide floating buttons", "type": "toggle", "def": true, "desc": "Floating buttons in Shorts pages are hidden", "summaryOff": "Floating buttons in Shorts pages are shown"},
      {"type": "head", "label": "Shorts shelves"},
      {"key": "hideShortsShelf", "apkKey": "revanced_hide_shorts_shelf", "label": "Enable hiding Shorts shelves", "type": "toggle", "def": false, "desc": "Enables hiding Shorts shelves", "restart": true},
      {"key": "revanced_hide_shorts_shelf_channel", "label": "Hide in channel page", "type": "toggle", "def": false, "desc": "Hidden in channel page\n\nInfo: Only shelves with the Shorts header on the Home tab are hidden", "summaryOff": "Shown in channel page", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_home_related_videos", "label": "Hide in Home feed and related videos", "type": "toggle", "def": true, "desc": "Hidden in Home feed and related videos", "summaryOff": "Shown in Home feed and related videos", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_subscriptions", "label": "Hide in Subscriptions feed", "type": "toggle", "def": true, "desc": "Hidden in Subscriptions feed", "summaryOff": "Shown in Subscriptions feed", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_video_description", "label": "Hide in video description", "type": "toggle", "def": true, "desc": "Hidden in video description", "summaryOff": "Shown in video description", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_search", "label": "Hide in search results", "type": "toggle", "def": true, "desc": "Hidden in search results\n\nSide effect: Official headers in search results will be hidden", "summaryOff": "Shown in search results", "enabledBy": "revanced_hide_shorts_shelf"},
      {"key": "revanced_hide_shorts_shelf_history", "label": "Hide in watch history", "type": "toggle", "def": false, "desc": "Hidden in watch history\n\nSide effect: Watch history shelf in the You tab may be hidden", "summaryOff": "Shown in watch history", "enabledBy": "revanced_hide_shorts_shelf"},
      {"type": "head", "label": "Experimental flags"},
      {"key": "revanced_shorts_autoplay", "label": "Autoplay Shorts", "type": "toggle", "def": false, "desc": "Automatically advance to the next Short instead of repeating the current Short"},
      {"key": "revanced_shorts_autoplay_background", "label": "Autoplay in background", "type": "toggle", "def": true, "desc": "Automatically advance to the next Short during background playback"},
      {"key": "revanced_shorts_player_type", "label": "Open Shorts with", "type": "select", "def": "Shorts player", "options": ["Shorts player", "Regular player", "Regular player fullscreen"], "optionValues": ["SHORTS_PLAYER", "REGULAR_PLAYER", "REGULAR_PLAYER_FULLSCREEN"], "apkDefault": "SHORTS_PLAYER", "desc": ""},
      {"key": "shortsHideButtons", "label": "Hide action buttons", "type": "toggle", "def": false, "desc": ""},
      {"key": "shortsNewCommentPanel", "label": "New comment panel", "type": "toggle", "def": true, "desc": ""},
      {"key": "shortsLoop", "label": "Loop Shorts", "type": "toggle", "def": true, "desc": ""},
    ]},
    {"id": "captions", "title": "Swipe controls", "icon": "sun", "items": [
      {"key": "revanced_swipe_vertical_zone_preview", "label": "Swipe vertical zone preview", "apkTitle": null, "type": "action", "apkType": "note", "desc": ""},
      {"key": "revanced_swipe_left_zone", "label": "Left swipe gesture", "type": "select", "def": "Brightness", "options": ["Off", "Volume", "Brightness", "Speed", "Seek"], "optionValues": ["OFF", "VOLUME", "BRIGHTNESS", "SPEED", "SEEK"], "apkDefault": "BRIGHTNESS", "desc": "", "restart": true},
      {"key": "revanced_swipe_right_zone", "label": "Right swipe gesture", "type": "select", "def": "Volume", "options": ["Off", "Volume", "Brightness", "Speed", "Seek"], "optionValues": ["OFF", "VOLUME", "BRIGHTNESS", "SPEED", "SEEK"], "apkDefault": "VOLUME", "desc": "", "restart": true},
      {"key": "revanced_swipe_vertical_zone", "label": "Vertical swipe area", "type": "range", "def": 20, "min": 0, "max": 50, "unit": "%", "step": 1, "desc": "Percentage of the player width reserved at the left and right edges for configured swipe actions", "restart": true},
      {"key": "revanced_swipe_horizontal_zone_preview", "label": "Swipe horizontal zone preview", "apkTitle": null, "type": "action", "apkType": "note", "desc": ""},
      {"key": "revanced_swipe_top_zone", "label": "Top swipe gesture", "type": "select", "def": "Seek", "options": ["Off", "Volume", "Brightness", "Speed", "Seek"], "optionValues": ["OFF", "VOLUME", "BRIGHTNESS", "SPEED", "SEEK"], "apkDefault": "SEEK", "desc": "", "restart": true},
      {"key": "revanced_swipe_bottom_zone", "label": "Bottom swipe gesture", "type": "select", "def": "Speed", "options": ["Off", "Volume", "Brightness", "Speed", "Seek"], "optionValues": ["OFF", "VOLUME", "BRIGHTNESS", "SPEED", "SEEK"], "apkDefault": "SPEED", "desc": "", "restart": true},
      {"key": "revanced_swipe_horizontal_zone", "label": "Horizontal swipe area", "type": "range", "def": 20, "min": 0, "max": 50, "unit": "%", "step": 1, "desc": "Percentage of the player height reserved at the top and bottom edges for configured swipe actions", "restart": true},
      {"key": "revanced_swipe_overlay_style", "label": "Swipe overlay style", "type": "select", "def": "Horizontal overlay", "options": ["Legacy overlay", "Horizontal overlay", "Horizontal overlay (minimal - top)", "Horizontal overlay (minimal - center)", "Circular overlay", "Circular overlay (minimal)", "Vertical overlay", "Vertical overlay (minimal)"], "optionValues": ["LEGACY", "HORIZONTAL", "HORIZONTAL_MINIMAL_TOP", "HORIZONTAL_MINIMAL_CENTER", "CIRCULAR", "CIRCULAR_MINIMAL", "VERTICAL", "VERTICAL_MINIMAL"], "apkDefault": "HORIZONTAL", "desc": "", "restart": true},
      {"key": "revanced_swipe_overlay_progress_brightness_color", "label": "Swipe overlay brightness color", "type": "color", "def": "#ffffff", "argb": "#bfffffff", "apkDefault": 3221225471, "opacity": true, "desc": "The color of the progress bar for brightness controls", "restart": true},
      {"key": "revanced_swipe_brightness_distance", "label": "Brightness distance", "type": "range", "def": 100, "min": 1, "max": 1000, "unit": "px", "step": 1, "desc": "The amount of pixels to swipe to change the brightness. Lower values make the brightness change faster, higher values make it slower (1-1000)", "restart": true},
      {"key": "revanced_swipe_lowest_value_enable_auto_brightness", "label": "Enable auto-brightness gesture", "type": "toggle", "def": true, "desc": "Lowest value of the brightness gesture activates auto-brightness", "summaryOff": "Lowest value of the brightness gesture does not activate auto-brightness", "restart": true},
      {"key": "brightnessRestore", "apkKey": "revanced_swipe_save_and_restore_brightness", "label": "Save and restore brightness", "type": "toggle", "def": true, "desc": "Save and restore brightness when exiting or entering fullscreen", "summaryOff": "Do not save and restore brightness when exiting or entering fullscreen", "restart": true},
      {"key": "revanced_swipe_overlay_progress_volume_color", "label": "Swipe overlay volume color", "type": "color", "def": "#ffffff", "argb": "#bfffffff", "apkDefault": 3221225471, "opacity": true, "desc": "The color of the progress bar for volume controls", "restart": true},
      {"key": "revanced_swipe_volume_distance", "label": "Volume distance", "type": "range", "def": 100, "min": 1, "max": 1000, "unit": "px", "step": 1, "desc": "The amount of pixels to swipe to adjust the volume. Lower values make the volume change faster, higher values make it slower (1-1000)", "restart": true},
      {"key": "revanced_swipe_volumes_sensitivity", "label": "Volume swipe sensitivity", "type": "range", "def": 1, "min": 1, "max": 1000, "unit": "", "step": 1, "desc": "How much the volume changes per swipe", "restart": true},
      {"key": "revanced_volume_boost", "label": "Volume boost", "type": "toggle", "def": false, "desc": "Swiping up past maximum volume boosts it, which can distort loud audio"},
      {"key": "revanced_swipe_overlay_progress_speed_color", "label": "Swipe overlay speed color", "type": "color", "def": "#ffffff", "argb": "#ffffffff", "apkDefault": 4294967295, "opacity": false, "desc": "The color of the progress bar for speed controls", "restart": true},
      {"key": "revanced_swipe_speed_distance", "label": "Speed distance", "type": "range", "def": 100, "min": 1, "max": 1000, "unit": "px", "step": 1, "desc": "The amount of pixels to swipe to change the video speed. Lower values make the speed change faster, higher values make it slower (1-1000)", "restart": true},
      {"key": "revanced_swipe_overlay_progress_seek_color", "label": "Swipe overlay seek color", "type": "color", "def": "#ffffff", "argb": "#ffffffff", "apkDefault": 4294967295, "opacity": false, "desc": "The color of the progress bar for seek controls", "restart": true},
      {"key": "revanced_swipe_seek_distance", "label": "Seek distance", "type": "range", "def": 100, "min": 1, "max": 1000, "unit": "px", "step": 1, "desc": "The amount of pixels to swipe to skip through video content. Lower values make seeking faster, higher values make it slower (1-1000)", "restart": true},
      {"key": "revanced_swipe_delay", "label": "Swipe gestures delay", "type": "range", "def": 50, "min": 0, "max": 1000, "unit": "ms", "step": 10, "desc": "The delay, in milliseconds, before a swipe is recognized. Increase this value if it interferes with the pinch-to-zoom gesture", "restart": true},
      {"key": "revanced_swipe_press_to_engage", "label": "Enable press to swipe gesture", "type": "toggle", "def": false, "desc": "Press to swipe is enabled", "summaryOff": "Press to swipe is disabled", "restart": true},
      {"key": "revanced_swipe_haptic_feedback", "label": "Enable haptic feedback", "type": "toggle", "def": true, "desc": "Haptic feedback is enabled", "summaryOff": "Haptic feedback is disabled", "restart": true},
      {"key": "revanced_swipe_gestures_lock_mode", "label": "Swipe gestures in Lock screen mode", "type": "toggle", "def": false, "desc": "Swipe gestures are enabled in Lock screen mode", "summaryOff": "Swipe gestures are disabled in Lock screen mode", "restart": true},
      {"key": "revanced_swipe_overlay_background_opacity", "label": "Swipe overlay background opacity", "type": "range", "def": 60, "min": 0, "max": 100, "unit": "%", "step": 1, "desc": "Opacity value between 0-100", "restart": true},
      {"key": "swipeThreshold", "apkKey": "revanced_swipe_threshold", "label": "Swipe magnitude threshold", "type": "range", "def": 30, "min": 0, "max": 100, "unit": "px", "step": 1, "desc": "The amount of threshold for swipe to occur", "restart": true},
      {"key": "revanced_swipe_overlay_timeout", "label": "Swipe overlay timeout", "type": "range", "def": 500, "min": 0, "max": 5000, "unit": "ms", "step": 100, "desc": "The amount of milliseconds the overlay is visible", "restart": true},
      {"key": "revanced_swipe_text_overlay_size", "label": "Swipe overlay text size", "type": "range", "def": 14, "min": 1, "max": 30, "unit": "sp", "step": 1, "desc": "The text size for swipe overlay between 1-30", "restart": true},
      {"type": "head", "label": "Experimental flags"},
      {"key": "revanced_disable_swipe_to_enter_fullscreen_mode_below_the_player", "label": "Disable swipe to enter fullscreen mode (below the player)", "type": "toggle", "def": false, "desc": "Swiping down below the player will not enter fullscreen mode", "summaryOff": "Swiping down below the player will enter fullscreen mode", "restart": true},
      {"key": "revanced_disable_swipe_to_enter_fullscreen_mode_in_the_player", "label": "Disable swipe to enter fullscreen mode (in player)", "type": "toggle", "def": false, "desc": "Swiping up in player will not enter fullscreen mode", "summaryOff": "Swiping up in player will enter fullscreen mode", "restart": true},
      {"key": "revanced_disable_swipe_to_exit_fullscreen_mode", "label": "Disable swipe to exit fullscreen mode", "type": "toggle", "def": false, "desc": "Swiping down in fullscreen will not exit fullscreen mode", "summaryOff": "Swiping down in fullscreen will exit fullscreen mode", "restart": true},
      {"key": "revanced_disable_fullscreen_zoom_gesture", "label": "Disable pinch-to-zoom gesture", "type": "toggle", "def": false, "desc": "Pinch-to-zoom gesture is disabled", "summaryOff": "Pinch-to-zoom gesture is enabled", "restart": true},
      {"key": "revanced_fix_swipe_tap_and_hold_speed", "label": "Fix swipe controls tap and hold speed", "type": "toggle", "def": false, "desc": "Tap and hold speed is only activated when the user taps and holds\n\nKnown issue: Sometimes the swipe overlay appears before switching to fullscreen mode", "summaryOff": "Tap and hold speed may sometimes be activated even if the user does not tap and hold", "restart": true},
      {"key": "swipeBrightness", "label": "Swipe for brightness", "type": "toggle", "def": true, "desc": "Left half of the player"},
      {"key": "swipeVolume", "label": "Swipe for volume", "type": "toggle", "def": true, "desc": "Right half of the player"},
      {"key": "swipeOverlay", "label": "Show swipe overlay", "type": "toggle", "def": true, "desc": ""},
    ]},
    {"id": "downloads", "title": "Video", "icon": "play", "items": [
      {"type": "head", "label": "Video quality"},
      {"key": "qualityWifi", "apkKey": "revanced_default_video_quality_wifi", "label": "Default video quality on Wi-Fi network", "type": "select", "def": "Auto", "options": ["Auto", "144p", "240p", "360p", "480p", "720p", "1080p", "1440p", "2160p", "4320p"], "optionValues": ["-2", "144", "240", "360", "480", "720", "1080", "1440", "2160", "4320"], "apkDefault": "-2", "desc": ""},
      {"key": "qualityMobile", "apkKey": "revanced_default_video_quality_mobile", "label": "Default video quality on mobile network", "type": "select", "def": "Auto", "options": ["Auto", "144p", "240p", "360p", "480p", "720p", "1080p", "1440p", "2160p", "4320p"], "optionValues": ["-2", "144", "240", "360", "480", "720", "1080", "1440", "2160", "4320"], "apkDefault": "-2", "desc": ""},
      {"key": "rememberQuality", "apkKey": "revanced_remember_video_quality_last_selected", "label": "Remember video quality changes", "type": "toggle", "def": true, "desc": "Quality changes apply to all videos", "summaryOff": "Quality changes only apply to the current video"},
      {"key": "revanced_advanced_video_quality_menu", "label": "Show advanced video quality menu", "type": "toggle", "def": true, "desc": "Advanced video quality menu is shown", "summaryOff": "Advanced video quality menu is not shown", "restart": true},
      {"key": "revanced_advanced_video_quality_menu_type", "label": "Advanced video quality menu type in Shorts", "type": "toggle", "def": true, "desc": "Custom dialog is used", "summaryOff": "Old style flyout menu is used", "restart": true, "enabledBy": "revanced_advanced_video_quality_menu"},
      {"key": "revanced_remember_video_quality_last_selected_toast", "label": "Show a toast", "type": "toggle", "def": true, "desc": "A toast will be shown when changing the default video quality", "summaryOff": "A toast will not be shown when changing the default video quality", "enabledBy": "revanced_remember_video_quality_last_selected"},
      {"key": "revanced_spoof_device_dimensions", "label": "Spoof device dimensions", "type": "toggle", "def": false, "desc": "Spoofs the device dimensions to the maximum value\n\nInfo:\n• High quality may be unlocked on some videos that require high device dimensions, but not all videos\n• This setting is not available if 'Spoof streaming data' is turned on", "restart": true},
      {"key": "revanced_video_quality_prioritize", "label": "Prioritize video quality", "type": "toggle", "def": true, "desc": "Prioritizes the highest available video quality over codec efficiency", "restart": true},
      {"key": "revanced_default_video_quality_wifi_shorts", "label": "Default Shorts quality on Wi-Fi network", "type": "select", "def": "Auto", "options": ["Auto", "144p", "240p", "360p", "480p", "720p", "1080p", "1440p", "2160p", "4320p"], "optionValues": ["-2", "144", "240", "360", "480", "720", "1080", "1440", "2160", "4320"], "apkDefault": "-2", "desc": "", "restart": true},
      {"key": "revanced_default_video_quality_mobile_shorts", "label": "Default Shorts quality on mobile network", "type": "select", "def": "Auto", "options": ["Auto", "144p", "240p", "360p", "480p", "720p", "1080p", "1440p", "2160p", "4320p"], "optionValues": ["-2", "144", "240", "360", "480", "720", "1080", "1440", "2160", "4320"], "apkDefault": "-2", "desc": "", "restart": true},
      {"key": "revanced_remember_video_quality_shorts_last_selected", "label": "Remember Shorts quality changes", "type": "toggle", "def": true, "desc": "Quality changes apply to all Shorts", "summaryOff": "Quality changes only apply to the current Short"},
      {"key": "revanced_remember_video_quality_shorts_last_selected_toast", "label": "Show a toast", "type": "toggle", "def": true, "desc": "A toast will be shown when changing the default Shorts quality", "summaryOff": "A toast will not be shown when changing the default Shorts quality", "enabledBy": "revanced_remember_video_quality_shorts_last_selected"},
      {"type": "head", "label": "Playback speed"},
      {"key": "revanced_default_playback_speed_dialog", "label": "Default playback speed", "type": "action", "apkType": "action", "desc": ""},
      {"key": "revanced_enable_custom_playback_speed", "label": "Enable custom playback speed", "type": "toggle", "def": true, "desc": "Custom playback speed is enabled", "summaryOff": "Custom playback speed is disabled", "restart": true},
      {"key": "customSpeeds", "apkKey": "revanced_custom_playback_speeds", "label": "Edit custom playback speeds", "type": "text", "def": "0.25\n0.5\n0.75\n1.0\n1.25\n1.5\n1.75\n2.0\n2.25\n2.5", "multiline": true, "showValue": false, "desc": "Add or change available playback speeds", "restart": true, "enabledBy": "revanced_enable_custom_playback_speed"},
      {"key": "revanced_custom_playback_speed_menu_type", "label": "Custom playback speed menu type", "type": "select", "def": "Custom (Modern)", "options": ["YouTube legacy", "Custom (No theme)", "Custom (Legacy)", "Custom (Modern)"], "optionValues": ["YOUTUBE_LEGACY", "CUSTOM_NO_THEME", "CUSTOM_LEGACY", "CUSTOM_MODERN"], "apkDefault": "CUSTOM_MODERN", "desc": "", "enabledBy": "revanced_enable_custom_playback_speed"},
      {"key": "rememberSpeed", "apkKey": "revanced_remember_playback_speed_last_selected", "label": "Remember playback speed changes", "type": "toggle", "def": true, "desc": "Playback speed changes apply to all videos", "summaryOff": "Playback speed changes only apply to the current video"},
      {"key": "revanced_remember_playback_speed_last_selected_toast", "label": "Show a toast", "type": "toggle", "def": true, "desc": "A toast will be shown when changing the default playback speed", "summaryOff": "A toast will not be shown when changing the default playback speed", "enabledBy": "revanced_remember_playback_speed_last_selected"},
      {"key": "revanced_default_playback_audio_pitch_dialog", "label": "Default playback audio pitch", "type": "action", "apkType": "action", "desc": ""},
      {"key": "revanced_enable_playback_audio_pitch_controls", "label": "Enable audio pitch controls", "type": "toggle", "def": false, "desc": "Audio pitch controls enabled", "summaryOff": "Audio pitch controls disabled", "enabledBy": "revanced_enable_custom_playback_speed"},
      {"key": "revanced_custom_playback_audio_pitches", "label": "Edit custom audio pitch presets", "type": "text", "def": "", "multiline": true, "showValue": false, "desc": "Add audio pitch presets such as 0.85x or 1.3x, separated by spaces or new lines (0.05x to 8x)", "restart": true, "enabledBy": "revanced_enable_playback_audio_pitch_controls"},
      {"key": "revanced_playback_audio_time_stretching", "label": "Audio time stretching", "type": "toggle", "def": true, "desc": "Allows setting speed and pitch independently, may cause audio artifacts"},
      {"key": "revanced_default_playback_speed_shorts_dialog", "label": "Default playback speed on Shorts", "type": "action", "apkType": "action", "desc": ""},
      {"key": "revanced_remember_playback_speed_shorts_last_selected", "label": "Remember playback speed changes on Shorts", "type": "toggle", "def": true, "desc": "Playback speed changes apply to all Shorts\n\nInfo:\n• The only way to change the playback speed in Shorts player is to use the 'Speed ​​dialog' in 'Custom actions'\n• If you didn't include the 'Shorts components' patch, this wouldn't be available", "summaryOff": "Playback speed changes only apply to the current Short"},
      {"key": "revanced_remember_playback_speed_shorts_last_selected_toast", "label": "Show a toast", "type": "toggle", "def": true, "desc": "A toast will be shown when changing the default playback speed on Shorts", "summaryOff": "A toast will not be shown when changing the default playback speed on Shorts", "enabledBy": "revanced_remember_playback_speed_shorts_last_selected"},
      {"key": "revanced_disable_default_playback_speed_music", "label": "Disable playback speed for music", "type": "toggle", "def": true, "desc": "Default playback speed is disabled for music", "summaryOff": "Default playback speed is enabled for music", "restart": true},
      {"key": "revanced_disable_default_playback_speed_music_type", "label": "Validate using categories", "type": "toggle", "def": false, "desc": "Default playback speed is disabled if the video category is Music", "summaryOff": "Default playback speed is disabled for videos playable on YouTube Music", "restart": true, "enabledBy": "revanced_disable_default_playback_speed_music"},
      {"type": "head", "label": "Codec"},
      {"key": "revanced_video_codec", "label": "Video codec", "type": "select", "def": "Auto", "options": ["Auto", "Default", "VP9"], "optionValues": ["AUTO", "DEFAULT", "VP9"], "apkDefault": "AUTO", "desc": "Auto: Disables AV1 if the device has no hardware AV1 decoder\nVP9: Always disables AV1\nDefault: Lets YouTube choose the video codec\n\nVideos can still use AVC (H.264). These options work even when stream spoofing is off\n\nDisabling AV1 may improve playback smoothness, but can use more data", "restart": true},
      {"key": "revanced_disable_drc_audio", "label": "Disable DRC audio", "type": "toggle", "def": false, "desc": "Disables DRC (Dynamic Range Compression) applied to audio", "summaryOn": "DRC (Dynamic Range Compression) audio is disabled", "summaryOff": "DRC (Dynamic Range Compression) audio is enabled", "restart": true},
      {"key": "hdrOff", "apkKey": "revanced_disable_hdr_video", "label": "Disable HDR video", "type": "toggle", "def": false, "desc": "HDR video is disabled", "summaryOff": "HDR video is enabled", "restart": true},
      {"key": "revanced_force_hdr_video", "label": "Force HDR video", "type": "toggle", "def": false, "desc": "Forces app to recognize this device as HDR‑capable", "restart": true},
      {"key": "revanced_disable_vp9_codec", "label": "Disable VP9 codec", "type": "toggle", "def": false, "desc": "VP9 codec is disabled\n\nInfo:\n• Maximum resolution is 1080p\n• Video playback will use more internet data than VP9\n• VP9 codec is still used for HDR video", "summaryOff": "VP9 codec is enabled", "restart": true},
      {"key": "revanced_enable_opus_codec", "label": "Enable OPUS codec", "type": "toggle", "def": true, "desc": "Enables the OPUS codec if the player response includes it", "restart": true},
      {"key": "revanced_remember_livestream_position", "label": "Remember livestream playback position", "type": "toggle", "def": false, "desc": "For ongoing livestreams, remembers and resumes your playback position instead of seeking to the current live position"},
      {"key": "revanced_playback_buffer_size", "label": "Playback buffer size", "type": "select", "def": "Default", "options": ["Default", "Low", "Medium", "Maximum"], "optionValues": ["DEFAULT", "LOW", "MEDIUM", "MAXIMUM"], "apkDefault": "DEFAULT", "desc": "", "restart": true},
      {"key": "skipSilence", "apkKey": "revanced_skip_silence", "label": "Skip silence", "type": "toggle", "def": false, "desc": "Automatically skips silent pauses in video audio", "restart": true},
      {"key": "revanced_skip_silence_minimum_pause", "label": "Minimum pause length", "type": "select", "def": "0.7 seconds", "options": ["0.5 seconds", "0.7 seconds", "1 second", "2 seconds", "3 seconds", "5 seconds", "10 seconds"], "optionValues": ["MS_500", "MS_700", "S_1", "S_2", "S_3", "S_5", "S_10"], "apkDefault": "MS_700", "desc": "Only pauses at least this long are shortened. Takes effect when the next video starts", "restart": true, "enabledBy": "revanced_skip_silence"},
      {"key": "defaultSpeed", "label": "Default playback speed", "type": "select", "def": "1x", "options": ["0.5x", "0.75x", "1x", "1.25x", "1.5x", "1.75x", "2x"], "desc": ""},
      {"key": "aspectMode", "label": "Default aspect ratio", "type": "select", "def": "Fit", "options": ["Fit", "Stretch", "Crop"], "desc": "Video only; Fit never cuts the picture"},
    ]},
    {"id": "ryd", "title": "Return YouTube Dislike", "icon": "dislike", "items": [
      {"key": "returnDislike", "apkKey": "ryd_enabled", "label": "Enable Return YouTube Dislike", "type": "toggle", "def": true, "desc": "Dislikes are shown", "summaryOff": "Dislikes are not shown"},
      {"key": "returnDislikePct", "apkKey": "ryd_dislike_percentage", "label": "Dislikes as percentage", "type": "toggle", "def": false, "desc": "Dislikes are shown as a percentage", "summaryOff": "Dislikes are shown as a number", "enabledBy": "ryd_enabled"},
      {"key": "ryd_compact_layout", "label": "Compact Like button", "type": "toggle", "def": false, "desc": "Like button styled for minimum width", "summaryOff": "Like button styled for best appearance", "enabledBy": "ryd_enabled"},
      {"key": "ryd_estimated_like", "label": "Show estimated likes", "type": "toggle", "def": true, "desc": "Videos with disabled likes show an estimated likes count", "summaryOff": "Estimated likes are not shown", "restart": true, "enabledBy": "ryd_enabled"},
      {"key": "ryd_toast_on_connection_error", "label": "Show a toast if API is unavailable", "type": "toggle", "def": true, "desc": "Toast is shown if Return YouTube Dislike is unavailable", "summaryOff": "Toast is not shown if Return YouTube Dislike is unavailable", "enabledBy": "ryd_enabled"},
      {"type": "head", "label": "About"},
      {"key": "revanced_ryd_attribution", "label": "ReturnYouTubeDislike.com", "type": "action", "apkType": "action", "desc": "Dislike data is provided by the Return YouTube Dislike API. Tap here to learn more"},
    ]},
    {"id": "sponsorblock", "title": "SponsorBlock", "icon": "shield", "items": [
      {"key": "sbEnabled", "apkKey": "sb_enabled", "label": "Enable SponsorBlock", "type": "toggle", "def": true, "desc": "SponsorBlock is a crowdsourced system for skipping annoying parts of YouTube videos"},
      {"key": "sbOfflineInclude", "apkKey": "sb_offline_segments", "label": "Offline segments", "type": "toggle", "def": true, "desc": "Save SponsorBlock segments for downloaded videos", "enabledBy": "sb_enabled"},
      {"type": "head", "label": "Appearance"},
      {"key": "sb_voting_button", "label": "Show voting button", "type": "toggle", "def": false, "desc": "Segment voting button is shown", "summaryOff": "Segment voting button is not shown", "enabledBy": "sb_enabled"},
      {"key": "sb_compact_skip_button", "label": "Use compact skip button", "type": "toggle", "def": false, "desc": "Skip button styled for minimum width", "summaryOff": "Skip button styled for best appearance", "enabledBy": "sb_enabled"},
      {"key": "sb_auto_hide_skip_button", "label": "Automatically hide skip button", "type": "toggle", "def": true, "desc": "Skip button hides after several seconds", "summaryOff": "Skip button displayed for entire segment", "enabledBy": "sb_enabled"},
      {"key": "sb_auto_hide_skip_button_duration", "label": "Skip button duration", "type": "select", "def": "4 seconds", "options": ["1 second", "2 seconds", "3 seconds", "4 seconds", "5 seconds", "6 seconds", "7 seconds", "8 seconds", "9 seconds", "10 seconds"], "optionValues": ["ONE_SECOND", "TWO_SECONDS", "THREE_SECONDS", "FOUR_SECONDS", "FIVE_SECONDS", "SIX_SECONDS", "SEVEN_SECONDS", "EIGHT_SECONDS", "NINE_SECONDS", "TEN_SECONDS"], "apkDefault": "FOUR_SECONDS", "desc": "How long to show the skip and skip to highlight buttons before automatically hiding", "enabledBy": "sb_enabled"},
      {"key": "sbToast", "apkKey": "sb_toast_on_skip", "label": "Show undo skip toast", "type": "toggle", "def": true, "desc": "Toast is shown when a segment is automatically skipped. Tap the toast notification to undo the skip", "summaryOff": "Toast is not shown", "enabledBy": "sb_enabled"},
      {"key": "sb_toast_on_skip_duration", "label": "Skip toast duration", "type": "select", "def": "4 seconds", "options": ["1 second", "2 seconds", "3 seconds", "4 seconds", "5 seconds", "6 seconds", "7 seconds", "8 seconds", "9 seconds", "10 seconds"], "optionValues": ["ONE_SECOND", "TWO_SECONDS", "THREE_SECONDS", "FOUR_SECONDS", "FIVE_SECONDS", "SIX_SECONDS", "SEVEN_SECONDS", "EIGHT_SECONDS", "NINE_SECONDS", "TEN_SECONDS"], "apkDefault": "FOUR_SECONDS", "desc": "How long to show the undo skip toast"},
      {"key": "sb_video_length_without_segments", "label": "Show video length without segments", "type": "toggle", "def": false, "desc": "Video length minus all segments is shown on the seekbar", "summaryOff": "Full video length shown", "enabledBy": "sb_enabled"},
      {"key": "sb_square_layout", "label": "Use square layout", "type": "toggle", "def": false, "desc": "Buttons and controls are square", "summaryOff": "Buttons and controls are rounded", "enabledBy": "sb_enabled"},
      {"type": "head", "label": "Change segment behavior"},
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
      {"type": "head", "label": "Creating new segments"},
      {"key": "sbCreateSegment", "apkKey": "sb_create_new_segment", "label": "Show create new segment button", "type": "toggle", "def": false, "desc": "Create new segment button is shown", "summaryOff": "Create new segment button is not shown", "enabledBy": "sb_enabled"},
      {"key": "sb_create_new_segment_step", "label": "Adjust new segment step", "type": "text", "def": "150", "desc": "Number of milliseconds the time adjustment buttons move when creating new segments", "enabledBy": "sb_enabled"},
      {"key": "sb_guidelines", "label": "View guidelines", "type": "action", "apkType": "action", "desc": "Guidelines contain rules and tips for creating new segments"},
      {"type": "head", "label": "General"},
      {"key": "sb_toast_on_connection_error", "label": "Show a toast if API is unavailable", "type": "toggle", "def": true, "desc": "Toast is shown if SponsorBlock is unavailable", "summaryOff": "Toast is not shown if SponsorBlock is unavailable", "enabledBy": "sb_enabled"},
      {"key": "sb_track_skip_count", "label": "Enable skip count tracking", "type": "toggle", "def": true, "desc": "Lets the SponsorBlock leaderboard know how much time is saved. A message is sent to the leaderboard each time a segment is skipped", "summaryOff": "Skip count tracking is not enabled", "enabledBy": "sb_enabled"},
      {"key": "sb_min_segment_duration", "label": "Minimum segment duration", "type": "text", "def": "0", "desc": "Segments shorter than this value (in seconds) will not be shown or skipped", "enabledBy": "sb_enabled"},
      {"key": "sb_private_user_id_Do_Not_Share", "label": "Your private user ID", "type": "text", "def": "", "desc": "The same user ID as SponsorBlock. This should be kept private. This is like a password and should not be shared with anyone. If someone has this, they can impersonate you"},
      {"key": "sb_api_url", "label": "Change API URL", "type": "text", "def": "https://sponsor.ajay.app", "desc": "The address SponsorBlock uses to make calls to the server", "enabledBy": "sb_enabled"},
      {"key": "sb_import_export", "label": "Import / Export settings", "type": "action", "apkType": "action", "desc": "Your SponsorBlock JSON configuration that can be imported / exported to RVX and other SponsorBlock platforms"},
      {"type": "head", "label": "Stats"},
      {"key": "revanced_sb_stats", "label": "Stats", "type": "action", "apkType": "action", "desc": ""},
      {"type": "head", "label": "About"},
      {"key": "revanced_sb_about_api", "label": "sponsor.ajay.app", "type": "action", "apkType": "action", "desc": "Data is provided by the SponsorBlock API. Tap here to learn more and see downloads for other platforms"},
      {"key": "sb_sponsor", "label": "Sponsor", "type": "select", "def": "Skip automatically once", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "skip-once", "desc": "Paid promotion, paid referrals, and direct advertisements. Not for self-promotion or free shout-outs to causes / creators / websites / products they like", "enabledBy": "sb_enabled"},
      {"key": "sb_selfpromo", "label": "Unpaid / Self Promotion", "type": "select", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip", "desc": "Similar to Sponsor, except for unpaid or self promotion. Includes sections about merchandise, donations, or information about who they collaborated with", "enabledBy": "sb_enabled"},
      {"key": "sb_interaction", "label": "Interaction Reminder (Subscribe)", "type": "select", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip", "desc": "A short reminder to like, subscribe, or follow them in the middle of content. If it is long or about something specific, it should instead be under self promotion", "enabledBy": "sb_enabled"},
      {"key": "sb_highlight", "label": "Highlight", "type": "select", "def": "Show a skip button", "options": ["Skip automatically", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip", "desc": "The part of the video that most people are looking for", "enabledBy": "sb_enabled"},
      {"key": "sb_intro", "label": "Intermission / Intro Animation", "type": "select", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip", "desc": "An interval without actual content. Could be a pause, static frame, or repeating animation. Does not include transitions containing information", "enabledBy": "sb_enabled"},
      {"key": "sb_outro", "label": "Endcards / Credits", "type": "select", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip", "desc": "Credits or when the YouTube endcards appear. Not for conclusions with information", "enabledBy": "sb_enabled"},
      {"key": "sb_preview", "label": "Preview / Recap", "type": "select", "def": "Disable", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "ignore", "desc": "Collection of clips that show what is coming up or what happened in the video or in other videos of a series, where all information is repeated elsewhere", "enabledBy": "sb_enabled"},
      {"key": "sb_hook", "label": "Hook / Greetings", "type": "select", "def": "Disable", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "ignore", "desc": "Narrated trailers for the upcoming video, greetings and goodbyes. Does not include sections that add additional content", "enabledBy": "sb_enabled"},
      {"key": "sb_filler", "label": "Tangent / Jokes", "type": "select", "def": "Disable", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "ignore", "desc": "Tangential scenes or jokes that are not required to understand the main content of the video. Does not include sections providing context or background details", "enabledBy": "sb_enabled"},
      {"key": "sb_music_offtopic", "label": "Music: Non-Music Section", "type": "select", "def": "Show a skip button", "options": ["Skip automatically", "Skip automatically once", "Show a skip button", "Show in seekbar", "Disable"], "optionValues": ["skip", "skip-once", "manual-skip", "seekbar-only", "ignore"], "apkDefault": "manual-skip", "desc": "Only for use in music videos. Sections of music videos without music, that aren't already covered by another category", "enabledBy": "sb_enabled"},
    ]},
    {"id": "watch", "title": "Miscellaneous", "icon": "comment", "items": [
      {"key": "page:misc-spoof-video-streams", "label": "Spoof video streams", "type": "action", "icon": "play", "desc": "Spoof the client video streams to prevent playback issues"},
      {"key": "page:misc-watch-history", "label": "Watch history", "type": "action", "icon": "history", "desc": "Change settings related with watch history"},
      {"key": "page:misc-patch-information", "label": "Patch information", "type": "action", "icon": "shield", "desc": "Information about applied patches"},
      {"key": "revanced_potoken_provider", "label": "PoToken provider", "type": "toggle", "def": false, "desc": "Fixes playback issues using the built-in PoToken provider (Experimental)\n\nIf you are a YouTube Premium user, this setting may not be required", "restart": true},
      {"key": "revanced_auto_pause_on_screen_lock", "label": "Auto pause when device is locked", "type": "select", "def": "Off", "options": ["Off", "Always pause when locked", "Pause unless wireless audio is connected"], "optionValues": ["OFF", "ALWAYS", "EXCEPT_WIRELESS_AUDIO"], "apkDefault": "OFF", "desc": ""},
      {"key": "revanced_bypass_url_redirects", "label": "Bypass URL redirects", "type": "toggle", "def": true, "desc": "URL redirects are bypassed", "summaryOff": "URL redirects are not bypassed"},
      {"key": "revanced_disable_scrolling_speed_limit", "label": "Disable scrolling speed limit", "type": "toggle", "def": true, "desc": "", "restart": true},
      {"key": "openLinksExternally", "apkKey": "revanced_open_links_externally", "label": "Open links externally", "type": "toggle", "def": true, "desc": "Opens links in external browser", "summaryOff": "Opens links in in-app browser", "restart": true},
      {"key": "sanitizeLinks", "apkKey": "revanced_sanitize_sharing_links", "label": "Sanitize sharing links", "type": "toggle", "def": true, "desc": "Removes tracking query parameters from shared links", "summaryOn": "Tracking query parameter is removed from shared links", "summaryOff": "Tracking query parameter is not removed from shared links"},
      {"key": "revanced_replace_links_with_shortener", "label": "Change share links to youtu.be", "type": "toggle", "def": false, "desc": "Forces live streams and Shorts to use the shortened youtu.be URL format"},
      {"key": "revanced_back_button_always_exits_feed", "label": "Back press in feed", "type": "toggle", "def": true, "desc": "Pressing back always exits the feed/app", "summaryOff": "Pressing back scrolls to the top of the feed", "restart": true},
      {"key": "revanced_default_app_settings", "label": "Open default app settings", "type": "action", "apkType": "action", "desc": "To open YouTube links in RVX, enable Open supported links and enable all the Supported web addresses"},
      {"key": "gms_core_settings", "label": "Open GmsCore settings", "type": "action", "apkType": "action", "desc": "To receive notifications in RVX, enable Cloud Messaging"},
      {"key": "revanced_gms_show_dialog", "label": "Show optimization dialog for GMSCore", "type": "toggle", "def": true, "desc": "Displays the optimization dialog for GMSCore at each application startup"},
      {"key": "language", "apkKey": "revanced_language", "label": "RVX language", "type": "select", "def": "App language", "options": ["App language", "Amharic (አማርኛ)", "Arabic (العربية)", "Azerbaijani (Azərbaycan)", "Belarusian (беларуская)", "Bulgarian (Български)", "Bengali (বাংলা)", "Catalan (Català)", "Czech (Čeština)", "Danish (Dansk)", "German (Deutsch)", "Greek (Ελληνικά)", "English (English)", "Spanish (Español)", "Estonian (Eesti)", "Persian (فارسی)", "Finnish (Suomi)", "French (Français)", "Gujarati (ગુજરાતી)", "Hindi (हिन्दी)", "Croatian (Hrvatski)", "Hungarian (Magyar)", "Indonesian (Indonesia)", "Italian (Italiano)", "Japanese (日本語)", "Kazakh (Қазақ тілі)", "Korean (한국어)", "Lithuanian (Lietuvių)", "Latvian (Latviešu)", "Macedonian (Македонски)", "Mongolian (Монгол)", "Marathi (मराठी)", "Malay (Melayu)", "Burmese (ဗမာ)", "Dutch (Nederlands)", "Odia (ଓଡ଼ିଆ)", "Punjabi (ਪੰਜਾਬੀ)", "Polish (Polski)", "Portuguese (Português)", "Romanian (Română)", "Russian (Русский)", "Slovak (Slovenčina)", "Albanian (Shqip)", "Slovene (Slovenščina)", "Serbian (Српски)", "Swedish (Svenska)", "Swahili (Kiswahili)", "Tamil (தமிழ்)", "Telugu (తెలుగు)", "Thai (ไทย)", "Filipino (Filipino)", "Turkish (Türkçe)", "Ukrainian (Українська)", "Urdu (اردو)", "Vietnamese (Tiếng Việt)", "Chinese (中文)"], "optionValues": ["DEFAULT", "AM", "AR", "AZ", "BE", "BG", "BN", "CA", "CS", "DA", "DE", "EL", "EN", "ES", "ET", "FA", "FI", "FR", "GU", "HI", "HR", "HU", "ID", "IT", "JA", "KK", "KO", "LT", "LV", "MK", "MN", "MR", "MS", "MY", "NL", "OR", "PA", "PL", "PT", "RO", "RU", "SK", "SQ", "SL", "SR", "SV", "SW", "TA", "TE", "TH", "TL", "TR", "UK", "UR", "VI", "ZH"], "apkDefault": "DEFAULT", "desc": "", "restart": true},
      {"key": "revanced_settings_new_indicator_days", "label": "Highlight new settings", "type": "range", "def": 3, "min": 0, "max": 30, "unit": "", "step": 1, "sliderDialog": true, "minLabel": "Off", "desc": "Maximum number of days new settings are highlighted. Dots fade after viewing"},
      {"type": "head", "label": "Search settings"},
      {"key": "revanced_settings_search_history", "label": "Show settings search history", "type": "toggle", "def": true, "desc": "Save recent search queries to show them when the search bar is empty", "summaryOn": "Settings search history is shown", "summaryOff": "Settings search history is not shown"},
      {"key": "revanced_settings_show_slider_summaries", "label": "Show summaries for slider settings", "type": "toggle", "def": true, "desc": "Shows or hides summaries below slider settings", "summaryOn": "Summaries below slider settings are shown", "summaryOff": "Summaries below slider settings are hidden"},
      {"type": "head", "label": "Experimental flags"},
      {"key": "systemShareSheet", "apkKey": "revanced_change_share_sheet", "label": "Change share sheet", "type": "toggle", "def": false, "desc": "System share sheet is used", "summaryOff": "In-app share sheet is used", "restart": true},
      {"key": "rvx_clear_cache_on_startup", "label": "Clear cache on startup", "type": "toggle", "def": false, "desc": "Clear temporary app files once per cold start. May help with DRM playback issues. Applies on the next cold start and may slow startup", "restart": true},
      {"type": "head", "label": "Miscellaneous"},
      {"key": "gms_core_settings.google_sign_in", "label": "Sign in with", "type": "select", "def": "GmsCore", "options": ["GmsCore", "Google WebView (no helper app)"], "optionValues": ["gmscore", "webview"], "apkDefault": "gmscore", "desc": "Phones without Google Play services always use GmsCore.", "restart": true},
    ]},
    {"id": "misc", "title": "Backup", "icon": "download", "items": [
      {"key": "exportSettings", "label": "Export settings", "type": "action", "icon": "share", "desc": "Save your settings to a file."},
      {"key": "importSettings", "label": "Import settings", "type": "action", "icon": "download", "desc": "Load settings from a file you exported."},
      {"key": "resetSettings", "label": "Reset Vertex Settings", "type": "action", "desc": "Back to defaults (theme and branding included)"},
    ]},
    {"id": "theme", "title": "Theme settings", "icon": "palette", "parent": "general", "hideInList": true, "items": [
      {"type": "head", "label": "Vertex Settings"},
      {"key": "useAppThemeColor", "apkKey": "rvx_settings_use_app_theme", "label": "Use app theme color", "type": "toggle", "def": false, "desc": "Match the Vertex Settings background to the app theme color"},
      {"key": "settingsAccentColor", "apkKey": "rvx_settings_accent_color", "label": "Settings accent color", "type": "color", "def": "#9be40b", "desc": "Choose a color for the Vertex Settings accents and surfaces"},
      {"key": "settingsCardShading", "apkKey": "rvx_settings_card_shading", "label": "Settings card shading", "type": "range", "def": 100, "min": 0, "max": 100, "unit": "%", "desc": "0% matches the page background; 100% uses the default shading"},
      {"key": "winterStyle", "apkKey": "rvx_settings_winter_style", "label": "Winter style", "type": "toggle", "def": true, "desc": "Show the winter logo and snowfall in Vertex Settings during December and January"},
      {"type": "head", "label": "App Theme"},
      {"key": "appName", "apkKey": "revanced_custom_branding_name", "label": "App name", "type": "select", "def": "YouTube", "options": ["YouTube", "ReVanced Extended", "RVX", "YouTube RVX", "Custom"], "desc": "", "optionValues": ["1", "2", "3", "4", "5"], "apkDefault": "5"},
      {"key": "vertexSettingsName", "apkKey": "revanced_settings_name", "label": "Vertex Settings name", "type": "select", "def": "Vertex Settings", "options": ["Vertex Settings", "Default", "ReVanced Extended", "Extras", "Tweaks", "Premium", "Custom"], "desc": ""},
      {"key": "launcherIcon", "apkKey": "revanced_custom_branding_icon", "label": "App icon", "type": "iconpicker", "def": "revancify-red", "desc": "Launcher icon preset", "apkDefault": "revancify_red"},
      {"key": "splashAnimationSizePct", "apkKey": "revanced_custom_branding_splash_animation_size", "label": "Splash animation size", "type": "range", "def": 100, "min": 25, "max": 200, "unit": "%", "desc": "Sets the size of the custom splash animation", "step": 5},
      {"key": "useAsSystemSplash", "apkKey": "revanced_custom_branding_use_as_system_splash", "label": "Use as system splash", "type": "toggle", "def": false, "desc": "Selected animation becomes the Android system splash"},
      {"key": "useIconInVertexSettings", "apkKey": "revanced_custom_branding_apply_to_rvx_settings", "label": "Use icon in Vertex Settings", "type": "toggle", "def": true, "desc": "Selected app icon on the Vertex Settings entry"},
      {"key": "darkTheme", "apkKey": "revanced_dark_theme", "label": "Dark theme", "type": "select", "def": "Stock", "options": ["Stock", "Amoled Black", "Material You (Neutral)", "Material You - Primary", "Material You - Secondary", "Material You - Tertiary", "Modern YouTube", "Classic (Old YouTube)", "Catppuccin (Mocha)", "Dark Pink", "Dark Blue", "Dark Green", "Dark Yellow", "Dark Orange", "Dark Red", "Custom"], "desc": ""},
      {"key": "customDarkColor", "apkKey": "revanced_dark_theme_custom_color", "label": "Custom dark theme color", "type": "color", "def": "#000000", "desc": "Used when Dark theme is Custom"},
      {"key": "lightTheme", "apkKey": "revanced_light_theme", "label": "Light theme", "type": "select", "def": "White", "options": ["White", "Material You (Neutral)", "Material You - Primary", "Material You - Secondary", "Material You - Tertiary", "Catppuccin (Latte)", "Light Pink", "Light Blue", "Light Green", "Light Yellow", "Light Orange", "Light Red", "Pale Blue", "Pale Green", "Pale Yellow", "Custom"], "desc": ""},
      {"key": "customLightColor", "apkKey": "revanced_light_theme_custom_color", "label": "Custom light theme color", "type": "color", "def": "#ffffff", "desc": "Used when Light theme is Custom"},
      {"key": "notificationDotColor", "apkKey": "revanced_notification_dot_color", "label": "Notification dot color", "type": "color", "def": "#ff0000", "desc": "Changes the color of notification dots"},
      {"key": "changeForegroundColor", "apkKey": "revanced_theme_color_change_foreground", "label": "Change foreground color", "type": "toggle", "def": false, "desc": "Use a theme colour for text and icons"},
      {"key": "splashStyle", "apkKey": "revanced_splash_screen_animation_style", "label": "Splash screen style", "type": "select", "def": "Color", "options": ["Disabled", "Color", "Monochrome"], "desc": ""},
      {"key": "disableSystemSplash", "apkKey": "revanced_disable_system_splash", "label": "Disable system splash", "type": "toggle", "def": false, "desc": "Make the static system splash icon transparent"},
      {"key": "customDpi", "apkKey": "revanced_custom_dpi", "label": "Custom DPI", "type": "range", "def": 0, "min": 0, "max": 1000, "unit": " dpi", "desc": "0 = system default"},
      {"key": "themeMode", "label": "Appearance", "type": "select", "def": "AMOLED black", "options": ["AMOLED black", "Dark", "Light", "System", "Material You"], "desc": ""},
      {"key": "customAppName", "label": "Custom app name", "type": "text", "def": "", "desc": "Used when App name is Custom. Shows in the app; the launcher label stays YouTube"},
      {"key": "customVertexSettingsName", "label": "Custom settings name", "type": "text", "def": "", "desc": "Used when the settings name is Custom"},
      {"key": "headerLogo", "label": "Header logo", "type": "select", "def": "Regular", "options": ["Regular", "Premium", "Vertex", "Custom branding"], "desc": "Logo in the home top bar"},
      {"key": "splashLogo", "label": "Splash logo", "type": "select", "def": "Launcher icon", "options": ["Launcher icon", "Original", "Custom"], "desc": ""},
      {"key": "foregroundColor", "label": "Foreground color", "type": "color", "def": "#ffffff", "desc": ""},
      {"key": "accentColor", "label": "Accent color", "type": "color", "def": "#7fb800", "desc": "Links, selected states and the seekbar"},
    ]},
    {"id": "general-hook-buttons", "title": "Hook buttons", "icon": "download", "parent": "general", "hideInList": true, "items": [
      {"key": "revanced_override_playlist_download_button", "label": "Override playlist download button", "type": "toggle", "def": false, "desc": "Native playlist download button is always shown, and in public playlists, it opens your external downloader", "summaryOff": "Native playlist download button, if shown, opens the native in-app downloader", "restart": true},
      {"key": "revanced_external_downloader_package_name_playlist_dialog", "label": "Playlist downloader package name", "type": "action", "apkType": "action", "desc": "Package name of your installed external downloader app"},
      {"key": "revanced_override_video_download_button", "label": "Override video download button", "type": "toggle", "def": false, "desc": "Native video download button opens your external downloader", "summaryOff": "Native video download button opens the native in-app downloader", "restart": true},
      {"key": "revanced_external_downloader_package_name_video_dialog", "label": "Video downloader package name", "type": "action", "apkType": "action", "desc": "Package name of your installed external downloader app"},
      {"key": "revanced_override_video_download_button_queue_manager", "label": "Queue manager", "type": "toggle", "def": false, "desc": "Native video download button opens the queue manager", "summaryOff": "Native video download button opens your external downloader", "restart": true, "enabledBy": "revanced_override_video_download_button"},
      {"key": "revanced_feed_download_flyout_button", "label": "Show download in video menus", "type": "toggle", "def": true, "desc": "Adds a download item to the menus of videos in the feed that have none, such as videos that YouTube only lets Premium members download"},
      {"key": "revanced_native_downloads", "label": "Native downloads", "type": "toggle", "def": true, "desc": "Save videos and playlists using YouTube downloads. Disable to use the configured downloader"},
      {"key": "revanced_download_force_4k", "label": "Force 4K download availability", "type": "toggle", "def": false, "desc": "Offers 1440p and 4K downloads even if YouTube decides this device cannot play them. Such videos may play without video inside YouTube, but can be exported to your device", "enabledBy": "revanced_native_downloads"},
      {"key": "revanced_in_app_downloader", "label": "Built-in downloader", "type": "toggle", "def": false, "desc": "Video download buttons download with the built-in downloader and save to Movies/RVX\n\nThe quality picker is shown for every download", "summaryOff": "Video download buttons use your external downloader"},
      {"key": "revanced_offline_use_youtube_player", "label": "Play downloads in YouTube's player", "type": "toggle", "def": true, "desc": "Downloads open on the video page of YouTube, with comments, SponsorBlock and player buttons. Needs an internet connection, otherwise the built-in player opens", "summaryOff": "Downloads open in the built-in player", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_double_tap_seek_backward", "label": "Double-tap to seek backward", "type": "range", "def": 0, "min": 0, "max": 120, "unit": "", "step": 1, "desc": "", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_double_tap_seek_forward", "label": "Double-tap to seek forward", "type": "range", "def": 0, "min": 0, "max": 120, "unit": "", "step": 1, "desc": "", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_codec_h264", "label": "H.264 video", "type": "toggle", "def": true, "desc": "H.264 (MP4) qualities are offered", "summaryOff": "H.264 qualities are hidden", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_codec_vp9", "label": "VP9 video", "type": "toggle", "def": true, "desc": "VP9 (WebM) qualities are offered", "summaryOff": "VP9 qualities are hidden", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_codec_av1", "label": "AV1 video", "type": "toggle", "def": true, "desc": "AV1 (MP4) qualities are offered", "summaryOff": "AV1 qualities are hidden", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_audio_opus", "label": "Opus audio", "type": "toggle", "def": true, "desc": "Audio-only Opus downloads are offered", "summaryOff": "Audio-only Opus downloads are hidden", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_audio_aac", "label": "M4A audio", "type": "toggle", "def": true, "desc": "Audio-only M4A (AAC) downloads are offered", "summaryOff": "Audio-only M4A downloads are hidden", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_min_height", "label": "Lowest quality", "type": "range", "def": 144, "min": 144, "max": 4320, "unit": "", "step": 1, "desc": "", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_max_height", "label": "Highest quality", "type": "range", "def": 4320, "min": 144, "max": 4320, "unit": "", "step": 1, "desc": "", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_show_format_ids", "label": "Show format IDs", "type": "toggle", "def": false, "desc": "Format IDs are hidden", "summaryOn": "The quality picker shows the format ID of each stream", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_show_option_icons", "label": "Show download option icons", "type": "toggle", "def": false, "desc": "Show icons beside the options of the built-in downloader: subtitles, SponsorBlock and audio language", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_video_folder", "label": "Video folder", "type": "text", "def": "RVX/Video", "desc": "Folder inside Movies for downloaded videos", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_audio_folder", "label": "Audio folder", "type": "text", "def": "RVX/Audio", "desc": "Folder inside Music for downloaded audio", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_thumbnail_folder", "label": "Thumbnail folder", "type": "text", "def": "RVX/Thumbnails", "desc": "Folder inside Pictures for saved thumbnails", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_save_thumbnail", "label": "Save thumbnail with downloads", "type": "toggle", "def": false, "desc": "Only the downloaded video or audio is saved", "summaryOn": "Every download also saves the thumbnail of the video to the thumbnail folder", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_offline_file_name_video_id", "label": "Include video ID in file names", "type": "toggle", "def": true, "desc": "Files are named like Title [videoId]", "summaryOff": "Files are named like Title. A number is added when that name is taken", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_mark_downloads_as_watched", "label": "Mark downloads as watched", "type": "toggle", "def": false, "desc": "Downloaded videos are not added to your watch history", "summaryOn": "A video is added to your YouTube watch history when its download is saved. Not done when signed out, in incognito mode, in Ghost mode or while watch history is blocked", "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_replace_downloads_page", "label": "Replace Downloads page", "type": "toggle", "def": false, "desc": "YouTube's Downloads page opens the offline library", "summaryOff": "YouTube's Downloads page is shown", "enabledBy": "revanced_in_app_downloader"},
      {"key": "openDownloads", "apkKey": "revanced_open_offline_library", "label": "Open offline library", "type": "action", "apkType": "action", "desc": "Videos downloaded with the built-in downloader"},
      {"key": "revanced_show_offline_library_button", "label": "Downloads button in You tab", "type": "toggle", "def": true, "desc": "A Downloads button next to Settings in the You tab opens the offline library", "summaryOff": "No Downloads button in the You tab", "restart": true, "enabledBy": "revanced_in_app_downloader"},
      {"key": "revanced_override_play_next_in_queue", "label": "Override Play next in queue", "type": "toggle", "def": false, "desc": "Play next in queue opens the RVX queue manager", "summaryOff": "Play next in queue uses YouTube's native queue", "restart": true},
      {"key": "downloadQuality", "label": "Download quality", "type": "select", "def": "720p", "options": ["2160p", "1440p", "1080p", "720p", "480p", "360p", "Audio only"], "desc": ""},
      {"key": "downloadAudioBitrate", "label": "Audio bitrate", "type": "select", "def": "Best", "options": ["Best", "256 kbps", "160 kbps", "128 kbps", "64 kbps"], "desc": ""},
      {"key": "downloadSubtitles", "apkKey": "revanced_offline_subtitles_include", "label": "Include subtitles", "type": "toggle", "def": false, "desc": ""},
      {"key": "downloadCodec", "label": "Preferred codec", "type": "select", "def": "Auto", "options": ["Auto", "H.264", "VP9", "AV1"], "desc": ""},
      {"key": "downloadWifiOnly", "label": "Download on Wi-Fi only", "type": "toggle", "def": false, "desc": ""},
      {"key": "revanced_offline_remaining_time", "label": "Show remaining time", "type": "toggle", "def": false, "desc": ""},
      {"key": "revanced_offline_subtitles_languages", "label": "Subtitle languages", "type": "text", "def": "", "desc": ""},
      {"key": "revanced_offline_subtitles_format", "label": "Subtitle format", "type": "text", "def": "srt", "desc": ""},
      {"key": "revanced_offline_sponsorblock_include", "label": "Include SponsorBlock", "type": "toggle", "def": false, "desc": ""},
      {"key": "revanced_offline_aspect_mode", "label": "Offline player aspect ratio", "type": "text", "def": "FIT", "desc": ""},
      {"key": "revanced_offline_library_sort", "label": "Title", "type": "text", "def": "NEWEST", "desc": ""},
    ]},
    {"id": "general-navigation-bar", "title": "Navigation bar", "icon": "home", "parent": "general", "hideInList": true, "items": [
      {"key": "revanced_swipe_navigation", "label": "Swipe to switch navigation tabs", "type": "toggle", "def": false, "desc": "Swipe left or right anywhere on the screen to switch between visible navigation items, including custom tabs", "restart": true},
      {"key": "revanced_navigation_bar_order_dialog", "label": "Navigation bar items", "type": "action", "apkType": "action", "desc": "Tap items to show or hide them. Drag to reorder. Changes apply after restarting"},
      {"key": "revanced_enable_narrow_navigation_buttons", "label": "Enable narrow navigation buttons", "type": "toggle", "def": false, "desc": "Spacing between navigation buttons is narrow. Not available with the glass navigation bar, which has its own button spacing", "summaryOff": "Spacing between navigation buttons is normal. Not available with the glass navigation bar, which has its own button spacing", "restart": true},
      {"key": "revanced_navigation_bar_glass", "label": "Enable glass navigation bar", "type": "toggle", "def": false, "desc": "Shows the navigation bar as a floating, rounded, translucent capsule. Not available with the Opaque navigation bar style", "restart": true},
      {"key": "revanced_navigation_bar_glass_opacity", "label": "Glass opacity", "type": "range", "def": 20, "min": 0, "max": 100, "unit": "%", "step": 1, "sliderDialog": true, "desc": "Adjust the transparency level of the glass navigation bar (0 is transparent, 100 is opaque)", "restart": true},
      {"key": "revanced_navigation_bar_glass_round", "label": "Round glass navigation bar", "type": "toggle", "def": true, "desc": "Gives the glass navigation bar round ends, instead of corners like the glass miniplayer", "restart": true},
      {"key": "revanced_navigation_bar_glass_edge", "label": "Glass navigation bar edge", "type": "toggle", "def": true, "desc": "Draws the light edge around the glass navigation bar", "restart": true},
      {"key": "revanced_navigation_bar_glass_height_dialog", "label": "Glass navigation bar size", "type": "action", "apkType": "action", "desc": "Adjust the height, the width, the button spacing and the minimum bottom spacing of the glass navigation bar, with a preview. Buttons that do not fit in the width of the screen are hidden"},
      {"key": "navAnimations", "apkKey": "revanced_navigation_bar_animations", "label": "Enable navigation bar animations", "type": "toggle", "def": false, "desc": "Animates transitions when switching between tabs", "restart": true},
      {"key": "navLabels", "label": "Navigation labels", "type": "toggle", "def": true, "desc": "Inverse of APK revanced_hide_navigation_label (default false)", "apkKey": "revanced_hide_navigation_label"},
      {"type": "head", "label": "Experimental flags"},
      {"key": "revanced_disable_icon_only_navigation_buttons", "label": "Disable navigation buttons without labels", "type": "toggle", "def": true, "desc": "Shows the navigation buttons with labels, if YouTube sends them without labels", "restart": true},
      {"key": "revanced_disable_toolbar_navigation_tabs", "label": "Disable toolbar navigation tabs", "type": "toggle", "def": true, "desc": "Shows Subscriptions in the navigation bar, if YouTube moves it to a tab at the top of Home", "restart": true},
      {"key": "revanced_disable_auto_hide_navigation_bar", "label": "Disable auto-hiding navigation bar", "type": "toggle", "def": false, "desc": "Keeps the navigation bar visible while scrolling", "restart": true},
      {"key": "revanced_hide_navigation_bar", "label": "Hide navigation bar", "type": "toggle", "def": false, "desc": "Navigation bar is hidden", "summaryOff": "Navigation bar is shown", "restart": true},
      {"key": "revanced_navigation_bar_style", "label": "Navigation bar style", "type": "select", "def": "Default", "options": ["Default", "Translucent", "Transparent", "Opaque"], "optionValues": ["DEFAULT", "TRANSLUCENT", "TRANSPARENT", "OPAQUE"], "apkDefault": "DEFAULT", "desc": "", "restart": true},
      {"key": "revanced_hide_status_bar", "label": "Hide status bar", "type": "toggle", "def": false, "desc": "Hides the system status bar. Swipe down from the top edge to show it for a moment", "restart": true},
      {"key": "revanced_fix_status_bar_layout", "label": "Fix status bar covering the top bars", "type": "toggle", "def": true, "desc": "Keeps the layout of the status bar consistent, so it does not cover the top bars and leaves no empty space above the player. Turn this off if the app crashes or the top bars look wrong", "restart": true},
      {"key": "revanced_status_bar_translucency", "label": "Status bar translucency", "type": "select", "def": "Default", "options": ["Default", "Opaque", "Transparent"], "optionValues": ["DEFAULT", "OPAQUE", "TRANSPARENT"], "apkDefault": "DEFAULT", "desc": "", "restart": true},
      {"key": "revanced_hide_navigation_home_button", "label": "Hide Home button", "type": "toggle", "def": false, "desc": "Home button is hidden", "restart": true},
      {"key": "hideShortsButton", "apkKey": "revanced_hide_navigation_shorts_button", "label": "Hide Shorts button", "type": "toggle", "def": false, "desc": "Shorts button is hidden", "restart": true},
      {"key": "hideCreateButton", "apkKey": "revanced_hide_navigation_create_button", "label": "Hide Create button", "type": "toggle", "def": false, "desc": "Create button is hidden", "restart": true},
      {"key": "revanced_hide_navigation_subscriptions_button", "label": "Hide Subscriptions button", "type": "toggle", "def": false, "desc": "Subscriptions button is hidden", "restart": true},
      {"key": "revanced_hide_navigation_notifications_button", "label": "Hide Notifications button", "type": "toggle", "def": false, "desc": "Notifications button is hidden", "restart": true, "enabledBy": "revanced_switch_create_with_notifications_button"},
      {"key": "revanced_hide_navigation_library_button", "label": "Hide Library button", "type": "toggle", "def": false, "desc": "Library button is hidden", "restart": true},
      {"key": "revanced_hide_navigation_explore_button", "label": "Hide navigation explore button", "type": "toggle", "def": false, "desc": "", "restart": true},
      {"key": "revanced_show_search_button", "label": "Show Search", "type": "toggle", "def": false, "desc": "", "restart": true},
      {"key": "revanced_show_watch_later_button", "label": "Show watch later button", "type": "toggle", "def": false, "desc": "", "restart": true},
      {"key": "revanced_switch_create_with_notifications_button", "label": "Swap Create and Notifications buttons", "type": "toggle", "def": true, "desc": "Swaps the positions of the Create button with the Notifications button by spoofing device information\n\n• The device may need to be rebooted for a change of this setting to take effect\n• Disabling this setting loads more ads from the server side\n• You should disable this setting to make video ads visible", "restart": true},
      {"key": "revanced_navigation_bar_order", "label": "Navigation bar order value", "type": "text", "def": "", "desc": "The saved order of the navigation bar items, as a comma-separated list. Navigation bar items edits it", "restart": true},
      {"key": "revanced_navigation_bar_glass_height", "label": "Height", "type": "range", "def": 100, "min": 60, "max": 160, "unit": "%", "step": 5, "desc": "", "restart": true},
      {"key": "revanced_navigation_bar_glass_width", "label": "Maximum width", "type": "range", "def": 100, "min": 50, "max": 100, "unit": "%", "step": 5, "desc": "", "restart": true},
      {"key": "revanced_navigation_bar_glass_button_spacing", "label": "Button spacing", "type": "range", "def": 48, "min": 8, "max": 96, "unit": "dp", "step": 4, "desc": "", "restart": true},
      {"key": "revanced_navigation_bar_glass_bottom_spacing", "label": "Bottom spacing", "type": "range", "def": 14, "min": 0, "max": 96, "unit": "dp", "step": 2, "desc": "", "restart": true},
    ]},
    {"id": "feed-carousel-shelf", "title": "Carousel shelf", "icon": "home", "parent": "feed", "hideInList": true, "items": [
      {"key": "revanced_hide_carousel_shelf_home", "label": "Hide in Home feed and related videos", "type": "toggle", "def": false, "desc": "Hidden in Home feed and related videos", "summaryOff": "Shown in Home feed and related videos"},
      {"key": "revanced_hide_carousel_shelf_subscriptions", "label": "Hide in Subscriptions feed", "type": "toggle", "def": false, "desc": "Hidden in Subscriptions feed", "summaryOff": "Shown in Subscriptions feed"},
      {"key": "revanced_hide_carousel_shelf_search", "label": "Hide in search results", "type": "toggle", "def": false, "desc": "Hidden in search results", "summaryOff": "Shown in search results"},
      {"key": "revanced_hide_carousel_shelf_about", "label": "About carousel shelf", "type": "action", "apkType": "note", "desc": "Examples of carousel shelves:\n\nBreaking news, Continue watching, Explore more channels, For You, Listen again, Most relevant, Shopping, Watch it again"},
    ]},
    {"id": "feed-category-bar", "title": "Category bar", "icon": "sliders", "parent": "feed", "hideInList": true, "items": [
      {"key": "revanced_hide_category_bar_in_comments", "label": "Hide in comments", "type": "toggle", "def": false, "desc": "Hidden in comments", "summaryOff": "Shown in comments", "restart": true},
      {"key": "revanced_hide_category_bar_in_feed", "label": "Hide in feeds", "type": "toggle", "def": false, "desc": "Hidden in feeds", "summaryOff": "Shown in feeds", "restart": true},
      {"key": "revanced_hide_category_bar_in_related_videos", "label": "Hide in related videos", "type": "toggle", "def": false, "desc": "Hidden in related videos", "summaryOff": "Shown in related videos", "restart": true},
      {"key": "revanced_hide_category_bar_in_playlist", "label": "Hide in playlist", "type": "toggle", "def": false, "desc": "Hidden in playlist", "summaryOff": "Shown in playlist"},
      {"key": "revanced_hide_category_bar_in_search", "label": "Hide in search results", "type": "toggle", "def": false, "desc": "Hidden in search results", "summaryOff": "Shown in search results", "restart": true},
      {"key": "revanced_hide_category_bar_in_history", "label": "Hide in watch history", "type": "toggle", "def": false, "desc": "Hidden in watch history", "summaryOff": "Shown in watch history"},
    ]},
    {"id": "feed-channel-page", "title": "Channel page", "icon": "user", "parent": "feed", "hideInList": true, "items": [
      {"key": "revanced_hide_channel_tab", "label": "Enable channel tab filter", "type": "toggle", "def": false, "desc": "Channel tab filter is enabled", "summaryOff": "Channel tab filter is disabled"},
      {"key": "revanced_hide_channel_tab_filter_strings", "label": "Channel tab filter", "type": "text", "def": "", "multiline": true, "showValue": false, "desc": "List of channel tab names to filter, separated by new lines", "restart": true, "enabledBy": "revanced_hide_channel_tab"},
      {"key": "revanced_hide_community_button", "label": "Hide Community button", "type": "toggle", "def": true, "desc": "Community button is hidden", "summaryOff": "Community button is shown"},
      {"key": "revanced_hide_join_button_in_channel_page", "label": "Hide Join button", "type": "toggle", "def": false, "desc": "Join button is hidden", "summaryOff": "Join button is shown"},
      {"key": "revanced_hide_links_preview", "label": "Hide links preview", "type": "toggle", "def": true, "desc": "Links preview is hidden", "summaryOff": "Links preview is shown"},
      {"key": "revanced_hide_members_shelf", "label": "Hide members shelf", "type": "toggle", "def": true, "desc": "Members shelf is hidden", "summaryOff": "Members shelf is shown"},
      {"key": "revanced_hide_store_button", "label": "Hide Store button", "type": "toggle", "def": true, "desc": "Store button is hidden", "summaryOff": "Store button is shown"},
      {"key": "revanced_hide_subscribe_button_in_channel_page", "label": "Hide Subscribe button", "type": "toggle", "def": false, "desc": "Subscribe button is hidden", "summaryOff": "Subscribe button is shown"},
    ]},
    {"id": "feed-community-posts", "title": "Community posts", "icon": "comment", "parent": "feed", "hideInList": true, "items": [
      {"key": "revanced_hide_community_posts_channel", "label": "Hide in channel page", "type": "toggle", "def": false, "desc": "Hidden in channel page", "summaryOff": "Shown in channel page"},
      {"key": "revanced_hide_community_posts_home_related_videos", "label": "Hide in Home feed and related videos", "type": "toggle", "def": true, "desc": "Hidden in Home feed and related videos", "summaryOff": "Shown in Home feed and related videos"},
      {"key": "revanced_hide_community_posts_subscriptions", "label": "Hide in Subscriptions feed", "type": "toggle", "def": false, "desc": "Hidden in Subscriptions feed", "summaryOff": "Shown in Subscriptions feed"},
    ]},
    {"id": "feed-video-filter", "title": "Video filter", "icon": "eyeOff", "parent": "feed", "hideInList": true, "items": [
      {"type": "head", "label": "Keyword filter"},
      {"key": "revanced_hide_keyword_content_home", "label": "Hide Home videos by keywords", "type": "toggle", "def": false, "desc": "Videos in Home feed are filtered", "summaryOff": "Videos in Home feed are not filtered"},
      {"key": "revanced_hide_keyword_content_search", "label": "Hide search results by keywords", "type": "toggle", "def": false, "desc": "Search results are filtered", "summaryOff": "Search results are not filtered"},
      {"key": "revanced_hide_keyword_content_subscriptions", "label": "Hide Subscriptions videos by keywords", "type": "toggle", "def": false, "desc": "Videos in Subscriptions feed are filtered", "summaryOff": "Videos in Subscriptions feed are not filtered"},
      {"key": "revanced_hide_keyword_content_comments", "label": "Hide comments by keywords", "type": "toggle", "def": false, "desc": "Comments are filtered", "summaryOff": "Comments are not filtered"},
      {"key": "revanced_hide_keyword_content_phrases", "label": "Keywords to hide", "type": "text", "def": "", "multiline": true, "showValue": false, "desc": "Enter keywords and phrases to hide, separated by new lines\n\nKeywords can be any text shown in video titles. @UserName keyword hides all content from specific creators"},
      {"key": "revanced_hide_keyword_content_use_and_operator", "label": "Use 'AND' operator ('&')", "type": "toggle", "def": false, "desc": "'AND' operator ('&') is enabled.\n\nWhen \"Blue\" & \"Red\" is used as a keyword, keywords containing both Blue and Red will be filtered", "summaryOff": "'AND' operator ('&') is disabled.\n\nWhen \"Blue\" & \"Red\" is used as a keyword, keywords containing \"Blue\" & \"Red\" will be filtered", "restart": true},
      {"key": "revanced_hide_keyword_content_about", "label": "About keyword filtering", "type": "action", "apkType": "note", "desc": "Home / Subscriptions / Search / Comments are filtered to hide content that matches keyword phrases\n\nLimitations:\n• Some Shorts cannot be hidden by channel name\n• Some UI components may not be hidden"},
      {"key": "revanced_hide_keyword_content_about_whole_words", "label": "Match whole words", "type": "action", "apkType": "note", "desc": "Surrounding a keyword / phrase with double-quotes will prevent partial matches of video titles and channel names.\n\nFor example,\n\"ai\" will hide the video: How does AI work?\nbut will not hide: What does fair use mean?"},
      {"type": "head", "label": "View count filter"},
      {"key": "revanced_hide_video_by_view_counts_home", "label": "Hide Home videos by views", "type": "toggle", "def": false, "desc": "Videos in Home feed are filtered", "summaryOff": "Videos in Home feed are not filtered"},
      {"key": "revanced_hide_video_by_view_counts_search", "label": "Hide search results by views", "type": "toggle", "def": false, "desc": "Search results are filtered", "summaryOff": "Search results are not filtered"},
      {"key": "revanced_hide_video_by_view_counts_subscriptions", "label": "Hide Subscriptions videos by views", "type": "toggle", "def": false, "desc": "Videos in Subscriptions feed are filtered", "summaryOff": "Videos in Subscriptions feed are not filtered"},
      {"key": "revanced_hide_video_view_counts_less_than", "label": "Less than views", "type": "range", "def": 1000, "min": 0, "max": 1000000000000, "unit": "", "step": 1000, "logarithmic": true, "desc": "Videos with views less than this number will be hidden"},
      {"key": "revanced_hide_video_view_counts_greater_than", "label": "Greater than views", "type": "range", "def": 1000000000000, "min": 0, "max": 1000000000000, "unit": "", "step": 1000, "logarithmic": true, "desc": "Videos with views greater than this number will be hidden"},
      {"key": "revanced_hide_video_view_counts_multiplier", "label": "View keys", "type": "text", "def": "K -> 1 000\nM -> 1 000 000\nB -> 1 000 000 000\nviews -> views", "multiline": true, "showValue": false, "desc": "Specify your language template for the number of views shown under each video in the user interface. Each key (a letter/word in your language) -> value (meaning of the key) must be on a new line. Keys go before \"->\" sign. If you change the app or system language you need to reset this setting\n\nExamples:\nEnglish: 10K views = K -> 1000, views -> views\nSpanish: 10 K vistas = K -> 1000, vistas -> views", "restart": true},
      {"key": "revanced_hide_video_by_view_counts_about", "label": "About view count filtering", "type": "action", "apkType": "note", "desc": "Home / Subscriptions / Search results are filtered to hide videos with views less or greater than a specified number\n\nLimitations:\n• Live streams or Shorts cannot be hidden\n• Videos with 0 views are not filtered"},
    ]},
    {"id": "player-action-buttons", "title": "Action buttons", "icon": "like", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_video_action_bar_layout", "label": "Video action bar layout", "type": "select", "def": "Default", "options": ["Default", "Classic One-Row", "Classic Two-Rows", "Minimal"], "optionValues": ["DEFAULT", "CLASSIC", "CLASSIC_TWO_ROWS", "MINIMAL"], "apkDefault": "DEFAULT", "desc": "", "restart": true},
      {"key": "revanced_hide_action_bar", "label": "Hide action bar", "type": "toggle", "def": false, "desc": "Action bar is hidden", "summaryOff": "Action bar is shown", "restart": true},
      {"key": "revanced_hide_like_dislike_button", "label": "Hide segmented Like and Dislike button", "type": "toggle", "def": false, "desc": "Segmented Like and Dislike button is hidden", "summaryOff": "Segmented Like and Dislike button is shown", "restart": true},
      {"key": "revanced_disable_like_dislike_glow", "label": "Disable Like and Dislike buttons glow", "type": "toggle", "def": false, "desc": "Like and Dislike buttons will not glow when mentioned", "summaryOff": "Like and Dislike buttons will glow when mentioned"},
      {"key": "hideLikeButton", "apkKey": "revanced_hide_like_button", "label": "Hide Like button", "type": "toggle", "def": false, "desc": "Like button is hidden", "summaryOff": "Like button is shown", "restart": true},
      {"key": "hideDislikeButton", "apkKey": "revanced_hide_dislike_button", "label": "Hide Dislike button", "type": "toggle", "def": false, "desc": "Dislike button is hidden", "summaryOff": "Dislike button is shown", "restart": true},
      {"key": "hideShareButton", "apkKey": "revanced_hide_share_button", "label": "Hide Share button", "type": "toggle", "def": false, "desc": "Share button is hidden", "summaryOff": "Share button is shown", "restart": true},
      {"key": "hideSaveButton", "apkKey": "revanced_hide_playlist_button", "label": "Hide Save button", "type": "toggle", "def": false, "desc": "Save button is hidden", "summaryOff": "Save button is shown", "restart": true},
      {"key": "revanced_hide_remix_button", "label": "Hide Remix button", "type": "toggle", "def": false, "desc": "Remix button is hidden", "summaryOff": "Remix button is shown", "restart": true},
      {"key": "hideDownloadButton", "apkKey": "revanced_hide_download_button", "label": "Hide Download button", "type": "toggle", "def": false, "desc": "Download button is hidden", "summaryOff": "Download button is shown", "restart": true},
      {"key": "revanced_hide_comments_button", "label": "Hide Comments button", "type": "toggle", "def": false, "desc": "Comments button is hidden", "summaryOff": "Comments button is shown", "restart": true},
      {"key": "revanced_hide_connect_button", "label": "Hide Connect button", "type": "toggle", "def": false, "desc": "Connect button is hidden", "summaryOff": "Connect button is shown", "restart": true},
      {"key": "revanced_hide_stop_ads_button", "label": "Hide Stop ads", "type": "toggle", "def": false, "desc": "Stop ads button is hidden", "summaryOff": "Stop ads button is shown", "restart": true},
      {"key": "revanced_hide_ask_button", "label": "Hide Ask button", "type": "toggle", "def": false, "desc": "Ask button is hidden", "summaryOff": "Ask button is shown", "restart": true},
      {"key": "revanced_hide_hype_button", "label": "Hide Hype button", "type": "toggle", "def": false, "desc": "Hype button is hidden", "summaryOff": "Hype button is shown", "restart": true},
      {"key": "revanced_hide_more_button", "label": "Hide More button", "type": "toggle", "def": false, "desc": "More button is hidden", "summaryOff": "More button is shown", "restart": true},
      {"key": "revanced_hide_promote_button", "label": "Hide Promote", "type": "toggle", "def": false, "desc": "Promote button is hidden", "summaryOff": "Promote button is shown", "restart": true},
      {"key": "revanced_hide_thanks_button", "label": "Hide Thanks button", "type": "toggle", "def": false, "desc": "Thanks button is hidden", "summaryOff": "Thanks button is shown", "restart": true},
      {"key": "revanced_hide_clip_button", "label": "Hide Clip button", "type": "toggle", "def": false, "desc": "Clip button is hidden", "summaryOff": "Clip button is shown", "restart": true},
      {"key": "revanced_hide_report_button", "label": "Hide Report button", "type": "toggle", "def": false, "desc": "Report button is hidden", "summaryOff": "Report button is shown", "restart": true},
      {"key": "revanced_hide_rewards_button", "label": "Hide Rewards button", "type": "toggle", "def": false, "desc": "Rewards button is hidden", "summaryOff": "Rewards button is shown", "restart": true},
      {"key": "revanced_hide_shop_button", "label": "Hide Shop button", "type": "toggle", "def": false, "desc": "Shop button is hidden", "summaryOff": "Shop button is shown", "restart": true},
      {"type": "head", "label": "Experimental flags"},
      {"key": "revanced_hide_action_button_index", "label": "Hide action button by index", "type": "toggle", "def": false, "desc": "Action buttons are hidden by index\n\nInfo:\n• Wrong action buttons may be hidden, or action buttons may not be hidden\n• Hiding action buttons leaves no empty space", "summaryOff": "Action buttons are hidden by identifier filter\n\nInfo:\n• Supported action buttons are removed without leaving empty space", "restart": true},
      {"key": "revanced_remix_button_index", "label": "Remix button index", "type": "select", "def": "3", "options": ["3", "4", "5", "6", "7", "8"], "optionValues": ["3", "4", "5", "6", "7", "8"], "apkDefault": "3", "desc": "", "restart": true, "enabledBy": "revanced_hide_action_button_index"},
    ]},
    {"id": "player-ambient-mode", "title": "Ambient mode", "icon": "sun", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_enhanced_ambient_mode", "label": "Enhanced Ambient mode", "type": "toggle", "def": false, "desc": "Lights the whole watch page and black bars with the video, in place of Ambient mode", "restart": true},
      {"key": "revanced_enhanced_ambient_mode_strength", "label": "Light strength", "type": "range", "def": 100, "min": 10, "max": 100, "unit": "%", "step": 5, "sliderDialog": true, "desc": "How strong the light is on the watch page and the black bars", "enabledBy": "revanced_enhanced_ambient_mode"},
      {"key": "revanced_enhanced_ambient_mode_smoothing", "label": "Light smoothing", "type": "range", "def": 0, "min": 0, "max": 30, "unit": "s", "step": 1, "sliderDialog": true, "desc": "How long the light takes to follow the video. With 0 it follows the video closely", "enabledBy": "revanced_enhanced_ambient_mode"},
      {"key": "revanced_enhanced_ambient_mode_blur", "label": "Light blur", "type": "range", "def": 0, "min": 0, "max": 100, "unit": "%", "step": 5, "sliderDialog": true, "desc": "How much the light next to the video is blurred. With 0 it keeps the shapes of the video", "enabledBy": "revanced_enhanced_ambient_mode"},
      {"key": "revanced_enhanced_ambient_mode_readable_text", "label": "Keep text readable", "type": "toggle", "def": false, "desc": "Dims the light on bright videos so the text on the page stays readable", "enabledBy": "revanced_enhanced_ambient_mode"},
      {"key": "revanced_enhanced_ambient_mode_dim_while_scrolling", "label": "Dim while scrolling", "type": "toggle", "def": true, "desc": "Dims the light while the page is scrolled or touched", "enabledBy": "revanced_enhanced_ambient_mode"},
      {"key": "revanced_enhanced_ambient_mode_dim_duration", "label": "Dim duration", "type": "range", "def": 3, "min": 0, "max": 10, "unit": "s", "step": 1, "sliderDialog": true, "desc": "How long the light stays dim after scrolling stops. With 0 only scrolling dims the light, and it comes back as soon as scrolling stops"},
      {"key": "ambientBypass", "apkKey": "revanced_bypass_ambient_mode_restrictions", "label": "Bypass Ambient mode restrictions", "type": "toggle", "def": false, "desc": "Ambient mode is enabled in battery saver mode", "summaryOff": "Ambient mode is disabled in battery saver mode"},
      {"key": "revanced_disable_ambient_mode", "label": "Disable Ambient mode", "type": "toggle", "def": false, "desc": "Ambient mode is disabled", "summaryOff": "Ambient mode is enabled", "restart": true},
      {"key": "revanced_disable_ambient_mode_in_fullscreen", "label": "Disable Ambient mode in fullscreen", "type": "toggle", "def": false, "desc": "Ambient mode is disabled in fullscreen", "summaryOff": "Ambient mode is enabled in fullscreen", "restart": true},
    ]},
    {"id": "player-captions", "title": "Captions", "icon": "caption", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_secondary_caption_language_dialog", "label": "Secondary caption language", "type": "action", "apkType": "action", "desc": ""},
      {"key": "captionSizePct", "apkKey": "revanced_caption_scale", "label": "Caption size", "type": "range", "def": 100, "min": 30, "max": 150, "unit": "%", "step": 5, "sliderDialog": true, "desc": "Applies to single-language and bilingual captions", "restart": true},
      {"key": "captionStableBlocks", "apkKey": "revanced_stable_caption_blocks", "label": "Stable caption blocks", "type": "toggle", "def": false, "desc": "Group single-language automatic captions into stable, readable blocks. Bilingual captions always use blocks. Some words may appear before they are spoken", "restart": true},
      {"key": "captionsDefaultOn", "label": "Captions on by default", "type": "toggle", "def": false, "desc": ""},
      {"key": "captionLanguage", "label": "Preferred language", "type": "select", "def": "Auto", "options": ["Auto", "English", "Bangla", "Hindi", "Arabic"], "desc": ""},
      {"key": "captionSecondary", "label": "Secondary language (bilingual)", "type": "select", "def": "Off", "options": ["Off", "English", "Bangla", "Hindi", "Arabic"], "desc": ""},
      {"key": "captionAutoTranslate", "label": "Auto-translate to", "type": "select", "def": "Off", "options": ["Off", "English", "Bangla", "Hindi", "Arabic"], "desc": ""},
      {"key": "captionDelayMs", "label": "Caption delay", "type": "range", "def": 0, "min": -5000, "max": 5000, "unit": " ms", "desc": ""},
      {"key": "forcedCaptionsOff", "label": "Disable forced captions", "type": "toggle", "def": false, "desc": ""},
      {"key": "revanced_preferred_caption_language", "label": "Preferred caption language", "type": "text", "def": "off", "desc": "Selects provider subtitles first, then automatically translates to the preferred language", "restart": true},
      {"key": "revanced_secondary_caption_language", "label": "Secondary caption language", "type": "text", "def": "off", "desc": "Shows a second language with the captions, and adds a Bilingual captions toggle to the captions menu", "restart": true},
    ]},
    {"id": "player-casting", "title": "Casting", "icon": "cast", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_restore_old_cast_behavior", "label": "Keep the Cast session connected", "type": "toggle", "def": false, "desc": "Keep the Cast session connected when selecting another video or closing the player", "restart": true},
      {"key": "castingAdFree", "apkKey": "revanced_cast_ad_free_cast_menu", "label": "Show Cast devices without ads in the Cast menu", "type": "toggle", "def": true, "desc": "Lists devices a second time as (no ads). Choosing one plays the video through this phone. Requires YouTube 21.23 or newer. Live streams are not supported", "restart": true},
      {"key": "revanced_cast_ad_free_quality", "label": "Video quality", "type": "select", "def": "1080p", "options": ["480p", "720p", "1080p", "1440p", "2160p"], "optionValues": ["P480", "P720", "P1080", "P1440", "P2160"], "apkDefault": "P1080", "desc": "Highest quality sent to the Cast device. It plays lower qualities when the network is slow", "enabledBy": "revanced_cast_ad_free_cast_menu"},
      {"key": "revanced_cast_ad_free_codecs", "label": "Video codecs", "type": "select", "def": "H.264 and VP9", "options": ["H.264 (all devices, up to 1080p)", "H.264 and VP9", "H.264, VP9 and AV1"], "optionValues": ["H264", "VP9", "AV1"], "apkDefault": "VP9", "desc": "Newer codecs give better quality and higher resolutions, but older Cast devices may not play them", "enabledBy": "revanced_cast_ad_free_cast_menu"},
    ]},
    {"id": "player-channel-bar", "title": "Channel bar", "icon": "user", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_hide_join_button", "label": "Hide Join button", "type": "toggle", "def": true, "desc": "Join button is hidden", "summaryOff": "Join button is shown"},
      {"key": "revanced_hide_start_trial_button", "label": "Hide Start trial button", "type": "toggle", "def": true, "desc": "Start trial button is hidden", "summaryOff": "Start trial button is shown"},
      {"key": "revanced_hide_get_premium_button", "label": "Hide 'Get Premium' button", "type": "toggle", "def": false, "desc": ""},
    ]},
    {"id": "player-comments", "title": "Comments", "icon": "comment", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_hide_comments_carousel", "label": "Enable comments carousel filter", "type": "toggle", "def": false, "desc": ""},
      {"key": "revanced_hide_comments_carousel_filter_strings", "label": "Comments carousel filter", "type": "text", "def": "", "multiline": true, "showValue": false, "desc": "Enter the comments carousel names to filter by, separated by new lines", "restart": true, "enabledBy": "revanced_hide_comments_carousel"},
      {"key": "revanced_hide_comments_carousel_filter_type", "label": "Comments carousel filter type", "type": "toggle", "def": true, "desc": "Filter if contains.\n\nEnter community to hide every carousel whose title contains that text. Matching is case-sensitive. Wildcards are not needed", "summaryOff": "Filter if matches.\n\nEnter the full carousel title to hide it", "restart": true, "enabledBy": "revanced_hide_comments_carousel"},
      {"key": "revanced_enable_comments_scroll_top", "label": "Enable scroll to top in comments", "type": "toggle", "def": true, "desc": "Clicking on the comment panel title ('Comments') scrolls to the top\n\nLimitations: Does not apply to comment replies", "summaryOn": "Clicking on the comment panel title ('Comments') scrolls to the top\n\nLimitations:\n• Does not apply to comment replies\n• In 'Timed', clicking the comment panel title ('Comments') scrolls to the bottom", "summaryOff": "Clicking on the comment panel title ('Comments') does nothing", "restart": true},
      {"key": "revanced_hide_ai_chat_summary", "label": "Hide AI chat summary", "type": "toggle", "def": false, "desc": "AI chat summary is hidden", "summaryOff": "AI chat summary is shown"},
      {"key": "revanced_hide_ai_comments_summary", "label": "Hide AI comments summary", "type": "toggle", "def": false, "desc": "AI comments summary is hidden", "summaryOff": "AI comments summary is shown"},
      {"key": "revanced_hide_channel_guidelines", "label": "Hide channel guidelines", "type": "toggle", "def": true, "desc": "Channel guidelines are hidden", "summaryOff": "Channel guidelines are shown"},
      {"key": "revanced_hide_comments_by_members", "label": "Hide Comments by members banner", "type": "toggle", "def": false, "desc": "Comments by members banner is hidden", "summaryOff": "Comments by members banner is shown"},
      {"key": "hideComments", "apkKey": "revanced_hide_comments_section", "label": "Hide Comments section", "type": "toggle", "def": false, "desc": "Comments section is hidden", "summaryOff": "Comments section is shown"},
      {"key": "revanced_hide_comments_section_in_home_feed", "label": "Hide Comments section in Home feed", "type": "toggle", "def": false, "desc": "Comments section is hidden in Home feed", "summaryOff": "Comments section is shown in Home feed"},
      {"key": "revanced_hide_comments_create_a_short_button", "label": "Hide Create a Short button", "type": "toggle", "def": false, "desc": "Create a Short button is hidden"},
      {"key": "revanced_hide_comments_emoji_and_timestamp_buttons", "label": "Hide emoji and timestamp buttons", "type": "toggle", "def": false, "desc": "Emoji and timestamp buttons are hidden", "summaryOff": "Emoji and timestamp buttons are shown"},
      {"key": "revanced_hide_comments_gifs_and_images", "label": "Hide GIFs and images in comments", "type": "toggle", "def": false, "desc": "GIFs and images in comments and replies are hidden", "summaryOff": "GIFs and images in comments and replies are shown"},
      {"key": "revanced_hide_comments_highlighted_search_links", "label": "Hide highlighted search links", "type": "toggle", "def": false, "desc": "Highlighted search links are hidden\n\nLimitation: Some highlighted search links that do not have a default text style may not be hidden", "summaryOff": "Highlighted search links are shown", "restart": true},
      {"key": "revanced_hide_comments_information_button", "label": "Hide information button", "type": "toggle", "def": false, "desc": "Hides the Information button in the comments panel", "summaryOn": "Information button is hidden", "summaryOff": "Information button is shown", "restart": true},
      {"key": "revanced_hide_live_chat_messages", "label": "Hide live chat messages", "type": "toggle", "def": false, "desc": "Live chat messages are hidden\n\nThis setting applies to Shorts live streams too", "summaryOff": "Live chat messages are shown"},
      {"key": "hideCommentsPreview", "apkKey": "revanced_hide_preview_comment", "label": "Hide preview comment", "type": "toggle", "def": false, "desc": "Preview comment is hidden", "summaryOff": "Preview comment is shown"},
      {"key": "revanced_hide_preview_comment_type", "label": "Hide preview comment type", "type": "toggle", "def": false, "desc": "Size of the comments section is unchanged, making it possible to open live chat replay", "summaryOff": "Size of the comments section is changed, making it impossible to open live chat replay", "enabledBy": "revanced_hide_preview_comment"},
      {"key": "revanced_hide_comments_thanks_button", "label": "Hide Thanks button", "type": "toggle", "def": false, "desc": "Thanks button is hidden", "summaryOff": "Thanks button is shown", "restart": true},
      {"key": "revanced_sanitize_comments_category_bar", "label": "Sanitize category bar", "type": "toggle", "def": false, "desc": "Category buttons except 'Top' and 'Newest' are hidden in the comment category bar", "summaryOff": "Category buttons are shown in the comment category bar"},
    ]},
    {"id": "player-fullscreen", "title": "Fullscreen", "icon": "full", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_disable_engagement_panel", "label": "Disable engagement panel", "type": "toggle", "def": false, "desc": "Engagement panel is disabled", "summaryOff": "Engagement panel is enabled", "restart": true},
      {"key": "revanced_open_videos_fullscreen", "label": "Open videos in fullscreen mode", "type": "select", "def": "Disabled", "options": ["Disabled", "Portrait", "Landscape"], "optionValues": ["DISABLED", "PORTRAIT", "LANDSCAPE"], "apkDefault": "DISABLED", "desc": ""},
      {"key": "revanced_exit_fullscreen", "label": "Exit fullscreen mode at end of video", "type": "select", "def": "Disabled", "options": ["Disabled", "Portrait", "Landscape", "Portrait and landscape"], "optionValues": ["DISABLED", "PORTRAIT", "LANDSCAPE", "PORTRAIT_LANDSCAPE"], "apkDefault": "DISABLED", "desc": ""},
      {"key": "revanced_show_video_title_section", "label": "Show video title section", "type": "toggle", "def": true, "desc": "Shows the video title section in fullscreen\n\nLimitation: Video title disappears when clicked", "restart": true, "enabledBy": "revanced_disable_engagement_panel"},
      {"key": "revanced_hide_autoplay_preview", "label": "Hide autoplay preview container", "type": "toggle", "def": false, "desc": "Autoplay preview container is hidden", "summaryOff": "Autoplay preview container is shown", "restart": true},
      {"key": "revanced_hide_related_videos_overlay", "label": "Hide related videos overlay", "type": "toggle", "def": false, "desc": "More videos section in quick actions container and related videos overlay are hidden", "summaryOff": "More videos section in quick actions container and related videos overlay are shown", "restart": true},
      {"type": "head", "label": "Quick actions"},
      {"key": "revanced_hide_quick_actions", "label": "Hide quick actions container", "type": "toggle", "def": false, "desc": "Quick actions container is hidden", "summaryOff": "Quick actions container is shown", "restart": true},
      {"key": "revanced_quick_actions_top_margin", "label": "Quick actions top margin", "type": "range", "def": 0, "min": 0, "max": 32, "unit": "dp", "step": 1, "desc": "Configure the spacing from the seekbar to the quick action container, between 0-32", "restart": true},
      {"type": "head", "label": "Experimental flags"},
      {"key": "revanced_disable_landscape_mode", "label": "Disable landscape mode", "type": "toggle", "def": false, "desc": "Video orientation is portrait mode in fullscreen", "summaryOff": "Video orientation follows device settings in fullscreen", "restart": true},
      {"key": "revanced_enable_compact_controls_overlay", "label": "Enable compact controls overlay", "type": "toggle", "def": false, "desc": "Controls overlay does not fill the fullscreen", "summaryOff": "Controls overlay fills the fullscreen", "restart": true},
    ]},
    {"id": "player-haptic-feedback", "title": "Haptic feedback", "icon": "bolt", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_disable_haptic_feedback_chapters", "label": "Disable chapters haptic feedback", "type": "toggle", "def": false, "desc": "Haptic feedback is disabled", "summaryOff": "Haptic feedback is enabled"},
      {"key": "revanced_disable_haptic_feedback_precise_seeking", "label": "Disable precise seeking haptics", "type": "toggle", "def": false, "desc": "Precise seeking haptics is disabled", "summaryOff": "Precise seeking haptics is enabled"},
      {"key": "revanced_disable_haptic_feedback_tap_and_hold", "label": "Disable tap and hold haptics", "type": "toggle", "def": false, "desc": "Tap and hold haptics is disabled", "summaryOff": "Tap and hold haptics is enabled"},
      {"key": "revanced_disable_haptic_feedback_seek_undo", "label": "Disable seek undo haptic feedback", "type": "toggle", "def": false, "desc": "Haptic feedback is disabled", "summaryOff": "Haptic feedback is enabled"},
      {"key": "revanced_disable_haptic_feedback_zoom", "label": "Disable zoom haptic feedback", "type": "toggle", "def": false, "desc": "Haptic feedback is disabled", "summaryOff": "Haptic feedback is enabled"},
      {"key": "haptics", "label": "Haptic feedback", "type": "toggle", "def": true, "desc": ""},
    ]},
    {"id": "player-live-chat-translation", "title": "Live chat translation", "icon": "globe", "parent": "player", "hideInList": true, "items": [
      {"key": "translateLiveChat", "apkKey": "revanced_live_chat_translate", "label": "Translate live chat", "type": "toggle", "def": false, "desc": "Translates live chat and live chat replay messages once they are on screen"},
      {"key": "revanced_live_chat_translate_language", "label": "Translation language", "type": "select", "def": "App language", "options": ["App language", "한국어", "English", "日本語", "Afrikaans", "Azərbaycan", "Bahasa Melayu", "Basa Jawa", "Basa Sunda", "Bokmål", "Български", "Bosanski", "Català", "Čeština", "Српски", "Cymraeg", "Dansk", "Deutsch", "Eesti", "Ελληνικά", "Español", "Filipino", "Français", "Gaeilge", "Galego", "Hrvatski", "Indonesia", "isiZulu", "Íslenska", "Italiano", "Kiswahili", "Қазақша", "Latviešu", "Lietuvių", "Македонски", "Magyar", "Malti", "Монгол", "Nederlands", "Oʻzbekcha", "Polski", "Português (Brasil)", "Português (Portugal)", "Română", "Shqip", "Slovenčina", "Slovenščina", "Soomaali", "Suomi", "Svenska", "Tiếng Việt", "Türkçe", "Русский", "Українська", "አማርኛ", "বাংলা", "ગુજરાતી", "हिन्दी", "ᐃᓄᒃᑎᑐᑦ", "ქართული", "ភាសាខ្មែរ", "ಕನ್ನಡ", "ລາວ", "മലയാളം", "मराठी", "မြန်မာစာ", "नेपाली", "සිංහල", "தமிழ்", "తెలుగు", "ไทย", "中文 (简体)", "中文 (繁體)", "العربية", "فارسی", "עברית", "پښتو", "اردو"], "optionValues": ["default", "ko", "en", "ja", "af", "az", "ms", "jv", "su", "nb", "bg", "bs", "ca", "cs", "sr", "cy", "da", "de", "et", "el", "es", "fil", "fr", "ga", "gl", "hr", "id", "zu", "is", "it", "sw", "kk", "lv", "lt", "mk", "hu", "mt", "mn", "nl", "uz", "pl", "pt-BR", "pt-PT", "ro", "sq", "sk", "sl", "so", "fi", "sv", "vi", "tr", "ru", "uk", "am", "bn", "gu", "hi", "iu", "ka", "km", "kn", "lo", "ml", "mr", "my", "ne", "si", "ta", "te", "th", "zh-CN", "zh-TW", "ar", "fa", "he", "ps", "ur"], "apkDefault": "default", "desc": "", "enabledBy": "revanced_live_chat_translate"},
      {"key": "revanced_live_chat_translate_exclude", "label": "Excluded languages", "type": "text", "def": "", "showValue": false, "desc": "Comma separated language codes such as id,en. Messages in these languages are not translated", "enabledBy": "revanced_live_chat_translate"},
      {"key": "revanced_live_chat_translate_provider", "label": "Translation provider", "type": "select", "def": "Google Translate", "options": ["Google Translate", "DeepL"], "optionValues": ["GOOGLE", "DEEPL"], "apkDefault": "GOOGLE", "desc": "", "enabledBy": "revanced_live_chat_translate"},
      {"key": "revanced_live_chat_translate_deepl_api_key", "label": "DeepL API key", "type": "text", "def": "", "showValue": false, "desc": "Your DeepL API key. Google Translate is used if DeepL fails, such as when the monthly limit of the key is reached"},
      {"key": "revanced_live_chat_translate_copy_button", "label": "Show copy message button", "type": "toggle", "def": false, "desc": "Adds a small copy button to every chat message", "enabledBy": "revanced_live_chat_translate"},
      {"key": "revanced_live_chat_translate_style", "label": "Translation style", "type": "select", "def": "Original (translated)", "options": ["Translated only", "Original (translated)", "(Translated) original"], "optionValues": ["TRANSLATED_ONLY", "ORIGINAL_AND_TRANSLATED", "TRANSLATED_AND_ORIGINAL"], "apkDefault": "ORIGINAL_AND_TRANSLATED", "desc": "", "enabledBy": "revanced_live_chat_translate"},
      {"key": "revanced_live_chat_translate_bold", "label": "Bold translated text", "type": "toggle", "def": false, "desc": "Shows the translated text in bold", "enabledBy": "revanced_live_chat_translate"},
      {"key": "revanced_live_chat_translate_use_color", "label": "Custom translated text color", "type": "toggle", "def": true, "desc": "Applies a custom color to the translated text", "enabledBy": "revanced_live_chat_translate"},
      {"key": "revanced_live_chat_translate_color", "label": "Translated text color", "type": "color", "def": "#38bdf8", "argb": "#ff38bdf8", "apkDefault": 4281908728, "opacity": false, "desc": "Set the hex color of the translated text"},
      {"key": "revanced_live_chat_translate_max_length", "label": "Maximum message length", "type": "range", "def": 500, "min": 20, "max": 500, "unit": "", "step": 20, "sliderDialog": true, "maxLabel": "No limit", "desc": "Longer messages are shown untranslated", "enabledBy": "revanced_live_chat_translate"},
    ]},
    {"id": "player-miniplayer", "title": "Miniplayer", "icon": "pip", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_disable_resuming_miniplayer", "label": "Disable resuming Miniplayer", "type": "toggle", "def": false, "desc": "Continue watching will not resume on app startup", "summaryOff": "Continue watching will resume on app startup.\n\nInfo:\n• Continue watching is the YouTube Premium feature\n• This setting does not force Continue watching to be enabled", "restart": true},
      {"key": "revanced_miniplayer_type", "label": "Miniplayer type", "type": "select", "def": "Default", "options": ["Disabled", "Default", "Minimal", "Minimal 2"], "optionValues": ["DISABLED", "MODERN_4", "MINIMAL_BAR", "MINIMAL_BAR_2"], "apkDefault": "MODERN_4", "desc": "", "restart": true},
      {"key": "revanced_miniplayer_drag_and_drop", "label": "Enable drag and drop", "type": "toggle", "def": true, "desc": "Drag and drop is enabled\n\nMiniplayer can be dragged to any corner of the screen", "summaryOff": "Drag and drop is disabled", "restart": true},
      {"key": "revanced_miniplayer_horizontal_drag", "label": "Enable horizontal drag gesture", "type": "toggle", "def": true, "desc": "Horizontal drag gesture enabled\n\nMiniplayer can be dragged off-screen to the left or right", "summaryOff": "Horizontal drag gesture disabled", "restart": true},
      {"key": "revanced_miniplayer_disable_horizontal_drag_playback", "label": "Disable playback with horizontal drag", "type": "toggle", "def": true, "desc": "Playback will pause when the miniplayer is dragged off-screen", "summaryOff": "Playback continues when the miniplayer is dragged off-screen", "restart": true},
      {"key": "revanced_miniplayer_disable_horizontal_reposition", "label": "Prevent horizontal drag automatic reposition", "type": "toggle", "def": false, "desc": "Dragging the miniplayer off-screen will preserve its UI state", "summaryOff": "Dragging the miniplayer off-screen uses the original automatic reposition behavior", "restart": true},
      {"key": "revanced_miniplayer_rounded_corners", "label": "Enable rounded corners", "type": "toggle", "def": true, "desc": "Corners are rounded", "summaryOff": "Corners are square", "restart": true},
      {"key": "revanced_miniplayer_glass", "label": "Glass miniplayer", "type": "toggle", "def": true, "desc": "Shows the miniplayer as translucent glass with rounded corners, like the glass navigation bar. Requires the glass navigation bar", "restart": true},
      {"key": "revanced_miniplayer_glass_bottom_spacing", "label": "Glass miniplayer bottom spacing", "type": "range", "def": 2, "min": 0, "max": 96, "unit": "dp", "step": 1, "desc": "Sets the gap below the glass miniplayer", "restart": true},
      {"key": "revanced_miniplayer_hide_title", "label": "Hide title and channel", "type": "toggle", "def": false, "desc": "", "restart": true},
      {"key": "revanced_miniplayer_width_dip", "label": "Initial size", "type": "range", "def": 192, "min": 170, "max": 1000, "unit": "dp", "step": 1, "desc": "Initial on screen size, in pixels", "restart": true},
    ]},
    {"id": "player-player-buttons", "title": "Player buttons", "icon": "play", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_hide_player_autoplay_button", "label": "Hide Autoplay button", "type": "toggle", "def": true, "desc": "Autoplay button is hidden", "summaryOff": "Autoplay button is shown", "restart": true},
      {"key": "revanced_hide_player_captions_button", "label": "Hide Captions button", "type": "toggle", "def": false, "desc": "Captions button is hidden", "summaryOff": "Captions button is shown", "restart": true},
      {"key": "revanced_hide_player_cast_button", "label": "Hide Cast button", "type": "toggle", "def": false, "desc": "Cast button is hidden", "summaryOff": "Cast button is shown", "restart": true},
      {"key": "revanced_hide_player_collapse_button", "label": "Hide Collapse button", "type": "toggle", "def": false, "desc": "Collapse button is hidden", "summaryOff": "Collapse button is shown", "restart": true},
      {"key": "revanced_hide_player_fullscreen_button", "label": "Hide Fullscreen button", "type": "toggle", "def": false, "desc": "Fullscreen button is hidden\n\nLimitation: All overlay buttons may be hidden after the video ends", "summaryOff": "Fullscreen button is shown", "restart": true},
      {"key": "revanced_hide_player_control_buttons_background", "label": "Hide player control buttons background", "type": "toggle", "def": false, "desc": "Player control buttons background is hidden", "summaryOff": "Player control buttons background is shown", "restart": true},
      {"key": "revanced_player_control_buttons_background_opacity", "label": "Control buttons background opacity", "type": "range", "def": 30, "min": 0, "max": 100, "unit": "%", "step": 1, "desc": "Adjust the opacity of the background behind the player control buttons and the time bar (0 is invisible, 100 is solid)", "restart": true},
      {"key": "revanced_hide_player_previous_next_button", "label": "Hide Previous & Next buttons", "type": "toggle", "def": false, "desc": "Previous & Next buttons are hidden", "summaryOff": "Previous & Next buttons are shown", "restart": true},
      {"key": "revanced_hide_player_youtube_music_button", "label": "Hide YouTube Music button", "type": "toggle", "def": false, "desc": "YouTube Music button is hidden", "summaryOff": "YouTube Music button is shown"},
      {"key": "revanced_pip_button_overlay", "label": "Show Picture-in-Picture button", "type": "toggle", "def": false, "desc": ""},
      {"key": "reloadButton", "apkKey": "revanced_reload_video", "label": "Show reload video button", "type": "toggle", "def": false, "desc": "Reload video button is shown", "summaryOff": "Reload video button is hidden"},
      {"key": "revanced_save_to_watch_later_button", "label": "Show Save to Watch later button", "type": "toggle", "def": false, "desc": "Tap to save to Watch later, tap and hold for queue options"},
      {"key": "revanced_swap_save_and_queue_actions", "label": "Swap Save and Queue actions", "type": "toggle", "def": true, "desc": "Tap for queue options, tap and hold to save to Watch later", "restart": true, "enabledBy": "revanced_save_to_watch_later_button"},
      {"type": "head", "label": "Overlay buttons"},
      {"key": "revanced_overlay_button_speed_dialog", "label": "Show speed dialog button", "type": "toggle", "def": false, "desc": "Tap to open speed dialog\nTap and hold to reset playback speed to 1.0x. Tap and hold again to reset back to default speed"},
      {"key": "revanced_overlay_button_speed_dialog_type", "label": "Speed dialog type", "type": "select", "def": "Custom (Modern)", "options": ["YouTube legacy", "Custom (No theme)", "Custom (Legacy)", "Custom (Modern)"], "optionValues": ["YOUTUBE_LEGACY", "CUSTOM_NO_THEME", "CUSTOM_LEGACY", "CUSTOM_MODERN"], "apkDefault": "CUSTOM_MODERN", "desc": "", "enabledBy": "revanced_overlay_button_speed_dialog"},
      {"key": "overlayCopyUrl", "apkKey": "revanced_overlay_button_copy_video_url", "label": "Show copy video URL button", "type": "toggle", "def": false, "desc": "Tap to copy video URL\nTap and hold to copy video URL with timestamp"},
      {"key": "overlayCopyTimestamp", "apkKey": "revanced_overlay_button_copy_video_url_timestamp", "label": "Show copy timestamp URL button", "type": "toggle", "def": false, "desc": "Tap to copy video URL with timestamp\nTap and hold to copy video timestamp"},
      {"key": "overlayLoop", "apkKey": "revanced_overlay_button_loop_segment", "label": "Show loop segment button", "type": "toggle", "def": false, "desc": "Tap once to select start, tap again to select end and loop that segment, tap a third time to clear\nTap and hold to copy a video URL with start and end parameters"},
      {"key": "revanced_overlay_button_loop_segment_seekbar", "label": "Loop segment", "type": "toggle", "def": true, "desc": "Show the loop range on the seekbar with A and B markers"},
      {"key": "revanced_overlay_button_loop_segment_marker_size", "label": "A & B size", "type": "range", "def": 10, "min": 6, "max": 24, "unit": "dp", "step": 1, "desc": "Adjust the size of the A and B seekbar markers", "enabledBy": "revanced_overlay_button_loop_segment_seekbar"},
      {"key": "revanced_overlay_button_mute_volume", "label": "Show mute volume button", "type": "toggle", "def": false, "desc": "Tap to mute volume of the current video. Tap again to unmute"},
      {"key": "revanced_overlay_button_whitelist", "label": "Show whitelist button", "type": "toggle", "def": false, "desc": "Tap to open whitelist dialog\nTap and hold to open whitelist setting dialog"},
      {"key": "revanced_whitelist_settings", "label": "Channel whitelist", "type": "action", "apkType": "action", "desc": "Check or remove the list of channels added to the whitelist"},
      {"key": "revanced_overlay_button_play_all", "label": "Show play all button", "type": "toggle", "def": false, "desc": "Tap to generate a playlist of all videos from channel\nTap and hold to undo\n\nInfo:\n• May not work on live streams"},
      {"key": "revanced_overlay_button_play_all_type", "label": "Generate playlist mode", "type": "select", "def": "All contents (Sort by time)", "options": ["All contents (Sort by time, Ascending)", "All contents (Sort by time)", "All contents (Sort by popular)", "Videos only (Sort by time)", "Videos only (Sort by popular)", "Shorts only (Sort by time)", "Shorts only (Sort by popular)", "Streamed videos only (Sort by time)", "Streamed videos only (Sort by popular)", "All Members only contents", "Members only videos", "Members only Shorts", "Members only live streams"], "optionValues": ["ALL_CONTENTS_WITH_TIME_ASCENDING", "ALL_CONTENTS_WITH_TIME_DESCENDING", "ALL_CONTENTS_WITH_POPULAR_DESCENDING", "VIDEOS_ONLY_WITH_TIME_DESCENDING", "VIDEOS_ONLY_WITH_POPULAR_DESCENDING", "SHORTS_ONLY_WITH_TIME_DESCENDING", "SHORTS_ONLY_WITH_POPULAR_DESCENDING", "LIVESTREAMS_ONLY_WITH_TIME_DESCENDING", "LIVESTREAMS_ONLY_WITH_POPULAR_DESCENDING", "ALL_MEMBERSHIPS_CONTENTS", "MEMBERSHIPS_VIDEOS_ONLY", "MEMBERSHIPS_SHORTS_ONLY", "MEMBERSHIPS_LIVESTREAMS_ONLY"], "apkDefault": "ALL_CONTENTS_WITH_TIME_DESCENDING", "desc": "", "enabledBy": "revanced_overlay_button_play_all"},
      {"key": "revanced_overlay_button_always_repeat", "label": "Show always repeat button", "type": "toggle", "def": false, "desc": "Tap to toggle always repeat states\nTap and hold to toggle pause after repeat states"},
      {"key": "revanced_overlay_button_external_downloader", "label": "Show external downloader button", "type": "toggle", "def": false, "desc": "Tap to launch external downloader"},
      {"key": "revanced_external_downloader_package_name_video_dialog", "label": "Video downloader package name", "type": "action", "apkType": "action", "desc": "Package name of your installed external downloader app"},
      {"key": "revanced_external_downloader_package_name_video_long_press_dialog", "label": "Long press video downloader package name", "type": "action", "apkType": "action", "desc": "Package name of your installed external downloader app, such as NewPipe or YTDLnis, on long press"},
      {"key": "revanced_overlay_button_external_downloader_queue_manager", "label": "Queue manager", "type": "toggle", "def": false, "desc": "Instead of launching an external downloader, open the queue manager", "restart": true, "enabledBy": "revanced_overlay_button_external_downloader"},
      {"key": "revanced_fullscreen_video_scale_button", "label": "Show video scale button", "type": "toggle", "def": false, "desc": "Tap to cycle Default, Stretch, and Zoom", "restart": true},
      {"key": "revanced_fullscreen_video_scale_button_fullscreen_only", "label": "Show only in fullscreen", "type": "toggle", "def": false, "desc": "Hide the video scale button in the portrait player", "enabledBy": "revanced_fullscreen_video_scale_button"},
      {"key": "revanced_fullscreen_video_scale", "label": "Fullscreen video scale", "type": "select", "def": "Default", "options": ["Default", "Stretch (fill screen)", "Zoom (crop to fill)"], "optionValues": ["DEFAULT", "STRETCH", "ZOOM"], "apkDefault": "DEFAULT", "desc": ""},
      {"key": "revanced_overlay_buttons_max_portrait", "label": "Max buttons in portrait", "type": "range", "def": 3, "min": 0, "max": 10, "unit": "", "step": 1, "desc": "Maximum number of overlay buttons to show in portrait mode (excluding Fullscreen button). Enter 0 to hide all\n\nSwipe horizontally to reveal any buttons exceeding this limit"},
      {"key": "revanced_overlay_buttons_max_landscape", "label": "Max buttons in landscape", "type": "range", "def": 5, "min": 0, "max": 10, "unit": "", "step": 1, "desc": "Maximum number of overlay buttons to show in landscape mode (excluding Fullscreen button). Enter 0 to hide all\n\nSwipe horizontally to reveal any buttons exceeding this limit"},
    ]},
    {"id": "player-seekbar", "title": "Seekbar", "icon": "sliders", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_append_time_stamp_information", "label": "Append timestamp information", "type": "toggle", "def": true, "desc": "Information is appended to the timestamp\n\nTap to configure the video quality or playback speed\nDouble tap to switch between elapsed and remaining time\nTap and hold to toggle the appended information type", "summaryOff": "Information is not appended to the timestamp", "restart": true},
      {"key": "revanced_append_time_stamp_information_type", "label": "Append information type", "type": "toggle", "def": true, "desc": "Append video quality", "summaryOff": "Append playback speed", "enabledBy": "revanced_append_time_stamp_information"},
      {"key": "revanced_append_time_stamp_information_playback_speed_menu_type", "label": "Playback speed menu type", "type": "select", "def": "Custom (Modern)", "options": ["YouTube legacy", "Custom (No theme)", "Custom (Legacy)", "Custom (Modern)"], "optionValues": ["YOUTUBE_LEGACY", "CUSTOM_NO_THEME", "CUSTOM_LEGACY", "CUSTOM_MODERN"], "apkDefault": "CUSTOM_MODERN", "desc": "", "enabledBy": "revanced_append_time_stamp_information"},
      {"key": "revanced_append_time_stamp_information_video_quality_menu_type", "label": "Video quality menu type", "type": "toggle", "def": true, "desc": "Custom dialog is used", "summaryOff": "Old style flyout menu is used", "enabledBy": "revanced_append_time_stamp_information"},
      {"key": "revanced_replace_time_stamp_action", "label": "Replace timestamp action", "type": "toggle", "def": true, "desc": "Tap to open playback speed or video quality flyout menu", "summaryOff": "Tap to show the remaining time", "restart": true, "enabledBy": "revanced_append_time_stamp_information"},
      {"key": "revanced_disable_seekbar_chapters", "label": "Disable seekbar chapters", "type": "toggle", "def": false, "desc": "Seekbar chapters are disabled", "summaryOff": "Seekbar chapters are enabled", "restart": true},
      {"key": "revanced_fullscreen_large_seekbar", "label": "Enable fullscreen large seekbar", "type": "toggle", "def": false, "desc": ""},
      {"key": "seekbarTapSeek", "apkKey": "revanced_enable_seekbar_tapping", "label": "Enable seekbar tapping", "type": "toggle", "def": true, "desc": "Seekbar tapping is enabled", "summaryOff": "Seekbar tapping is disabled"},
      {"key": "seekbarThumbnail", "apkKey": "revanced_seekbar_thumbnail_preview", "label": "Enable seekbar thumbnails", "type": "toggle", "def": true, "desc": "Shows a video thumbnail while dragging the seekbar"},
      {"key": "revanced_hide_seekbar_chapter_label", "label": "Hide seekbar chapter labels", "type": "toggle", "def": false, "desc": "Seekbar chapter labels are hidden", "summaryOff": "Seekbar chapter labels are shown", "restart": true},
      {"key": "revanced_hide_time_stamp", "label": "Hide timestamp", "type": "toggle", "def": false, "desc": "Timestamp is hidden", "summaryOff": "Timestamp is shown", "restart": true},
      {"key": "revanced_hide_seekbar", "label": "Hide video player seekbar", "type": "toggle", "def": false, "desc": "Video player seekbar is hidden", "summaryOff": "Video player seekbar is shown", "restart": true},
      {"key": "revanced_hide_seekbar_thumbnail", "label": "Hide video thumbnail seekbar", "type": "toggle", "def": false, "desc": "Video thumbnail seekbar is hidden", "summaryOff": "Video thumbnail seekbar is shown", "restart": true},
      {"key": "revanced_livestream_dvr", "label": "Enable livestream DVR", "type": "toggle", "def": false, "desc": "Allows seeking on all livestreams, even those that normally restrict it", "restart": true},
    ]},
    {"id": "player-video-description", "title": "Video description", "icon": "comment", "parent": "player", "hideInList": true, "items": [
      {"key": "revanced_disable_rolling_number_animations", "label": "Disable Rolling number animations", "type": "toggle", "def": false, "desc": "Rolling numbers are not animated", "summaryOff": "Rolling numbers are animated"},
      {"key": "revanced_hide_ai_generated_video_summary_section", "label": "Hide AI-generated video summary section", "type": "toggle", "def": false, "desc": "AI-generated video summary section is hidden", "summaryOff": "AI-generated video summary section is shown"},
      {"key": "revanced_hide_ask_section", "label": "Hide Ask section", "type": "toggle", "def": false, "desc": "Ask section is hidden", "summaryOff": "Ask section is shown"},
      {"key": "revanced_hide_attributes_section", "label": "Hide Attributes section", "type": "toggle", "def": false, "desc": "Featured places, Games, Music, and People mentioned sections are hidden", "summaryOff": "Featured places, Games, Music, and People mentioned sections are shown"},
      {"key": "revanced_hide_auto_generated_chapters", "label": "Hide auto-generated chapters", "type": "toggle", "def": false, "desc": ""},
      {"key": "revanced_hide_chapters_section", "label": "Hide Chapters section", "type": "toggle", "def": false, "desc": "Chapters section is hidden", "summaryOff": "Chapters section is shown"},
      {"key": "revanced_hide_corrections_section", "label": "Hide Corrections section", "type": "toggle", "def": false, "desc": "Corrections section is hidden", "summaryOff": "Corrections section is shown"},
      {"key": "revanced_hide_course_progress_section", "label": "Hide Course progress section", "type": "toggle", "def": false, "desc": "Course progress section is hidden", "summaryOff": "Course progress section is shown"},
      {"key": "revanced_hide_explore_section", "label": "Hide Explore section", "type": "toggle", "def": false, "desc": "Explore this course and Explore the podcast sections are hidden", "summaryOff": "Explore this course and Explore the podcast sections are shown"},
      {"key": "revanced_hide_explore_course_section", "label": "Hide Explore this course section", "type": "toggle", "def": false, "desc": "Explore this course section is hidden", "summaryOff": "Explore this course section is shown"},
      {"key": "revanced_hide_explore_podcast_section", "label": "Hide Explore the podcast section", "type": "toggle", "def": false, "desc": "Explore the podcast section is hidden", "summaryOff": "Explore the podcast section is shown"},
      {"key": "revanced_hide_featured_channels_section", "label": "Hide Featured channels section", "type": "toggle", "def": false, "desc": "Featured channels section is hidden", "summaryOff": "Featured channels section is shown"},
      {"key": "revanced_hide_featured_links_section", "label": "Hide Featured links section", "type": "toggle", "def": false, "desc": "Featured links section is hidden", "summaryOff": "Featured links section is shown"},
      {"key": "revanced_hide_featured_playlists_section", "label": "Hide Featured playlists section", "type": "toggle", "def": false, "desc": "Featured playlists section is hidden", "summaryOff": "Featured playlists section is shown"},
      {"key": "revanced_hide_featured_videos_section", "label": "Hide Featured videos section", "type": "toggle", "def": false, "desc": "Featured videos section is hidden", "summaryOff": "Featured videos section is shown"},
      {"key": "revanced_hide_hashtag_section", "label": "Hide Hashtag section", "type": "toggle", "def": false, "desc": "Hashtag section is hidden", "summaryOff": "Hashtag section is shown"},
      {"key": "revanced_hide_how_this_was_made_section", "label": "Hide 'How this was made' section", "type": "toggle", "def": false, "desc": "'How this was made' section is hidden", "summaryOff": "'How this was made' section is shown"},
      {"key": "revanced_hide_hype_points_section", "label": "Hide Hype points section", "type": "toggle", "def": false, "desc": "Hype points section is hidden", "summaryOff": "Hype points section is shown"},
      {"key": "revanced_hide_info_cards_section", "label": "Hide Info cards section", "type": "toggle", "def": false, "desc": "Info cards section is hidden", "summaryOff": "Info cards section is shown"},
      {"key": "revanced_hide_key_concepts_section", "label": "Hide Key concepts section", "type": "toggle", "def": false, "desc": "Key concepts section is hidden", "summaryOff": "Key concepts section is shown"},
      {"key": "revanced_hide_search_inside_this_video_section", "label": "Hide Search inside this video section", "type": "toggle", "def": false, "desc": "Search inside this video section is hidden", "summaryOff": "Search inside this video section is shown"},
      {"key": "revanced_hide_subscribe_button", "label": "Hide Subscribe button", "type": "toggle", "def": false, "desc": "Subscribe button is hidden", "summaryOff": "Subscribe button is shown"},
      {"key": "revanced_hide_transcript_section", "label": "Hide Transcript section", "type": "toggle", "def": false, "desc": "Transcript section is hidden", "summaryOff": "Transcript section is shown"},
      {"key": "revanced_hide_video_details_section", "label": "Hide Video details section", "type": "toggle", "def": false, "desc": "Video details section is hidden", "summaryOff": "Video details section is shown"},
      {"type": "head", "label": "Experimental flags"},
      {"key": "revanced_disable_video_description_interaction", "label": "Disable video description interaction", "type": "toggle", "def": false, "desc": "Disables the following interactions when the video description is expanded:\n\n• Tap to scroll\n• Tap and hold to select text", "restart": true},
      {"key": "revanced_expand_video_description", "label": "Expand video descriptions", "type": "toggle", "def": false, "desc": "Video descriptions expand automatically", "summaryOff": "Video descriptions won't expand automatically", "restart": true},
      {"key": "hideDescriptionSections", "label": "Hide description sections", "type": "toggle", "def": false, "desc": ""},
    ]},
    {"id": "shorts-player", "title": "Shorts player", "icon": "shorts", "parent": "shorts", "hideInList": true, "items": [
      {"key": "revanced_hide_shorts_channel_bar", "label": "Hide channel bar", "type": "toggle", "def": false, "desc": "Channel bar is hidden", "summaryOff": "Channel bar is shown"},
      {"key": "revanced_hide_shorts_comments_panel", "label": "Hide comments panel", "type": "toggle", "def": false, "desc": "Comments panel is hidden", "summaryOff": "Comments panel is shown"},
      {"key": "revanced_hide_shorts_preview_comment", "label": "Hide preview comment", "type": "toggle", "def": false, "desc": "Preview comment is hidden", "summaryOff": "Preview comment is shown"},
      {"key": "shortsHideInfo", "apkKey": "revanced_hide_shorts_info_panel", "label": "Hide info panels", "type": "toggle", "def": true, "desc": "Info panels are hidden", "summaryOff": "Info panels are shown"},
      {"key": "revanced_hide_shorts_join_button", "label": "Hide Join button", "type": "toggle", "def": true, "desc": "Join button is hidden", "summaryOff": "Join button is shown"},
      {"key": "revanced_hide_shorts_lens_button", "label": "Hide Lens button", "type": "toggle", "def": false, "desc": "Hides the Lens button while a Short is paused"},
      {"key": "revanced_hide_shorts_live_header", "label": "Hide live chat header", "type": "toggle", "def": false, "desc": "Live chat header is hidden\n\nBack button in header will not be hidden", "summaryOff": "Live chat header is shown"},
      {"key": "revanced_hide_shorts_live_preview", "label": "Hide live preview", "type": "toggle", "def": false, "desc": "Live preview is hidden\n\nEven if this is enabled, Shorts live streams are not completely removed from the Shorts sequence", "summaryOff": "Live preview is shown"},
      {"key": "revanced_hide_shorts_paused_header", "label": "Hide paused header", "type": "toggle", "def": false, "desc": "Paused header is hidden", "summaryOff": "Paused header is shown", "restart": true},
      {"key": "revanced_hide_shorts_paused_overlay_buttons", "label": "Hide paused overlay buttons", "type": "toggle", "def": false, "desc": "Paused overlay buttons are hidden", "summaryOff": "Paused overlay buttons are shown"},
      {"key": "revanced_hide_shorts_shopping_button", "label": "Hide Shopping button", "type": "toggle", "def": true, "desc": "Shopping button is hidden", "summaryOff": "Shopping button is shown"},
      {"key": "revanced_hide_shorts_stickers", "label": "Hide stickers", "type": "toggle", "def": true, "desc": "Stickers are hidden", "summaryOff": "Stickers are shown"},
      {"key": "revanced_hide_shorts_subscribe_button", "label": "Hide Subscribe button", "type": "toggle", "def": true, "desc": "Subscribe button is hidden", "summaryOff": "Subscribe button is shown"},
      {"key": "revanced_hide_shorts_trends_button", "label": "Hide Trends button", "type": "toggle", "def": true, "desc": "Trends button is hidden", "summaryOff": "Trends button is shown"},
      {"key": "revanced_hide_shorts_video_title", "label": "Hide video title", "type": "toggle", "def": false, "desc": "Video title is hidden", "summaryOff": "Video title is shown"},
      {"type": "head", "label": "Suggested actions"},
      {"key": "revanced_hide_shorts_green_screen_button", "label": "Hide Green screen button", "type": "toggle", "def": false, "desc": "Green screen button is hidden", "summaryOff": "Green screen button is shown"},
      {"key": "revanced_hide_shorts_hashtag_button", "label": "Hide hashtag button", "type": "toggle", "def": false, "desc": "Hashtag button is hidden", "summaryOff": "Hashtag button is shown"},
      {"key": "revanced_hide_shorts_location_button", "label": "Hide location button", "type": "toggle", "def": false, "desc": "Location button is hidden", "summaryOff": "Location button is shown"},
      {"key": "revanced_hide_shorts_new_posts_button", "label": "Hide new posts button", "type": "toggle", "def": false, "desc": "New posts button is hidden", "summaryOff": "New posts button is shown"},
      {"key": "revanced_hide_shorts_save_music_button", "label": "Hide Save music button", "type": "toggle", "def": false, "desc": "Save music button is hidden", "summaryOff": "Save music button is shown"},
      {"key": "revanced_hide_shorts_search_suggestions_button", "label": "Hide search suggestions button", "type": "toggle", "def": false, "desc": "Search suggestions button is hidden", "summaryOff": "Search suggestions button is shown"},
      {"key": "revanced_hide_shorts_shop_button", "label": "Hide Shop button", "type": "toggle", "def": false, "desc": "Shop button is hidden", "summaryOff": "Shop button is shown"},
      {"key": "revanced_hide_shorts_buy_super_thanks_button", "label": "Hide Buy Super Thanks button", "type": "toggle", "def": false, "desc": "Buy Super Thanks button is hidden", "summaryOff": "Buy Super Thanks button is shown"},
      {"key": "revanced_hide_shorts_tagged_products", "label": "Hide tagged products", "type": "toggle", "def": false, "desc": "Tagged products are hidden", "summaryOff": "Tagged products are shown"},
      {"key": "revanced_hide_shorts_use_this_template_button", "label": "Hide Use this template button", "type": "toggle", "def": false, "desc": "Use this template button is hidden", "summaryOff": "Use this template button is shown"},
      {"key": "revanced_hide_shorts_use_this_sound_button", "label": "Hide Use this sound button", "type": "toggle", "def": false, "desc": "Use this sound button is hidden", "summaryOff": "Use this sound button is shown"},
      {"type": "head", "label": "Action buttons"},
      {"key": "revanced_hide_shorts_like_button", "label": "Hide Like button", "type": "toggle", "def": false, "desc": "Like button is hidden", "summaryOff": "Like button is shown"},
      {"key": "revanced_hide_shorts_comments_button", "label": "Hide Comments button", "type": "toggle", "def": false, "desc": "Comments button is hidden", "summaryOff": "Comments button is shown"},
      {"key": "revanced_hide_shorts_save_button", "label": "Hide Save button", "type": "toggle", "def": false, "desc": "Save button is hidden", "summaryOff": "Save button is shown"},
      {"key": "revanced_hide_shorts_share_button", "label": "Hide Share button", "type": "toggle", "def": false, "desc": "Share button is hidden", "summaryOff": "Share button is shown"},
      {"key": "revanced_hide_shorts_remix_button", "label": "Hide Remix button", "type": "toggle", "def": false, "desc": "Remix button is hidden", "summaryOff": "Remix button is shown"},
      {"key": "revanced_hide_shorts_sound_button", "label": "Hide Sound button", "type": "toggle", "def": false, "desc": "Sound button is hidden", "summaryOff": "Sound button is shown"},
      {"type": "head", "label": "Animation / Feedback"},
      {"key": "revanced_disable_shorts_like_button_fountain_animation", "label": "Disable Like button fountain animation", "type": "toggle", "def": false, "desc": "Like button fountain animation is disabled", "summaryOff": "Like button fountain animation is enabled"},
      {"key": "revanced_shorts_double_tap_to_like_animation", "label": "Double-tap animation", "type": "select", "def": "Original", "options": ["Original", "Thumbs up", "Thumbs up (Cairo)", "Heart", "Heart (Tint)", "Hidden"], "optionValues": ["ORIGINAL", "THUMBS_UP", "THUMBS_UP_CAIRO", "HEART", "HEART_TINT", "HIDDEN"], "apkDefault": "ORIGINAL", "desc": "", "restart": true},
      {"key": "revanced_hide_shorts_play_pause_button_background", "label": "Hide Play & Pause button background", "type": "toggle", "def": false, "desc": "Play & Pause button background is hidden", "summaryOff": "Play & Pause button background is shown", "restart": true},
      {"type": "head", "label": "Custom actions"},
      {"key": "revanced_enable_shorts_custom_actions_flyout_menu", "label": "Enable custom actions in flyout menu", "type": "toggle", "def": true, "desc": "Custom actions are enabled in flyout menu\n\nLimitations:\n• Does not work with live stream", "summaryOff": "Custom actions are disabled in flyout menu", "restart": true},
      {"key": "revanced_enable_shorts_custom_actions_toolbar", "label": "Enable custom actions in toolbar", "type": "toggle", "def": true, "desc": "Custom actions are enabled in toolbar\n\nPress and hold the More button to show the Custom actions dialog", "summaryOff": "Custom actions are disabled in toolbar", "restart": true},
      {"key": "revanced_shorts_custom_actions_copy_video_url", "label": "Show copy video URL menu", "type": "toggle", "def": false, "desc": "Copy video URL menu is shown", "summaryOff": "Copy video URL menu is hidden", "restart": true},
      {"key": "revanced_shorts_custom_actions_copy_video_url_timestamp", "label": "Show copy timestamp URL menu", "type": "toggle", "def": false, "desc": "Copy timestamp URL menu is shown", "summaryOff": "Copy timestamp URL menu is hidden", "restart": true},
      {"key": "revanced_shorts_custom_actions_external_downloader", "label": "Show external downloader menu", "type": "toggle", "def": false, "desc": "External downloader menu is shown", "summaryOff": "External downloader menu is hidden", "restart": true},
      {"key": "revanced_external_downloader_package_name_video_dialog", "label": "Video downloader package name", "type": "action", "apkType": "action", "desc": "Package name of your installed external downloader app"},
      {"key": "revanced_shorts_custom_actions_open_video", "label": "Show open video menu", "type": "toggle", "def": false, "desc": "Open video menu is shown", "summaryOff": "Open video menu is hidden", "restart": true},
      {"key": "revanced_shorts_custom_actions_speed_dialog", "label": "Show speed dialog menu", "type": "toggle", "def": false, "desc": "Speed dialog menu is shown", "summaryOff": "Speed dialog menu is hidden", "restart": true},
      {"key": "revanced_shorts_custom_actions_speed_dialog_type", "label": "Speed dialog type", "type": "select", "def": "Custom (Modern)", "options": ["YouTube legacy", "Custom (No theme)", "Custom (Legacy)", "Custom (Modern)"], "optionValues": ["YOUTUBE_LEGACY", "CUSTOM_NO_THEME", "CUSTOM_LEGACY", "CUSTOM_MODERN"], "apkDefault": "CUSTOM_MODERN", "desc": "", "restart": true, "enabledBy": "revanced_shorts_custom_actions_speed_dialog"},
      {"key": "revanced_shorts_custom_actions_repeat_state", "label": "Show Autoplay Shorts toggle", "type": "toggle", "def": false, "desc": "Autoplay Shorts toggle is shown", "summaryOff": "Autoplay Shorts toggle is hidden", "restart": true},
      {"key": "revanced_shorts_custom_actions_about_about", "label": "About Custom actions", "type": "action", "apkType": "note", "desc": "This feature is still experimental, so there is no guarantee that it will work perfectly\n\nMost bugs cannot be fixed due to client-side limitations, so use it only for testing purposes"},
      {"type": "head", "label": "Experimental flags"},
      {"key": "shortsHideNav", "apkKey": "revanced_hide_shorts_navigation_bar", "label": "Hide navigation bar", "type": "toggle", "def": false, "desc": "Navigation bar is hidden", "summaryOff": "Navigation bar is shown", "restart": true},
      {"key": "revanced_shorts_navigation_bar_height_percentage", "label": "Height percentage of empty space", "type": "range", "def": 45, "min": 0, "max": 100, "unit": "%", "step": 1, "desc": "Configure the height percentage of the empty space left when the navigation bar is hidden, between 0 and 100 (%)", "restart": true, "enabledBy": "revanced_hide_shorts_navigation_bar"},
      {"key": "revanced_replace_channel_handle", "label": "Replace channel handle", "type": "toggle", "def": false, "desc": "Channel name is used", "summaryOff": "Channel handle is used", "restart": true},
    ]},
    {"id": "misc-spoof-video-streams", "title": "Spoof video streams", "icon": "play", "parent": "watch", "hideInList": true, "items": [
      {"key": "revanced_spoof_video_streams", "label": "Spoof video streams", "type": "toggle", "def": true, "desc": "Fixes playback issues for most users by requesting a compatible video stream\n\nIf you are a YouTube Premium user, this setting may not be required", "summaryOn": "Video streams are spoofed\n\nIf you are a YouTube Premium user, this setting may not be required", "summaryOff": "Video streams are not spoofed\n\nPlayback may not work\n\nTo use this feature, turn off 'PoToken provider'", "restart": true},
      {"key": "revanced_spoof_video_streams_client_type", "label": "Default client", "type": "select", "def": "TV", "options": ["Android Studio", "Android VR", "Android VR Downgraded", "Android VR Experimental", "Mobile Web", "TV", "TV Simply", "visionOS", "visionOS Experimental"], "optionValues": ["ANDROID_CREATOR", "ANDROID_VR_SABR", "ANDROID_VR_DASH", "ANDROID_VR_EXPERIMENTAL", "MWEB", "TV_SABR", "TV_SIMPLY", "VISIONOS_1_02", "VISIONOS_1_06"], "apkDefault": "TV_SABR", "desc": "", "restart": true, "enabledBy": "revanced_spoof_video_streams"},
      {"key": "revanced_spoof_video_streams_about", "label": "Spoofing side effects", "type": "action", "apkType": "note", "desc": ""},
      {"key": "revanced_spoof_video_streams_stats_for_nerds", "label": "Show in Stats for nerds", "type": "toggle", "def": true, "desc": "Client type is shown in Stats for nerds", "summaryOff": "Client is hidden in Stats for nerds", "enabledBy": "revanced_spoof_video_streams"},
      {"type": "head", "label": "Android VR"},
      {"key": "revanced_spoof_video_streams_sign_in_mweb_about", "label": "Mobile Web sign in", "type": "action", "apkType": "action", "desc": "Optional: sign in to the YouTube website to play videos with your account. Tap here to continue"},
      {"key": "revanced_spoof_video_streams_sign_in_android_vr_about", "label": "Android VR sign in", "type": "action", "apkType": "action", "desc": "Android VR requires a separate sign-in. Tap here to continue"},
      {"key": "revanced_spoof_video_streams_av1", "label": "Allow Android VR / visionOS AV1", "type": "toggle", "def": false, "desc": "Video codec is AVC (H.264), VP9, or AV1\n\nPlayback may stutter or drop frames", "summaryOff": "Video codec is AVC (H.264) or VP9", "restart": true},
      {"type": "head", "label": "JavaScript"},
      {"key": "revanced_spoof_video_streams_player_js_variant", "label": "Player JavaScript variant", "type": "select", "def": "House Brand", "options": ["House Brand", "Phone", "TV ES6", "Web", "Web ES6", "Web Embed"], "optionValues": ["HOUSE_BRAND", "PHONE", "TV_ES6", "WEB", "WEB_ES6", "WEB_EMBED"], "apkDefault": "HOUSE_BRAND", "desc": "", "restart": true},
    ]},
    {"id": "misc-watch-history", "title": "Watch history", "icon": "history", "parent": "watch", "hideInList": true, "items": [
      {"key": "revanced_watch_history_management", "label": "Manage all history", "type": "action", "apkType": "action", "desc": "Click to open the YouTube watch history management"},
      {"key": "revanced_watch_history_type", "label": "Watch history type", "type": "select", "def": "Replace domain", "options": ["Original", "Replace domain", "Block watch history"], "optionValues": ["ORIGINAL", "REPLACE", "BLOCK"], "apkDefault": "REPLACE", "desc": "• Original: Follows the watch history settings of Google account, but watch history may not work due to DNS or VPN\n• Replace domain: Follows the watch history settings of Google account\n• Block watch history: Watch history is blocked"},
      {"key": "revanced_watch_history_about", "label": "Status of watch history", "type": "action", "apkType": "note", "desc": ""},
    ]},
    {"id": "misc-patch-information", "title": "Patch information", "icon": "shield", "parent": "watch", "hideInList": true, "items": [
      {"type": "head", "label": "App info"},
      {"key": "revanced_app_name", "label": "App name", "type": "action", "apkType": "note", "desc": ""},
      {"key": "revanced_app_version", "label": "App version", "type": "action", "apkType": "note", "desc": ""},
      {"key": "revanced_patches_version", "label": "RVX Patches", "type": "action", "apkType": "note", "desc": ""},
      {"key": "revanced_patched_date", "label": "Patched date", "type": "action", "apkType": "note", "desc": ""},
      {"type": "head", "label": "Ads"},
      {"key": "revanced_patch_information_hide_ads", "label": "Hide ads", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "DeArrow"},
      {"key": "revanced_patch_information_dearrow", "label": "DeArrow", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_bypass_image_region_restrictions", "label": "Bypass image region restrictions", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "Feed"},
      {"key": "revanced_patch_information_disable_auto_feed_refresh", "label": "Disable auto feed refresh", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_hide_feed_components", "label": "Hide feed components", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_playback_in_feeds", "label": "Playback in feeds", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_skip_silence", "label": "Skip silence", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "General"},
      {"key": "revanced_patch_information_change_start_page", "label": "Change start page", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_disable_forced_auto_captions", "label": "Disable forced auto captions", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_disable_sign_in_to_tv_popup", "label": "Disable sign in to TV popup", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_force_original_audio", "label": "Force original audio", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_hide_layout_components", "label": "Hide layout components", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_hook_download_actions", "label": "Hook download actions", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_navigation_bar_components", "label": "Navigation bar components", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_remove_viewer_discretion_dialog", "label": "Remove viewer discretion dialog", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_wide_search_bar", "label": "Wide search bar", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "Player"},
      {"key": "revanced_patch_information_ambient_mode_control", "label": "Ambient mode control", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_description_components", "label": "Description components", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_disable_haptic_feedback", "label": "Disable haptic feedback", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_disable_resuming_miniplayer_on_startup", "label": "Disable resuming Miniplayer on startup", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_fullscreen_components", "label": "Fullscreen components", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_hide_action_buttons", "label": "Hide action buttons", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_hide_comments_components", "label": "Hide comments components", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_hide_player_buttons", "label": "Hide player buttons", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_miniplayer", "label": "Miniplayer", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_overlay_buttons", "label": "Overlay buttons", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_feed_video_actions", "label": "Feed video actions", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_copy_text", "label": "Copy text", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_picture_in_picture_button", "label": "Picture-in-picture button", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_player_components", "label": "Player components", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_reload_video", "label": "Reload video", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_save_to_watch_later", "label": "Save to Watch later", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_seekbar_components", "label": "Seekbar components", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "Shorts"},
      {"key": "revanced_patch_information_disable_resuming_shorts_on_startup", "label": "Disable resuming Shorts on startup", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_shorts_components", "label": "Shorts components", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "Swipe controls"},
      {"key": "revanced_patch_information_swipe_controls", "label": "Swipe controls", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "Video"},
      {"key": "revanced_patch_information_spoof_video_streams", "label": "Spoof video streams", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_video_playback", "label": "Video playback", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "Miscellaneous"},
      {"key": "revanced_patch_information_bypass_url_redirects", "label": "Bypass URL redirects", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_change_share_sheet", "label": "Change share sheet", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_open_links_externally", "label": "Open links externally", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_remove_background_playback_restrictions", "label": "Remove background playback restrictions", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_sanitize_sharing_links", "label": "Sanitize sharing links", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_watch_history", "label": "Spoof watch history", "type": "action", "apkType": "note", "desc": "Included"},
      {"type": "head", "label": "Others"},
      {"key": "revanced_patch_information_custom_branding_for_youtube", "label": "Custom branding", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_custom_double_tap_length", "label": "Custom double tap length", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_custom_shorts_action_buttons", "label": "Custom Shorts action buttons", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_gmscore_support", "label": "GmsCore support", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_hide_accessibility_controls_dialog", "label": "Hide accessibility controls dialog", "type": "action", "apkType": "note", "desc": "Excluded"},
      {"key": "revanced_patch_information_return_youtube_dislike", "label": "Return YouTube Dislike", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_settings_for_youtube", "label": "Settings", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_sponsorblock", "label": "SponsorBlock", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_theme", "label": "Theme", "type": "action", "apkType": "note", "desc": "Included"},
      {"key": "revanced_patch_information_translations_for_youtube", "label": "Translations", "type": "action", "apkType": "note", "desc": "Included"},
    ]},
  ];
  window.VX.categories = CATEGORIES;
  window.VX.pages = CATEGORIES;

  window.VX.settingCounts = { categories: 37, topLevel: 12, childPages: 25, items: 779, keyed: 734, placeholder: 0 };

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

