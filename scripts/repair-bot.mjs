// Привязывает бота к текущему адресу приложения без ввода токена: его знает сам Worker.
// Нужен, если сменился адрес (например, поддомен workers.dev). Запуск: npm run telegram:repair
// APP_URL и WEBHOOK_SECRET берутся из .env. Флаг --force разрешает заменить чужой webhook.

const { APP_URL, WEBHOOK_SECRET } = process.env;
if (!APP_URL || !WEBHOOK_SECRET) {
  console.error('\n✗ В .env нужны APP_URL и WEBHOOK_SECRET.\n');
  process.exit(1);
}

const force = process.argv.includes('--force') ? '?force=1' : '';
const response = await fetch(`${APP_URL.replace(/\/+$/, '')}/api/telegram/setup${force}`, {
  method: 'POST',
  headers: { 'X-Setup-Secret': WEBHOOK_SECRET },
}).catch(() => null);
if (!response) {
  console.error(`\n✗ ${APP_URL} не отвечает. Проверьте адрес: npx wrangler deploy покажет актуальный.\n`);
  process.exit(1);
}
const body = await response.json().catch(() => null);
if (!response.ok) {
  console.error(`\n✗ ${body?.error?.message ?? response.status}${body?.previous ? `\n  Сейчас бот подключён к: ${body.previous}` : ''}\n`);
  process.exit(1);
}
console.log(`✓ Webhook: ${body.webhook}${body.previous && body.previous !== body.webhook ? `\n  Был: ${body.previous}` : ''}`);
console.log('✓ Кнопка меню');
console.log('\nОсталось обновить адрес Main Mini App в @BotFather: /mybots → бот → Bot Settings → Configure Mini App.');
