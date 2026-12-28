// Preview fallback data — used ONLY when the Tauri bridge is absent
// (mobile.html opened in a plain browser for screenshots/design work).
// Inside the app every screen reads window.youtube.* instead; app.js
// logs "[vertex-mobile] preview data" and shows a small note so this
// can never be mistaken for real feed data.
(function () {
  "use strict";
  window.VX = window.VX || {};

  function thumb(seed, w, h, label) {
    var hue = (seed * 47) % 360, hue2 = (hue + 60) % 360;
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='" + w + "' height='" + h + "'>" +
      "<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>" +
      "<stop offset='0' stop-color='hsl(" + hue + ",62%,34%)'/>" +
      "<stop offset='1' stop-color='hsl(" + hue2 + ",68%,16%)'/></linearGradient></defs>" +
      "<rect width='100%' height='100%' fill='url(#g)'/>" +
      "<circle cx='" + (w * 0.78) + "' cy='" + (h * 0.3) + "' r='" + (h * 0.34) + "' fill='rgba(255,255,255,.14)'/>" +
      "<circle cx='" + (w * 0.16) + "' cy='" + (h * 0.86) + "' r='" + (h * 0.26) + "' fill='rgba(0,0,0,.22)'/>" +
      "<text x='28' y='" + (h - 30) + "' font-family='sans-serif' font-size='" + Math.round(h * 0.11) +
      "' font-weight='700' fill='rgba(255,255,255,.92)'>" + label + "</text></svg>";
    return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  }
  function avatar(name, seed) {
    var hue = (seed * 71) % 360;
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96'>" +
      "<rect width='100%' height='100%' fill='hsl(" + hue + ",55%,38%)'/>" +
      "<text x='48' y='62' text-anchor='middle' font-family='sans-serif' font-size='42' font-weight='700' fill='#fff'>" +
      name.charAt(0) + "</text></svg>";
    return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  }

  // Account profile picture for preview: a picture, not a letter
  // disc, so You/top-bar screenshots prove the img path.
  function profileAvatar() {
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='176' height='176'>" +
      "<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>" +
      "<stop offset='0' stop-color='#f2b705'/><stop offset='1' stop-color='#e4572e'/></linearGradient></defs>" +
      "<rect width='100%' height='100%' fill='url(#g)'/>" +
      "<circle cx='88' cy='66' r='34' fill='#fff3e0'/>" +
      "<path d='M18 176c8-42 36-62 70-62s62 20 70 62z' fill='#263238'/>" +
      "<circle cx='76' cy='62' r='5' fill='#263238'/><circle cx='100' cy='62' r='5' fill='#263238'/>" +
      "<path d='M74 82q14 12 28 0' stroke='#263238' stroke-width='5' fill='none' stroke-linecap='round'/></svg>";
    return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  }

  var rows = [
    ["Building a tiny home studio that actually works", "Studio Notes", "842K views", "2 days ago", 754],
    ["The history of the Sylhet rail line, in one ride", "Rail Diary", "1.2M views", "5 days ago", 1123],
    ["I tested every budget phone camera in the rain", "Pocket Lab", "3.4M views", "1 week ago", 623],
    ["Lo-fi beats to finish your assignment to", "Night Tape", "890K views", "3 days ago", 3607],
    ["How AMOLED black saves battery, measured", "Display Works", "210K views", "12 hours ago", 487],
    ["Street food walk: old town at dawn", "Slow Walks", "5.1M views", "2 weeks ago", 940],
    ["Speedrunning the design of a music player", "Interface Club", "98K views", "1 day ago", 512],
    ["What 100 days of sketching taught me", "Paper Trail", "664K views", "4 days ago", 833]
  ];
  function video(i) {
    var r = rows[i % rows.length];
    return {
      id: "preview" + i, title: r[0], channelName: r[1], channelId: "chan" + i,
      viewCountText: r[2], publishedTime: r[3], durationSecs: r[4],
      thumbnails: [{ url: thumb(i + 3, 640, 360, r[1].toUpperCase()), width: 640, height: 360 }],
      channelThumbnails: [{ url: avatar(r[1], i + 2) }]
    };
  }
  function short(i) {
    return {
      id: "pshort" + i, isShort: true,
      title: ["POV: the train window at golden hour", "One chord, four moods", "Rating hostel breakfasts", "Desk setup tour in 30 seconds", "The cat judges my code"][i % 5],
      channelName: ["Rail Diary", "Night Tape", "Slow Walks", "Interface Club", "Paper Trail"][i % 5],
      viewCountText: (120 + i * 37) + "K views",
      thumbnails: [{ url: thumb(i + 11, 360, 640, "SHORTS"), width: 360, height: 640 }]
    };
  }

  window.VX.mock = {
    home: function () {
      var vids = [0, 1, 2, 3, 4, 5, 6, 7].map(video);
      var shorts = [0, 1, 2, 3, 4].map(short);
      return Promise.resolve({
        chips: ["All", "Music", "Gaming", "Live", "Podcasts", "News", "Mixes", "Recently uploaded", "New to you"]
          .map(function (label) { return { label: label, params: "" }; }),
        shelves: [
          { title: "", videos: vids.slice(0, 3) },
          { title: "Shorts", videos: shorts },
          { title: "", videos: vids.slice(3) }
        ],
        continuation: null
      });
    },
    watch: function (id) {
      var v = video(Math.max(0, parseInt(String(id).replace(/\D/g, ""), 10) || 0));
      return Promise.resolve({
        details: Object.assign({}, v, {
          likeCount: 18400, subscriberCount: "1.24M subscribers", isSubscribed: false,
          description: "Preview description. In the app this text, the streams and the comments all come from the bridge.\n\nChapters and links render here."
        }),
        related: [1, 2, 3, 4, 5].map(video),
        streams: [], sponsorSegments: [],
        commentsContinuation: "preview", commentsTitle: "1,284 Comments"
      });
    },
    comments: function () {
      return Promise.resolve({ comments: [
        { id: "c1", author: "@rimon.codes", text: "The part at the halfway mark is exactly what I needed. Clear and no filler.", publishedTime: "2 days ago", likeCount: "1.2K", authorThumbnails: [{ url: avatar("R", 5) }] },
        { id: "c2", author: "@tania.walks", text: "Watched this on the train and the timing could not have been better.", publishedTime: "1 day ago", likeCount: "843", authorThumbnails: [{ url: avatar("T", 9) }] },
        { id: "c3", author: "@oldtown.ears", text: "That room tone in the intro. Instant subscribe.", publishedTime: "20 hours ago", likeCount: "312", authorThumbnails: [{ url: avatar("O", 14) }] }
      ], continuation: null });
    },
    search: function (q) {
      return Promise.resolve({ videos: [0, 1, 2, 3].map(video), continuation: null, query: q });
    },
    suggest: function (q) {
      return Promise.resolve([q, q + " tutorial", q + " live", q + " review"].filter(Boolean));
    },
    subscriptions: function () {
      var names = ["Audio Lab", "City Films", "Studio Notes", "Tech Daily", "Rail Diary", "Night Tape"];
      var vids = [
        ["The small microphone test nobody does properly", "Audio Lab", "128K views", "3 hours ago", 1104],
        ["Morning market, one long take", "City Films", "96K views", "5 hours ago", 667],
        ["Building a tiny home studio that actually works", "Studio Notes", "842K views", "2 days ago", 754],
        ["The desk setup cable trick that finally stuck", "Tech Daily", "210K views", "3 days ago", 512]
      ].map(function (r, i) {
        return { id: "previewsub" + i, title: r[0], channelName: r[1], channelId: "subchan" + i,
          viewCountText: r[2], publishedTime: r[3], durationSecs: r[4],
          thumbnails: [{ url: thumb(i + 21, 640, 360, r[1].toUpperCase()), width: 640, height: 360 }],
          channelThumbnails: [{ url: avatar(r[1], i + 2) }] };
      });
      return Promise.resolve({
        channels: names.map(function (n, i) {
          return { id: "subchan" + i, title: n, thumbnails: [{ url: avatar(n, i + 2) }] };
        }),
        videos: vids, continuation: null
      });
    },
    shorts: function () { return Promise.resolve({ items: [0, 1, 2, 3, 4].map(short), continuation: null }); },
    account: function () {
      return Promise.resolve({ signedIn: true, name: "Shihab", handle: "@vertexshihab",
        email: "vertexshihab@gmail.com", photo: profileAvatar(),
        channels: [{ name: "Vertex", handle: "@vertexshihab", selected: true, photo: profileAvatar(), pageId: null }] });
    },
    library: function () {
      function many(n, make) { var out = []; for (var i = 0; i < n; i++) out.push(make(i)); return out; }
      return Promise.resolve({
        history: many(248, function (i) { return video(i % 8); }),
        watchLater: many(36, function (i) { return video((i + 2) % 8); }),
        playlists: many(12, function (i) {
          return { id: "previewpl" + i, title: ["Desk setup", "Lo-fi sessions", "Watch on train"][i % 3] + " " + (i + 1),
            videoCount: 4 + i, videos: [0, 1, 2].map(video) };
        }),
        liked: many(91, function (i) { return video((i + 4) % 8); })
      });
    },
    history: function () {
      var rows2 = [
        ["How mixers really work, explained simply", "Audio Lab", 768, 0.375],
        ["A quiet walk through old Dhaka", "City Films", 1450, 0.337],
        ["Desk setup tour, cable edition", "Interface Club", 512, 0.55]
      ];
      return Promise.resolve(rows2.map(function (r, i) {
        return { id: "previewhist" + i, title: r[0], channelName: r[1], durationSecs: r[2],
          resumeProgress: r[3], viewCountText: "", publishedTime: "",
          thumbnails: [{ url: thumb(i + 31, 640, 360, r[1].toUpperCase()), width: 640, height: 360 }],
          channelThumbnails: [{ url: avatar(r[1], i + 2) }] };
      }));
    },
    downloads: function () {
      return Promise.resolve([
        { id: "preview0", title: rows[0][0], channel: rows[0][1], thumb: thumb(3, 320, 180, "STUDIO"), state: "downloading", bytes: 73400320, totalBytes: 188743680, quality: 720 },
        { id: "preview1", title: rows[1][0], channel: rows[1][1], thumb: thumb(4, 320, 180, "RAIL"), state: "complete", complete: true, bytes: 402653184, totalBytes: 402653184, quality: 1080 }
      ]);
    }
  };
})();
