# YouTube for Windows

A desktop YouTube client for Windows, built with Rust and Tauri v2. It has its own interface and player. The YouTube website is not loaded inside the app, except for Google's sign-in page when you choose to sign in.

![Home, dark theme](docs/screenshots/home-dark.jpg)

## Download

Get the latest Windows installer from [Releases](https://github.com/VertexShihab/YouTube/releases/latest).

- `YouTube_<version>_x64-setup.exe` is the normal installer for most people.
- `YouTube_<version>_x64_en-US.msi` is there if you prefer an MSI package.

Windows may show a SmartScreen warning because the installer is not code-signed. Check that the file came from this repository before you run it.

## What it does

- Home feed with topic chips, featured videos and continue watching
- Search with suggestions and filters
- Watch page with comments, description, chapters and up next
- Shorts, subscriptions, channels and playlists
- Library with history, watch later, liked videos and your videos
- Google sign-in for your own feed, subscriptions, history and library
- Quality selection up to 4K where the video provides it, with VP9 and H.264 streams
- Subtitles and auto-captions, with style and delay controls
- Playback speed, queue, mini player and picture-in-picture
- Downloads for offline playback, with a folder you can change
- SponsorBlock segment skipping and optional DeArrow titles and thumbnails
- Ad items removed from feed and watch responses before the interface sees them
- Dark and light themes, theme presets and accent colours from the current video
- Keyboard shortcuts, incognito mode and settings backup

Browsing and search also work while signed out.

## Screenshots

| Home, light | Watch, dark |
| --- | --- |
| ![Home, light theme](docs/screenshots/home-light.jpg) | ![Watch page, dark theme](docs/screenshots/watch-dark.jpg) |

| Watch, light | Shorts |
| --- | --- |
| ![Watch page, light theme](docs/screenshots/watch-light.jpg) | ![Shorts](docs/screenshots/shorts-dark.jpg) |

| Subscriptions | Library |
| --- | --- |
| ![Subscriptions](docs/screenshots/subscriptions-dark.jpg) | ![Library, light theme](docs/screenshots/library-light.jpg) |

![Settings](docs/screenshots/settings-dark.jpg)

## How it works

The Rust backend in `youtube-core/` talks to YouTube's InnerTube API for home, search, watch, subscriptions, library, channels, comments and playback data. It resolves the stream, serves media through a local proxy on your own computer, and removes ad items from responses before they reach the interface.

Sign-in opens Google's own page in a WebView2 window. The session cookies from that sign-in are kept on your computer and used for your account pages. SponsorBlock and DeArrow lookups send the video ID to `sponsor.ajay.app` when those features are on.

The interface is in `src/renderer/`. The Tauri shell and Windows commands are in `src-tauri/`.

## Build from source

You need Rust, the Tauri CLI and the Windows build tools Tauri asks for.

```sh
cargo test --workspace
cargo tauri build
```

Renderer tests run with Node:

```sh
node --test src/renderer/*.test.mjs
```

Release installers are built by GitHub Actions when a `v*` tag is pushed. The workflow publishes the NSIS and MSI files straight to the GitHub Release. It does not keep Actions artifacts.

Before a release, check that every version file agrees:

```sh
bash scripts/verify-version.sh v1.3.24
```

## Credits

- [Aeri](https://github.com/grapedjuice/aeri) by grapedjuice, for the player solver and session signing pattern used in `youtube-core/`
- [SponsorBlock](https://sponsor.ajay.app/) for segment and DeArrow data
- [hls.js](https://github.com/video-dev/hls.js) for HLS playback

## License

GPL-3.0. See [LICENSE](LICENSE).

This is an unofficial client. It is not affiliated with YouTube or Google.
