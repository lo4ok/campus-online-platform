import bcrypt from 'bcryptjs';
import { db } from '../src/db.js';

function readArg(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : '';
}

const email = readArg('--email').trim().toLowerCase();
const password = readArg('--password');
const name = readArg('--name').trim();

if (!email || !password || !name || password.length < 10) {
  console.error('Использование: npm run create-teacher -- --email teacher@example.com --password "длинный-пароль" --name "Имя Фамилия"');
  console.error('Пароль должен содержать не менее 10 символов.');
  process.exit(1);
}

try {
  db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(name, email, bcrypt.hashSync(password, 12), 'teacher');
  console.log(`Создан аккаунт преподавателя: ${email}`);
} catch (error) {
  if (String(error.message).includes('UNIQUE')) {
    console.error('Пользователь с таким email уже существует.');
  } else {
    console.error('Не удалось создать аккаунт:', error.message);
  }
  process.exitCode = 1;
}
