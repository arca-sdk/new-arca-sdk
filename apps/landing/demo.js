// Illustrative ticket only. No storage, payments or requests to the POS.
const products = [
  { name: "Café molido", price: 8500, quantity: 1 },
  { name: "Leche entera", price: 1800, quantity: 1 },
  { name: "Medialuna", price: 950, quantity: 1 },
];
const money = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});
const sale = document.querySelector("#sale");
const items = document.querySelector("#items");
const total = document.querySelector("#total");
const finish = document.querySelector("#finish");
const result = document.querySelector("#result");

function updateTicket() {
  for (const [index, product] of products.entries()) {
    const row = items.children[index];
    const [remove, add] = row.querySelectorAll("button");
    row.querySelector("span").textContent = product.quantity;
    remove.disabled = product.quantity === 0;
    add.disabled = product.quantity === 99;
  }
  const amount = products.reduce((sum, item) => sum + item.price * item.quantity, 0);
  total.value = money.format(amount);
  finish.disabled = amount === 0;
}

for (const product of products) {
  const row = document.createElement("li");
  row.innerHTML = `
    <div>${product.name}<small>${money.format(product.price)} c/u</small></div>
    <button type="button" aria-label="Quitar una unidad de ${product.name}">−</button>
    <span></span>
    <button type="button" aria-label="Agregar una unidad de ${product.name}">+</button>
  `;
  items.append(row);
  const [remove, add] = row.querySelectorAll("button");
  remove.addEventListener("click", () => {
    product.quantity -= 1;
    updateTicket();
  });
  add.addEventListener("click", () => {
    product.quantity += 1;
    updateTicket();
  });
}

finish.addEventListener("click", () => {
  const count = products.reduce((sum, item) => sum + item.quantity, 0);
  document.querySelector("#receipt").textContent =
    `${count} ${count === 1 ? "unidad" : "unidades"} por ${total.value}. En Sur Uno podés imprimir el ticket o emitir una factura electrónica con ARCA.`;
  sale.hidden = true;
  result.hidden = false;
  result.querySelector("h3").focus();
});

document.querySelector("#restart").addEventListener("click", () => {
  result.hidden = true;
  sale.hidden = false;
  for (const product of products) product.quantity = 0;
  updateTicket();
  items.querySelector("button:enabled").focus();
});

updateTicket();
sale.hidden = false;
