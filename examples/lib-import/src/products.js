// Plain JavaScript importing compiled PureScript through the Vite plugin.
// `svelte-purs:Data.Products` resolves to a self-contained ESM bundle of the
// Data.Products module (compiled via spago + esbuild, cached by content hash).
import { findProduct, formatPrice, products } from "svelte-purs:Data.Products";

/** Curried PureScript function: findProduct(sku)(products). */
export function lookup(sku) {
  return findProduct(sku)(products);
}

export function describe(sku) {
  const product = lookup(sku);
  return `${product.name} for ${formatPrice(product.price)}`;
}
