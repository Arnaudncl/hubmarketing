import test from "node:test";
import assert from "node:assert/strict";
import { compareN1, fullPeriods } from "./salesN1.js";

test("un mois N-1 absent : pas de comparaison", () => {
  const r = compareN1([{ sageAmount: 100 }, { sageAmount: 100 }], [null, { sageAmount: 50 }]);
  assert.equal(r.complete, false);
  assert.equal(r.total, 200);
  assert.equal(r.totalN1, 0);
  assert.equal(r.delta, null);
  assert.equal(r.deltaPct, null);
});

test("exercice 2025/26 : montants Sage relevés le 29/12/2026, avec et sans cessions", () => {
  const r = compareN1([{ sageAmount: 240642046 }], [{ sageAmount: 268812251, disposalsAmount: 41032071 }]);
  assert.equal(r.delta, -28170205);
  assert.equal(r.deltaPct.toFixed(1), "-10.5");
  assert.equal(r.deltaPctExDisposals.toFixed(1), "5.6");
});

test("sans cession, pas d'écart séparé ; le web ignore les cessions", () => {
  assert.equal(compareN1([{ sageAmount: 2 }], [{ sageAmount: 1 }]).deltaPctExDisposals, null);
  assert.equal(compareN1([{ prestaAmount: 2 }], [{ prestaAmount: 1, disposalsAmount: 9 }], "prestaAmount").deltaPctExDisposals, null);
});

test("périodes partielles retirées, sauf s'il ne reste rien", () => {
  assert.deepEqual(fullPeriods([2021, 2022, 2023], "2022-01", 7), [2022, 2023]);
  assert.deepEqual(fullPeriods([2022, 2023], "2022-01", 1), [2022, 2023]);
  assert.deepEqual(fullPeriods([2026], "2026-09", 7), [2026]);
});
