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
const demo = document.querySelector("#demo");
const sale = document.querySelector("#sale");
const items = document.querySelector("#items");
const total = document.querySelector("#total");
const method = document.querySelector("#method");
const finish = document.querySelector("#finish");
const result = document.querySelector("#result");
const catalog = document.querySelector("#catalog");
const search = document.querySelector("#search");
const query = document.querySelector("#query");
const matches = document.querySelector("#matches");
const tryButton = document.querySelector("#try");

function updateTicket() {
  let amount = 0;
  for (const [index, product] of products.entries()) {
    const row = items.children[index];
    const subtotal = product.price * product.quantity;
    row.hidden = product.quantity === 0;
    row.querySelector(".quantity").textContent = product.quantity;
    row.querySelector(".amount").textContent = money.format(subtotal);
    amount += subtotal;
  }
  total.value = money.format(amount);
  finish.disabled = amount === 0;
  document.querySelector("#empty").hidden = amount > 0;
}

// Keep the same controls mounted as the cashier changes quantities.
for (const product of products) {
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
  choice.querySelector("button").addEventListener("click", () => {
    product.quantity += 1;
    updateTicket();
    catalog.close();
    demo.scrollIntoView({ block: "nearest" });
  });
  matches.append(choice);
}

function normalize(text) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function filterCatalog() {
  const term = normalize(query.value);
  for (const [index, product] of products.entries()) {
    matches.children[index].hidden = !normalize(product.name + " " + product.code).includes(term);
  }
  document.querySelector("#no-match").hidden = !!matches.querySelector("li:not([hidden])");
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
    matches.querySelector("li:not([hidden]) button")?.click();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "F3" && !sale.hidden && !catalog.open) {
    event.preventDefault();
    openCatalog();
  }
});

finish.addEventListener("click", () => {
  const sold = document.querySelector("#sold");
  sold.replaceChildren();
  for (const { quantity, name, price } of products) {
    if (!quantity) continue;
    const row = document.createElement("li");
    row.innerHTML = `<span>${quantity} × ${name}</span><span>${money.format(price * quantity)}</span>`;
    sold.append(row);
  }
  document.querySelector("#paid").textContent = total.value;
  document.querySelector("#receipt").textContent = method.value;
  sale.hidden = true;
  result.hidden = false;
  result.querySelector("h2").focus({ preventScroll: true });
  demo.scrollIntoView({ block: "nearest" });
});

function newSale() {
  for (const product of products) product.quantity = 0;
  method.selectedIndex = 0;
  updateTicket();
  result.hidden = true;
  sale.hidden = false;
}

document.querySelector("#restart").addEventListener("click", () => {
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
