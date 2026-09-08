const SLOT_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const MAX_MONTHS = 12;

export async function scanAltegioCalendar(page, monitor) {
  const now = belgradeNow();
  const cutoff = typeof monitor.cutoff_slot === "string" ? monitor.cutoff_slot : null;
  const needsBaseline = monitor.status === "initializing" || !cutoff || cutoff <= now.key;
  const cutoffDate = needsBaseline ? null : cutoff.slice(0, 10);
  const finalMonth = needsBaseline ? addMonths(now.month, MAX_MONTHS) : cutoffDate.slice(0, 7);

  await page.goto(monitor.booking_url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForSelector("[data-locator-date]", { timeout: 25_000 });
  await dismissCookieBanner(page);
  await settleAvailability(page);

  let month = await visibleCalendarMonth(page);
  if (!month) throw new Error("Не удалось определить открытый месяц календаря");
  debug("calendar", { now, cutoff, needsBaseline, month, finalMonth });

  const slots = [];
  for (let guard = 0; guard <= MAX_MONTHS + 1; guard += 1) {
    const dates = (await visibleWorkingDates(page))
      .filter((date) => date.startsWith(month))
      .filter((date) => date >= now.date)
      .filter((date) => !cutoffDate || date <= cutoffDate)
      .sort();
    debug("month", { month, dates });

    if (needsBaseline && dates.length > 0) {
      return await slotsForDate(page, dates[0]);
    }

    for (const date of dates) {
      const daySlots = await slotsForDate(page, date);
      debug("date", { date, daySlots });
      for (const slot of daySlots) {
        if (!cutoff || slot <= cutoff) slots.push(slot);
      }
    }

    if (month >= finalMonth) break;
    const nextMonth = addMonths(month, 1);
    const advanced = await advanceMonth(page, month);
    if (!advanced) break;
    await settleAvailability(page);
    month = (await visibleCalendarMonth(page)) ?? nextMonth;
  }

  return [...new Set(slots)].sort();
}

async function dismissCookieBanner(page) {
  const close = page.locator('[data-locator="close_popup_btn"]:visible').first();
  if (await close.isVisible().catch(() => false)) {
    await close.click({ force: true }).catch(() => undefined);
  }
}

async function visibleCalendarMonth(page) {
  const dates = await page
    .locator("[data-locator-date]:visible")
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-locator-date")).filter(Boolean));
  const counts = new Map();
  for (const date of dates) {
    const month = date.slice(0, 7);
    counts.set(month, (counts.get(month) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

async function visibleWorkingDates(page) {
  return await page
    .locator('[data-locator="working_day"][data-locator-date]:visible')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-locator-date")).filter(Boolean));
}

async function slotsForDate(page, date) {
  const day = page.locator(`[data-locator="working_day"][data-locator-date="${date}"]:visible`).first();
  if (!(await day.isVisible().catch(() => false))) return [];

  const alreadySelected = await day
    .locator('[data-locator="calendar_day_selected"]')
    .isVisible()
    .catch(() => false);
  if (!alreadySelected) {
    await day.click({ force: true });
    await page.waitForFunction(
      (targetDate) =>
        Boolean(
          document.querySelector(
            `[data-locator="working_day"][data-locator-date="${targetDate}"] [data-locator="calendar_day_selected"]`,
          ),
        ),
      date,
      { timeout: 8_000 },
    );
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
    await page.waitForTimeout(250);
  }

  const times = await page
    .locator('[data-locator="timeslot"][data-locator-chips-disabled="false"]:visible')
    .allTextContents();
  const normalized = [...new Set(times.map((time) => time.trim()).filter((time) => SLOT_RE.test(time)))];
  if (normalized.length === 0) {
    throw new Error(`Дата ${date} отмечена доступной, но времена не загрузились`);
  }
  return normalized
    .sort()
    .map((time) => `${date} ${time}`);
}

async function advanceMonth(page, previousMonth) {
  const arrow = page.locator('[data-locator="arrow_right"][data-locator-arrow-disabled="false"]:visible').first();
  if (!(await arrow.isVisible().catch(() => false))) return false;
  await arrow.click({ force: true });
  try {
    await page.waitForFunction(
      (oldMonth) => {
        const visibleDates = [...document.querySelectorAll("[data-locator-date]")]
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .map((element) => element.getAttribute("data-locator-date"))
          .filter(Boolean);
        const counts = new Map();
        for (const date of visibleDates) {
          const key = date.slice(0, 7);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const current = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
        return current && current !== oldMonth;
      },
      previousMonth,
      { timeout: 8_000 },
    );
    return true;
  } catch {
    return false;
  }
}

async function settleAvailability(page) {
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
  await page.waitForTimeout(350);
}

function belgradeNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Belgrade",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value ?? "";
  const day = `${value("year")}-${value("month")}-${value("day")}`;
  return { date: day, month: day.slice(0, 7), key: `${day} ${value("hour")}:${value("minute")}` };
}

function addMonths(monthKey, amount) {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + amount, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function debug(label, value) {
  if (process.env.DEBUG_SCAN === "1") console.log(`[scan:${label}]`, JSON.stringify(value));
}
