import crypto from "node:crypto";
import { chromium } from "playwright";
import { scanAltegioCalendar } from "./altegio.js";

const workerUrl = requiredEnv("WORKER_URL").replace(/\/$/, "");
const scannerSecret = requiredEnv("SCANNER_SECRET");
const headers = { Authorization: `Bearer ${scannerSecret}`, "Content-Type": "application/json" };

const monitorResponse = await fetch(`${workerUrl}/internal/monitors`, { headers });
if (!monitorResponse.ok) {
  throw new Error(`Не удалось получить слежения: HTTP ${monitorResponse.status}`);
}
const payload = await monitorResponse.json();
const monitors = Array.isArray(payload.monitors) ? payload.monitors : [];

if (monitors.length === 0) {
  console.log("Активных слежений нет.");
  process.exit(0);
}

const browser = await chromium.launch({ headless: true });
const scanCache = new Map();
const results = [];

try {
  for (const monitor of monitors) {
    const cacheKey = `${monitor.booking_url}|${monitor.status}|${monitor.cutoff_slot ?? ""}`;
    let result = scanCache.get(cacheKey);
    if (!result) {
      const page = await browser.newPage({ locale: "ru-RU", timezoneId: "Europe/Belgrade" });
      try {
        const slots = await scanAltegioCalendar(page, monitor);
        result = { slots };
      } catch (error) {
        console.warn(`Ошибка календаря Altegio: ${describeScanError(error)}.`);
        result = { error: compactError(error) };
      } finally {
        await page.close();
      }
      scanCache.set(cacheKey, result);
    }
    results.push({ monitor_id: monitor.id, ...result });
  }
} finally {
  await browser.close();
}

const reportResponse = await fetch(`${workerUrl}/internal/results`, {
  method: "POST",
  headers,
  body: JSON.stringify({ run_id: crypto.randomUUID(), results }),
});
if (!reportResponse.ok) {
  throw new Error(`Не удалось передать результаты: HTTP ${reportResponse.status} ${await reportResponse.text()}`);
}

const report = await reportResponse.json();
const failedCalendars = [...scanCache.values()].filter((result) => result.error).length;
const successfulCalendars = scanCache.size - failedCalendars;
console.log(
  `Worker обработал слежений: ${report.processed?.length ?? 0}. ` +
    `Календари Altegio: успешно ${successfulCalendars}, с ошибкой ${failedCalendars}.`,
);
if (failedCalendars > 0) {
  process.exitCode = 1;
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Не задана переменная ${name}`);
  return value;
}

function compactError(error) {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, " ").slice(0, 500);
}

function describeScanError(error) {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("page.goto:")) {
    const networkCode = message.match(/\bnet::(ERR_[A-Z0-9_]+)\b/)?.[1];
    return networkCode ? `не загрузилась страница (${networkCode})` : "не загрузилась страница записи";
  }
  if (message.startsWith("page.waitForSelector:")) return "элементы календаря не появились";
  if (message.startsWith("page.waitForFunction:")) return "виджет не подтвердил выбор даты";
  if (message.includes("времена не загрузились")) return "время записи на доступную дату не отобразилось";
  if (message.includes("определить открытый месяц")) return "не удалось определить месяц календаря";
  return "сбой при чтении виджета";
}
