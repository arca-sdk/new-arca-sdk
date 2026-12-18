// This sample register never sends a payment or talks to a real store.
const products = [
  { name: "Café molido 250 g", code: "1234", price: 8500, quantity: 1 },
  { name: "Leche entera 1 L", code: "5678", price: 1800, quantity: 2 },
  { name: "Medialuna", code: "1122", price: 950, quantity: 3 },
  { name: "Yerba mate 1 kg", code: "2233", price: 4800, quantity: 0 },
  { name: "Azúcar 1 kg", code: "3344", price: 1200, quantity: 0 },
];

const money = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});

function element<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) {
  const node = root.querySelector<T>(selector);
  if (!node) throw new Error(`Missing demo element: ${selector}`);
  return node;
}

const demo = element("#demo");
const sale = element("#sale");
const items = element("#items");
const total = element<HTMLOutputElement>("#total");
const method = element<HTMLSelectElement>("#method");
const finish = element<HTMLButtonElement>("#finish");
const result = element("#result");
const catalog = element<HTMLDialogElement>("#catalog");
const search = element("#search");
const query = element<HTMLInputElement>("#query");
const matches = element("#matches");
const tryButton = element("#try");
const guide = element("#guide");

function updateTicket() {
  let amount = 0;
  for (const { product, row } of lines) {
    const subtotal = product.price * product.quantity;
    row.hidden = product.quantity === 0;
    element(".quantity", row).textContent = String(product.quantity);
    element(".amount", row).textContent = money.format(subtotal);
    amount += subtotal;
  }
  total.value = money.format(amount);
  finish.disabled = amount === 0;
  element("#empty").hidden = amount > 0;
  if (amount === 0) guide.hidden = true;
}

// Keep the same controls mounted as the cashier changes quantities.
const lines = products.map((product) => {
  const row = document.createElement("li");
  row.className = "columns";
  row.innerHTML = `
    <div>${product.name}<small>${money.format(product.price)} c/u</small></div>
    <div class="stepper">
      <button aria-label="Quitar una unidad de ${product.name}">−</button>
      <span class="quantity"></span>
      <button aria-label="Agregar una unidad de ${product.name}">+</button>
    </div>
    <span class="amount"></span>
  `;
  items.append(row);
  const [remove, add] = row.querySelectorAll("button");
  remove.addEventListener("click", () => {
    product.quantity -= 1;
    updateTicket();
    if (product.quantity === 0) search.focus({ preventScroll: true });
  });
  add.addEventListener("click", () => {
    product.quantity += 1;
    updateTicket();
  });

  const choice = document.createElement("li");
  choice.innerHTML = `<button>
    <span>${product.name}<small>Código ${product.code}</small></span>
    <span>${money.format(product.price)} ＋</span>
  </button>`;
  element("button", choice).addEventListener("click", () => {
    product.quantity += 1;
    updateTicket();
    catalog.close();
    guide.hidden = false;
    add.setAttribute("aria-describedby", "guide");
    add.focus({ preventScroll: true });
    demo.scrollIntoView({ block: "nearest" });
  });
  matches.append(choice);
  return { product, row, choice };
});

function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function filterCatalog() {
  const term = normalize(query.value);
  for (const { product, choice } of lines) {
    choice.hidden = !normalize(product.name + " " + product.code).includes(term);
  }
  element("#no-match").hidden = !!matches.querySelector("li:not([hidden])");
}

function openCatalog() {
  query.value = "";
  filterCatalog();
  catalog.showModal();
}

search.addEventListener("click", openCatalog);
query.addEventListener("input", filterCatalog);
query.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    matches.querySelector<HTMLButtonElement>("li:not([hidden]) button")?.click();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "F3" && !sale.hidden && !document.querySelector("dialog[open]") && demo.getBoundingClientRect().bottom > 0) {
    event.preventDefault();
    openCatalog();
  }
});

finish.addEventListener("click", () => {
  const sold = element("#sold");
  sold.replaceChildren();
  for (const { quantity, name, price } of products) {
    if (!quantity) continue;
    const row = document.createElement("li");
    row.innerHTML = `<span>${quantity} × ${name}</span><span>${money.format(price * quantity)}</span>`;
    sold.append(row);
  }
  element("#paid").textContent = total.value;
  element("#receipt").textContent = method.value;
  sale.hidden = true;
  result.hidden = false;
  element("h2", result).focus({ preventScroll: true });
  demo.scrollIntoView({ block: "nearest" });
});

function newSale() {
  for (const product of products) product.quantity = 0;
  method.selectedIndex = 0;
  updateTicket();
  result.hidden = true;
  sale.hidden = false;
}

element("#restart").addEventListener("click", () => {
  newSale();
  search.focus();
});
tryButton.addEventListener("click", () => {
  if (!result.hidden) newSale();
  openCatalog();
});

updateTicket();
sale.hidden = false;
tryButton.hidden = false;
