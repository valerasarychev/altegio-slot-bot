import assert from "node:assert/strict";
import test from "node:test";
import { diffSlots, normalizeSlots } from "../src/logic.ts";

const cutoff = "2026-11-01 10:00";

test("сообщает только о новом слоте раньше границы", () => {
  const result = diffSlots([], ["2026-10-15 12:00", "2026-11-10 09:00"], cutoff);
  assert.deepEqual(result.relevant, ["2026-10-15 12:00"]);
  assert.deepEqual(result.newlyAvailable, ["2026-10-15 12:00"]);
});

test("не сообщает повторно, пока слот остаётся доступным", () => {
  const slot = "2026-10-15 12:00";
  assert.deepEqual(diffSlots([slot], [slot], cutoff).newlyAvailable, []);
});

test("исчезнувший слот удаляется из текущего снимка", () => {
  const result = diffSlots(["2026-10-15 12:00"], [], cutoff);
  assert.deepEqual(result.relevant, []);
  assert.deepEqual(result.newlyAvailable, []);
});

test("повторно появившийся слот снова считается новым", () => {
  const slot = "2026-10-15 12:00";
  const afterDisappearance = diffSlots([slot], [], cutoff).relevant;
  const afterReappearance = diffSlots(afterDisappearance, [slot], cutoff);
  assert.deepEqual(afterReappearance.newlyAvailable, [slot]);
});

test("сообщает о более позднем новом слоте, если он всё ещё раньше границы", () => {
  const previous = ["2026-09-15 10:00"];
  const current = ["2026-09-15 10:00", "2026-10-20 14:00"];
  assert.deepEqual(diffSlots(previous, current, cutoff).newlyAvailable, ["2026-10-20 14:00"]);
});

test("нормализует, сортирует и удаляет дубликаты", () => {
  assert.deepEqual(
    normalizeSlots(["bad", "2026-10-02 12:00", "2026-10-01 09:30", "2026-10-02 12:00"]),
    ["2026-10-01 09:30", "2026-10-02 12:00"],
  );
});
