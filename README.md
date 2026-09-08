# Telegram-бот для мониторинга свободных слотов Altegio

MVP без partner token Altegio. Пользователь присылает сайт заведения или ссылку формы, выбирает специалиста и услугу в публичном виджете Altegio и отправляет боту URL с экрана календаря. GitHub Actions каждые 30 минут открывает календарь в Chromium, а Cloudflare Worker хранит снимки и присылает уведомления в Telegram.

## Что уже реализовано

- поиск ссылок Altegio на странице заведения и на релевантных внутренних страницах;
- проверка ссылки: в ней должны быть выбраны специалист и услуга;
- несколько одновременных слежений для каждого пользователя;
- фиксированная граница — ближайший слот в момент первой проверки;
- уведомление о каждом новом слоте раньше границы;
- отсутствие повторных сообщений, пока слот остаётся доступным;
- повторное уведомление, если слот исчез и затем появился снова;
- пауза, возобновление и удаление слежений;
- предупреждение после трёх подряд ошибок сканирования;
- автоматическое обновление границы после того, как старая дата прошла.

Бот ничего не бронирует, не запрашивает телефон пациента и не обходит CAPTCHA.

## Архитектура

- **Cloudflare Worker** — Telegram webhook и закрытые endpoint'ы сканера.
- **Cloudflare D1** — слежения, границы и предыдущие снимки слотов.
- **GitHub Actions + Playwright** — Chromium, запускаемый в 7-ю и 37-ю минуту каждого часа.

## Локальная проверка

Требуется Node.js 20 или новее.

```bash
corepack enable
pnpm install
pnpm run verify
pnpm exec playwright install chromium
```

Чтобы локально проверить scanner после развёртывания Worker:

```bash
WORKER_URL="https://YOUR-WORKER.workers.dev" \
SCANNER_SECRET="YOUR_SCANNER_SECRET" \
pnpm run scan
```

Разовая проверка конкретного календаря без Worker:

```bash
pnpm run smoke -- "https://n....alteg.io/company/.../personal/select-time?o=m...s..."
```

Необязательным вторым аргументом можно передать границу, например `"2026-11-01 10:00"`.

## 1. Telegram

1. Откройте `@BotFather`.
2. Выполните `/newbot`.
3. Сохраните выданный bot token. Не добавляйте его в Git и не отправляйте в сообщения.
4. Придумайте отдельный случайный webhook secret, состоящий из букв, цифр, `_` и `-`.

## 2. Cloudflare Worker и D1

```bash
pnpm install --frozen-lockfile
pnpm exec wrangler login
pnpm exec wrangler d1 create altegio-slot-bot
cp wrangler.jsonc.example wrangler.jsonc
```

Вставьте `database_id` из ответа Wrangler в `wrangler.jsonc`, затем:

```bash
pnpm exec wrangler d1 migrations apply altegio-slot-bot --remote
pnpm exec wrangler secret put TELEGRAM_BOT_TOKEN
pnpm exec wrangler secret put TELEGRAM_WEBHOOK_SECRET
pnpm exec wrangler secret put SCANNER_SECRET
pnpm run deploy
```

`SCANNER_SECRET` — случайная строка не короче 32 байт. Например, её можно создать командой `openssl rand -hex 32`.

После deploy сохраните адрес вида `https://altegio-slot-bot.<account>.workers.dev`.

Установите Telegram webhook. Значения читаются интерактивно и не попадают в историю shell:

```bash
read -s "BOT_TOKEN?Telegram bot token: "; echo
read -s "WEBHOOK_SECRET?Webhook secret: "; echo
read "WORKER_URL?Worker URL: "
curl -sS "https://api.telegram.org/bot${BOT_TOKEN}/setWebhook" \
  --data-urlencode "url=${WORKER_URL}/telegram" \
  --data-urlencode "secret_token=${WEBHOOK_SECRET}"
unset BOT_TOKEN WEBHOOK_SECRET WORKER_URL
```

Ответ Telegram должен содержать `"ok":true`.

## 3. GitHub Actions

1. Создайте GitHub-репозиторий и загрузите туда этот проект.
2. Для полностью бесплатных стандартных runner'ов репозиторий можно сделать публичным. Секреты при этом остаются закрытыми.
3. В `Settings → Secrets and variables → Actions` добавьте:
   - `WORKER_URL` — URL Worker без `/telegram`;
   - `SCANNER_SECRET` — то же значение, которое добавлено в Cloudflare.
4. Откройте `Actions → Scan Altegio slots → Run workflow` и запустите первую проверку вручную.
5. Убедитесь, что workflow завершился успешно. После этого расписание будет запускать его каждые 30 минут.

## Использование бота

1. Отправить `/start`.
2. Прислать `https://alfamedstar.rs/`, `https://citilab.rs/ru/` или прямую ссылку Altegio.
3. Открыть найденную форму.
4. Выбрать специалиста и услугу.
5. На экране календаря скопировать адрес. Он должен выглядеть примерно так:

   ```text
   https://n1392979.alteg.io/company/1326997/personal/select-time?o=m3038920s13041896
   ```

6. Отправить этот URL боту и указать понятное название слежения.
7. `/list` показывает все слежения и кнопки управления.

## Важные ограничения MVP

- Altegio может изменить DOM публичного виджета. Сканер использует стабильные `data-locator` атрибуты, но после изменений платформы адаптер может потребовать обновления.
- GitHub Actions иногда запускает scheduled workflow с задержкой. Это не гарантированная система реального времени.
- Сканер проверяет доступные даты не дальше 12 месяцев.
- Если сайт не содержит ссылку Altegio в HTML доступных страниц, пользователь должен прислать прямую ссылку с кнопки «Запись».
- Публичное чтение формы следует выполнять с умеренной частотой и с учётом правил Altegio и конкретного заведения.
