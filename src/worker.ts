import { diffSlots, minSlot, normalizeSlots, parseSnapshot } from "./logic.ts";
import {
  extractAltegioForms,
  extractLikelyInternalPages,
  isAltegioUrl,
  isCalendarUrl,
  normalizeCalendarUrl,
  parseUserUrl,
  type DiscoveredForm,
} from "./urls.ts";

interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  SCANNER_SECRET: string;
}

type MonitorStatus = "initializing" | "active" | "paused";

interface MonitorRow {
  id: number;
  chat_id: string;
  label: string;
  booking_url: string;
  status: MonitorStatus;
  cutoff_slot: string | null;
  snapshot_json: string;
  empty_initial: number;
  error_count: number;
  error_notified: number;
  last_error: string | null;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

interface TelegramMessage {
  chat: { id: number | string };
  text?: string;
}

interface TelegramUpdate {
  message?: TelegramMessage;
  callback_query?: {
    id: string;
    data?: string;
    message?: TelegramMessage;
  };
}

interface ScanResultInput {
  monitor_id: number;
  slots?: unknown;
  error?: unknown;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true });
    }

    if (url.pathname.startsWith("/internal/")) {
      if (!constantTimeEqual(bearerToken(request), env.SCANNER_SECRET)) {
        return json({ error: "unauthorized" }, 401);
      }

      if (request.method === "GET" && url.pathname === "/internal/monitors") {
        const rows = await env.DB.prepare(
          `SELECT id, booking_url, status, cutoff_slot
           FROM monitors
           WHERE status IN ('initializing', 'active')
           ORDER BY id
           LIMIT 200`,
        ).all<Pick<MonitorRow, "id" | "booking_url" | "status" | "cutoff_slot">>();
        return json({ monitors: rows.results });
      }

      if (request.method === "POST" && url.pathname === "/internal/results") {
        return handleScanResults(request, env);
      }

      return json({ error: "not_found" }, 404);
    }

    if (request.method === "POST" && url.pathname === "/telegram") {
      if (
        env.TELEGRAM_WEBHOOK_SECRET &&
        !constantTimeEqual(
          request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "",
          env.TELEGRAM_WEBHOOK_SECRET,
        )
      ) {
        return json({ error: "invalid_webhook_secret" }, 401);
      }

      const update = (await request.json()) as TelegramUpdate;
      await handleTelegramUpdate(update, env);
      return json({ ok: true });
    }

    return json({ error: "not_found" }, 404);
  },
};

async function handleTelegramUpdate(update: TelegramUpdate, env: Env): Promise<void> {
  if (update.callback_query) {
    await handleCallback(update.callback_query, env);
    return;
  }

  const message = update.message;
  if (!message?.text) return;
  const chatId = String(message.chat.id);
  const text = message.text.trim();

  if (/^\/start(?:@\w+)?$/i.test(text) || /^\/help(?:@\w+)?$/i.test(text)) {
    await clearConversation(chatId, env);
    await sendMessage(
      chatId,
      "Пришлите ссылку на сайт заведения или форму Altegio. Я найду запись и попрошу выбрать специалиста и услугу.\n\n" +
        "Если автоматический поиск не сработает: откройте форму записи, выберите специалиста и услугу, а затем пришлите ссылку с экрана календаря.\n\n" +
        "Команды: /list — слежения, /cancel — отменить текущий диалог.",
      env,
    );
    return;
  }

  if (/^\/cancel(?:@\w+)?$/i.test(text)) {
    await clearConversation(chatId, env);
    await sendMessage(chatId, "Текущий диалог отменён. Можно прислать новую ссылку.", env);
    return;
  }

  if (/^\/list(?:@\w+)?$/i.test(text)) {
    await sendMonitorList(chatId, env);
    return;
  }

  const conversation = await env.DB.prepare(
    "SELECT step, data_json FROM conversations WHERE chat_id = ?",
  )
    .bind(chatId)
    .first<{ step: string; data_json: string }>();

  if (conversation?.step === "awaiting_label") {
    await createMonitorFromLabel(chatId, text, conversation.data_json, env);
    return;
  }

  const inputUrl = parseUserUrl(text);
  if (!inputUrl) {
    await sendMessage(chatId, "Не вижу корректной публичной ссылки. Пришлите адрес сайта или формы Altegio.", env);
    return;
  }

  if (isCalendarUrl(inputUrl)) {
    const bookingUrl = normalizeCalendarUrl(inputUrl);
    await saveConversation(chatId, "awaiting_label", { booking_url: bookingUrl }, env);
    await sendMessage(
      chatId,
      "Ссылка на календарь подходит. Как назвать это слежение?\nНапример: <b>AlfaMedStar — терапевт Мукаев</b>",
      env,
    );
    return;
  }

  let forms: DiscoveredForm[] = [];
  if (isAltegioUrl(inputUrl)) {
    forms = [{ url: inputUrl.toString(), label: inputUrl.hostname }];
  } else {
    await sendMessage(chatId, "Проверяю сайт и ищу формы Altegio…", env);
    forms = await discoverForms(inputUrl);
  }

  await saveConversation(chatId, "awaiting_calendar_url", { source_url: inputUrl.toString() }, env);

  if (forms.length === 0) {
    await sendMessage(
      chatId,
      "На доступных страницах я не нашёл форму Altegio. Откройте на сайте кнопку «Запись», выберите специалиста и услугу, затем пришлите ссылку с экрана календаря.",
      env,
    );
    return;
  }

  const keyboard = forms.slice(0, 8).map((form, index) => [
    { text: forms.length === 1 ? "Открыть форму записи" : `Открыть форму ${index + 1}`, url: form.url },
  ]);
  await sendMessage(
    chatId,
    `Сервис Altegio подключён. Нашёл форм: <b>${forms.length}</b>.\n\n` +
      "Откройте нужную форму, выберите специалиста и услугу. На экране календаря скопируйте адрес страницы и пришлите его сюда.",
    env,
    { inline_keyboard: keyboard },
  );
}

async function createMonitorFromLabel(
  chatId: string,
  labelInput: string,
  dataJson: string,
  env: Env,
): Promise<void> {
  const label = labelInput.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!label || label.startsWith("/")) {
    await sendMessage(chatId, "Введите короткое название обычным текстом или используйте /cancel.", env);
    return;
  }

  let bookingUrl = "";
  try {
    bookingUrl = String((JSON.parse(dataJson) as { booking_url?: string }).booking_url ?? "");
  } catch {
    // Handled below.
  }
  const parsed = parseUserUrl(bookingUrl);
  if (!parsed || !isCalendarUrl(parsed)) {
    await clearConversation(chatId, env);
    await sendMessage(chatId, "Ссылка потерялась. Пришлите её ещё раз.", env);
    return;
  }

  const now = new Date().toISOString();
  try {
    await env.DB.prepare(
      `INSERT INTO monitors
       (chat_id, label, booking_url, status, snapshot_json, created_at, updated_at)
       VALUES (?, ?, ?, 'initializing', '[]', ?, ?)`,
    )
      .bind(chatId, label, normalizeCalendarUrl(parsed), now, now)
      .run();
  } catch (error) {
    if (String(error).toLowerCase().includes("unique")) {
      await clearConversation(chatId, env);
      await sendMessage(chatId, "Эта ссылка уже отслеживается. Посмотреть слежения: /list", env);
      return;
    }
    throw error;
  }

  await clearConversation(chatId, env);
  await sendMessage(
    chatId,
    "Слежение добавлено. Первая проверка пройдёт в течение 30 минут; после неё я сообщу текущую границу обычной записи.",
    env,
  );
}

async function handleCallback(
  callback: NonNullable<TelegramUpdate["callback_query"]>,
  env: Env,
): Promise<void> {
  const chatId = callback.message ? String(callback.message.chat.id) : "";
  const match = callback.data?.match(/^(pause|resume|delete):(\d+)$/);
  if (!chatId || !match) {
    await answerCallback(callback.id, "Команда устарела", env);
    return;
  }

  const action = match[1];
  const monitorId = Number(match[2]);
  let result: D1Result;
  if (action === "delete") {
    result = await env.DB.prepare("DELETE FROM monitors WHERE id = ? AND chat_id = ?")
      .bind(monitorId, chatId)
      .run();
  } else {
    if (action === "pause") {
      result = await env.DB.prepare(
        "UPDATE monitors SET status = 'paused', updated_at = ? WHERE id = ? AND chat_id = ?",
      )
        .bind(new Date().toISOString(), monitorId, chatId)
        .run();
    } else {
      result = await env.DB.prepare(
        `UPDATE monitors
         SET status = CASE
           WHEN cutoff_slot IS NULL AND last_checked_at IS NULL THEN 'initializing'
           ELSE 'active'
         END,
         updated_at = ?
         WHERE id = ? AND chat_id = ?`,
      )
        .bind(new Date().toISOString(), monitorId, chatId)
        .run();
    }
  }

  if (!result.meta.changes) {
    await answerCallback(callback.id, "Слежение не найдено", env);
    return;
  }

  const message = action === "delete" ? "Слежение удалено" : action === "pause" ? "Слежение приостановлено" : "Слежение возобновлено";
  await answerCallback(callback.id, message, env);
  await sendMonitorList(chatId, env);
}

async function sendMonitorList(chatId: string, env: Env): Promise<void> {
  const rows = await env.DB.prepare(
    `SELECT id, label, status, cutoff_slot, last_checked_at
     FROM monitors WHERE chat_id = ? ORDER BY id`,
  )
    .bind(chatId)
    .all<Pick<MonitorRow, "id" | "label" | "status" | "cutoff_slot" | "last_checked_at">>();

  if (rows.results.length === 0) {
    await sendMessage(chatId, "Активных слежений пока нет. Пришлите ссылку, чтобы добавить первое.", env);
    return;
  }

  const statusIcon: Record<MonitorStatus, string> = {
    initializing: "⏳",
    active: "🟢",
    paused: "⏸",
  };
  const lines = rows.results.map((row) => {
    const cutoff = row.cutoff_slot ? ` · раньше ${formatSlot(row.cutoff_slot)}` : " · ждём первый слот";
    return `${statusIcon[row.status]} <b>#${row.id}</b> ${escapeHtml(row.label)}${cutoff}`;
  });
  const keyboard = rows.results.map((row) => [
    row.status === "paused"
      ? { text: `▶️ #${row.id}`, callback_data: `resume:${row.id}` }
      : { text: `⏸ #${row.id}`, callback_data: `pause:${row.id}` },
    { text: `🗑 #${row.id}`, callback_data: `delete:${row.id}` },
  ]);

  await sendMessage(chatId, lines.join("\n"), env, { inline_keyboard: keyboard });
}

async function handleScanResults(request: Request, env: Env): Promise<Response> {
  const body = (await request.json()) as { results?: ScanResultInput[] };
  if (!Array.isArray(body.results) || body.results.length > 200) {
    return json({ error: "invalid_results" }, 400);
  }

  const processed: number[] = [];
  for (const input of body.results) {
    if (!Number.isInteger(input.monitor_id)) continue;
    const monitor = await env.DB.prepare("SELECT * FROM monitors WHERE id = ?")
      .bind(input.monitor_id)
      .first<MonitorRow>();
    if (!monitor || monitor.status === "paused") continue;

    await processMonitorResult(monitor, input, env);
    processed.push(monitor.id);
  }

  return json({ ok: true, processed });
}

async function processMonitorResult(
  monitor: MonitorRow,
  input: ScanResultInput,
  env: Env,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const error = typeof input.error === "string" ? input.error.slice(0, 500) : "";

  if (error) {
    const count = monitor.error_count + 1;
    await env.DB.prepare(
      `UPDATE monitors SET error_count = ?, last_error = ?, last_checked_at = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(count, error, nowIso, nowIso, monitor.id)
      .run();

    if (count >= 3 && monitor.error_notified === 0) {
      await env.DB.prepare("UPDATE monitors SET error_notified = 1 WHERE id = ?").bind(monitor.id).run();
      await sendMessage(
        monitor.chat_id,
        `⚠️ Не удаётся проверить <b>${escapeHtml(monitor.label)}</b> уже три раза подряд. Слежение не удалено; продолжу попытки.`,
        env,
      );
    }
    return;
  }

  const slots = normalizeSlots(input.slots);
  const localNow = belgradeNowSlotKey();

  if (monitor.status === "initializing") {
    const cutoff = minSlot(slots);
    await updateSuccessfulMonitor(
      monitor.id,
      {
        status: "active",
        cutoff,
        snapshot: [],
        emptyInitial: cutoff ? 0 : 1,
      },
      nowIso,
      env,
    );

    if (cutoff) {
      await sendMessage(
        monitor.chat_id,
        `✅ Слежение запущено: <b>${escapeHtml(monitor.label)}</b>\nТекущий ближайший слот: <b>${formatSlot(cutoff)}</b>. Сообщу о любых новых окнах раньше него.`,
        env,
        bookingKeyboard(monitor.booking_url),
      );
    } else {
      await sendMessage(
        monitor.chat_id,
        `✅ Слежение запущено: <b>${escapeHtml(monitor.label)}</b>\nСейчас свободных слотов нет. Сообщу, когда появится первый.`,
        env,
        bookingKeyboard(monitor.booking_url),
      );
    }
    return;
  }

  if (monitor.cutoff_slot && monitor.cutoff_slot <= localNow) {
    const nextCutoff = minSlot(slots.filter((slot) => slot >= localNow));
    await updateSuccessfulMonitor(
      monitor.id,
      { status: "active", cutoff: nextCutoff, snapshot: [], emptyInitial: nextCutoff ? 0 : 1 },
      nowIso,
      env,
    );
    if (nextCutoff) {
      await sendMessage(
        monitor.chat_id,
        `🔄 Для <b>${escapeHtml(monitor.label)}</b> обновлён ориентир: <b>${formatSlot(nextCutoff)}</b>.`,
        env,
      );
    }
    return;
  }

  if (!monitor.cutoff_slot) {
    const first = minSlot(slots);
    await updateSuccessfulMonitor(
      monitor.id,
      { status: "active", cutoff: first, snapshot: [], emptyInitial: first ? 0 : 1 },
      nowIso,
      env,
    );
    if (first) {
      await sendNewSlots(monitor, slots, "Появились первые свободные окна", env);
    }
    return;
  }

  const previous = parseSnapshot(monitor.snapshot_json);
  const { relevant, newlyAvailable } = diffSlots(previous, slots, monitor.cutoff_slot);
  await updateSuccessfulMonitor(
    monitor.id,
    { status: "active", cutoff: monitor.cutoff_slot, snapshot: relevant, emptyInitial: 0 },
    nowIso,
    env,
  );

  if (newlyAvailable.length > 0) {
    await sendNewSlots(monitor, newlyAvailable, "Появились новые окна", env);
  }
}

async function updateSuccessfulMonitor(
  monitorId: number,
  state: { status: MonitorStatus; cutoff: string | null; snapshot: string[]; emptyInitial: number },
  nowIso: string,
  env: Env,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE monitors SET status = ?, cutoff_slot = ?, snapshot_json = ?, empty_initial = ?,
       error_count = 0, error_notified = 0, last_error = NULL,
       last_checked_at = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(
      state.status,
      state.cutoff,
      JSON.stringify(state.snapshot),
      state.emptyInitial,
      nowIso,
      nowIso,
      monitorId,
    )
    .run();
}

async function sendNewSlots(
  monitor: MonitorRow,
  slots: string[],
  title: string,
  env: Env,
): Promise<void> {
  const shown = slots.slice(0, 12);
  const more = slots.length > shown.length ? `\n…и ещё ${slots.length - shown.length}` : "";
  await sendMessage(
    monitor.chat_id,
    `🟢 <b>${title}</b>\n${escapeHtml(monitor.label)}\n\n${shown.map((slot) => `• ${formatSlot(slot)}`).join("\n")}${more}`,
    env,
    bookingKeyboard(monitor.booking_url),
  );
}

async function discoverForms(sourceUrl: URL): Promise<DiscoveredForm[]> {
  const firstHtml = await fetchHtml(sourceUrl);
  if (!firstHtml) return [];

  const found = new Map<string, DiscoveredForm>();
  for (const form of extractAltegioForms(firstHtml, sourceUrl)) found.set(form.url, form);
  if (found.size > 0) return [...found.values()];

  const pages = extractLikelyInternalPages(firstHtml, sourceUrl, 24);
  const results = await Promise.allSettled(
    pages.map(async (pageUrl) => ({ pageUrl, html: await fetchHtml(pageUrl) })),
  );
  for (const result of results) {
    if (result.status !== "fulfilled" || !result.value.html) continue;
    for (const form of extractAltegioForms(result.value.html, result.value.pageUrl)) {
      found.set(form.url, form);
    }
  }
  return [...found.values()];
}

async function fetchHtml(url: URL): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url.toString(), {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; SlotMonitor/0.1; read-only booking-link discovery)",
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (!response.ok) return null;
    const type = response.headers.get("content-type") ?? "";
    if (!type.includes("text/html") && !type.includes("application/xhtml+xml")) return null;
    const declaredSize = Number(response.headers.get("content-length") ?? "0");
    if (declaredSize > 2_000_000) return null;
    return (await response.text()).slice(0, 2_000_000);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function saveConversation(chatId: string, step: string, data: unknown, env: Env): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO conversations (chat_id, step, data_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET step = excluded.step,
       data_json = excluded.data_json, updated_at = excluded.updated_at`,
  )
    .bind(chatId, step, JSON.stringify(data), new Date().toISOString())
    .run();
}

async function clearConversation(chatId: string, env: Env): Promise<void> {
  await env.DB.prepare("DELETE FROM conversations WHERE chat_id = ?").bind(chatId).run();
}

function bookingKeyboard(url: string): { inline_keyboard: Array<Array<{ text: string; url: string }>> } {
  return { inline_keyboard: [[{ text: "Открыть запись", url }]] };
}

async function sendMessage(
  chatId: string,
  text: string,
  env: Env,
  replyMarkup?: unknown,
): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
  });
  if (!response.ok) throw new Error(`Telegram sendMessage failed: ${response.status}`);
}

async function answerCallback(callbackId: string, text: string, env: Env): Promise<void> {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackId, text }),
  });
}

function bearerToken(request: Request): string {
  const header = request.headers.get("Authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

function constantTimeEqual(left: string, right: string): boolean {
  if (!left || !right || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function belgradeNowSlotKey(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Belgrade",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

function formatSlot(slot: string): string {
  const [date, time] = slot.split(" ");
  const [year, month, day] = date.split("-").map(Number);
  const display = new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
  return `${display}, ${time}`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
