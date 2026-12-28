import test from "node:test";
import assert from "node:assert/strict";
import { dormantStock } from "./dormantStock.js";

test("écarte les articles vendus (même par une déclinaison), récents ou sans stock", () => {
  const products = [
    { ref: "A", stock: 5, daysInStock: 400 },
    { ref: "B", stock: 5, daysInStock: 400 },
    { ref: "C", stock: 5, daysInStock: 400, variations: [{ ref: "C-90" }] },
    { ref: "D", stock: 5, daysInStock: 30 },
    { ref: "E", stock: 0, daysInStock: 400 },
    { ref: "F", stock: 2, daysInStock: 900 },
  ];
  const sales = [{ ref: "b", qty: 3 }, { ref: "C-90", qty: 1 }, { ref: "A", qty: 0 }];
  assert.deepEqual(dormantStock(products, sales).map((x) => x.ref), ["F", "A"]);
});
