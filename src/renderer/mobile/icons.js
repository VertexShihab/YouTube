// SVG icons for the mobile shell. No emoji in UI (standing rule).
(function () {
  "use strict";
  var P = {
    home: "M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z",
    shorts: "M10 3.5h4a5.5 5.5 0 0 1 5.5 5.5v6A5.5 5.5 0 0 1 14 20.5h-4A5.5 5.5 0 0 1 4.5 15V9A5.5 5.5 0 0 1 10 3.5zm.8 4.2v8.6L17 12z",
    plus: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z",
    subs: "M4 7h16v2H4zm0 4h16v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zm6 2.2v4.6L14.5 15.5z",
    user: "M12 12a5 5 0 1 0-5-5 5 5 0 0 0 5 5zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5z",
    search: "M10.5 3a7.5 7.5 0 1 0 4.6 13.5l4.7 4.7 1.4-1.4-4.7-4.7A7.5 7.5 0 0 0 10.5 3zm0 2a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11z",
    bell: "M12 22a2.5 2.5 0 0 0 2.5-2.5h-5A2.5 2.5 0 0 0 12 22zm7-6v-5c0-3.1-1.6-5.6-4.5-6.3V4a2.5 2.5 0 1 0-5 0v.7C6.6 5.4 5 7.9 5 11v5l-2 2v1h18v-1z",
    cast: "M21 3H3c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11v-2H3V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11z",
    dots: "M12 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    like: "M2 21h3V9H2zM23 10a2 2 0 0 0-2-2h-6.3l.9-4.6v-.3a1.5 1.5 0 0 0-.4-1.1L14.1.9 7.6 7.4A2 2 0 0 0 7 8.8V19a2 2 0 0 0 2 2h9a2 2 0 0 0 1.8-1.2l3-7.1A2 2 0 0 0 23 11z",
    dislike: "M22 3h-3v12h3zM1 14a2 2 0 0 0 2 2h6.3l-.9 4.6v.3c0 .4.2.8.4 1.1l1.1 1.1 6.5-6.5c.4-.4.6-.9.6-1.4V5a2 2 0 0 0-2-2H6A2 2 0 0 0 4.2 4.2l-3 7.1A2 2 0 0 0 1 13z",
    share: "M13 5.5V3l8 7-8 7v-2.5C6.5 14.5 3 16.5 1 20c0-7 4.5-12.5 12-14.5z",
    save: "M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z",
    download: "M11 3h2v10.2l3.6-3.6L18 11l-6 6-6-6 1.4-1.4L11 13.2zM5 19h14v2H5z",
    play: "M8 5v14l11-7z",
    pause: "M6 5h4v14H6zm8 0h4v14h-4z",
    close: "M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7 4.3 4.3l6.3 6.3 6.3-6.3z",
    back: "M15.5 4.5 8 12l7.5 7.5-1.4 1.4L5.2 12l8.9-8.9z",
    chevron: "M8.5 4.5 16 12l-7.5 7.5 1.4 1.4L18.8 12 9.9 3.1z",
    gear: "M19.4 13a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-1.7-1L14.9 3h-4l-.4 2.6a7.6 7.6 0 0 0-1.7 1l-2.4-1-2 3.4L6.4 11a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 1.7 1l.4 2.6h4l.4-2.6a7.6 7.6 0 0 0 1.7-1l2.4 1 2-3.4zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z",
    pip: "M2 5h20v14H2zM4 7v10h16V7zM12 12h7v5h-7z",
    full: "M4 9V4h5v2H6v3zm11-5h5v5h-2V6h-3zm5 11v5h-5v-2h3v-3zM9 20H4v-5h2v3h3z",
    check: "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z",
    history: "M12 5a7 7 0 1 1-6.3 4H3.5A9 9 0 1 0 12 3a9 9 0 0 0-8.5 6H1l4 4 4-4H6.2A7 7 0 0 1 12 5zm1 4h-2v6l5.2 3.1 1-1.7-4.2-2.5z",
    playlist: "M3 6h14v2H3zm0 4h14v2H3zm0 4h9v2H3zm13 1v8l7-4z",
    fire: "M13.5 1.5s.8 2.6-.5 5C11.7 9 9.5 10.6 9.5 13.5a4.5 4.5 0 0 0 9 0c0-1.7-.7-3-1.5-4.2-.3 1-.9 1.7-1.7 2.2.3-3.5-.5-7-1.8-10zM12 22.5A6.5 6.5 0 0 1 5.5 16c0-4.5 4-6.5 5.7-10 .8-1.6 1-3.3.8-4.5 3.5 2.4 6.5 6.8 6.5 11.5A6.5 6.5 0 0 1 12 22.5z",
    music: "M12 3v10.6A4 4 0 1 0 14 17V7h6V3z",
    comment: "M4 3h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H8l-5 4V4a1 1 0 0 1 1-1z",
    eyeOff: "M12 5c5 0 9.3 3 11 7-1 2.3-2.8 4.2-5.2 5.5l-1.7-1.7A5 5 0 0 0 13 8.2L11.2 6.4C11.5 5.5 11.7 5 12 5zM3.3 2.3 1.9 3.7l3 3C3.1 8.3 1.7 10 1 12c1.7 4 6 7 11 7 1.6 0 3.1-.3 4.5-.9l3.2 3.2 1.4-1.4zm8.7 5.2 5 5a3 3 0 0 1-4.1-4.1zM6.6 8.4l2.2 2.2A5 5 0 0 0 12 17c.6 0 1.2-.1 1.7-.3l2 2A9.6 9.6 0 0 1 12 19c-5 0-9.3-3-11-7 .7-1.6 1.9-3 3.4-4.1z",
    shield: "M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5z",
    bolt: "M13 2 4 14h6l-1 8 9-12h-6z",
    caption: "M2 5h20v14H2zM4 7v10h16V7zM6 14h6v2H6zm8 0h4v2h-4z",
    clock: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 10.6 4.2 2.5-1 1.7L11 13.5V7h2z",
    palette: "M12 3a9 9 0 1 0 0 18c1.2 0 2-.8 2-1.8 0-.6-.3-1-.6-1.4-.3-.3-.4-.6-.4-1 0-.8.7-1.3 1.6-1.3H17a4.5 4.5 0 0 0 4.5-4.5C21.3 6.6 17.2 3 12 3zM6.5 12a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3-4.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3 4.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z",
    sliders: "M4 6h10v2H4zm14-1a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM4 11h4v2H4zm8-1a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6h8v2h-8zm-6-1a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
    globe: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm6.9 6h-3.4a15 15 0 0 0-1.3-3.3A8 8 0 0 1 18.9 8zM12 4.1c.8 1 1.7 2.4 2.2 3.9H9.8c.5-1.5 1.4-2.9 2.2-3.9zM4.3 13a8.2 8.2 0 0 1 0-2h3.6a16 16 0 0 0 0 2zm.8 3h3.4c.3 1.2.8 2.3 1.3 3.3A8 8 0 0 1 5.1 16zm3.4-8H5.1a8 8 0 0 1 4.7-3.3C9.3 5.7 8.8 6.8 8.5 8zM12 19.9c-.8-1-1.7-2.4-2.2-3.9h4.4c-.5 1.5-1.4 2.9-2.2 3.9zm2.5-5.9H9.5a14 14 0 0 1 0-4h5a14 14 0 0 1 0 4zm.7 5.3c.5-1 1-2.1 1.3-3.3h3.4a8 8 0 0 1-4.7 3.3zm1.3-6.3a16 16 0 0 0 0-2h3.6a8.2 8.2 0 0 1 0 2z",
    next: "M6 6l8 6-8 6zm9 0h3v12h-3z",
    prev: "M18 6l-8 6 8 6zM6 6h3v12H6z",
    loop: "M17 2l4 4-4 4V7H8a3 3 0 0 0-3 3v1H3v-1a5 5 0 0 1 5-5h9zm0 20-4-4 4-4v3h1a5 5 0 0 0 5-5v-1h-2v1a3 3 0 0 1-3 3h-1zM7 22l-4-4 4-4v3h9a3 3 0 0 0 3-3v-1h2v1a5 5 0 0 1-5 5H7z",
    aspect: "M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm2 2v10h14V7zm5 2.5v5L14.5 12z",
    volume: "M4 9v6h4l6 5V4L8 9zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z",
    autoplay: "M6 4h8v2H8v12h6v2H6zm11 3 7 5-7 5z",
    reload: "M17.7 6.3A8 8 0 1 0 20 12h-2a6 6 0 1 1-1.8-4.3L13 11h7V4z",
    copy: "M8 3h12v14h-2V5H8zm-4 4h12v14H4zM6 19h8V9H6z",
    mute: "M4 9v6h4l6 5V4L8 9zm14.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4z",
    external: "M14 3h7v7h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H14zM5 5h6v2H7v10h10v-4h2v6H5z",
    queue: "M3 6h13v2H3zm0 4h13v2H3zm0 4h8v2H3zm13 1 7 4-7 4z",
    sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0-15 1 3h-2zm0 20-1-3h2zM2 12l3-1v2zm20 0-3 1v-2zM4.2 4.2l2.8 1.4-1.4 1.4zm15.6 15.6-2.8-1.4 1.4-1.4zM19.8 4.2l-1.4 2.8L17 5.6zM4.2 19.8l1.4-2.8L7 18.4z"
  };
  window.VX = window.VX || {};
  window.VX.icon = function (name, size) {
    // Aspect-ratio button ported verbatim from the desktop
    // player (yt-chrome.js ASPECT_SVG), not a new drawing.
    if (name === "aspect") {
      var s = size || 24;
      return '<svg class="ic" viewBox="0 0 24 24" width="' + s + '" height="' + s +
        '" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8.5 15.5 15.5 8.5"/><path d="M11 8.5h4.5V13"/><path d="M13 15.5H8.5V11"/></svg>';
    }
    var d = P[name] || P.dots;
    return '<svg class="ic" width="' + (size || 24) + '" height="' + (size || 24) +
      '" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + d + '"/></svg>';
  };
  // Play-badge mark used for logo / launcher-icon presets. Colour is the
  // only thing that changes between presets; native side swaps the real
  // activity-alias icon, this is the in-app preview of that choice.
  window.VX.badge = function (color, size, glyph) {
    var s = size || 28;
    return '<svg width="' + s + '" height="' + Math.round(s * 0.72) + '" viewBox="0 0 28 20" aria-hidden="true">' +
      '<rect width="28" height="20" rx="5" fill="' + color + '"/>' +
      (glyph || '<path d="M11.5 5.5v9l8-4.5z" fill="#fff"/>') + "</svg>";
  };
})();
