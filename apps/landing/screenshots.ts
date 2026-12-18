// The links still open the original images without JavaScript.
const screenshot = document.querySelector<HTMLDialogElement>("#screenshot")!;
const zoom = screenshot.querySelector<HTMLElement>(".zoom")!;

for (const link of document.querySelectorAll<HTMLAnchorElement>(".features a")) {
  link.setAttribute("aria-haspopup", "dialog");
  link.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const image = link.querySelector("img")!;
    zoom.replaceChildren(image.cloneNode());
    screenshot.showModal();
    zoom.scrollTo(0, 0);
  });
}
