# RVX APK resources analysis — rvx-app-anddea-v21.45.90.apk

Method: Python `zipfile` inventory + hand-written parsers for the binary `AndroidManifest.xml` (AXML string pool + start-element attributes) and `resources.arsc` (global string pool, package type/key string pools, `ResTable_type` entries with config density/night/sdk/lang). No aapt/apktool/jadx used or installed. Nothing extracted except small JSON to `/tmp`. Values below marked exact were decoded from `Res_value` records (color ARGB, dimension complex value, bool/int, string-pool index, resource reference resolved through the id map).

## Package identity (binary manifest, exact)

- package: `anddea.youtube` (resource package id 0x7f, name `anddea.youtube`); versionName `21.45.90`; versionCode `1561311076`; minSdk 29, targetSdk 37, compileSdk 37 (codename DEV)
- application class `com.google.android.apps.youtube.app.YouTubeTikTokRoot_Application`; label ref `@7f1410c2` = ('string', 'revanced_custom_branding_name_custom'); icon ref `@7f110035` = ('mipmap', 'revanced_launcher_revancify_red'); logo ref `@7f080189` = ('drawable', 'action_bar_logo_release'); theme ref `@7f150920` = ('style', 'Theme.YouTube.Light')
- manifest: 420,476 bytes binary AXML, 778 strings in pool, 4,113 elements (60 activity, 257 activity-alias, 40 service, 25 receiver, 10 provider, 57 uses-permission). ReVanced traces: `app.revanced.android.gms` / `app.revanced.android.c2dm.*` permissions, `app.morphe.extension.*` services, `app.reseam.gmscore.*` sign-in, activity-aliases `.revanced_original_1` (label YouTube) / `.revanced_original_2` (label ReVanced Extended), both disabled.

## Archive inventory

- 18,679 zip entries; 506,682,114 bytes uncompressed, 238,045,007 compressed (APK file ~230 MB)
- top level: `res` 17,564, `assets` 664, `com` 256, `lib` 156, `META-INF` 9, `AndroidManifest.xml` 1; 24 dex files; `lib/` 156 = 39 .so x 4 ABIs (arm64-v8a, armeabi-v7a, x86, x86_64); `com/` 256; `META-INF` 9

### Dex files (exact sizes, uncompressed/compressed)

| file | bytes | compressed |
|---|---:|---:|

| `classes.dex` | 8,280,636 | 4,104,198 |
| `classes6.dex` | 7,912,420 | 3,953,006 |
| `classes2.dex` | 7,779,640 | 3,880,711 |
| `classes5.dex` | 7,769,856 | 3,850,598 |
| `classes3.dex` | 7,602,048 | 3,322,060 |
| `classes4.dex` | 7,578,280 | 3,665,589 |
| `classes14.dex` | 7,570,840 | 3,070,011 |
| `classes7.dex` | 7,192,628 | 2,799,836 |
| `classes16.dex` | 5,371,768 | 2,180,515 |
| `classes8.dex` | 590,768 | 243,689 |
| `classes20.dex` | 572,364 | 139,139 |
| `classes18.dex` | 448,268 | 191,420 |
| `classes19.dex` | 188,168 | 77,954 |
| `classes24.dex` | 172,028 | 48,812 |
| `classes22.dex` | 125,540 | 56,676 |
| `classes10.dex` | 101,164 | 49,006 |
| `classes9.dex` | 76,188 | 39,639 |
| `classes21.dex` | 56,348 | 16,324 |
| `classes11.dex` | 30,180 | 15,001 |
| `classes12.dex` | 21,392 | 11,224 |
| `classes13.dex` | 15,396 | 8,065 |
| `classes15.dex` | 10,660 | 4,463 |
| `classes23.dex` | 5,992 | 2,409 |
| `classes17.dex` | 656 | 380 |

Dex total 69,473,228 bytes uncompressed across 24 files. Eight large dex (classes–classes7, classes14, classes16: 5.4–8.3 MB each) carry stock YouTube; the small ones (classes9–13, 15, 17–24, 656 B–590 KB) are where patch/extension code typically lands — that split is an inference from size, not proven without decompiling.

## res/ layout on disk — mostly flattened/obfuscated

- `res/` total 17,564 files: 15,570 sit directly in `res/` with short obfuscated names (e.g. `res/0aM.xml`, `res/1F2.png` — stock YouTube resource shrinking/flattening), only 1,994 keep real directory names, and those are almost all ReVanced-added: `drawable` 791, `color` 303, `drawable-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}` 116–117 each, `mipmap-*` 42 per density + 21 anydpi, `color-v31` 44, `color-v23` 11, `layout` 10, `raw` 12, `color-night-v8` 5, `xml` 4, `color-v34` 1.
- By extension: `.png` 9,959, `.xml` 6,119, `.webp` 1,303, `.json` 62, `.glsl` 28, `(none)` 22, `.dat` 15, `.binarypb` 14, `.ogg` 14, `.ttf` 10, `.jpg` 5, `.js` 5, `.riv` 4, `.mp4` 1, `.gif` 1, `.pb` 1, `.html` 1
- Consequence: filename inventory alone cannot name stock layouts/drawables. `resources.arsc` is the map: each entry's string value is the real file path (e.g. color selectors point at `res/color/abc_...xml`, layouts at flattened `res/<hash>.xml`).

## resources.arsc (exact parse)

- 21,823,828 bytes; 1 package (`anddea.youtube`, id 127); global string pool 202,739 strings; key pool 29,919 names; 273,437 typed entries across all configs.

| type | entries (all configs) | unique names |
|---|---:|---:|

| string | 228,024 | 3,172 |
| drawable | 14,355 | 5,554 |
| plurals | 7,560 | 93 |
| id | 5,425 | 5,425 |
| dimen | 4,984 | 4,541 |
| style | 3,399 | 3,243 |
| color | 3,299 | 2,838 |
| attr | 2,712 | 2,712 |
| layout | 2,048 | 1,953 |
| array | 448 | 42 |
| integer | 282 | 241 |
| mipmap | 261 | 71 |
| raw | 184 | 184 |
| anim | 161 | 145 |
| animator | 61 | 61 |
| bool | 56 | 37 |
| xml | 47 | 47 |
| fraction | 45 | 32 |
| font | 35 | 35 |
| interpolator | 31 | 31 |
| menu | 16 | 16 |
| transition | 4 | 4 |

String entries (228,024) are mostly locales of 3,172 unique keys. There is no `res/values/` in an APK — values live only here.

## ReVanced/RVX-named resources

- 1,596 files on disk carry `revanced`/`rvx` in the path (787 xml, 715 png, 94 json under assets/reseam); in arsc, 3,462 entries / 1,944 unique (type,name) pairs: drawable 1263, style 967, string 907, mipmap 231, id 51, color 27, layout 8, array 7, dimen 1 (entries) — unique: drawable 859, style 875, mipmap 63, id 51, string 53, color 27, layout 8, array 7, dimen 1.
- The style bulk (875) is the custom-branding splash matrix: `revanced_theme_splash_*` / `revanced_custom_branding_system_splash_<icon>__dark_<theme>` combinations (icon variant x dark theme x no_icon). Drawable bulk is branding splash/header art + `$revanced_...__N` vector-drawable sub-paths.

### revanced layouts (all 8, exact)

- `layout/revanced_custom_list_item_checked`
- `layout/revanced_icon_list_item`
- `layout/revanced_legacy_youtube_controls_fullscreen_button`
- `layout/revanced_preference_with_icon`
- `layout/revanced_sb_inline_sponsor_overlay`
- `layout/revanced_sb_new_segment`
- `layout/revanced_sb_skip_sponsor_button`
- `layout/revanced_subtitle_overlay_layout`

### revanced ids (all 51, exact)

`revanced_always_repeat_button`, `revanced_always_repeat_button_placeholder`, `revanced_check_icon`, `revanced_check_icon_placeholder`, `revanced_copy_video_url_button`, `revanced_copy_video_url_button_placeholder`, `revanced_copy_video_url_timestamp_button`, `revanced_copy_video_url_timestamp_button_placeholder`, `revanced_custom_icon`, `revanced_dearrow_vote_button`, `revanced_external_download_button`, `revanced_external_download_button_placeholder`, `revanced_gemini_button`, `revanced_gemini_button_placeholder`, `revanced_google_vot_button`, `revanced_google_vot_button_placeholder`, `revanced_item_icon`, `revanced_item_text`, `revanced_loop_segment_button`, `revanced_loop_segment_button_placeholder`, `revanced_mute_volume_button`, `revanced_mute_volume_button_placeholder`, `revanced_overlay_buttons_bottom_margin`, `revanced_overlay_buttons_scroll_view`, `revanced_pip_button`, `revanced_play_all_button`, `revanced_play_all_button_placeholder`, `revanced_playback_speed_dialog_button`, `revanced_playback_speed_dialog_button_placeholder`, `revanced_reload_video_button`, `revanced_save_to_watch_later_button`, `revanced_sb_create_segment_button`, `revanced_sb_new_segment_adjust`, `revanced_sb_new_segment_compare`, `revanced_sb_new_segment_container`, `revanced_sb_new_segment_drag_handle`, `revanced_sb_new_segment_edit`, `revanced_sb_new_segment_forward`, `revanced_sb_new_segment_publish`, `revanced_sb_new_segment_rewind`, `revanced_sb_new_segment_view`, `revanced_sb_skip_highlight_button`, `revanced_sb_skip_sponsor_button`, `revanced_sb_skip_sponsor_button_container`, `revanced_sb_skip_sponsor_button_icon`, `revanced_sb_skip_sponsor_button_text`, `revanced_sb_voting_button`, `revanced_vot_button`, `revanced_vot_button_placeholder`, `revanced_whitelist_button`, `revanced_whitelist_button_placeholder`

### revanced drawables, non-branding (exact)

`revanced_adaptive_monochrome_afn_blue`, `revanced_adaptive_monochrome_afn_red`, `revanced_adaptive_monochrome_mmt`, `revanced_adaptive_monochrome_mmt_blue`, `revanced_adaptive_monochrome_mmt_green`, `revanced_adaptive_monochrome_mmt_orange`, `revanced_adaptive_monochrome_mmt_pink`, `revanced_adaptive_monochrome_mmt_turquoise`, `revanced_adaptive_monochrome_mmt_yellow`, `revanced_adaptive_monochrome_revancify_blue`, `revanced_adaptive_monochrome_revancify_red`, `revanced_adaptive_monochrome_squid_game`, `revanced_adaptive_monochrome_xisr_aurora`, `revanced_adaptive_monochrome_xisr_evergreen`, `revanced_adaptive_monochrome_xisr_special`, `revanced_adaptive_monochrome_xisr_white`, `revanced_adaptive_monochrome_xisr_winter`, `revanced_adaptive_monochrome_xisr_yellow`, `revanced_app_refresh_rate_icon`, `revanced_bypass_url_redirects_icon`, `revanced_change_player_flyout_menu_toggle_icon`, `revanced_change_start_page_icon`, `revanced_change_youtube_header_icon`, `revanced_circle_mask`, `revanced_copy_button`, `revanced_copy_timestamp_button`, `revanced_credits_icon`, `revanced_custom_dpi_icon`, `revanced_dark_theme_icon`, `revanced_dearrow_vote_button_icon`, `revanced_debug_export_logs_to_file_icon`, `revanced_debug_icon`, `revanced_debug_logs_clear_buffer_icon`, `revanced_default_playback_audio_pitch_icon`, `revanced_default_playback_speed_shorts_icon`, `revanced_default_video_quality_wifi_icon`, `revanced_default_video_quality_wifi_shorts_icon`, `revanced_disable_default_playback_speed_music_icon`, `revanced_disable_drc_audio_icon`, `revanced_disable_hdr_video_icon`, `revanced_disable_quic_protocol_icon`, `revanced_disable_resuming_miniplayer_icon`, `revanced_disable_scrolling_speed_limit_icon`, `revanced_disable_vp9_codec_icon`, `revanced_enable_gradient_loading_screen_icon`, `revanced_enable_opus_codec_icon`, `revanced_enable_watch_next_processing_delay_icon`, `revanced_enable_wide_search_bar_icon`, `revanced_external_download_button`, `revanced_fill_bell_cairo_black_24`, `revanced_fullscreen_video_scale_fit`, `revanced_fullscreen_video_scale_stretch`, `revanced_fullscreen_video_scale_zoom`, `revanced_gemini_button`, `revanced_gemini_copy`, `revanced_gemini_send`, `revanced_glass_menus_screen_icon`, `revanced_google_vot_button`, `revanced_google_vot_button_activated_icon`, `revanced_google_vot_button_icon`, `revanced_hide_album_card_icon`, `revanced_hide_clip_button_icon`, `revanced_hide_connect_button_icon`, `revanced_hide_courses_menu_icon`, `revanced_hide_fashion_menu_icon`, `revanced_hide_floating_button_icon`, `revanced_hide_floating_microphone_icon`, `revanced_hide_gaming_menu_icon`, `revanced_hide_hype_button_icon`, `revanced_hide_image_shelf_icon`, `revanced_hide_learning_menu_icon`, `revanced_hide_live_menu_icon`, `revanced_hide_memberships_menu_icon`, `revanced_hide_movies_menu_icon`, `revanced_hide_music_menu_icon`, `revanced_hide_navigation_create_button_icon`, `revanced_hide_navigation_home_button_icon`, `revanced_hide_navigation_subscriptions_button_icon`, `revanced_hide_news_menu_icon`, `revanced_hide_playables_menu_icon`, `revanced_hide_player_cast_button_icon`, `revanced_hide_player_collapse_button_icon`, `revanced_hide_player_flyout_menu_audio_track_icon`, `revanced_hide_player_flyout_menu_help_icon`, `revanced_hide_player_flyout_menu_lock_screen_icon`, `revanced_hide_player_flyout_menu_playback_speed_icon`, `revanced_hide_player_flyout_menu_sleep_timer_icon`, `revanced_hide_player_flyout_menu_stable_volume_icon`, `revanced_hide_player_flyout_menu_stats_for_nerds_icon`, `revanced_hide_player_flyout_menu_watch_in_vr_icon`, `revanced_hide_player_flyout_on_the_go_icon`, `revanced_hide_player_previous_next_button_icon`, `revanced_hide_player_youtube_music_button_icon`, `revanced_hide_playlist_button_icon`, `revanced_hide_quick_actions_comment_button_icon`, `revanced_hide_quick_actions_like_button_icon`, `revanced_hide_quick_actions_more_button_icon`, `revanced_hide_quick_actions_open_mix_playlist_button_icon`, `revanced_hide_report_button_icon`, `revanced_hide_rewards_button_icon`, `revanced_hide_search_bar_back_button_icon`, `revanced_hide_shop_button_icon`, `revanced_hide_shorts_green_screen_button_icon`, `revanced_hide_shorts_hashtag_button_icon`, `revanced_hide_shorts_location_button_icon`, `revanced_hide_shorts_new_posts_button_icon`, `revanced_hide_shorts_remix_button_icon`, `revanced_hide_shorts_save_music_button_icon`, `revanced_hide_shorts_share_button_icon`, `revanced_hide_shorts_shelf_search_icon`, `revanced_hide_shorts_sound_button_icon`, `revanced_hide_shorts_stickers_icon`, `revanced_hide_shorts_tagged_products_icon`, `revanced_hide_shorts_trends_button_icon`, `revanced_hide_shorts_use_this_sound_button_icon`, `revanced_hide_shorts_use_this_template_button_icon`, `revanced_hide_shorts_video_title_icon`, `revanced_hide_sports_menu_icon`, `revanced_hide_stop_ads_button_icon`, `revanced_hide_thanks_button_icon`, `revanced_hide_visual_spacer_icon`, `revanced_hide_youtube_kids_menu_icon`, `revanced_hide_youtube_studio_menu_icon`, `revanced_ic_music_note`, `revanced_ic_sc_brightness_auto`, `revanced_ic_sc_brightness_full`, `revanced_ic_sc_brightness_high`, `revanced_ic_sc_brightness_low`, `revanced_ic_sc_brightness_manual`, `revanced_ic_sc_brightness_medium`, `revanced_ic_sc_seek`, `revanced_ic_sc_speed`, `revanced_ic_sc_volume_high`, `revanced_ic_sc_volume_low`, `revanced_ic_sc_volume_mute`, `revanced_ic_sc_volume_normal`, `revanced_ic_slow_motion_video`, `revanced_ic_sync`, `revanced_ic_sync_off`, `revanced_language_icon`, `revanced_light_theme_icon`, `revanced_loop_segment_button`, `revanced_loop_segment_button_active_icon`, `revanced_loop_segment_button_icon`, `revanced_loop_segment_button_start_icon`, `revanced_mute_volume_button`, `revanced_notification_icon_afn_blue`, `revanced_notification_icon_afn_red`, `revanced_notification_icon_mmt`, `revanced_notification_icon_mmt_blue`, `revanced_notification_icon_mmt_green`, `revanced_notification_icon_mmt_orange`, `revanced_notification_icon_mmt_pink`, `revanced_notification_icon_mmt_turquoise`, `revanced_notification_icon_mmt_yellow`, `revanced_notification_icon_revancify_blue`, `revanced_notification_icon_revancify_red`, `revanced_notification_icon_squid_game`, `revanced_notification_icon_vanced_black`, `revanced_notification_icon_vanced_light`, `revanced_notification_icon_xisr_aurora`, `revanced_notification_icon_xisr_evergreen`, `revanced_notification_icon_xisr_special`, `revanced_notification_icon_xisr_white`, `revanced_notification_icon_xisr_winter`, `revanced_notification_icon_xisr_yellow`, `revanced_notification_icon_youtube_black`, `revanced_offline_aspect`, `revanced_offline_audio_track`, `revanced_offline_back`, `revanced_offline_check`, `revanced_offline_close`, `revanced_offline_closed_captions`, `revanced_offline_download`, `revanced_offline_next`, `revanced_offline_pause`, `revanced_offline_play`, `revanced_offline_previous`, `revanced_offline_rotate`, `revanced_offline_search`, `revanced_offline_sort`, `revanced_offline_speed`, `revanced_offline_sponsorblock`, `revanced_offline_voice_over`, `revanced_open_links_externally_icon`, `revanced_overlay_button_always_repeat_icon`, `revanced_overlay_button_background`, `revanced_overlay_button_copy_video_url_icon`, `revanced_overlay_button_copy_video_url_timestamp_icon`, `revanced_overlay_button_external_downloader_icon`, `revanced_overlay_button_loop_segment_icon`, `revanced_overlay_button_play_all_icon`, `revanced_overlay_button_speed_dialog_icon`, `revanced_overlay_button_whitelist_icon`, `revanced_overlay_buttons_max_landscape_icon`, `revanced_overlay_buttons_max_portrait_icon`, `revanced_override_play_next_in_queue_icon`, `revanced_pip_button`, `revanced_pip_button_bold`, `revanced_play_all_button`, `revanced_playback_buffer_size_icon`, `revanced_playback_speed_dialog_button`, `revanced_post_buttons_screen_icon`, `revanced_potoken_provider_icon`, `revanced_preference_screen_action_buttons_icon`, `revanced_preference_screen_ads_icon`, `revanced_preference_screen_alt_thumbnails_icon`, `revanced_preference_screen_ambient_mode_icon`, `revanced_preference_screen_carousel_shelf_icon`, `revanced_preference_screen_category_bar_icon`, `revanced_preference_screen_community_posts_icon`, `revanced_preference_screen_custom_filter_icon`, `revanced_preference_screen_explore_menu_icon`, `revanced_preference_screen_feed_icon`, `revanced_preference_screen_fullscreen_icon`, `revanced_preference_screen_gemini_icon`, `revanced_preference_screen_import_export_icon`, `revanced_preference_screen_misc_icon`, `revanced_preference_screen_navigation_bar_icon`, `revanced_preference_screen_player_buttons_icon`, `revanced_preference_screen_player_flyout_menu_icon`, `revanced_preference_screen_player_icon`, `revanced_preference_screen_return_youtube_username_icon`, `revanced_preference_screen_ryd_icon`, `revanced_preference_screen_sb_icon`, `revanced_preference_screen_seekbar_icon`, `revanced_preference_screen_settings_menu_icon`, `revanced_preference_screen_shorts_icon`, `revanced_preference_screen_swipe_controls_icon`, `revanced_preference_screen_theme_settings_icon`, `revanced_preference_screen_toolbar_icon`, `revanced_preference_screen_video_description_icon`, `revanced_preference_screen_video_icon`, `revanced_preference_screen_vot_icon`, `revanced_reload_video`, `revanced_reload_video_bold`, `revanced_reload_video_icon`, `revanced_remove_viewer_discretion_dialog_icon`, `revanced_repeat_button`, `revanced_restore_old_video_action_bar_icon`, `revanced_rvx_settings_icon_afn_blue`, `revanced_rvx_settings_icon_afn_red`, `revanced_rvx_settings_icon_mmt`, `revanced_rvx_settings_icon_mmt_blue`, `revanced_rvx_settings_icon_mmt_green`, `revanced_rvx_settings_icon_mmt_orange`, `revanced_rvx_settings_icon_mmt_pink`, `revanced_rvx_settings_icon_mmt_turquoise`, `revanced_rvx_settings_icon_mmt_yellow`, `revanced_rvx_settings_icon_original`, `revanced_rvx_settings_icon_revancify_blue`, `revanced_rvx_settings_icon_revancify_red`, `revanced_rvx_settings_icon_squid_game`, `revanced_rvx_settings_icon_vanced_black`, `revanced_rvx_settings_icon_vanced_light`, `revanced_rvx_settings_icon_xisr_aurora`, `revanced_rvx_settings_icon_xisr_evergreen`, `revanced_rvx_settings_icon_xisr_special`, `revanced_rvx_settings_icon_xisr_white`, `revanced_rvx_settings_icon_xisr_winter`, `revanced_rvx_settings_icon_xisr_yellow`, `revanced_rvx_settings_icon_youtube`, `revanced_rvx_settings_icon_youtube_black`, `revanced_sanitize_sharing_links_icon`, `revanced_save_to_watch_later_button`, `revanced_save_to_watch_later_button_bold`, `revanced_save_to_watch_later_button_icon`, `revanced_sb_adjust`, `revanced_sb_backward`, `revanced_sb_compare`, `revanced_sb_drag_handle`, `revanced_sb_edit`, `revanced_sb_forward`, `revanced_sb_logo`, `revanced_sb_logo_bold`, `revanced_sb_new_segment_background`, `revanced_sb_publish`, `revanced_sb_skip_next`, `revanced_sb_skip_sponsor_button_background`, `revanced_sb_voting`, `revanced_sb_voting_bold`, `revanced_search_comments_button`, `revanced_search_comments_button_active`, `revanced_search_comments_button_active_bold`, `revanced_search_comments_button_bold`, `revanced_set_transcript_cookies_icon`, `revanced_settings_cairo_key_icon`, `revanced_settings_custom_checkmark`, `revanced_settings_icon`, `revanced_settings_key_icon`, `revanced_settings_new_indicator_days_icon`, `revanced_settings_rounded_corners_background`, `revanced_settings_screen_02_dearrow`, `revanced_settings_screen_02_dearrow_bold`, `revanced_settings_search_icon`, `revanced_settings_search_remove`, `revanced_settings_toolbar_arrow_left`, `revanced_shorts_autoplay_icon`, `revanced_skip_silence_icon`, `revanced_splash_screen_animation_style_icon`, `revanced_spoof_video_streams_screen_icon`, `revanced_swipe_bottom_zone_icon`, `revanced_swipe_haptic_feedback_icon`, `revanced_swipe_horizontal_zone_icon`, `revanced_swipe_left_zone_icon`, `revanced_swipe_lowest_value_enable_auto_brightness_icon`, `revanced_swipe_overlay_background_opacity_icon`, `revanced_swipe_overlay_progress_brightness_color_icon`, `revanced_swipe_overlay_progress_volume_color_icon`, `revanced_swipe_overlay_style_icon`, `revanced_swipe_overlay_timeout_icon`, `revanced_swipe_press_to_engage_icon`, `revanced_swipe_right_zone_icon`, `revanced_swipe_save_and_restore_brightness_icon`, `revanced_swipe_threshold_icon`, `revanced_swipe_top_zone_icon`, `revanced_translations_icon`, `revanced_video_codec_icon`, `revanced_volume_muted_button`, `revanced_volume_unmuted_button`, `revanced_vot_bold_button_icon`, `revanced_vot_button`, `revanced_vot_button_activated_icon`, `revanced_vot_button_icon`, `revanced_watch_later_selected`, `revanced_whitelist_button`, `revanced_yt_dearrow`, `revanced_yt_dearrow_bold`


Branding drawables: 517 unique names (splash/header/wordmark per icon variant, 5 densities for png headers/splashes).

### revanced colors (all 27, exact default-config values)

| name | value |
|---|---|
| `revanced_patch_option_dark_theme_color` | #FF000000 |
| `revanced_patch_option_light_theme_color` | #FFFFFFFF |
| `revanced_runtime_dark_theme_black0` | #FF282828 |
| `revanced_runtime_dark_theme_black0_opacity60` | #99282828 |
| `revanced_runtime_dark_theme_black1` | #FF212121 |
| `revanced_runtime_dark_theme_black1_opacity95` | #F2212121 |
| `revanced_runtime_dark_theme_black1_opacity98` | #FA212121 |
| `revanced_runtime_dark_theme_black2` | #FF181818 |
| `revanced_runtime_dark_theme_black3` | #FF0F0F0F |
| `revanced_runtime_dark_theme_black4` | #FF030303 |
| `revanced_runtime_dark_theme_black_pure` | #FF000000 |
| `revanced_runtime_dark_theme_black_pure_opacity60` | #99000000 |
| `revanced_runtime_dark_theme_black_pure_opacity80` | #CC000000 |
| `revanced_runtime_dark_theme_material_grey_800` | #FF424242 |
| `revanced_runtime_dark_theme_material_grey_850` | #FF303030 |
| `revanced_runtime_dark_theme_material_grey_900` | #FF212121 |
| `revanced_runtime_dark_theme_ref_color_constants_colors_mainstage_grey20` | #FF2D2D31 |
| `revanced_runtime_dark_theme_ref_color_constants_colors_mainstage_grey25` | #FF2A2A2D |
| `revanced_runtime_dark_theme_ref_color_constants_colors_mainstage_grey5` | #FF141416 |
| `revanced_runtime_dark_theme_status_bar_background_dark` | #FF131313 |
| `revanced_runtime_light_theme_color` | #FFFFFFFF |
| `revanced_runtime_light_theme_color_opacity70` | #B3FFFFFF |
| `revanced_runtime_modern_white2` | #FFF9F9F9 |
| `revanced_runtime_modern_white3` | #FFF1F1F1 |
| `revanced_runtime_modern_white4` | #FFE9E9E9 |
| `revanced_snack_bar_color_dark` | @color/yt_black3 = @color/revanced_runtime_dark_theme_black3 = #FF0F0F0F |
| `revanced_snack_bar_color_light` | @color/yt_white3 = @color/revanced_runtime_light_theme_color = #FFFFFFFF |

### revanced dimen / arrays / strings

- dimen: `revanced_zero_padding` = 0dp (only revanced dimen — RVX settings UI dimensions are NOT in arsc, see reseam below)
- arrays (7): `revanced_custom_branding_icon_entries`, `revanced_custom_branding_icon_entry_values`, `revanced_custom_branding_name_entries`, `revanced_custom_branding_name_entry_values`, `revanced_settings_name_entry_values`, `revanced_vot_caption_language_entries`, `revanced_vot_caption_language_entry_values`
- strings (53 unique keys, mostly cast/VOT): `revanced_app_refresh_rate_default`, `revanced_cast_ad_free_cast_menu_summary`, `revanced_cast_ad_free_cast_menu_title`, `revanced_cast_ad_free_casting`, `revanced_cast_ad_free_codecs_summary`, `revanced_cast_ad_free_codecs_title`, `revanced_cast_ad_free_failed`, `revanced_cast_ad_free_no_streams`, `revanced_cast_ad_free_notification_channel`, `revanced_cast_ad_free_pause`, `revanced_cast_ad_free_play`, `revanced_cast_ad_free_preparing`, `revanced_cast_ad_free_quality_summary`, `revanced_cast_ad_free_quality_title`, `revanced_cast_ad_free_stop`, `revanced_cast_screen_summary`, `revanced_cast_screen_title`, `revanced_custom_branding_default_icon`, `revanced_custom_branding_default_name_index`, `revanced_custom_branding_main_activity`, `revanced_custom_branding_name_custom`, `revanced_custom_branding_original_app_name`, `revanced_custom_branding_original_launcher`, `revanced_fullscreen_video_scale_button_title`, `revanced_language_DEFAULT`, `revanced_offline_video_quality_1440p`, `revanced_offline_video_quality_2160p`, `revanced_overlay_button_always_repeat_title`, `revanced_overlay_button_copy_video_url_timestamp_title`, `revanced_overlay_button_copy_video_url_title`, `revanced_overlay_button_external_downloader_title`, `revanced_overlay_button_gemini_summarize_title`, `revanced_overlay_button_loop_segment_title`, `revanced_overlay_button_mute_volume_title`, `revanced_overlay_button_play_all_title`, `revanced_overlay_button_speed_dialog_title`, `revanced_overlay_button_vot_title`, `revanced_overlay_button_whitelist_title`, `revanced_replace_time_stamp_action_title`, `revanced_restore_old_cast_behavior_summary`, `revanced_restore_old_cast_behavior_title`, `revanced_sb_enable_create_segment`, `revanced_sb_enable_voting`, `revanced_sb_new_segment_adjust`, `revanced_sb_new_segment_compare`, `revanced_sb_new_segment_edit`, `revanced_sb_new_segment_forward`, `revanced_sb_new_segment_publish`, `revanced_sb_new_segment_rewind`, `revanced_sb_segments_highlight`, `revanced_sb_skip_button_compact`, `revanced_settings_title`, `revanced_vot_tts_sample`

## Stock shell resources that define the UI (exact names; values where scalar)

### Layouts — 1,953 unique. Relevant subsets (counts + exact names)

- **settings** (8): `linked_account_settings_dialog_main`, `new_settings_with_toolbar`, `photo_picker_fullscreen_error_remove_settings`, `pref_smart_downloads_storage_controls_settings_with_toolbar`, `settings_section_title`, `settings_toolbar`, `voice_feature_settings_fragment`, `voice_search_activity_with_feature_settings`
- **toolbar** (15): `abc_screen_toolbar`, `comment_action_toolbar`, `comment_moderation_toolbar`, `expandy_toolbar`, `ime_custom_toolbar`, `lc_sharedmde_toolbar`, `new_settings_with_toolbar`, `postv21_comment_action_fullwidth_toolbar`, `pref_smart_downloads_storage_controls_settings_with_toolbar`, `settings_toolbar`, `shorts_camera_expandy_toolbar`, `shorts_camera_expandy_toolbar_playground_arm2`, `shorts_camera_toolbar_button`, `shorts_edit_toolbar`, `yt_generated_thumbnails_toolbar_view`
- **miniplayer/mini** (10): `appwidget_mini`, `lc_floating_mini_camera`, `mdx_next_gen_fiji_minibar`, `mini_app_ad_tap_feedback`, `mini_app_layout`, `mini_app_layout_with_overlays`, `mini_player_error_view`, `miniplayer_chevron_container`, `modern_miniplayer_controls_overlay`, `modern_miniplayer_icon_only_skip_ad_button`
- **seek** (12): `default_seek_bar`, `inline_seek_backwards_toggle`, `inline_seek_backwards_toggle_redesign`, `inline_seek_forward_toggle`, `inline_seek_forward_toggle_redesign`, `music_scrubber_dsp_seekbar`, `preference_widget_seekbar`, `preference_widget_seekbar_material`, `quick_seek_overlay`, `quick_seek_overlay_container`, `timeline_seekbar`, `youtube_heatseeker`
- **navigation/nav** (30): `autonav_elements_container`, `autonav_info_panel`, `autonav_preview`, `autonav_thumbnail`, `autonav_toggle`, `channel_page_navigation_buttons`, `design_navigation_item`, `design_navigation_item_header`, `design_navigation_item_separator`, `design_navigation_item_subheader`, `design_navigation_menu`, `design_navigation_menu_item`, `explicit_actions_autonav_view`, `explicit_actions_autonav_view_modern_type`, `lite_autonav_overlay`, `navigation_bar_background_view`, `navigation_dropdown_item_layout`, `navigation_dropdown_layout`, `pivot_bar_icon_only_item_progress_indicator`, `pivot_bar_new_content_count`, `pivot_bar_new_content_dot`, `pivot_bar_upload_indicator`, `pivot_bar_upload_indicator_v2`, `pivot_header`, `player_navigation_controls`, `player_overlay_autonav_toggle`, `reel_player_navigation_controls`, `search_nav_suggestion_entry`, `set_content_mdx_autonav_footer`, `size_adjustable_lite_autonav_overlay`
- **home** (31): `close_button_or_contextual_menu_anchor_home`, `home_ads_panel`, `home_ads_panel_bottom_sheet`, `home_browse_ghostcard`, `home_pinned_floating_tab_button_layout`, `home_tab_new_content_indicator`, `home_tabs_bar_hosted`, `home_tabs_bar_image_tab`, `home_tabs_bar_text_tab`, `home_tabs_bar_text_tab_modern_type`, `home_tabs_bar_text_tab_modern_type_with_new_indicator`, `home_tabs_bar_text_tab_pre_modern`, `modern_home_tabs_bar_image_tab`, `photo_picker_google_photos_home_fragment`, `photo_picker_google_photos_home_fragment_art_style`, `promoted_sparkles_text_ctd_home`, `promoted_sparkles_text_ctd_home_compact_form`, `promoted_sparkles_text_ctd_home_compact_form_landscape`, `promoted_sparkles_text_ctd_home_landscape`, `promoted_sparkles_text_ctd_home_themed_cta_compact_form`
- **player (67 total, first 30)** (67): `elevated_player_comments_ghost_card`, `inline_muted_video_full_bleed_for_player_reparenting`, `inline_player_overlay`, `lc_live_react_player_controls_overlay`, `mini_player_error_view`, `miniplayer_chevron_container`, `modern_miniplayer_controls_overlay`, `modern_miniplayer_icon_only_skip_ad_button`, `next_gen_watch_layout_no_player_fragment_container`, `player_cast_mdx_entry_point_button`, `player_cast_media_route_button`, `player_content_rating_view`, `player_control_button`, `player_error_action_buttons`, `player_fragment`, `player_heading_view_container`, `player_message_overlay`, `player_navigation_controls`, `player_overflow_button_container`, `player_overlay`, `player_overlay_autonav_toggle`, `player_overlays`, `player_timely_shelf_view`, `playerless_thumbnail`, `reel_player_back_button`, `reel_player_badge`, `reel_player_badge2`, `reel_player_contextual_header`, `reel_player_csi_overlay`, `reel_player_edu_vertical`
- **watch (102 total, first 25)** (102): `co_watch_dialog`, `fullscreen_watch_next_chips`, `keep_watching_skip_ad_button`, `mdx_next_gen_fiji_watch`, `next_gen_watch_layout_no_player_fragment_container`, `promoted_sparkles_text_ctd_watch_15_click`, `promoted_sparkles_text_ctd_watch_grid_form_stark_ad_badge`, `promoted_sparkles_text_ctd_watch_themed_cta_compact_form`, `promoted_sparkles_text_ctd_watch_wide_form`, `promoted_sparkles_text_product_watch`, `promoted_sparkles_text_watch_15_click`, `promoted_sparkles_text_watch_grid_form_stark_ad_badge`, `promoted_sparkles_text_watch_wide_form`, `reel_watch_fragment`, `reel_watch_fragment_linear`, `reel_watch_pager_fragment`, `reel_watch_pane_fragment`, `reel_watch_splash_title_screen`, `reel_watch_survey_page`, `remote_watch_dialog_fragment`, `simple_watch_action_bar_ghost_card`, `single_next_gen_watch_layout_with_view_stub`, `single_next_gen_watch_layout_with_view_stub_for_player_reparent`, `single_next_gen_watch_layout_with_view_stub_for_player_reparent_optimized`, `single_next_gen_watch_layout_with_view_stub_optimized`
- **shorts/reel player** (23): `reel_player_back_button`, `reel_player_badge`, `reel_player_badge2`, `reel_player_contextual_header`, `reel_player_csi_overlay`, `reel_player_edu_vertical`, `reel_player_end_page`, `reel_player_end_page_vert`, `reel_player_error`, `reel_player_error_stub`, `reel_player_loading_spinner`, `reel_player_navigation_controls`, `reel_player_overlay`, `reel_player_overlay_scrims`, `reel_player_overlay_tap_feedback`, `reel_player_overlay_tap_feedback_shorts_heart`, `reel_player_overlay_tap_feedback_shorts_heart_with_lens`, `reel_player_overlay_tap_feedback_with_lens`, `reel_player_page`, `reel_player_paused_state`
- **controls** (34): `center_interactive_inline_muted_controls`, `elevated_controls_layout`, `engagement_panel_premium_controls_title_container`, `floaty_bar_controls`, `hide_controls_custom_title`, `inline_muted_controls_overlay`, `inline_muted_controls_overlay_optimized`, `interactive_inline_muted_controls`, `interactive_inline_muted_controls_optimized`, `iwf_a11y_controls`, `iwf_a11y_controls_with_lens`, `large_controls_scrubber_ui_container`, `lc_live_react_player_controls_overlay`, `media_preview_controls_overlay`, `modern_miniplayer_controls_overlay`, `player_navigation_controls`, `pref_offline_smart_downloads_storage_controls`, `pref_smart_downloads_storage_controls_settings_with_toolbar`, `reel_player_navigation_controls`, `revanced_legacy_youtube_controls_fullscreen_button`
- **subtitle** (4): `account_compact_link_subtitle`, `compact_link_subtitle`, `revanced_subtitle_overlay_layout`, `youtube_controls_overlay_subtitle_button`
- **quality/speed** (6): `gm3_internal_speed_dial_item`, `offline_stream_quality_option`, `reel_speedmaster_edu`, `reel_speedmaster_indicator_chip`, `shorts_camera_speed_template`, `video_quality_bottom_sheet_list_fragment_title`
- **download** (13): `download_thumbnail_button`, `downloads_page_entry_point`, `downloads_page_fragment_with_constraint_layout`, `pref_category_smart_downloads_storage_use`, `pref_offline_smart_downloads_storage`, `pref_offline_smart_downloads_storage_controls`, `pref_smart_downloads_low_disk_error`, `pref_smart_downloads_storage_controls_settings_with_toolbar`, `pref_smart_downloads_storage_use_radio_button`, `pref_smart_downloads_storage_use_radio_button_with_icon`, `smart_downloads_divider`, `smart_downloads_error_message`, `smart_downloads_storage_controls_fragment`
- **sponsor** (25): `channel_header_info_with_sponsorship`, `channel_header_info_with_sponsorship_v2`, `companion_sponsored_button`, `pip_sponsored_ad_overlay`, `revanced_sb_inline_sponsor_overlay`, `revanced_sb_skip_sponsor_button`, `slim_owner_with_sponsorship`, `slim_owner_with_sponsorship_reduced_margins`, `sponsorships_alert_layout`, `sponsorships_celebration_dialog_layout`, `sponsorships_celebration_layout`, `sponsorships_engagement_panel`, `sponsorships_expandable_message_layout`, `sponsorships_header_layout`, `sponsorships_header_layout_celebration`

Note: no `library` layout and no stock `splash` layout (only `reel_watch_splash_title_screen`) — splash is theme/drawable driven. Layout XML bodies are binary AXML; names above are exact, internal view hierarchy/attributes were not decoded in this pass.

### Drawables/icons — 5,554 unique

- **tab/nav icons** (18): `ic_tab_account`, `ic_tab_home`, `ic_tab_new_content`, `ic_tab_share`, `ic_tab_subscriptions`, `ic_tab_trending`, `yt_fill_experimental_home_black_24`, `yt_fill_experimental_home_vd_theme_24`, `yt_fill_experimental_subscriptions_black_24`, `yt_fill_experimental_subscriptions_vd_theme_24`, `yt_fill_library_black_24`, `yt_fill_library_saved_black_24`, `yt_outline_library_add_black_24`, `yt_outline_library_add_white_24`, `yt_outline_library_black_24`, `yt_outline_library_cairo_black_24`, `yt_outline_library_image_black_24`, `yt_outline_library_image_grey600_24`
- **logo** (45): `action_bar_logo_release`, `googlelogo_light_color_74x24_vd`, `googlelogo_standard_color_74x24_vd`, `ic_stat_yt_notification_logo`, `ic_youtube_logo`, `logo_play_prism_24dp`, `play_protect_ic_logo_40dp`, `product_logo_avatar_anonymous_color_24`, `product_logo_avatar_anonymous_color_48`, `product_logo_avatar_square_grey_color_120`, `product_logo_google_play_games_color_24`, `product_logo_googleg_color_48`, `product_logo_my_ad_center_color_24`, `product_logo_youtube_2024_q4_color_144`, `product_logo_youtube_2024_q4_color_192`, `product_logo_youtube_2024_q4_color_24`, `product_logo_youtube_color_24`, `product_logo_youtube_create_2024_q4_color_24`, `product_logo_youtube_kids_2024_q4_color_24`, `product_logo_youtube_kids_color_24`, `product_logo_youtube_music_2024_q4_color_24`, `product_logo_youtube_music_color_24`, `product_logo_youtube_studio_2024_q4_color_24`, `product_logo_youtube_studio_color_24`, `product_logo_youtube_television_2024_q4_color_24`
- **settings icons** (37): `accessibility_settings_key_icon`, `cardboard_oss_quantum_ic_settings_white_24`, `data_saving_settings_key_icon`, `ic_settings_grey`, `quantum_ic_settings_white_24`, `revanced_preference_screen_action_buttons_icon`, `revanced_preference_screen_ads_icon`, `revanced_preference_screen_alt_thumbnails_icon`, `revanced_preference_screen_ambient_mode_icon`, `revanced_preference_screen_carousel_shelf_icon`, `revanced_preference_screen_category_bar_icon`, `revanced_preference_screen_community_posts_icon`, `revanced_preference_screen_custom_filter_icon`, `revanced_preference_screen_explore_menu_icon`, `revanced_preference_screen_feed_icon`, `revanced_preference_screen_fullscreen_icon`, `revanced_preference_screen_gemini_icon`, `revanced_preference_screen_import_export_icon`, `revanced_preference_screen_misc_icon`, `revanced_preference_screen_navigation_bar_icon`, `revanced_preference_screen_player_buttons_icon`, `revanced_preference_screen_player_flyout_menu_icon`, `revanced_preference_screen_player_icon`, `revanced_preference_screen_return_youtube_username_icon`, `revanced_preference_screen_ryd_icon`
- **seekbar** (38): `abc_seekbar_thumb_material`, `abc_seekbar_tick_mark_material`, `abc_seekbar_track_material`, `cast_expanded_controller_seekbar_thumb`, `cast_expanded_controller_seekbar_track`, `duration_ms_seek_bar`, `duration_ms_seek_bar_clip`, `duration_ms_seek_bar_divider`, `duration_ms_seek_bar_played_area`, `duration_ms_seek_bar_thumb`, `duration_ms_seek_bar_unselectable_area`, `duration_ms_seek_bar_with_waveform`, `duration_ms_seek_bar_with_waveform_clip`, `duration_ms_seek_bar_with_waveform_played_area`, `duration_ms_seek_bar_with_waveform_thumb`, `duration_ms_seek_bar_with_waveform_unselectable_area`, `live_chat_dark_tier_seek_bar_tick`, `live_chat_light_tier_seek_bar_tick`, `revanced_ic_sc_seek`, `revanced_preference_screen_seekbar_icon`
- **fullscreen** (19): `endscreen_element_background_rounded_fullscreen`, `endscreen_element_gradient_top_rounded_fullscreen`, `endscreen_playlist_bar_background_rounded_fullscreen`, `fullscreen_engagement_subscribe_button_background`, `fullscreen_engagement_subscribe_button_background_subscribed`, `fullscreen_engagement_touch_feedback`, `ic_inline_fullscreen_exit`, `media_gen_editor_text_input_border_for_fullscreen_editor`, `player_mute_toggle_button_fullscreen_circle_background`, `quantum_ic_fullscreen_exit_grey600_24`, `quantum_ic_fullscreen_exit_white_24`, `quantum_ic_fullscreen_grey600_24`, `quantum_ic_fullscreen_white_24`, `revanced_fullscreen_video_scale_fit`, `revanced_fullscreen_video_scale_stretch`, `revanced_fullscreen_video_scale_zoom`, `revanced_preference_screen_fullscreen_icon`, `video_image_container_background_rounded_fullscreen`, `youtube_player_fullscreen`

Counts by keyword in drawable names: `yt_` 2254, `player` 95, `play` 247, `pause` 54, `shorts` 144, `icon` 344, `home` 14, `subscription` 16, `library` 12.

### Core colors (exact, default config; refs resolved one level)

| name | value |
|---|---|
| `yt_black0` | @color/revanced_runtime_dark_theme_black0 = #FF282828 |
| `yt_black1` | @color/revanced_runtime_dark_theme_black1 = #FF212121 |
| `yt_black1_opacity95` | @color/revanced_runtime_dark_theme_black1_opacity95 = #F2212121 |
| `yt_black1_opacity98` | @color/revanced_runtime_dark_theme_black1_opacity98 = #FA212121 |
| `yt_black2` | @color/revanced_runtime_dark_theme_black2 = #FF181818 |
| `yt_black3` | @color/revanced_runtime_dark_theme_black3 = #FF0F0F0F |
| `yt_black4` | @color/revanced_runtime_dark_theme_black4 = #FF030303 |
| `yt_black_pure` | @color/yt_ref_color_constants_black = #FF000000 |
| `yt_black_pure_opacity10` | @color/yt_ref_color_constants_baseline_transparent_black_pure_alpha10 = #1A000000 |
| `yt_black_pure_opacity15` | #26000000 |
| `yt_black_pure_opacity30` | @color/yt_ref_color_constants_baseline_transparent_black_pure_alpha30 = #4D000000 |
| `yt_black_pure_opacity5` | @color/yt_ref_color_constants_baseline_transparent_black_pure_alpha5 = #0D000000 |
| `yt_black_pure_opacity60` | @color/yt_ref_color_constants_baseline_transparent_black_pure_alpha60 = #99000000 |
| `yt_black_pure_opacity80` | @color/yt_ref_color_constants_baseline_transparent_black_pure_alpha80 = #CC000000 |
| `yt_expressive_gray60` | #FF373740 |
| `yt_expressive_green10` | @color/yt_ref_color_constants_expressive_green_green70 = #FFFBFEE6 |
| `yt_expressive_green20` | @color/yt_ref_color_constants_expressive_green_green60 = #FFF5FFB7 |
| `yt_expressive_green30` | @color/yt_ref_color_constants_expressive_green_green50 = #FFECFD83 |
| `yt_expressive_green40` | @color/yt_ref_color_constants_expressive_green_green40 = #FFDAFD00 |
| `yt_expressive_green50` | @color/yt_ref_color_constants_expressive_green_green30 = #FFBBE900 |
| `yt_expressive_green60` | @color/yt_ref_color_constants_expressive_green_green20 = #FF8ABB03 |
| `yt_expressive_green70` | @color/yt_ref_color_constants_expressive_green_green10 = #FF5C7E00 |
| `yt_expressive_orange20` | @color/yt_ref_color_constants_expressive_orange_orange60 = #FFFFB39B |
| `yt_expressive_pink20` | @color/yt_ref_color_constants_expressive_pink_pink20 = #FFFB99C9 |
| `yt_expressive_purple20` | @color/yt_ref_color_constants_expressive_purple_purple60 = #FFDD98FF |
| `yt_expressive_red30` | @color/yt_ref_color_constants_expressive_red_red60 = #FFFF5577 |
| `yt_expressive_red60` | @color/yt_ref_color_constants_expressive_red_red20 = #FFC30027 |
| `yt_grey1` | @color/yt_ref_color_constants_default_grey80 = #FFCCCCCC |
| `yt_grey2` | @color/yt_ref_color_constants_default_grey70 = #FFAAAAAA |
| `yt_grey3` | @color/yt_ref_color_constants_default_grey60 = #FF909090 |
| `yt_grey3_opacity70` | #B3909090 |
| `yt_grey4` | @color/yt_ref_color_constants_default_grey50 = #FF717171 |
| `yt_grey5` | @color/yt_ref_color_constants_default_grey40 = #FF606060 |
| `yt_red10` | #FFFFE6E6 |
| `yt_red30` | #FFFF8983 |
| `yt_red40` | #FFFF4E45 |
| `yt_red40_opacity20` | #33FF4E45 |
| `yt_red60` | #FFCC0000 |
| `yt_red70` | #FF990412 |
| `yt_red90` | #FF590000 |
| `yt_white1` | @color/revanced_runtime_light_theme_color = #FFFFFFFF |
| `yt_white1_opacity10` | @color/yt_ref_color_constants_baseline_transparent_white1_alpha10 = #1AFFFFFF |
| `yt_white1_opacity20` | @color/yt_ref_color_constants_baseline_transparent_white1_alpha20 = #33FFFFFF |
| `yt_white1_opacity30` | @color/yt_ref_color_constants_baseline_transparent_white1_alpha30 = #4DFFFFFF |
| `yt_white1_opacity60` | #99FFFFFF |
| `yt_white1_opacity70` | @color/yt_ref_color_constants_baseline_transparent_white1_alpha70 = #B3FFFFFF |
| `yt_white1_opacity95` | @color/revanced_runtime_light_theme_color = #FFFFFFFF |
| `yt_white1_opacity98` | @color/revanced_runtime_light_theme_color = #FFFFFFFF |
| `yt_white2` | @color/revanced_runtime_light_theme_color = #FFFFFFFF |
| `yt_white3` | @color/revanced_runtime_light_theme_color = #FFFFFFFF |
| `yt_white4` | @color/revanced_runtime_light_theme_color = #FFFFFFFF |

### Shell dimensions (exact, default config)

| name | value |
|---|---|
| `abc_action_bar_content_inset_material` | 16dp |
| `abc_action_bar_content_inset_with_nav` | 72dp |
| `abc_action_bar_default_height_material` | 56dp |
| `abc_action_bar_default_padding_end_material` | 0dp |
| `abc_action_bar_default_padding_start_material` | 0dp |
| `abc_action_bar_elevation_material` | 4dp |
| `abc_action_bar_subtitle_top_margin_material` | -3dp |
| `design_bottom_navigation_elevation` | 8dp |
| `design_bottom_navigation_height` | 56dp |
| `design_bottom_navigation_icon_size` | 24dp |
| `design_bottom_navigation_margin` | 8dp |
| `disco_daily_time_bar_padding_pivot_bar_hidden_horizontal_res` | 16dp |
| `disco_daily_time_bar_padding_pivot_bar_hidden_vertical_res` | 64dp |
| `duration_ms_seek_bar_corner_radius` | @dimen/yt_sys_measurement_radius_compact = @dimen/yt_ref_dimension_size8 = 8dp |
| `duration_ms_seek_bar_divider_width` | 2dp |
| `duration_ms_seek_bar_height` | @dimen/yt_sys_measurement_size_condensed = @dimen/yt_ref_dimension_size12 = 12dp |
| `duration_ms_seek_bar_horizontal_padding` | 16dp |
| `duration_ms_seek_bar_stroke_width` | @dimen/yt_sys_measurement_stroke_expanded = @dimen/yt_ref_dimension_size2 = 2dp |
| `duration_ms_seek_bar_thumb_offset` | 8dp |
| `duration_ms_seek_bar_thumb_width` | 3dp |
| `duration_ms_seek_bar_with_waveform_corner_radius` | @dimen/yt_sys_measurement_radius_condensed = @dimen/yt_ref_dimension_size4 = 4dp |
| `duration_ms_seek_bar_with_waveform_legend_label_text_size` | 14dp |
| `home_tab_space_width_between_icon_and_title` | 6dp |
| `miniplayer_corner_radius` | @dimen/yt_sys_measurement_radius_compact = @dimen/yt_ref_dimension_size8 = 8dp |
| `miniplayer_elevation` | 2dp |
| `miniplayer_handle_height` | 108dp |
| `miniplayer_handle_width` | @dimen/yt_sys_measurement_size_comfortable = @dimen/yt_ref_dimension_size24 = 24dp |
| `miniplayer_inset_offset` | 8dp |
| `miniplayer_max_size` | 640dp |
| `miniplayer_seek_icon_size` | @dimen/yt_sys_measurement_icon_size_hero = @dimen/yt_ref_dimension_size48 = 48dp |
| `miniplayer_wide_handle_width` | @dimen/yt_sys_measurement_size_expanded = @dimen/yt_ref_dimension_size32 = 32dp |
| `navigation_bar_no_divider_size` | 0dp |
| `pivot_bar_badge_count_radius` | 10dp |
| `pivot_bar_badge_dot_size` | @dimen/yt_sys_measurement_size_condensed = @dimen/yt_ref_dimension_size12 = 12dp |
| `pivot_bar_badge_end_inset` | 10dp |
| `pivot_bar_badge_stroke_width` | @dimen/yt_sys_measurement_stroke_expanded = @dimen/yt_ref_dimension_size2 = 2dp |
| `pivot_bar_cairo_height` | @dimen/yt_sys_measurement_size_huge = @dimen/yt_ref_dimension_size56 = 56dp |
| `pivot_bar_extra_extra_small_font_non_scalable` | 10dp |
| `pivot_bar_height` | @dimen/yt_sys_measurement_size_legend = @dimen/yt_ref_dimension_size48 = 48dp |
| `pivot_bar_image_mask_size` | 28dp |
| `pivot_bar_image_size` | @dimen/yt_sys_measurement_icon_size_comfortable = @dimen/yt_ref_dimension_size24 = 24dp |
| `pivot_bar_label_free_tab_padding_top` | 16dp |
| `pivot_bar_tab_min_width` | @dimen/yt_sys_measurement_size_legend = @dimen/yt_ref_dimension_size48 = 48dp |
| `seek_bar_padding` | 16dp |
| `tab_header_height` | @dimen/yt_sys_measurement_size_huge = @dimen/yt_ref_dimension_size56 = 56dp |
| `tab_space_width_between_icon_and_title` | 6dp |
| `tab_title_margin_start` | 16dp |
| `theme_main_action_bar_size` | @dimen/yt_sys_measurement_size_legend = @dimen/yt_ref_dimension_size48 = 48dp |
| `theme_main_action_bar_subtitle_size` | @dimen/yt_sys_measurement_size_compact = @dimen/yt_ref_dimension_size16 = 16dp |
| `theme_main_action_bar_title_size` | 20dp |
| `theme_main_action_bar_title_size_v2` | 22dp |

Full dimen pool: 4,541 unique names (thumbnail/avatar/padding/margin/text-size families dominate). Any single one is exactly decodable the same way; only shell-defining ones are listed.

## Icon / splash / branding assets

- `res/mipmap-*`: 231 files = 21 adaptive-icon xml in `mipmap-anydpi` + 42 png per density (mdpi–xxxhdpi). Launcher variants (21): `revanced_launcher_afn_blue`, `revanced_launcher_afn_red`, `revanced_launcher_mmt`, `revanced_launcher_mmt_blue`, `revanced_launcher_mmt_green`, `revanced_launcher_mmt_orange`, `revanced_launcher_mmt_pink`, `revanced_launcher_mmt_turquoise`, `revanced_launcher_mmt_yellow`, `revanced_launcher_revancify_blue`, `revanced_launcher_revancify_red`, `revanced_launcher_squid_game`, `revanced_launcher_vanced_black`, `revanced_launcher_vanced_light`, `revanced_launcher_xisr_aurora`, `revanced_launcher_xisr_evergreen`, `revanced_launcher_xisr_special`, `revanced_launcher_xisr_white`, `revanced_launcher_xisr_winter`, `revanced_launcher_xisr_yellow`, `revanced_launcher_youtube_black`
- mipmap arsc names: 71 unique (`revanced_launcher_*`, `revanced_adaptive_background_*`, `revanced_adaptive_foreground_*` per variant: afn_blue/red, mmt + 6 colours, revancify_blue/red, squid_game, vanced_black/light, xisr_aurora/evergreen/special/white/winter/yellow).
- Splash/header art: `res/drawable-<density>/revanced_custom_branding_splash_<variant>.png` and `..._header_<variant>_yt[_premium]_wordmark_header_{dark,light}.png` at 5 densities (101 files per density bucket incl. buttons: `revanced_external_download_button`, `revanced_gemini_button`, `revanced_play_all_button`, `revanced_playback_speed_dialog_button`, `revanced_volume_{muted,unmuted}_button`, `revanced_whitelist_button`).
- Vector splash drawables in `res/drawable/`: `$revanced_custom_branding_splash_<variant>__N.xml` sub-paths (afn, revancify, squid_game with 100+ path pieces).

## assets/ and assets/reseam (RVX settings engine)

- assets total 664 files: `mainapp_filegroup` 475 (stock EML bundles), `reseam` 115, `kazoo` 20, `phenotype` 14, `shaders` 6, `fonts` 4, `morphe` 4 (Gemini MathJax), dexopt/art-profile baseline profiles, YouTube Sans fonts (`youtube_sans*.ttf/xml`, `YTSans-Medium.otf`).
- `assets/reseam/` = 115 files, 8,441,457 bytes: `rvx-patches/settings.json` (1,094,875 B) + `rvx-patches/strings/` 93 json (GmsCoreStrings, YouTubeSettingsStrings, etc. per locale) + `runtime/strings/` 21 locale json. This is plain JSON — fully readable without any tool.

- settings.json: bundle `rvx-patches` version `5.0.0-dev.5`, engine `1.6.1`, license GPL-3.0; 53 settings pages, 103 sections, 865 settings, 45 stored values. Page ids: `revanced_preference_screen_general`, `revanced_preference_screen_theme_settings`, `revanced_hide_aislist_screen`, `revanced_preference_screen_action_buttons`, `revanced_preference_screen_shorts_player`, `revanced_preference_screen_vot_google`, `revanced_spoof_video_streams_screen`, `revanced_preference_screen_account_menu`, `revanced_preference_screen_ads`, `revanced_preference_screen_carousel_shelf`, `revanced_preference_screen_ambient_mode`, `revanced_preference_screen_vot_yandex`, `revanced_preference_screen_debugging`, `revanced_preference_screen_custom_filter`, `revanced_preference_screen_alt_thumbnails`, `revanced_preference_screen_category_bar`, `revanced_captions_screen`, `revanced_preference_screen_explore_menu`, `revanced_preference_screen_feed`, `revanced_preference_screen_channel_page`, `revanced_preference_screen_watch_history`, `revanced_cast_screen`, `revanced_preference_screen_hook_buttons`, `revanced_preference_screen_community_posts`, `revanced_preference_screen_player`, `revanced_preference_screen_channel_bar`, `revanced_preference_screen_patch_information`, `revanced_preference_screen_navigation_bar`, `revanced_preference_screen_feed_flyout_menu`, `revanced_preference_screen_comments`, `revanced_preference_screen_shorts`, `revanced_preference_screen_settings_menu`, `revanced_post_buttons_screen`, `revanced_preference_screen_player_flyout_menu`, `revanced_preference_screen_swipe_controls`, `revanced_preference_screen_snack_bar`, `revanced_preference_screen_video_filter`, `revanced_preference_screen_fullscreen`, `revanced_preference_screen_video`, `revanced_preference_screen_toolbar`, `revanced_preference_screen_haptic_feedback`, `revanced_preference_screen_ryd`, `revanced_live_chat_translate_screen`, `revanced_preference_screen_return_youtube_username`, `revanced_preference_screen_miniplayer`, `revanced_preference_screen_sb`, `revanced_preference_screen_player_buttons`, `revanced_preference_screen_gemini`, `revanced_preference_screen_seekbar`, `revanced_preference_screen_vot`, `revanced_preference_screen_video_description`, `revanced_preference_screen_misc`, `revanced_glass_menus_screen`

- RVX settings brand (exact, from settings.json — this, not arsc, defines the RVX settings shell): name `RVX`; logo vector 1500x1500, circle fill `#FF9BE40B`, play triangle `#FF000000` (light) — paths in file.

| token | light | dark |
|---|---|---|

| primary | `#FF456900` | `#FF94DB00` |
| onPrimary | `#FFFFFFFF` | `#FF223600` |
| primaryContainer | `#FFA9F900` | `#FF334F00` |
| onPrimaryContainer | `#FF334F00` | `#FFA9F900` |
| secondaryContainer | `#FFCFEBC1` | `#FF364D2E` |
| onSecondaryContainer | `#FF364D2E` | `#FFCFEBC1` |
| surface | `#FFF7FCE8` | `#FF10150A` |
| surfaceContainerLow | `#FFF1F6E2` | `#FF191D11` |
| surfaceContainer | `#FFECF0DC` | `#FF1D2115` |
| surfaceContainerHigh | `#FFE6EAD7` | `#FF272C1F` |
| surfaceContainerHighest | `#FFE0E5D1` | `#FF323629` |
| onSurface | `#FF191D11` | `#FFE0E5D1` |
| onSurfaceVariant | `#FF434938` | `#FFC3C9B3` |
| outline | `#FF737A66` | `#FF8D937F` |
| outlineVariant | `#FFC3C9B3` | `#FF434938` |
| error | `#FFBA1A1A` | `#FFFFB4AB` |
| onError | `#FFFFFFFF` | `#FF690005` |
| errorContainer | `#FFFFDAD6` | `#FF93000A` |
| onErrorContainer | `#FF93000A` | `#FFFFDAD6` |
| scrim | `#FF000000` | `#FF000000` |

Typography (size/lineHeight/weight/tracking): headlineSmall 24.0/32.0 w400 ls0.0; titleLarge 22.0/28.0 w400 ls0.0; titleMedium 16.0/24.0 w500 ls0.15; bodyLarge 16.0/24.0 w400 ls0.5; bodyMedium 14.0/20.0 w400 ls0.25; labelLarge 14.0/20.0 w500 ls0.1; labelMedium 12.0/16.0 w500 ls0.5

## What binary formats block, and what apktool/aapt would unlock

- Already exact without tools: package/version/SDK, every resource name by type, scalar color/dimen/bool/int/string values per config, file-path mapping for layouts/drawables, reseam settings JSON (brand colors, typography, page/section/setting structure).
- Blocked / not decoded in this pass: (1) binary AXML layout/drawable/color-selector XML bodies — view hierarchy, attributes, ids referenced, vector pathData; decodable by extending the same parser (string pool + typed attributes + resource-id map, all present), but apktool does it in one command and re-emits readable `res/layout/*.xml`, `res/values/*.xml`, `res/drawable/*.xml` with names restored. (2) Complex bags: styles/themes (3,243), arrays, plurals — parent + attribute maps are in arsc but need bag parsing; apktool/aapt2 dump gives them directly. (3) Config-qualified variants beyond default (night/locale/density/swDp) — present in arsc, only default sampled here. (4) Dex code (24 files, 69.5 MB) — strings/class names only via strings parsing; jadx would decompile, apktool gives smali. Neither is needed for shell dimensions/colors/icons.
- Verdict: installing apktool (needs Java) or aapt2 (Android build-tools) would unlock readable layout XML + values XML + style bags immediately and is the right next step if exact player/settings view structure is needed. It would not add anything for colors/dimens/branding/settings-brand values — those are already exact above. No mobile code was modified; extraction was limited to small JSON in /tmp.
