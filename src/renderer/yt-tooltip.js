// Player button tooltips, YouTube style: hover (or keyboard focus)
// shows the button name, plus its shortcut in a key box when it has
// one. Native `title` tooltips were slow/inconsistent in WebView2
// and some buttons showed nothing, so buttons carry data-tip /
// data-key and this paints one shared bubble. Buttons without a
// shortcut show the name only.
export function setTip(btn, name, key = "") {
  if (!btn) return;
  btn.dataset.tip = name;
  if (key) btn.dataset.key = key;
  else delete btn.dataset.key;
  btn.removeAttribute("title");
}

/** Wire tooltips inside `root`; the bubble is appended to `host`
 *  (position: relative/absolute ancestor the buttons live in). */
export function wireTooltips(root, host) {
  const tip = document.createElement("div");
  tip.className = "p-tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  host.append(tip);
  let current = null;
  const hide = () => { tip.hidden = true; current = null; };
  const show = (btn) => {
    const name = btn.dataset.tip;
    if (!name) return hide();
    current = btn;
    tip.textContent = "";
    const label = document.createElement("span");
    label.textContent = name;
    tip.append(label);
    if (btn.dataset.key) {
      const kbd = document.createElement("kbd");
      kbd.textContent = btn.dataset.key;
      tip.append(kbd);
    }
    tip.hidden = false;
    const hostRect = host.getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const left = Math.max(4, Math.min(
      r.left - hostRect.left + r.width / 2 - tw / 2,
      hostRect.width - tw - 4));
    // Top-cluster buttons get the bubble below them; the bottom
    // bar (and mini/PiP bars) get it above, like youtube.com.
    const above = r.top - hostRect.top > hostRect.height / 2;
    tip.style.left = `${left}px`;
    tip.style.top = above
      ? `${r.top - hostRect.top - th - 8}px`
      : `${r.bottom - hostRect.top + 8}px`;
  };
  root.addEventListener("mouseover", (e) => {
    const btn = e.target.closest?.("[data-tip]");
    if (btn && btn !== current) show(btn);
    else if (!btn && current) hide();
  });
  root.addEventListener("mouseleave", hide);
  root.addEventListener("focusin", (e) => {
    const btn = e.target.closest?.("[data-tip]");
    if (btn) show(btn);
  });
  root.addEventListener("focusout", hide);
  root.addEventListener("click", hide, true);
  return { hide, show };
}
