// Подключает нового бота к развёрнутому приложению: спрашивает токен и делает всё остальное.
// Запуск: npm run telegram:connect. WEBHOOK_SECRET и APP_URL берутся из .env, токен на диск не пишется.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

// Бот проекта Codex: у бота один webhook, поэтому общий бот сломал бы один из проектов.
const RESERVED_BOTS = []; // боты других проектов, которые нельзя переиспользовать

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

// Ввод не отображается и не попадает в историю терминала.
function askHidden(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
    const input = createInterface({ input: process.stdin, output: silent, terminal: true });
    input.question('', (answer) => {
      resolve(answer.trim());
      input.close();
    });
    // Ctrl+C или конец ввода: без этого промис не завершится и скрипт выйдет молча.
    input.on('close', () => {
      process.stdout.write('\n');
      resolve('');
    });
  });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  return result.status === 0;
}

const token = await askHidden('Вставьте токен бота от @BotFather (символы не отображаются) и нажмите Enter: ');
if (!token) fail('Токен не введён.');

// В сообщениях об ошибках нет URL запроса: он содержит токен бота.
const response = await fetch(`https://api.telegram.org/bot${token}/getMe`).catch(() => null);
const payload = await response?.json().catch(() => null);
if (!payload?.ok) fail('Telegram не принял этот токен. Проверьте, что он скопирован целиком.');
const username = payload.result.username;

if (RESERVED_BOTS.includes(username.toLowerCase())) {
  fail(`@${username} используется проектом Codex. Создайте для этого проекта отдельного бота.`);
}

// Сначала webhook: скрипт откажется менять его, если бот занят другим проектом, и ничего ещё не будет изменено.
const childEnv = { ...process.env, BOT_TOKEN: token };
if (!run('node', ['--env-file=.env', 'scripts/setup-telegram.mjs'], { env: childEnv })) {
  fail('Настройка бота не завершена, приложение не менялось.');
}

const config = readFileSync('wrangler.jsonc', 'utf8');
const updated = config.replace(/("BOT_USERNAME":\s*")[^"]*(")/, `$1${username}$2`);
if (updated === config && !config.includes(`"BOT_USERNAME": "${username}"`)) {
  fail('Не удалось найти BOT_USERNAME в wrangler.jsonc.');
}
writeFileSync('wrangler.jsonc', updated);
console.log(`✓ BOT_USERNAME: ${username}`);

if (!run('npx', ['wrangler', 'secret', 'put', 'BOT_TOKEN'], { input: token, stdio: ['pipe', 'inherit', 'inherit'] })) {
  fail('Не удалось сохранить токен в Cloudflare Secrets.');
}
if (!run('npm', ['run', 'deploy'])) fail('Не удалось опубликовать приложение.');

const appUrl = process.env.APP_URL;
console.log(`
Готово. Остался один шаг, его Telegram разрешает только вручную:
  @BotFather → /mybots → @${username} → Bot Settings → Configure Mini App → Enable Mini App
  Адрес: ${appUrl}

Затем откройте https://t.me/${username} и нажмите Start.
`);
