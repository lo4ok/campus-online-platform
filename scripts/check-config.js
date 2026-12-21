import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();
const root = process.cwd();
const errors = [];
const warnings = [];

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  errors.push(`Нужен Node.js 22.13 или новее. Текущая версия: ${process.version}`);
}

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32 || process.env.SESSION_SECRET.startsWith('CHANGE_ME')) {
  errors.push('SESSION_SECRET не задан или короче 32 символов. Заполните .env.');
}

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT должен быть целым числом от 1 до 65535.');

const livekitUrl = process.env.LIVEKIT_URL || '';
const livekitInternalUrl = process.env.LIVEKIT_INTERNAL_URL || '';
const httpsEnabled = process.env.HTTPS_ENABLED === 'true';
const lanIp = process.env.LAN_IP || '';
if (!/^wss?:\/\//i.test(livekitUrl)) errors.push('LIVEKIT_URL должен начинаться с ws:// или wss://.');
if (httpsEnabled && !/^wss:\/\//i.test(livekitUrl)) errors.push('При HTTPS_ENABLED=true LIVEKIT_URL должен использовать wss://.');
if (httpsEnabled && !lanIp) errors.push('При HTTPS_ENABLED=true укажите LAN_IP.');
if (httpsEnabled && process.env.COOKIE_SECURE !== 'true') errors.push('При HTTPS_ENABLED=true установите COOKIE_SECURE=true.');
if (httpsEnabled && process.env.TRUST_PROXY !== 'true') errors.push('При HTTPS_ENABLED=true установите TRUST_PROXY=true.');
if (httpsEnabled) {
  for (const file of ['Caddyfile', 'certs/campus.pem', 'certs/campus-key.pem']) {
    if (!fs.existsSync(path.resolve(root, file))) errors.push(`HTTPS file is missing: ${file}. Run setup-lan-https.bat.`);
  }
}
if (livekitInternalUrl && !/^https?:\/\//i.test(livekitInternalUrl)) errors.push('LIVEKIT_INTERNAL_URL должен начинаться с http:// или https://.');
if (!process.env.LIVEKIT_API_KEY || !process.env.LIVEKIT_API_SECRET) errors.push('Укажите LIVEKIT_API_KEY и LIVEKIT_API_SECRET.');

for (const dir of ['data', 'uploads', 'logs']) {
  const target = path.resolve(root, dir);
  try {
    fs.mkdirSync(target, { recursive: true });
    fs.accessSync(target, fs.constants.W_OK);
  } catch (error) {
    errors.push(`Каталог ${dir} недоступен для записи: ${error.message}`);
  }
}

if (livekitUrl.startsWith('ws://') && !['127.0.0.1', 'localhost'].some((host) => livekitUrl.includes(host))) {
  warnings.push('LIVEKIT_URL использует ws:// для адреса не localhost. Для удалённого сервера обычно нужен wss:// и HTTPS.');
}
if (process.env.NODE_ENV === 'production' && process.env.HOST === '127.0.0.1') {
  warnings.push('NODE_ENV=production, но HOST=127.0.0.1: сервер будет доступен только локально.');
}

console.log(`Node.js: ${process.version}`);
console.log(`Сайт: ${httpsEnabled ? `https://${lanIp}:8443` : `http://${process.env.HOST || '127.0.0.1'}:${port}`}`);
console.log(`База данных: ${path.resolve(root, process.env.DB_PATH || './data/conferences.sqlite')}`);
console.log(`Загрузка файлов: ${path.resolve(root, process.env.UPLOAD_DIR || './uploads')}`);
console.log(`LiveKit для браузера: ${livekitUrl}`);
if (livekitInternalUrl) console.log(`LiveKit API внутри сервера: ${livekitInternalUrl}`);

for (const warning of warnings) console.warn(`ПРЕДУПРЕЖДЕНИЕ: ${warning}`);
for (const error of errors) console.error(`ОШИБКА: ${error}`);
if (errors.length) process.exit(1);
console.log('Проверка конфигурации завершена успешно.');
