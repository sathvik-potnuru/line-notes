// A small, made-up shopping cart — something to practise Line Notes on.

export interface Item {
  name: string;
  price: number;
  quantity: number;
}

export function subtotal(items: Item[]): number {
  let sum = 0;
  for (const item of items) {
    sum += item.price * item.quantity;
  }
  return sum;
}

export function withTax(amount: number, taxRate: number): number {
  const tax = amount * taxRate;
  return Math.round((amount + tax) * 100) / 100;
}

export const FREE_SHIPPING_THRESHOLD = 50;

export function shippingCost(amount: number): number {
  if (amount >= FREE_SHIPPING_THRESHOLD) {
    return 0;
  }
  return 4.99;
}

export function total(items: Item[], taxRate: number): number {
  const goods = withTax(subtotal(items), taxRate);
  return goods + shippingCost(goods);
}
