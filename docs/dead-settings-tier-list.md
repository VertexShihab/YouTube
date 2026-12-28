# Dead setting puro list — 639 ta, tier onujayi

Update 2026-12-28 (MUST round er pore): MUST 78/82 wire hoiche. Baki
4 ta — PoToken provider, Spoof video streams, Default client, Sign in
with GmsCore — user er kothay option shoho remove kora hoiche, sathe
spoof child page er dependent row, GmsCore settings/dialog row ar
Patch information er Spoof/GmsCore "Included" row. Schema ekhn
36 category, 761 item, 719 keyed. Nicher list ta audit somoy er
snapshot, tai oi entry gulo ekhn settings e nai.

Update 2026-12-28 (TOP round er pore, local, build hoyni): TOP 192 er
179 ta wire hoiche, 13 ta option shoho remove — popup panels,
watermark, endscreen cards, info cards, Shorts floating button,
replace downloads page, pitch dialog/controls/presets, time
stretching, original titles, watch history type, disable DRC.
Egulo ei shell e real surface/DSP/data nai bole fake wire kora hoyni.
Schema ekhn 36 category, 748 item, 706 keyed. MODERATE 221 ar
LOW 144 ekhono dead. Phone test baki.

Update 2026-12-28 (MODERATE + LOW round er pore, local, build hoyni):
MODERATE 221 + LOW 144 = 365 tar moddhe real surface/data ache emon
gulo wire hoiche, ar shell kokhono render kore na emon gulo option
shoho remove hoiche. Schema 36 category / 748 item theke ekhn
**29 category (12 top + 17 child), 562 item, 520 keyed**.
Remove hoiche puro 7 category: channel page, community posts,
ambient mode, casting, channel bar, haptic feedback, live chat
translation — plus description-section/action-button/Shorts-overlay/
comments-component hide toggle jader button/section ei shell e nai.
Patch information er invented patches version/date row remove;
ambient/haptic "Included" theke "Excluded"; app name/version real.
Wire hoiche: keyword AND/whole-word, view-count filter, carousel/
category-bar hide, DeArrow min votes/icon/still time/custom API,
action bar layout + hide rows, description expand/interaction,
comments sanitize, mini square/glass, overlay max/scale, HUD
style/color/opacity/size/timeout, brightness auto/restore, volume
sensitivity, swipe delay, offline double-tap length, Shorts handle
replace, share shortener, SponsorBlock compact/square/auto-hide/
min duration/toast duration/voting/track/private ID/custom API URL/
connection toast/import-export/stats, download format IDs/option
icons/thumbnail folder/file-name video ID/offline aspect/library
sort, nav glass/narrow/force labels/Watch later button, settings
search history, slider summaries, new-settings indicator, timestamp
click action. Audit ekhn: dead literal 78, sob accounted —
SponsorBlock segment/color 20 dynamic, patch note row 52,
external-downloader dialog 4 regex, settings-UI key 2 settings.js e.
Schema audit test app.test.mjs e add hoiche jeno dead key abar na
dhuke. Default change: Latest chip hide ON thakay Subs e Latest chip
nai (Videos fallback), SB auto-hide skip button ON (4s), DeArrow
icon ON, casual min votes 2. Phone test baki; Kotlin/AAPT compile
unproven (build hoyni).

Date: 2026-12-28. Source: `src/renderer/mobile/settings.js` schema (779 item,
734 keyed) vs `app.js` te `S.get(...)` literal + qualityWifi/qualityMobile
dynamic + handled action (themeSettings, openDownloads, exportSettings,
importSettings, resetSettings). Page-link 24 ta bad. Wired 71 item, dead
**639 item**. Key app code kothao pore na mane toggle/select/slider change
korle sudhu localStorage e save hoy, app e kichu change hoy na.

Tier mane:
- **MUST**: RVX er core promise (ads, SponsorBlock skip, DeArrow, RYD,
  PiP, quality/codec, download hook, Shorts hide, spoof/login playback).
  Age wire korte hobe, na parle remove kore sotti bolte hobe.
- **TOP**: daily use — player/feed/Shorts/nav/mini/fullscreen/seekbar
  behaviour, swipe gesture, keyword filter, captions extra.
- **MODERATE**: visible customization, beshir bhag hide-component toggle.
- **LOW**: patch information, about/toast/API field, micro-cosmetic
  (opacity/margin/glass/haptic/ambient/casting/live-translate).
  Remove korleo user ter pabe na bollei chole.

Count: MUST 82 · TOP 192 · MODERATE 221 · LOW 144 · mot 639

Note: SponsorBlock segment row 2 bar ache schema te (color+choice row ar
alada select row, 10+10) — 2 tai dead, 2 tai list e ache. Hook buttons e
`revanced_external_downloader_package_name_video_dialog` key 3 bar ache.
Ads toggle dead holeo InnerTube bole ad emnitei ashe na — MUST mane
toggle sotti kora (filter wire ba remove), ad asha na.


## MUST — age wire ba remove, core promise (82 ta)

### General

1. Force original audio language — `revanced_force_original_audio` (toggle)
2. Unlock queue — `queueUnlock` (toggle)
3. Start in incognito — `incognitoDefault` (toggle)

### Ads

4. Hide creator store shelf — `revanced_hide_creator_store_shelf` (toggle)
5. Hide end screen store banner — `revanced_hide_end_screen_store_banner` (toggle)
6. Hide fullscreen ads — `hideFullscreenAds` (toggle)
7. Hide general ads — `revanced_hide_general_ads` (toggle)
8. Hide merchandise shelves — `hideMerchandise` (toggle)
9. Hide paid promotion label — `hidePaidPromotion` (toggle)
10. Hide player popup ads — `revanced_hide_player_popup_ads` (toggle)
11. Hide promotion alert banner — `revanced_hide_promotion_alert_banner` (toggle)
12. Hide self sponsored cards — `revanced_hide_self_sponsor_cards` (toggle)
13. Hide shopping links — `revanced_hide_shopping_links` (toggle)
14. Hide video ads — `hideVideoAds` (toggle)
15. Hide view products banner — `revanced_hide_view_products` (toggle)
16. Hide web search results — `revanced_hide_web_search_results` (toggle)
17. Hide YouTube Premium promotion — `hidePremiumPromotion` (toggle)

### DeArrow

18. DeArrow titles — `dearrowTitles` (toggle)
19. Clean up titles — `revanced_dearrow_clean_up_titles` (toggle)
20. Casual mode — `revanced_dearrow_casual_mode` (toggle)
21. Home tab — `revanced_alt_thumbnail_home` (select)
22. Player playlists & recommendations — `revanced_alt_thumbnail_player` (select)
23. Search results — `revanced_alt_thumbnail_search` (select)
24. Subscriptions tab — `revanced_alt_thumbnail_subscriptions` (select)
25. You tab — `revanced_alt_thumbnail_library` (select)
26. DeArrow — `revanced_dearrow_about` (action)

### Player

27. Picture-in-picture — `pipEnabled` (toggle)
28. Auto-enter PiP on home press — `pipAutoEnter` (toggle)

### Shorts

29. Hide in Home feed and related videos — `revanced_hide_shorts_shelf_home_related_videos` (toggle)
30. Hide in Subscriptions feed — `revanced_hide_shorts_shelf_subscriptions` (toggle)
31. Hide in search results — `revanced_hide_shorts_shelf_search` (toggle)
32. Autoplay Shorts — `revanced_shorts_autoplay` (toggle)
33. Loop Shorts — `shortsLoop` (toggle)

### Video

34. Remember video quality changes — `rememberQuality` (toggle)
35. Show advanced video quality menu — `revanced_advanced_video_quality_menu` (toggle)
36. Spoof device dimensions — `revanced_spoof_device_dimensions` (toggle)
37. Prioritize video quality — `revanced_video_quality_prioritize` (toggle)
38. Default Shorts quality on Wi-Fi network — `revanced_default_video_quality_wifi_shorts` (select)
39. Default Shorts quality on mobile network — `revanced_default_video_quality_mobile_shorts` (select)
40. Remember Shorts quality changes — `revanced_remember_video_quality_shorts_last_selected` (toggle)
41. Video codec — `revanced_video_codec` (select)
42. Disable HDR video — `hdrOff` (toggle)
43. Force HDR video — `revanced_force_hdr_video` (toggle)
44. Disable VP9 codec — `revanced_disable_vp9_codec` (toggle)
45. Enable OPUS codec — `revanced_enable_opus_codec` (toggle)
46. Playback buffer size — `revanced_playback_buffer_size` (select)
47. Skip silence — `skipSilence` (toggle)

### Return YouTube Dislike

48. Enable Return YouTube Dislike — `returnDislike` (toggle)

### SponsorBlock

49. Offline segments — `sbOfflineInclude` (toggle)
50. Sponsor — `sb_sponsor_color` (color)
51. Unpaid / Self Promotion — `sb_selfpromo_color` (color)
52. Interaction Reminder (Subscribe) — `sb_interaction_color` (color)
53. Highlight — `sb_highlight_color` (color)
54. Intermission / Intro Animation — `sb_intro_color` (color)
55. Endcards / Credits — `sb_outro_color` (color)
56. Preview / Recap — `sb_preview_color` (color)
57. Hook / Greetings — `sb_hook_color` (color)
58. Tangent / Jokes — `sb_filler_color` (color)
59. Music: Non-Music Section — `sb_music_offtopic_color` (color)
60. Sponsor — `sb_sponsor` (select)
61. Unpaid / Self Promotion — `sb_selfpromo` (select)
62. Interaction Reminder (Subscribe) — `sb_interaction` (select)
63. Highlight — `sb_highlight` (select)
64. Intermission / Intro Animation — `sb_intro` (select)
65. Endcards / Credits — `sb_outro` (select)
66. Preview / Recap — `sb_preview` (select)
67. Hook / Greetings — `sb_hook` (select)
68. Tangent / Jokes — `sb_filler` (select)
69. Music: Non-Music Section — `sb_music_offtopic` (select)

### Miscellaneous

70. PoToken provider — `revanced_potoken_provider` (toggle)
71. Auto pause when device is locked — `revanced_auto_pause_on_screen_lock` (select)
72. Sign in with — `gms_core_settings.google_sign_in` (select)

### Hook buttons

73. Override playlist download button — `revanced_override_playlist_download_button` (toggle)
74. Playlist downloader package name — `revanced_external_downloader_package_name_playlist_dialog` (action)
75. Override video download button — `revanced_override_video_download_button` (toggle)
76. Video downloader package name — `revanced_external_downloader_package_name_video_dialog` (action)
77. Show download in video menus — `revanced_feed_download_flyout_button` (toggle)
78. Native downloads — `revanced_native_downloads` (toggle)
79. Force 4K download availability — `revanced_download_force_4k` (toggle)
80. Built-in downloader — `revanced_in_app_downloader` (toggle)

### Spoof video streams

81. Spoof video streams — `revanced_spoof_video_streams` (toggle)
82. Default client — `revanced_spoof_video_streams_client_type` (select)

## TOP — daily use player/feed/Shorts/nav (192 ta)

### General

1. Change start page type — `revanced_change_start_page_type` (toggle)
2. Preferred caption language — `revanced_preferred_caption_language_dialog` (action)
3. Auto captions visibility — `revanced_auto_captions_style` (select)
4. Remove viewer discretion dialog — `revanced_remove_viewer_discretion_dialog` (toggle)
5. Search comments — `revanced_search_comments` (toggle)
6. Copy video title — `copyTitle` (toggle)
7. Copy comments — `revanced_copy_comments` (toggle)
8. Select text of descriptions and posts — `revanced_copy_select_text` (toggle)
9. Fix transcript — `revanced_fix_transcript` (toggle)

### Feed

10. Playback in feeds — `revanced_playback_in_feeds` (select)
11. Disable auto feed refresh — `disableAutoFeedRefresh` (toggle)
12. Hide chips shelf — `revanced_hide_chips_shelf` (toggle)
13. Hide live streams — `revanced_hide_live_streams` (toggle)
14. Hide mix playlists — `hideMixPlaylists` (toggle)
15. Open channel from live avatar — `revanced_open_channel_of_live_avatar` (toggle)
16. Restore original titles — `originalTitles` (toggle)
17. Tap and hold to open video menu — `revanced_feed_long_press_menu` (toggle)
18. Show Watch later button on thumbnails — `feedWatchLater` (toggle)

### Player

19. Disable auto switch mix playlists — `revanced_disable_auto_switch_mix_playlists` (toggle)
20. Disable double tap chapter skip — `revanced_disable_chapter_skip_double_tap` (toggle)
21. Disable player popup panels — `revanced_disable_auto_player_popup_panels` (toggle)
22. Disable speed overlay — `revanced_disable_speed_overlay` (toggle)
23. Speed overlay value — `revanced_speed_overlay_value` (range)
24. Hide channel watermark — `hideWatermark` (toggle)
25. Hide end screen cards — `hideEndscreen` (toggle)
26. Hide end screen suggested video — `revanced_hide_end_screen_suggested_video` (toggle)
27. Skip autoplay countdown — `revanced_skip_autoplay_countdown` (toggle)
28. Hide info cards — `hideInfoCards` (toggle)
29. Hide related videos — `revanced_hide_related_videos` (toggle)
30. Press and hold to speed up — `pressToSwipe` (toggle)

### Shorts

31. Disable Shorts background play — `revanced_disable_shorts_background_playback` (toggle)
32. Disable resuming Shorts player — `revanced_disable_resuming_shorts_player` (toggle)
33. Hide floating buttons — `revanced_hide_shorts_floating_button` (toggle)
34. Hide in channel page — `revanced_hide_shorts_shelf_channel` (toggle)
35. Hide in video description — `revanced_hide_shorts_shelf_video_description` (toggle)
36. Hide in watch history — `revanced_hide_shorts_shelf_history` (toggle)
37. Autoplay in background — `revanced_shorts_autoplay_background` (toggle)
38. Open Shorts with — `revanced_shorts_player_type` (select)
39. Hide action buttons — `shortsHideButtons` (toggle)
40. New comment panel — `shortsNewCommentPanel` (toggle)

### Swipe controls

41. Left swipe gesture — `revanced_swipe_left_zone` (select)
42. Right swipe gesture — `revanced_swipe_right_zone` (select)
43. Vertical swipe area — `revanced_swipe_vertical_zone` (range)
44. Top swipe gesture — `revanced_swipe_top_zone` (select)
45. Bottom swipe gesture — `revanced_swipe_bottom_zone` (select)
46. Horizontal swipe area — `revanced_swipe_horizontal_zone` (range)
47. Brightness distance — `revanced_swipe_brightness_distance` (range)
48. Volume distance — `revanced_swipe_volume_distance` (range)
49. Volume boost — `revanced_volume_boost` (toggle)
50. Speed distance — `revanced_swipe_speed_distance` (range)
51. Seek distance — `revanced_swipe_seek_distance` (range)
52. Enable press to swipe gesture — `revanced_swipe_press_to_engage` (toggle)
53. Disable swipe to enter fullscreen mode (below the player) — `revanced_disable_swipe_to_enter_fullscreen_mode_below_the_player` (toggle)
54. Disable swipe to enter fullscreen mode (in player) — `revanced_disable_swipe_to_enter_fullscreen_mode_in_the_player` (toggle)
55. Disable swipe to exit fullscreen mode — `revanced_disable_swipe_to_exit_fullscreen_mode` (toggle)
56. Disable pinch-to-zoom gesture — `revanced_disable_fullscreen_zoom_gesture` (toggle)

### Video

57. Advanced video quality menu type in Shorts — `revanced_advanced_video_quality_menu_type` (toggle)
58. Default playback speed — `revanced_default_playback_speed_dialog` (action)
59. Enable custom playback speed — `revanced_enable_custom_playback_speed` (toggle)
60. Edit custom playback speeds — `customSpeeds` (text)
61. Custom playback speed menu type — `revanced_custom_playback_speed_menu_type` (select)
62. Remember playback speed changes — `rememberSpeed` (toggle)
63. Default playback audio pitch — `revanced_default_playback_audio_pitch_dialog` (action)
64. Enable audio pitch controls — `revanced_enable_playback_audio_pitch_controls` (toggle)
65. Edit custom audio pitch presets — `revanced_custom_playback_audio_pitches` (text)
66. Audio time stretching — `revanced_playback_audio_time_stretching` (toggle)
67. Default playback speed on Shorts — `revanced_default_playback_speed_shorts_dialog` (action)
68. Remember playback speed changes on Shorts — `revanced_remember_playback_speed_shorts_last_selected` (toggle)
69. Disable playback speed for music — `revanced_disable_default_playback_speed_music` (toggle)
70. Validate using categories — `revanced_disable_default_playback_speed_music_type` (toggle)
71. Disable DRC audio — `revanced_disable_drc_audio` (toggle)
72. Remember livestream playback position — `revanced_remember_livestream_position` (toggle)
73. Minimum pause length — `revanced_skip_silence_minimum_pause` (select)

### Return YouTube Dislike

74. Dislikes as percentage — `returnDislikePct` (toggle)
75. Compact Like button — `ryd_compact_layout` (toggle)
76. Show estimated likes — `ryd_estimated_like` (toggle)

### Miscellaneous

77. Bypass URL redirects — `revanced_bypass_url_redirects` (toggle)
78. Open links externally — `openLinksExternally` (toggle)
79. Back press in feed — `revanced_back_button_always_exits_feed` (toggle)
80. RVX language — `language` (select)
81. Clear cache on startup — `rvx_clear_cache_on_startup` (toggle)

### Hook buttons

82. Queue manager — `revanced_override_video_download_button_queue_manager` (toggle)
83. Play downloads in YouTube's player — `revanced_offline_use_youtube_player` (toggle)
84. H.264 video — `revanced_offline_codec_h264` (toggle)
85. VP9 video — `revanced_offline_codec_vp9` (toggle)
86. AV1 video — `revanced_offline_codec_av1` (toggle)
87. Opus audio — `revanced_offline_audio_opus` (toggle)
88. M4A audio — `revanced_offline_audio_aac` (toggle)
89. Lowest quality — `revanced_offline_min_height` (range)
90. Highest quality — `revanced_offline_max_height` (range)
91. Video folder — `revanced_offline_video_folder` (text)
92. Audio folder — `revanced_offline_audio_folder` (text)
93. Save thumbnail with downloads — `revanced_offline_save_thumbnail` (toggle)
94. Mark downloads as watched — `revanced_mark_downloads_as_watched` (toggle)
95. Replace Downloads page — `revanced_replace_downloads_page` (toggle)
96. Downloads button in You tab — `revanced_show_offline_library_button` (toggle)
97. Audio bitrate — `downloadAudioBitrate` (select)
98. Include subtitles — `downloadSubtitles` (toggle)
99. Preferred codec — `downloadCodec` (select)
100. Download on Wi-Fi only — `downloadWifiOnly` (toggle)
101. Show remaining time — `revanced_offline_remaining_time` (toggle)
102. Subtitle languages — `revanced_offline_subtitles_languages` (text)
103. Subtitle format — `revanced_offline_subtitles_format` (text)
104. Include SponsorBlock — `revanced_offline_sponsorblock_include` (toggle)

### Navigation bar

105. Swipe to switch navigation tabs — `revanced_swipe_navigation` (toggle)
106. Navigation bar items — `revanced_navigation_bar_order_dialog` (action)
107. Disable auto-hiding navigation bar — `revanced_disable_auto_hide_navigation_bar` (toggle)
108. Hide navigation bar — `revanced_hide_navigation_bar` (toggle)
109. Navigation bar style — `revanced_navigation_bar_style` (select)
110. Hide Home button — `revanced_hide_navigation_home_button` (toggle)
111. Hide Subscriptions button — `revanced_hide_navigation_subscriptions_button` (toggle)
112. Hide Notifications button — `revanced_hide_navigation_notifications_button` (toggle)
113. Hide Library button — `revanced_hide_navigation_library_button` (toggle)
114. Show Search — `revanced_show_search_button` (toggle)
115. Swap Create and Notifications buttons — `revanced_switch_create_with_notifications_button` (toggle)
116. Navigation bar order value — `revanced_navigation_bar_order` (text)

### Video filter

117. Hide Home videos by keywords — `revanced_hide_keyword_content_home` (toggle)
118. Hide search results by keywords — `revanced_hide_keyword_content_search` (toggle)
119. Hide Subscriptions videos by keywords — `revanced_hide_keyword_content_subscriptions` (toggle)
120. Hide comments by keywords — `revanced_hide_keyword_content_comments` (toggle)
121. Keywords to hide — `revanced_hide_keyword_content_phrases` (text)

### Captions

122. Secondary caption language — `revanced_secondary_caption_language_dialog` (action)
123. Stable caption blocks — `captionStableBlocks` (toggle)
124. Secondary language (bilingual) — `captionSecondary` (select)
125. Auto-translate to — `captionAutoTranslate` (select)
126. Disable forced captions — `forcedCaptionsOff` (toggle)
127. Secondary caption language — `revanced_secondary_caption_language` (text)

### Comments

128. Enable comments carousel filter — `revanced_hide_comments_carousel` (toggle)
129. Comments carousel filter — `revanced_hide_comments_carousel_filter_strings` (text)
130. Comments carousel filter type — `revanced_hide_comments_carousel_filter_type` (toggle)
131. Enable scroll to top in comments — `revanced_enable_comments_scroll_top` (toggle)
132. Hide preview comment — `hideCommentsPreview` (toggle)

### Fullscreen

133. Open videos in fullscreen mode — `revanced_open_videos_fullscreen` (select)
134. Exit fullscreen mode at end of video — `revanced_exit_fullscreen` (select)
135. Show video title section — `revanced_show_video_title_section` (toggle)
136. Disable landscape mode — `revanced_disable_landscape_mode` (toggle)
137. Enable compact controls overlay — `revanced_enable_compact_controls_overlay` (toggle)

### Miniplayer

138. Disable resuming Miniplayer — `revanced_disable_resuming_miniplayer` (toggle)
139. Miniplayer type — `revanced_miniplayer_type` (select)
140. Enable drag and drop — `revanced_miniplayer_drag_and_drop` (toggle)
141. Enable horizontal drag gesture — `revanced_miniplayer_horizontal_drag` (toggle)
142. Disable playback with horizontal drag — `revanced_miniplayer_disable_horizontal_drag_playback` (toggle)
143. Prevent horizontal drag automatic reposition — `revanced_miniplayer_disable_horizontal_reposition` (toggle)
144. Initial size — `revanced_miniplayer_width_dip` (range)

### Player buttons

145. Hide Autoplay button — `revanced_hide_player_autoplay_button` (toggle)
146. Hide Captions button — `revanced_hide_player_captions_button` (toggle)
147. Hide Fullscreen button — `revanced_hide_player_fullscreen_button` (toggle)
148. Hide Previous & Next buttons — `revanced_hide_player_previous_next_button` (toggle)
149. Show Picture-in-Picture button — `revanced_pip_button_overlay` (toggle)
150. Show reload video button — `reloadButton` (toggle)
151. Show Save to Watch later button — `revanced_save_to_watch_later_button` (toggle)
152. Swap Save and Queue actions — `revanced_swap_save_and_queue_actions` (toggle)
153. Show speed dialog button — `revanced_overlay_button_speed_dialog` (toggle)
154. Speed dialog type — `revanced_overlay_button_speed_dialog_type` (select)
155. Show copy video URL button — `overlayCopyUrl` (toggle)
156. Show copy timestamp URL button — `overlayCopyTimestamp` (toggle)
157. Show loop segment button — `overlayLoop` (toggle)
158. Loop segment — `revanced_overlay_button_loop_segment_seekbar` (toggle)
159. Show mute volume button — `revanced_overlay_button_mute_volume` (toggle)
160. Show play all button — `revanced_overlay_button_play_all` (toggle)
161. Show always repeat button — `revanced_overlay_button_always_repeat` (toggle)
162. Show external downloader button — `revanced_overlay_button_external_downloader` (toggle)
163. Queue manager — `revanced_overlay_button_external_downloader_queue_manager` (toggle)
164. Show video scale button — `revanced_fullscreen_video_scale_button` (toggle)
165. Fullscreen video scale — `revanced_fullscreen_video_scale` (select)

### Seekbar

166. Append timestamp information — `revanced_append_time_stamp_information` (toggle)
167. Disable seekbar chapters — `revanced_disable_seekbar_chapters` (toggle)
168. Enable fullscreen large seekbar — `revanced_fullscreen_large_seekbar` (toggle)
169. Enable seekbar tapping — `seekbarTapSeek` (toggle)
170. Enable seekbar thumbnails — `seekbarThumbnail` (toggle)
171. Hide video player seekbar — `revanced_hide_seekbar` (toggle)
172. Enable livestream DVR — `revanced_livestream_dvr` (toggle)

### Shorts player

173. Hide channel bar — `revanced_hide_shorts_channel_bar` (toggle)
174. Hide Subscribe button — `revanced_hide_shorts_subscribe_button` (toggle)
175. Hide video title — `revanced_hide_shorts_video_title` (toggle)
176. Hide Like button — `revanced_hide_shorts_like_button` (toggle)
177. Hide Comments button — `revanced_hide_shorts_comments_button` (toggle)
178. Hide Save button — `revanced_hide_shorts_save_button` (toggle)
179. Hide Share button — `revanced_hide_shorts_share_button` (toggle)
180. Enable custom actions in flyout menu — `revanced_enable_shorts_custom_actions_flyout_menu` (toggle)
181. Enable custom actions in toolbar — `revanced_enable_shorts_custom_actions_toolbar` (toggle)
182. Show copy video URL menu — `revanced_shorts_custom_actions_copy_video_url` (toggle)
183. Show copy timestamp URL menu — `revanced_shorts_custom_actions_copy_video_url_timestamp` (toggle)
184. Show external downloader menu — `revanced_shorts_custom_actions_external_downloader` (toggle)
185. Show open video menu — `revanced_shorts_custom_actions_open_video` (toggle)
186. Show speed dialog menu — `revanced_shorts_custom_actions_speed_dialog` (toggle)
187. Speed dialog type — `revanced_shorts_custom_actions_speed_dialog_type` (select)
188. Show Autoplay Shorts toggle — `revanced_shorts_custom_actions_repeat_state` (toggle)
189. Hide navigation bar — `shortsHideNav` (toggle)

### Watch history

190. Manage all history — `revanced_watch_history_management` (action)
191. Watch history type — `revanced_watch_history_type` (select)
192. Status of watch history — `revanced_watch_history_about` (action)

## MODERATE — visible customization, hide-component (221 ta)

### General

1. Add additional auto-translate languages — `revanced_auto_translate_additional_languages` (toggle)
2. Disable Sign in to TV popup — `hideSignInToTvPopup` (toggle)
3. Hide floating microphone button — `revanced_hide_floating_microphone` (toggle)
4. Hide visual spacer — `revanced_hide_visual_spacer` (toggle)
5. Hide 'Sync to video' button — `revanced_hide_sync_button` (toggle)

### DeArrow

6. Show DeArrow icon — `revanced_dearrow_titles_icon` (toggle)
7. Minimum casual votes to show original title — `revanced_dearrow_casual_mode_min_votes` (text)
8. Still video captures — `revanced_alt_thumbnail_stills_about` (action)
9. Video time to take still captures from — `revanced_alt_thumbnail_stills_time` (select)
10. Bypass image region restrictions — `revanced_bypass_image_region_restrictions` (toggle)

### Feed

11. Hide album cards — `revanced_hide_album_card` (toggle)
12. Hide Captions button — `revanced_hide_feed_captions_button` (toggle)
13. Hide floating button — `revanced_hide_floating_button` (toggle)
14. Hide image shelves — `revanced_hide_image_shelf` (toggle)
15. Hide channel buttons — `revanced_hide_channel_buttons` (toggle)
16. Hide 'Invite others to message' card — `revanced_hide_invite_to_message_card` (toggle)
17. Expandable cards under videos — `revanced_hide_expandable_card` (select)
18. Hide expandable shelves — `revanced_hide_expandable_shelf` (toggle)
19. Hide latest posts — `revanced_hide_latest_posts` (toggle)
20. Hide Latest videos button — `revanced_hide_latest_videos_button` (toggle)
21. Hide movies shelves — `revanced_hide_movie_shelf` (toggle)
22. Hide Notify me button — `revanced_hide_notify_me_button` (toggle)
23. Hide Playables — `revanced_hide_playables` (toggle)
24. Hide search bar — `revanced_hide_feed_search_bar` (toggle)
25. Hide Show more button — `revanced_hide_show_more_button` (toggle)
26. Hide subscribed channels bar — `revanced_hide_subscribed_channels_bar` (toggle)
27. Hide subscriptions section header — `revanced_hide_section_header_in_feed` (toggle)
28. Hide surveys — `revanced_hide_surveys` (toggle)
29. Hide ticket shelves — `revanced_hide_ticket_shelf` (toggle)
30. Hide playlist removal snackbar — `revanced_playlist_hide_removal_snackbar` (toggle)

### Player

31. Hide crowdfunding box — `revanced_hide_crowdfunding_box` (toggle)
32. Hide double-tap overlay filter — `revanced_hide_double_tap_overlay_filter` (toggle)
33. Hide filmstrip overlay — `revanced_hide_filmstrip_overlay` (toggle)
34. Hide info panels — `revanced_hide_info_panel` (toggle)
35. Hide medical panels — `revanced_hide_medical_panel` (toggle)
36. Hide seek message (Deprecated) — `revanced_hide_seek_message` (toggle)
37. Hide seek undo message — `revanced_hide_seek_undo_message` (toggle)
38. Hide suggested actions — `revanced_hide_suggested_actions` (toggle)
39. Hide timed reactions — `revanced_hide_timed_reactions` (toggle)
40. Hide zoom overlay — `revanced_hide_zoom_overlay` (toggle)
41. Sanitize video subtitle — `revanced_sanitize_video_subtitle` (toggle)

### Swipe controls

42. Swipe vertical zone preview — `revanced_swipe_vertical_zone_preview` (action)
43. Swipe horizontal zone preview — `revanced_swipe_horizontal_zone_preview` (action)
44. Swipe overlay style — `revanced_swipe_overlay_style` (select)
45. Swipe overlay brightness color — `revanced_swipe_overlay_progress_brightness_color` (color)
46. Enable auto-brightness gesture — `revanced_swipe_lowest_value_enable_auto_brightness` (toggle)
47. Save and restore brightness — `brightnessRestore` (toggle)
48. Swipe overlay volume color — `revanced_swipe_overlay_progress_volume_color` (color)
49. Volume swipe sensitivity — `revanced_swipe_volumes_sensitivity` (range)
50. Swipe overlay speed color — `revanced_swipe_overlay_progress_speed_color` (color)
51. Swipe overlay seek color — `revanced_swipe_overlay_progress_seek_color` (color)
52. Swipe gestures delay — `revanced_swipe_delay` (range)
53. Enable haptic feedback — `revanced_swipe_haptic_feedback` (toggle)
54. Swipe gestures in Lock screen mode — `revanced_swipe_gestures_lock_mode` (toggle)
55. Swipe overlay timeout — `revanced_swipe_overlay_timeout` (range)
56. Swipe overlay text size — `revanced_swipe_text_overlay_size` (range)
57. Fix swipe controls tap and hold speed — `revanced_fix_swipe_tap_and_hold_speed` (toggle)

### SponsorBlock

58. Automatically hide skip button — `sb_auto_hide_skip_button` (toggle)

### Hook buttons

59. Double-tap to seek backward — `revanced_double_tap_seek_backward` (range)
60. Double-tap to seek forward — `revanced_double_tap_seek_forward` (range)
61. Show format IDs — `revanced_offline_show_format_ids` (toggle)
62. Show download option icons — `revanced_offline_show_option_icons` (toggle)
63. Thumbnail folder — `revanced_offline_thumbnail_folder` (text)
64. Include video ID in file names — `revanced_offline_file_name_video_id` (toggle)
65. Override Play next in queue — `revanced_override_play_next_in_queue` (toggle)
66. Offline player aspect ratio — `revanced_offline_aspect_mode` (text)
67. Title — `revanced_offline_library_sort` (text)

### Navigation bar

68. Disable navigation buttons without labels — `revanced_disable_icon_only_navigation_buttons` (toggle)
69. Disable toolbar navigation tabs — `revanced_disable_toolbar_navigation_tabs` (toggle)
70. Hide navigation explore button — `revanced_hide_navigation_explore_button` (toggle)
71. Show watch later button — `revanced_show_watch_later_button` (toggle)
72. Height — `revanced_navigation_bar_glass_height` (range)

### Carousel shelf

73. Hide in Home feed and related videos — `revanced_hide_carousel_shelf_home` (toggle)
74. Hide in Subscriptions feed — `revanced_hide_carousel_shelf_subscriptions` (toggle)
75. Hide in search results — `revanced_hide_carousel_shelf_search` (toggle)

### Category bar

76. Hide in comments — `revanced_hide_category_bar_in_comments` (toggle)
77. Hide in feeds — `revanced_hide_category_bar_in_feed` (toggle)
78. Hide in related videos — `revanced_hide_category_bar_in_related_videos` (toggle)
79. Hide in playlist — `revanced_hide_category_bar_in_playlist` (toggle)
80. Hide in search results — `revanced_hide_category_bar_in_search` (toggle)
81. Hide in watch history — `revanced_hide_category_bar_in_history` (toggle)

### Channel page

82. Enable channel tab filter — `revanced_hide_channel_tab` (toggle)
83. Channel tab filter — `revanced_hide_channel_tab_filter_strings` (text)
84. Hide Community button — `revanced_hide_community_button` (toggle)
85. Hide Join button — `revanced_hide_join_button_in_channel_page` (toggle)
86. Hide links preview — `revanced_hide_links_preview` (toggle)
87. Hide members shelf — `revanced_hide_members_shelf` (toggle)
88. Hide Store button — `revanced_hide_store_button` (toggle)
89. Hide Subscribe button — `revanced_hide_subscribe_button_in_channel_page` (toggle)

### Community posts

90. Hide in channel page — `revanced_hide_community_posts_channel` (toggle)
91. Hide in Home feed and related videos — `revanced_hide_community_posts_home_related_videos` (toggle)
92. Hide in Subscriptions feed — `revanced_hide_community_posts_subscriptions` (toggle)

### Video filter

93. Use 'AND' operator ('&') — `revanced_hide_keyword_content_use_and_operator` (toggle)
94. Match whole words — `revanced_hide_keyword_content_about_whole_words` (action)
95. Hide Home videos by views — `revanced_hide_video_by_view_counts_home` (toggle)
96. Hide search results by views — `revanced_hide_video_by_view_counts_search` (toggle)
97. Hide Subscriptions videos by views — `revanced_hide_video_by_view_counts_subscriptions` (toggle)
98. Less than views — `revanced_hide_video_view_counts_less_than` (range)
99. Greater than views — `revanced_hide_video_view_counts_greater_than` (range)
100. View keys — `revanced_hide_video_view_counts_multiplier` (text)

### Action buttons

101. Video action bar layout — `revanced_video_action_bar_layout` (select)
102. Hide action bar — `revanced_hide_action_bar` (toggle)
103. Hide segmented Like and Dislike button — `revanced_hide_like_dislike_button` (toggle)
104. Disable Like and Dislike buttons glow — `revanced_disable_like_dislike_glow` (toggle)
105. Hide Remix button — `revanced_hide_remix_button` (toggle)
106. Hide Comments button — `revanced_hide_comments_button` (toggle)
107. Hide Connect button — `revanced_hide_connect_button` (toggle)
108. Hide Stop ads — `revanced_hide_stop_ads_button` (toggle)
109. Hide Ask button — `revanced_hide_ask_button` (toggle)
110. Hide Hype button — `revanced_hide_hype_button` (toggle)
111. Hide More button — `revanced_hide_more_button` (toggle)
112. Hide Promote — `revanced_hide_promote_button` (toggle)
113. Hide Thanks button — `revanced_hide_thanks_button` (toggle)
114. Hide Clip button — `revanced_hide_clip_button` (toggle)
115. Hide Report button — `revanced_hide_report_button` (toggle)
116. Hide Rewards button — `revanced_hide_rewards_button` (toggle)
117. Hide Shop button — `revanced_hide_shop_button` (toggle)
118. Hide action button by index — `revanced_hide_action_button_index` (toggle)
119. Remix button index — `revanced_remix_button_index` (select)

### Channel bar

120. Hide Join button — `revanced_hide_join_button` (toggle)
121. Hide Start trial button — `revanced_hide_start_trial_button` (toggle)
122. Hide 'Get Premium' button — `revanced_hide_get_premium_button` (toggle)

### Comments

123. Hide AI chat summary — `revanced_hide_ai_chat_summary` (toggle)
124. Hide AI comments summary — `revanced_hide_ai_comments_summary` (toggle)
125. Hide Comments by members banner — `revanced_hide_comments_by_members` (toggle)
126. Hide Comments section in Home feed — `revanced_hide_comments_section_in_home_feed` (toggle)
127. Hide Create a Short button — `revanced_hide_comments_create_a_short_button` (toggle)
128. Hide emoji and timestamp buttons — `revanced_hide_comments_emoji_and_timestamp_buttons` (toggle)
129. Hide GIFs and images in comments — `revanced_hide_comments_gifs_and_images` (toggle)
130. Hide highlighted search links — `revanced_hide_comments_highlighted_search_links` (toggle)
131. Hide information button — `revanced_hide_comments_information_button` (toggle)
132. Hide live chat messages — `revanced_hide_live_chat_messages` (toggle)
133. Hide preview comment type — `revanced_hide_preview_comment_type` (toggle)
134. Hide Thanks button — `revanced_hide_comments_thanks_button` (toggle)
135. Sanitize category bar — `revanced_sanitize_comments_category_bar` (toggle)

### Fullscreen

136. Disable engagement panel — `revanced_disable_engagement_panel` (toggle)
137. Hide autoplay preview container — `revanced_hide_autoplay_preview` (toggle)
138. Hide related videos overlay — `revanced_hide_related_videos_overlay` (toggle)
139. Hide quick actions container — `revanced_hide_quick_actions` (toggle)

### Miniplayer

140. Enable rounded corners — `revanced_miniplayer_rounded_corners` (toggle)
141. Hide title and channel — `revanced_miniplayer_hide_title` (toggle)

### Player buttons

142. Hide Cast button — `revanced_hide_player_cast_button` (toggle)
143. Hide Collapse button — `revanced_hide_player_collapse_button` (toggle)
144. Hide player control buttons background — `revanced_hide_player_control_buttons_background` (toggle)
145. Hide YouTube Music button — `revanced_hide_player_youtube_music_button` (toggle)
146. A & B size — `revanced_overlay_button_loop_segment_marker_size` (range)
147. Show whitelist button — `revanced_overlay_button_whitelist` (toggle)
148. Channel whitelist — `revanced_whitelist_settings` (action)
149. Generate playlist mode — `revanced_overlay_button_play_all_type` (select)
150. Video downloader package name — `revanced_external_downloader_package_name_video_dialog` (action)
151. Long press video downloader package name — `revanced_external_downloader_package_name_video_long_press_dialog` (action)
152. Show only in fullscreen — `revanced_fullscreen_video_scale_button_fullscreen_only` (toggle)
153. Max buttons in portrait — `revanced_overlay_buttons_max_portrait` (range)
154. Max buttons in landscape — `revanced_overlay_buttons_max_landscape` (range)

### Seekbar

155. Append information type — `revanced_append_time_stamp_information_type` (toggle)
156. Playback speed menu type — `revanced_append_time_stamp_information_playback_speed_menu_type` (select)
157. Video quality menu type — `revanced_append_time_stamp_information_video_quality_menu_type` (toggle)
158. Replace timestamp action — `revanced_replace_time_stamp_action` (toggle)
159. Hide seekbar chapter labels — `revanced_hide_seekbar_chapter_label` (toggle)
160. Hide timestamp — `revanced_hide_time_stamp` (toggle)
161. Hide video thumbnail seekbar — `revanced_hide_seekbar_thumbnail` (toggle)

### Video description

162. Disable Rolling number animations — `revanced_disable_rolling_number_animations` (toggle)
163. Hide AI-generated video summary section — `revanced_hide_ai_generated_video_summary_section` (toggle)
164. Hide Ask section — `revanced_hide_ask_section` (toggle)
165. Hide Attributes section — `revanced_hide_attributes_section` (toggle)
166. Hide auto-generated chapters — `revanced_hide_auto_generated_chapters` (toggle)
167. Hide Chapters section — `revanced_hide_chapters_section` (toggle)
168. Hide Corrections section — `revanced_hide_corrections_section` (toggle)
169. Hide Course progress section — `revanced_hide_course_progress_section` (toggle)
170. Hide Explore section — `revanced_hide_explore_section` (toggle)
171. Hide Explore this course section — `revanced_hide_explore_course_section` (toggle)
172. Hide Explore the podcast section — `revanced_hide_explore_podcast_section` (toggle)
173. Hide Featured channels section — `revanced_hide_featured_channels_section` (toggle)
174. Hide Featured links section — `revanced_hide_featured_links_section` (toggle)
175. Hide Featured playlists section — `revanced_hide_featured_playlists_section` (toggle)
176. Hide Featured videos section — `revanced_hide_featured_videos_section` (toggle)
177. Hide Hashtag section — `revanced_hide_hashtag_section` (toggle)
178. Hide 'How this was made' section — `revanced_hide_how_this_was_made_section` (toggle)
179. Hide Hype points section — `revanced_hide_hype_points_section` (toggle)
180. Hide Info cards section — `revanced_hide_info_cards_section` (toggle)
181. Hide Key concepts section — `revanced_hide_key_concepts_section` (toggle)
182. Hide Search inside this video section — `revanced_hide_search_inside_this_video_section` (toggle)
183. Hide Subscribe button — `revanced_hide_subscribe_button` (toggle)
184. Hide Transcript section — `revanced_hide_transcript_section` (toggle)
185. Hide Video details section — `revanced_hide_video_details_section` (toggle)
186. Disable video description interaction — `revanced_disable_video_description_interaction` (toggle)
187. Expand video descriptions — `revanced_expand_video_description` (toggle)

### Shorts player

188. Hide comments panel — `revanced_hide_shorts_comments_panel` (toggle)
189. Hide preview comment — `revanced_hide_shorts_preview_comment` (toggle)
190. Hide info panels — `shortsHideInfo` (toggle)
191. Hide Join button — `revanced_hide_shorts_join_button` (toggle)
192. Hide Lens button — `revanced_hide_shorts_lens_button` (toggle)
193. Hide live chat header — `revanced_hide_shorts_live_header` (toggle)
194. Hide live preview — `revanced_hide_shorts_live_preview` (toggle)
195. Hide paused header — `revanced_hide_shorts_paused_header` (toggle)
196. Hide paused overlay buttons — `revanced_hide_shorts_paused_overlay_buttons` (toggle)
197. Hide Shopping button — `revanced_hide_shorts_shopping_button` (toggle)
198. Hide stickers — `revanced_hide_shorts_stickers` (toggle)
199. Hide Trends button — `revanced_hide_shorts_trends_button` (toggle)
200. Hide Green screen button — `revanced_hide_shorts_green_screen_button` (toggle)
201. Hide hashtag button — `revanced_hide_shorts_hashtag_button` (toggle)
202. Hide location button — `revanced_hide_shorts_location_button` (toggle)
203. Hide new posts button — `revanced_hide_shorts_new_posts_button` (toggle)
204. Hide Save music button — `revanced_hide_shorts_save_music_button` (toggle)
205. Hide search suggestions button — `revanced_hide_shorts_search_suggestions_button` (toggle)
206. Hide Shop button — `revanced_hide_shorts_shop_button` (toggle)
207. Hide Buy Super Thanks button — `revanced_hide_shorts_buy_super_thanks_button` (toggle)
208. Hide tagged products — `revanced_hide_shorts_tagged_products` (toggle)
209. Hide Use this template button — `revanced_hide_shorts_use_this_template_button` (toggle)
210. Hide Use this sound button — `revanced_hide_shorts_use_this_sound_button` (toggle)
211. Hide Remix button — `revanced_hide_shorts_remix_button` (toggle)
212. Hide Sound button — `revanced_hide_shorts_sound_button` (toggle)
213. Disable Like button fountain animation — `revanced_disable_shorts_like_button_fountain_animation` (toggle)
214. Double-tap animation — `revanced_shorts_double_tap_to_like_animation` (select)
215. Hide Play & Pause button background — `revanced_hide_shorts_play_pause_button_background` (toggle)
216. Video downloader package name — `revanced_external_downloader_package_name_video_dialog` (action)
217. Replace channel handle — `revanced_replace_channel_handle` (toggle)

### Spoof video streams

218. Mobile Web sign in — `revanced_spoof_video_streams_sign_in_mweb_about` (action)
219. Android VR sign in — `revanced_spoof_video_streams_sign_in_android_vr_about` (action)
220. Allow Android VR / visionOS AV1 — `revanced_spoof_video_streams_av1` (toggle)
221. Player JavaScript variant — `revanced_spoof_video_streams_player_js_variant` (select)

## LOW — info/cosmetic/micro, remove candidate (144 ta)

### DeArrow

1. Show a toast if API is unavailable — `revanced_alt_thumbnail_dearrow_connection_toast` (toggle)
2. DeArrow API endpoint — `revanced_alt_thumbnail_dearrow_api_url` (text)

### Swipe controls

3. Swipe overlay background opacity — `revanced_swipe_overlay_background_opacity` (range)

### Video

4. Show a toast — `revanced_remember_video_quality_last_selected_toast` (toggle)
5. Show a toast — `revanced_remember_video_quality_shorts_last_selected_toast` (toggle)
6. Show a toast — `revanced_remember_playback_speed_last_selected_toast` (toggle)
7. Show a toast — `revanced_remember_playback_speed_shorts_last_selected_toast` (toggle)

### Return YouTube Dislike

8. Show a toast if API is unavailable — `ryd_toast_on_connection_error` (toggle)
9. ReturnYouTubeDislike.com — `revanced_ryd_attribution` (action)

### SponsorBlock

10. Show voting button — `sb_voting_button` (toggle)
11. Use compact skip button — `sb_compact_skip_button` (toggle)
12. Skip button duration — `sb_auto_hide_skip_button_duration` (select)
13. Skip toast duration — `sb_toast_on_skip_duration` (select)
14. Show video length without segments — `sb_video_length_without_segments` (toggle)
15. Use square layout — `sb_square_layout` (toggle)
16. Show create new segment button — `sbCreateSegment` (toggle)
17. Adjust new segment step — `sb_create_new_segment_step` (text)
18. View guidelines — `sb_guidelines` (action)
19. Show a toast if API is unavailable — `sb_toast_on_connection_error` (toggle)
20. Enable skip count tracking — `sb_track_skip_count` (toggle)
21. Minimum segment duration — `sb_min_segment_duration` (text)
22. Your private user ID — `sb_private_user_id_Do_Not_Share` (text)
23. Change API URL — `sb_api_url` (text)
24. Import / Export settings — `sb_import_export` (action)
25. Stats — `revanced_sb_stats` (action)
26. sponsor.ajay.app — `revanced_sb_about_api` (action)

### Miscellaneous

27. Disable scrolling speed limit — `revanced_disable_scrolling_speed_limit` (toggle)
28. Change share links to youtu.be — `revanced_replace_links_with_shortener` (toggle)
29. Open default app settings — `revanced_default_app_settings` (action)
30. Open GmsCore settings — `gms_core_settings` (action)
31. Show optimization dialog for GMSCore — `revanced_gms_show_dialog` (toggle)
32. Highlight new settings — `revanced_settings_new_indicator_days` (range)
33. Show settings search history — `revanced_settings_search_history` (toggle)
34. Show summaries for slider settings — `revanced_settings_show_slider_summaries` (toggle)

### Navigation bar

35. Enable narrow navigation buttons — `revanced_enable_narrow_navigation_buttons` (toggle)
36. Enable glass navigation bar — `revanced_navigation_bar_glass` (toggle)
37. Glass opacity — `revanced_navigation_bar_glass_opacity` (range)
38. Round glass navigation bar — `revanced_navigation_bar_glass_round` (toggle)
39. Glass navigation bar edge — `revanced_navigation_bar_glass_edge` (toggle)
40. Glass navigation bar size — `revanced_navigation_bar_glass_height_dialog` (action)
41. Maximum width — `revanced_navigation_bar_glass_width` (range)
42. Button spacing — `revanced_navigation_bar_glass_button_spacing` (range)
43. Bottom spacing — `revanced_navigation_bar_glass_bottom_spacing` (range)

### Carousel shelf

44. About carousel shelf — `revanced_hide_carousel_shelf_about` (action)

### Video filter

45. About keyword filtering — `revanced_hide_keyword_content_about` (action)
46. About view count filtering — `revanced_hide_video_by_view_counts_about` (action)

### Ambient mode

47. Enhanced Ambient mode — `revanced_enhanced_ambient_mode` (toggle)
48. Light strength — `revanced_enhanced_ambient_mode_strength` (range)
49. Light smoothing — `revanced_enhanced_ambient_mode_smoothing` (range)
50. Light blur — `revanced_enhanced_ambient_mode_blur` (range)
51. Keep text readable — `revanced_enhanced_ambient_mode_readable_text` (toggle)
52. Dim while scrolling — `revanced_enhanced_ambient_mode_dim_while_scrolling` (toggle)
53. Dim duration — `revanced_enhanced_ambient_mode_dim_duration` (range)
54. Bypass Ambient mode restrictions — `ambientBypass` (toggle)
55. Disable Ambient mode — `revanced_disable_ambient_mode` (toggle)
56. Disable Ambient mode in fullscreen — `revanced_disable_ambient_mode_in_fullscreen` (toggle)

### Casting

57. Keep the Cast session connected — `revanced_restore_old_cast_behavior` (toggle)
58. Show Cast devices without ads in the Cast menu — `castingAdFree` (toggle)
59. Video quality — `revanced_cast_ad_free_quality` (select)
60. Video codecs — `revanced_cast_ad_free_codecs` (select)

### Comments

61. Hide channel guidelines — `revanced_hide_channel_guidelines` (toggle)

### Fullscreen

62. Quick actions top margin — `revanced_quick_actions_top_margin` (range)

### Haptic feedback

63. Disable chapters haptic feedback — `revanced_disable_haptic_feedback_chapters` (toggle)
64. Disable precise seeking haptics — `revanced_disable_haptic_feedback_precise_seeking` (toggle)
65. Disable tap and hold haptics — `revanced_disable_haptic_feedback_tap_and_hold` (toggle)
66. Disable seek undo haptic feedback — `revanced_disable_haptic_feedback_seek_undo` (toggle)
67. Disable zoom haptic feedback — `revanced_disable_haptic_feedback_zoom` (toggle)
68. Haptic feedback — `haptics` (toggle)

### Live chat translation

69. Translate live chat — `translateLiveChat` (toggle)
70. Translation language — `revanced_live_chat_translate_language` (select)
71. Excluded languages — `revanced_live_chat_translate_exclude` (text)
72. Translation provider — `revanced_live_chat_translate_provider` (select)
73. DeepL API key — `revanced_live_chat_translate_deepl_api_key` (text)
74. Show copy message button — `revanced_live_chat_translate_copy_button` (toggle)
75. Translation style — `revanced_live_chat_translate_style` (select)
76. Bold translated text — `revanced_live_chat_translate_bold` (toggle)
77. Custom translated text color — `revanced_live_chat_translate_use_color` (toggle)
78. Translated text color — `revanced_live_chat_translate_color` (color)
79. Maximum message length — `revanced_live_chat_translate_max_length` (range)

### Miniplayer

80. Glass miniplayer — `revanced_miniplayer_glass` (toggle)
81. Glass miniplayer bottom spacing — `revanced_miniplayer_glass_bottom_spacing` (range)

### Player buttons

82. Control buttons background opacity — `revanced_player_control_buttons_background_opacity` (range)

### Shorts player

83. About Custom actions — `revanced_shorts_custom_actions_about_about` (action)
84. Height percentage of empty space — `revanced_shorts_navigation_bar_height_percentage` (range)

### Spoof video streams

85. Spoofing side effects — `revanced_spoof_video_streams_about` (action)
86. Show in Stats for nerds — `revanced_spoof_video_streams_stats_for_nerds` (toggle)

### Patch information

87. App name — `revanced_app_name` (action)
88. App version — `revanced_app_version` (action)
89. RVX Patches — `revanced_patches_version` (action)
90. Patched date — `revanced_patched_date` (action)
91. Hide ads — `revanced_patch_information_hide_ads` (action)
92. DeArrow — `revanced_patch_information_dearrow` (action)
93. Bypass image region restrictions — `revanced_patch_information_bypass_image_region_restrictions` (action)
94. Disable auto feed refresh — `revanced_patch_information_disable_auto_feed_refresh` (action)
95. Hide feed components — `revanced_patch_information_hide_feed_components` (action)
96. Playback in feeds — `revanced_patch_information_playback_in_feeds` (action)
97. Skip silence — `revanced_patch_information_skip_silence` (action)
98. Change start page — `revanced_patch_information_change_start_page` (action)
99. Disable forced auto captions — `revanced_patch_information_disable_forced_auto_captions` (action)
100. Disable sign in to TV popup — `revanced_patch_information_disable_sign_in_to_tv_popup` (action)
101. Force original audio — `revanced_patch_information_force_original_audio` (action)
102. Hide layout components — `revanced_patch_information_hide_layout_components` (action)
103. Hook download actions — `revanced_patch_information_hook_download_actions` (action)
104. Navigation bar components — `revanced_patch_information_navigation_bar_components` (action)
105. Remove viewer discretion dialog — `revanced_patch_information_remove_viewer_discretion_dialog` (action)
106. Wide search bar — `revanced_patch_information_wide_search_bar` (action)
107. Ambient mode control — `revanced_patch_information_ambient_mode_control` (action)
108. Description components — `revanced_patch_information_description_components` (action)
109. Disable haptic feedback — `revanced_patch_information_disable_haptic_feedback` (action)
110. Disable resuming Miniplayer on startup — `revanced_patch_information_disable_resuming_miniplayer_on_startup` (action)
111. Fullscreen components — `revanced_patch_information_fullscreen_components` (action)
112. Hide action buttons — `revanced_patch_information_hide_action_buttons` (action)
113. Hide comments components — `revanced_patch_information_hide_comments_components` (action)
114. Hide player buttons — `revanced_patch_information_hide_player_buttons` (action)
115. Miniplayer — `revanced_patch_information_miniplayer` (action)
116. Overlay buttons — `revanced_patch_information_overlay_buttons` (action)
117. Feed video actions — `revanced_patch_information_feed_video_actions` (action)
118. Copy text — `revanced_patch_information_copy_text` (action)
119. Picture-in-picture button — `revanced_patch_information_picture_in_picture_button` (action)
120. Player components — `revanced_patch_information_player_components` (action)
121. Reload video — `revanced_patch_information_reload_video` (action)
122. Save to Watch later — `revanced_patch_information_save_to_watch_later` (action)
123. Seekbar components — `revanced_patch_information_seekbar_components` (action)
124. Disable resuming Shorts on startup — `revanced_patch_information_disable_resuming_shorts_on_startup` (action)
125. Shorts components — `revanced_patch_information_shorts_components` (action)
126. Swipe controls — `revanced_patch_information_swipe_controls` (action)
127. Spoof video streams — `revanced_patch_information_spoof_video_streams` (action)
128. Video playback — `revanced_patch_information_video_playback` (action)
129. Bypass URL redirects — `revanced_patch_information_bypass_url_redirects` (action)
130. Change share sheet — `revanced_patch_information_change_share_sheet` (action)
131. Open links externally — `revanced_patch_information_open_links_externally` (action)
132. Remove background playback restrictions — `revanced_patch_information_remove_background_playback_restrictions` (action)
133. Sanitize sharing links — `revanced_patch_information_sanitize_sharing_links` (action)
134. Spoof watch history — `revanced_patch_information_watch_history` (action)
135. Custom branding — `revanced_patch_information_custom_branding_for_youtube` (action)
136. Custom double tap length — `revanced_patch_information_custom_double_tap_length` (action)
137. Custom Shorts action buttons — `revanced_patch_information_custom_shorts_action_buttons` (action)
138. GmsCore support — `revanced_patch_information_gmscore_support` (action)
139. Hide accessibility controls dialog — `revanced_patch_information_hide_accessibility_controls_dialog` (action)
140. Return YouTube Dislike — `revanced_patch_information_return_youtube_dislike` (action)
141. Settings — `revanced_patch_information_settings_for_youtube` (action)
142. SponsorBlock — `revanced_patch_information_sponsorblock` (action)
143. Theme — `revanced_patch_information_theme` (action)
144. Translations — `revanced_patch_information_translations_for_youtube` (action)
