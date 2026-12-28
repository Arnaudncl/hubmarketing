import test from "node:test";
import assert from "node:assert/strict";
import { salesGoals } from "./salesGoals.js";

test("objectif = N-1 augmenté de la progression ; à date = mois déjà commencés", () => {
  const goals = salesGoals(
    [{ yearMonth: "2026-07", sageAmount: 120 }],
    [{ yearMonth: "2025-08", sageAmount: 200 }, { yearMonth: "2025-07", sageAmount: 100 }],
    10,
  );
  assert.deepEqual(goals.months.map((m) => [m.yearMonth, Math.round(m.target), m.actual]), [["2026-07", 110, 120], ["2026-08", 220, null]]);
  assert.equal(Math.round(goals.period.target), 330);
  assert.equal(Math.round(goals.toDate.target), 110);
  assert.equal(goals.month.yearMonth, "2026-07");
});
