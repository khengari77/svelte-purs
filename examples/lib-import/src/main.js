import App from "./App.svelte";
import { describe } from "./products.js";

const target = document.getElementById("app");

new App({
  target,
});

// Plain-JS consumer of the shared PureScript library — this is the "router /
// detail lookup / anything outside a component" case. The data comes straight
// from the .purs module; there is no separate JS mirror to keep in sync.
const jsImport = document.createElement("p");
jsImport.className = "js-import";
jsImport.textContent = `JS import of svelte-purs:Data.Products — lookup("b"): ${describe("b")}`;
target.appendChild(jsImport);
