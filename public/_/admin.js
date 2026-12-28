// Admin dashboard, connect guard, & owner bar progressive enhancements.
for (const button of document.querySelectorAll("[data-copy-text]")) {
  const originalLabel = button.textContent;
  let timer;
  button.addEventListener("click", async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(button.dataset.copyText || "");
      button.textContent = "Copied";
    } catch {
      button.textContent = "Copy failed";
    }
    timer = setTimeout(() => (button.textContent = originalLabel), 1600);
  });
}

// Delay enabling one-click OAuth approval briefly once visible to prevent double-click hijacking.
const delayedConnect = document.querySelector("[data-delay-enable]");
if (delayedConnect) {
  const arm = () => {
    if (document.visibilityState === "visible") {
      setTimeout(() => (delayedConnect.disabled = false), 500);
    }
  };
  if (document.visibilityState === "visible") arm();
  else document.addEventListener("visibilitychange", arm, { once: true });
}

// Forward URL hash to the owner's sandboxed HTML page iframe.
const ownerFrame = document.querySelector("[data-owner-frame]");
if (ownerFrame && location.hash) {
  ownerFrame.setAttribute("src", `${ownerFrame.getAttribute("src") || ""}${location.hash}`);
}

// Links filter on /admin
const searchInput = document.querySelector("[data-link-search]");
const filterButtons = [...document.querySelectorAll("[data-link-filter]")];
const linkRows = [...document.querySelectorAll("[data-link-row]")];
const emptyFilter = document.querySelector("[data-filter-empty]");

if (linkRows.length) {
  let activeFilter = "all";
  const applyFilter = () => {
    const query = (searchInput?.value || "").trim().toLowerCase();
    let visible = 0;
    for (const row of linkRows) {
      const text = (row.dataset.search || "").toLowerCase();
      const status = row.dataset.status || "";
      const isProtected = row.dataset.protected === "1";
      const matchQuery = !query || text.includes(query);
      const matchStatus =
        activeFilter === "all" ||
        (activeFilter === "live" && status === "live") ||
        (activeFilter === "expired" && status === "expired") ||
        (activeFilter === "protected" && isProtected);
      const show = matchQuery && matchStatus;
      row.hidden = !show;
      if (show) visible++;
    }
    if (emptyFilter) emptyFilter.hidden = visible > 0;
  };
  searchInput?.addEventListener("input", applyFilter);
  for (const button of filterButtons) {
    button.addEventListener("click", () => {
      activeFilter = button.dataset.linkFilter || "all";
      for (const other of filterButtons) other.setAttribute("aria-pressed", String(other === button));
      applyFilter();
    });
  }
}

// Collapsible owner bar drawer on shared links
const drawerToggle = document.querySelector("[data-owner-toggle]");
const drawer = document.querySelector("[data-owner-drawer]");
if (drawerToggle && drawer) {
  drawerToggle.addEventListener("click", () => {
    const open = drawer.hidden;
    drawer.hidden = !open;
    drawerToggle.setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !drawer.hidden) {
      drawer.hidden = true;
      drawerToggle.setAttribute("aria-expanded", "false");
    }
  });
}

// Close open dropdown menus when clicking outside or pressing Escape.
const menus = [...document.querySelectorAll("details[data-menu]")];
if (menus.length) {
  document.addEventListener("click", (event) => {
    for (const menu of menus) {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const menu of menus) {
      if (menu.open) menu.open = false;
    }
  });
}

// Keep submit buttons disabled until an edit form has changed and required fields are filled.
for (const form of document.querySelectorAll("form[data-dirty-form]")) {
  const fields = [...form.querySelectorAll("input:not([type=hidden]), textarea, select")];
  const submit = form.querySelector("button[type=submit]");
  if (!fields.length || !submit) continue;
  const initial = new Map(fields.map((el) => [el, el.value]));
  const sync = () => {
    const dirty = fields.some((el) => el.value !== initial.get(el));
    const filled = fields.every((el) => !el.required || el.value.trim().length > 0);
    submit.disabled = !(dirty && filled);
  };
  sync();
  for (const el of fields) {
    el.addEventListener("input", sync);
    el.addEventListener("change", sync);
  }
}
