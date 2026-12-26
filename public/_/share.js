// Copy buttons: one on every code block, and "Copy direct link" on file pages.
async function copy(button, text) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Copy failed";
  }
  setTimeout(() => (button.textContent = label), 1600);
}

for (const pre of document.querySelectorAll("article pre")) {
  const code = pre.textContent;
  const wrapper = document.createElement("div");
  wrapper.className = "code";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Copy";
  button.addEventListener("click", () => copy(button, code));
  pre.replaceWith(wrapper);
  wrapper.append(pre, button);
}

for (const button of document.querySelectorAll("[data-copy]")) {
  button.hidden = false;
  button.addEventListener("click", () => copy(button, new URL(button.dataset.copy, location.href).href));
}
