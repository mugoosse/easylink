// Choosing a request shows what the reader sees, and lifts that layer out of the stack.
const PAGE = "links.example.com/opening-the-linden-street-cafe";
const ANSWERS = {
  share: ["Your AI answers with a link. This is what opens.", PAGE],
  password: ["The page says nothing about what is behind it until the right password goes in.", "links.example.com/6bezkbtfj5"],
  updated: ["The link you already sent now says 13 March.", PAGE],
  visits: ["Your AI tells you how often it was opened, and where people came from. Example numbers.", PAGE],
  ended: ["The link stops working. Your reader is told to ask you for a new one.", PAGE],
};
const tabs = [...document.querySelectorAll("[role=tab]")];
const layers = [...document.querySelectorAll(".demo .layer")];

function choose(tab) {
  const name = tab.dataset.show;
  for (const other of tabs) {
    other.setAttribute("aria-selected", other === tab);
    other.tabIndex = other === tab ? 0 : -1;
  }
  for (const screen of document.querySelectorAll("[data-screen]")) screen.hidden = screen.dataset.screen !== name;
  document.getElementById("show").setAttribute("aria-labelledby", tab.id);
  [document.getElementById("answer").textContent, document.getElementById("address").textContent] = ANSWERS[name];
  const at = layers.findIndex((layer) => layer.dataset.layer === name);
  layers.forEach((layer, i) => {
    layer.classList.toggle("lit", i === at);
    layer.style.transform = i > at ? "translateY(-62px)" : "";
  });
}
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => choose(tab));
  tab.addEventListener("keydown", (event) => {
    const to = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = tabs.at(to % tabs.length);
    next.focus();
    choose(next);
  });
});
choose(tabs[0]);

const copy = document.getElementById("copy");
const label = copy.firstElementChild;
copy.addEventListener("click", async () => {
  const message = document.getElementById("message");
  const text = [...message.children].map((line) => line.textContent).join("\n\n");
  try {
    await navigator.clipboard.writeText(text);
    label.textContent = "Copied. Now paste it to your agent";
  } catch {
    getSelection().selectAllChildren(message);
    label.textContent = "Selected. Press Ctrl+C or ⌘C";
  }
  setTimeout(() => { label.textContent = "Copy the message"; }, 4000);
});
