import assert from "node:assert/strict";
import test from "node:test";
import {
  extractAltegioForms,
  isCalendarUrl,
  normalizeCalendarUrl,
  parseUserUrl,
} from "../src/urls.ts";

test("принимает ссылку на календарь с выбранными специалистом и услугой", () => {
  const url = parseUserUrl(
    "https://n1392979.alteg.io/company/1326997/personal/select-time?o=m3038920s13041896&utm_source=x",
  );
  assert.ok(url);
  assert.equal(isCalendarUrl(url), true);
  assert.equal(
    normalizeCalendarUrl(url),
    "https://n1392979.alteg.io/company/1326997/personal/select-time?o=m3038920s13041896",
  );
});

test("не принимает root-форму как готовое слежение", () => {
  const url = parseUserUrl("https://n1392979.alteg.io/");
  assert.ok(url);
  assert.equal(isCalendarUrl(url), false);
});

test("отбрасывает локальные и credential URL", () => {
  assert.equal(parseUserUrl("http://127.0.0.1/admin"), null);
  assert.equal(parseUserUrl("https://user:pass@example.com"), null);
});

test("находит ссылку записи и игнорирует ссылку отзывов", () => {
  const html = `
    <a href="https://n1222091.alteg.io/">отзывы</a>
    <a href="https://n1342042.alteg.io/">Запись на приём</a>
  `;
  assert.deepEqual(extractAltegioForms(html, new URL("https://citilab.rs/ru/")), [
    { url: "https://n1342042.alteg.io/", label: "Запись на приём" },
  ]);
});

test("превращает технический widgetJS в открываемую форму", () => {
  const html = `<script src="https://w1224063.alteg.io/widgetJS"></script>`;
  assert.deepEqual(extractAltegioForms(html, new URL("https://citilab.rs/ru/")), [
    { url: "https://n1224063.alteg.io/", label: "n1224063.alteg.io" },
  ]);
});

test("не принимает служебные поддомены Altegio за форму", () => {
  const html = `<script>const endpoint = "https://app.alteg.io/api/test";</script>`;
  assert.deepEqual(extractAltegioForms(html, new URL("https://example.com/")), []);
});
