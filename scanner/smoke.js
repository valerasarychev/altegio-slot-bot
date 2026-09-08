import { chromium } from "playwright";
import { scanAltegioCalendar } from "./altegio.js";

const bookingUrl = process.argv[2];
const cutoff = process.argv[3] ?? null;
if (!bookingUrl) {
  throw new Error("Передайте URL календаря Altegio первым аргументом");
}

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ locale: "ru-RU", timezoneId: "Europe/Belgrade" });
  const slots = await scanAltegioCalendar(page, {
    booking_url: bookingUrl,
    status: cutoff ? "active" : "initializing",
    cutoff_slot: cutoff,
  });
  console.log(JSON.stringify({ bookingUrl, slots }, null, 2));
} finally {
  await browser.close();
}
