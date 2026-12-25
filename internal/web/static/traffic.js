// Ссылки и форма продолжают работать без JS. При смене периода
// заменяем только статистику, сохраняя состояние остальной карточки.
(function () {
  "use strict";
  let root = document.getElementById("traffic");
  if (!root) return;
  let pending;
  document.addEventListener("pointerdown", e => {
    const dates = root.querySelector("details");
    if (!dates.contains(e.target)) dates.open = false;
    const plot = root.querySelector("[data-tips]");
    if (plot && !plot.contains(e.target)) plot.dispatchEvent(new Event("dismiss"));
  });
  bind(root);
  if (!window.fetch || !window.AbortController) return;
  document.addEventListener("click", e => {
    const link = e.target.closest("#traffic a");
    if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const group = link.closest("nav");
    update(link.href, group && group.getAttribute("aria-label"));
  });
  document.addEventListener("submit", e => {
    if (!root.contains(e.target)) return;
    e.preventDefault();
    const query = new URLSearchParams(new FormData(e.target));
    update("?" + query + "#traffic");
  });

  async function update(url, group) {
    if (pending) pending.abort();
    const request = pending = new AbortController();
    root.setAttribute("aria-busy", "true");
    try {
      const r = await fetch(url, { headers: { "X-User-Traffic": "1" }, signal: request.signal });
      if (!r.ok || r.redirected) throw new Error("traffic");
      const html = await r.text();
      if (request.signal.aborted) return;
      const next = new DOMParser().parseFromString(html, "text/html").getElementById("traffic");
      if (!next) throw new Error("traffic");
      bind(next);
      root.replaceWith(next);
      root = next;
      history.replaceState(history.state, "", url);
      const focus = group && root.querySelector('nav[aria-label="' + group + '"] [aria-current]');
      const plot = root.querySelector("[data-tips]");
      if (focus) { if (focus.closest("details")) focus.closest("details").open = true; focus.focus({ preventScroll: true }); }
      else if (plot) {
        plot.focus({ preventScroll: true });
        if (plot.getBoundingClientRect().top < 0) root.scrollIntoView({ block: "start" });
      }
    } catch (error) {
      if (!request.signal.aborted) location.assign(url);
    }
  }

  function bind(root) {
    const dates = root.querySelector("details");
    dates.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        dates.open = false;
        dates.querySelector("summary").focus();
      }
    });

    const plot = root.querySelector("[data-tips]");
    if (!plot) return;
    const tips = JSON.parse(plot.dataset.tips);
    const tip = plot.querySelector(".traffic__tip");
    const cursor = plot.querySelector(".traffic__cursor");
    const devices = [...root.querySelectorAll(".traffic__devices a")];
    const paths = plot.querySelectorAll("[data-series]");
    const names = devices.map(d => d.querySelector(".traffic__name").textContent);
    const colors = devices.map(d => d.querySelector("rect").getAttribute("fill"));
    names.push("Остальные");
    colors.push("#d6d3cc");
    let current = -1;

    function bytes(n) {
      if (!n) return "0";
      const k = Math.min(4, Math.floor(Math.log10(n) / 3));
      return (n / 1000 ** k).toFixed([0, 0, 1, 2, 2][k]) + " " + ["Б", "КБ", "МБ", "ГБ", "ТБ"][k];
    }
    function row(name, down, up, color) {
      const line = document.createElement("div");
      const label = document.createElement("span");
      if (color) {
        const dot = document.createElement("i");
        dot.style.backgroundColor = color;
        label.append(dot);
      }
      label.append(name);
      const value = document.createElement("span");
      value.textContent = "↓ " + bytes(down) + "  ↑ " + bytes(up);
      line.append(label, value);
      tip.append(line);
    }
    function show(index) {
      const i = Math.max(0, Math.min(tips.length - 1, index));
      if (i === current) return;
      current = i;
      const b = tips[i];
      const heading = document.createElement("b");
      const volume = plot.dataset.dir === "down" ? b.d : plot.dataset.dir === "up" ? b.u : b.d + b.u;
      heading.textContent = b.t + (b.g ? " · нет данных" : " · " + bytes(volume));
      tip.replaceChildren(heading);
      if (!b.g) {
        row("Всего", b.d, b.u);
        if (b.p) b.p.forEach(([j, d, u]) => row(names[j], d, u, colors[j]));
      }
      cursor.style.width = 100 / tips.length + "%";
      cursor.style.left = 100 * i / tips.length + "%";
      cursor.hidden = tip.hidden = false;
      const w = plot.clientWidth;
      const x = w * (i + 0.5) / tips.length;
      const left = x < w / 2 ? x + 12 : x - tip.offsetWidth - 12;
      tip.style.left = Math.min(w - tip.offsetWidth + 8, Math.max(-30, left)) + "px";
      tip.style.top = w < 410 ? "calc(100% + 28px)" : "4px";
      if (w < 410 && tip.getBoundingClientRect().bottom > window.innerHeight - 60) {
        tip.style.top = -tip.offsetHeight - 6 + "px";
      }
    }
    function hide() {
      current = -1;
      tip.hidden = cursor.hidden = true;
    }
    function point(e) {
      const rect = plot.getBoundingClientRect();
      return Math.floor((e.clientX - rect.left) * tips.length / rect.width);
    }
    plot.addEventListener("pointermove", e => { if (e.pointerType === "mouse") show(point(e)); });
    plot.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") hide(); });
    plot.addEventListener("click", e => show(point(e)));
    plot.addEventListener("blur", hide);
    plot.addEventListener("dismiss", hide);
    plot.addEventListener("keydown", e => {
      switch (e.key) {
        case "ArrowLeft": show(current < 0 ? tips.length - 1 : current - 1); break;
        case "ArrowRight": show(current + 1); break;
        case "Home": show(0); break;
        case "End": show(tips.length - 1); break;
        case "Escape": hide(); break;
        default: return;
      }
      e.preventDefault();
    });
    devices.forEach((d, i) => {
      function highlight(on) {
        const matched = plot.querySelector('[data-series="' + i + '"]');
        paths.forEach(p => { p.style.opacity = on && matched && p !== matched ? ".18" : ""; });
      }
      d.addEventListener("mouseenter", () => highlight(true));
      d.addEventListener("mouseleave", () => highlight(false));
      d.addEventListener("focus", () => highlight(true));
      d.addEventListener("blur", () => highlight(false));
    });
  }
})();
