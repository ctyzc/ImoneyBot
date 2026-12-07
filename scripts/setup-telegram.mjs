// Разовая настройка бота: webhook, команды и кнопка меню.
// Запуск: npm run telegram:setup (значения берутся из .env, файл в .gitignore).
// Флаг --force разрешает заменить чужой webhook.

const { BOT_TOKEN, WEBHOOK_SECRET, APP_URL } = process.env;
const force = process.argv.includes('--force');

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

if (!BOT_TOKEN) fail('В .env не задан BOT_TOKEN.');
if (!WEBHOOK_SECRET) fail('В .env не задан WEBHOOK_SECRET (тот же, что в Cloudflare Secrets).');
if (!/^[A-Za-z0-9_-]{1,256}$/.test(WEBHOOK_SECRET)) fail('WEBHOOK_SECRET: допустимы только A-Z, a-z, 0-9, _ и -.');
if (!APP_URL || !APP_URL.startsWith('https://') || APP_URL.includes('<')) {
  fail('В .env не задан APP_URL вида https://imoney-claude.<поддомен>.workers.dev');
}

const appUrl = APP_URL.replace(/\/+$/, '');
const webhookUrl = `${appUrl}/api/telegram/webhook`;

// В сообщениях об ошибках нет URL запроса: он содержит токен бота.
async function call(method, body) {
  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
  } catch {
    fail(`Нет связи с Telegram (${method}).`);
  }
  const payload = await response.json().catch(() => null);
  if (!payload?.ok) fail(`Telegram отклонил ${method}: ${payload?.description ?? response.status}`);
  return payload.result;
}

const me = await call('getMe');
console.log(`Бот: @${me.username}`);

// У бота только один webhook. Если он указывает на другой проект, перезапись молча отключит тот проект.
const current = await call('getWebhookInfo');
// Тот же Worker на другом поддомене workers.dev (поддомен аккаунта сменили) — это наш адрес.
const workerName = (url) => new URL(url).hostname.split('.')[0];
if (current.url && current.url !== webhookUrl && workerName(current.url) !== workerName(webhookUrl) && !force) {
  fail(
    `У @${me.username} уже настроен webhook на другой адрес:\n  ${current.url}\n` +
      'Похоже, этот бот используется другим проектом (например, версией Codex).\n' +
      'Создайте для этого проекта отдельного бота в @BotFather.\n' +
      'Если замена действительно нужна, запустите: npm run telegram:setup -- --force',
  );
}

await call('setWebhook', {
  url: webhookUrl,
  secret_token: WEBHOOK_SECRET,
  allowed_updates: ['message', 'my_chat_member'],
  drop_pending_updates: true,
});
console.log(`✓ Webhook: ${webhookUrl}`);

await call('setMyCommands', {
  commands: [
    { command: 'start', description: 'Начать и включить уведомления' },
    { command: 'app', description: "Открыть I'Money" },
    { command: 'settings', description: 'Настройки приложения' },
    { command: 'help', description: 'Краткая инструкция' },
  ],
});
console.log('✓ Команды');

await call('setChatMenuButton', {
  menu_button: { type: 'web_app', text: "I'Money", web_app: { url: `${appUrl}/` } },
});
console.log('✓ Кнопка меню');

console.log(`\nГотово. Проверьте BOT_USERNAME в wrangler.jsonc: он должен быть равен ${me.username}.`);
console.log('Main Mini App настраивается вручную в @BotFather (см. README).');
