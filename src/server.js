import express from 'express';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { SQLiteSessionStore } from './sqlite-session-store.js';

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const publicDir = path.join(projectRoot, 'public');
const uploadDir = path.resolve(projectRoot, process.env.UPLOAD_DIR || './uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const isProduction = process.env.NODE_ENV === 'production';
const httpsEnabled = process.env.HTTPS_ENABLED === 'true';
const trustProxy = isProduction || process.env.TRUST_PROXY === 'true' || httpsEnabled;
const secureCookie = isProduction || process.env.COOKIE_SECURE === 'true' || httpsEnabled;
const maxUploadMb = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 15));
const livekitUrl = cleanText(process.env.LIVEKIT_URL, 500);
const livekitApiKey = cleanText(process.env.LIVEKIT_API_KEY, 300);
const livekitApiSecret = cleanText(process.env.LIVEKIT_API_SECRET, 500);
const livekitMaxParticipants = Math.min(500, Math.max(2, Number(process.env.LIVEKIT_MAX_PARTICIPANTS || 50)));
const livekitUrlValid = /^wss?:\/\//i.test(livekitUrl);
const livekitConfigured = Boolean(livekitUrlValid && livekitApiKey && livekitApiSecret);
// Browser clients connect through the public WSS URL; server-side RoomServiceClient
// talks directly to LiveKit on loopback to avoid routing internal API calls through Caddy.
const livekitHttpUrl = cleanText(process.env.LIVEKIT_INTERNAL_URL, 500)
  || livekitUrl.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
const livekitRooms = livekitConfigured
  ? new RoomServiceClient(livekitHttpUrl, livekitApiKey, livekitApiSecret)
  : null;
const allowedExtensions = new Set(['.pdf', '.doc', '.docx', '.odt', '.txt', '.png', '.jpg', '.jpeg', '.webp']);
const allowedMimeTypes = new Set([
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.oasis.opendocument.text', 'text/plain',
  'image/png', 'image/jpeg', 'image/webp'
]);

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  console.error('Укажите SESSION_SECRET длиной не менее 32 символов в .env.');
  process.exit(1);
}

app.disable('x-powered-by');
if (trustProxy) app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // Helmet включает upgrade-insecure-requests по умолчанию.
      // На локальном HTTP-сервере это ломает CSS/JS: браузер начинает
      // запрашивать https://IP:3000, хотя Express обслуживает только HTTP.
      // Включаем директиву только в production, где сайт должен работать по HTTPS.
      upgradeInsecureRequests: (isProduction || httpsEnabled) ? [] : null,
      scriptSrc: ["'self'", 'https://cdn.jsdelivr.net'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      frameSrc: ['https://maps.google.com', 'https://www.google.com'],
      // LiveKit SDK и его worker/дополнительные ресурсы загружаются с jsDelivr.
      connectSrc: ["'self'", 'https://cdn.jsdelivr.net', ...(livekitConfigured ? [livekitUrl] : [])],
      mediaSrc: ["'self'", 'blob:', 'https:'],
      workerSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(session({
  name: 'student_conf_sid',
  store: new SQLiteSessionStore(),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: secureCookie,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

// Запросы с другого сайта не должны использовать cookie-сессию пользователя.
app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) {
        return res.status(403).json({ error: 'Запрос с другого источника запрещён.' });
      }
    } catch {
      return res.status(403).json({ error: 'Некорректный источник запроса.' });
    }
  }
  next();
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Слишком много попыток. Попробуйте позже.' } });
const publicFormLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 50, standardHeaders: 'draft-7', legacyHeaders: false });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadDir),
    filename: (_req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase();
      const safeRandom = `${Date.now()}-${randomBytes(16).toString('hex')}`;
      callback(null, `${safeRandom}${extension}`);
    }
  }),
  limits: { fileSize: maxUploadMb * 1024 * 1024, files: 1, fields: 20, parts: 25, fieldNameSize: 100, fieldArrayIndexLimit: 10 },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!allowedExtensions.has(extension) || !allowedMimeTypes.has(file.mimetype)) {
      return callback(new Error('Недопустимый формат файла. Разрешены PDF, DOC/DOCX, ODT, TXT, PNG, JPG и WEBP.'));
    }
    callback(null, true);
  }
});

function cleanText(value, maxLength = 4000) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}
function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim()) && String(value).length <= 254;
}
function validHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol);
  } catch {
    return false;
  }
}
function normalizeRole(value) {
  const role = String(value || '').trim().toLowerCase();
  if (['teacher', 'organizer', 'organiser', 'lecturer', 'преподаватель', 'организатор'].includes(role)) return 'teacher';
  if (['student', 'студент'].includes(role)) return 'student';
  if (['guest', 'гость'].includes(role)) return 'guest';
  return role;
}
function safeUser(user) {
  return user ? { id: user.id, name: user.name, email: user.email, role: normalizeRole(user.role) } : null;
}
function loadUser(req, _res, next) {
  try {
    const user = req.session.userId
      ? db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(req.session.userId) || null
      : null;
    req.user = user ? { ...user, role: normalizeRole(user.role) } : null;
    if (!req.user && req.session.userId) req.session.userId = null;
    next();
  } catch (error) { next(error); }
}
app.use('/api', loadUser);

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Войдите в аккаунт, чтобы выполнить это действие.' });
  next();
}
function requireRole(...roles) {
  const allowedRoles = roles.map(normalizeRole);
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Необходима авторизация.' });
    if (!allowedRoles.includes(normalizeRole(req.user.role))) {
      return res.status(403).json({
        error: `Недостаточно прав. Текущая роль: ${normalizeRole(req.user.role) || 'не определена'}. Требуется: ${allowedRoles.join(' или ')}.`
      });
    }
    next();
  };
}
function getPublishedConference(id) {
  return db.prepare("SELECT * FROM conferences WHERE id = ? AND status = 'published'").get(id);
}
function validateEventPayload(body) {
  const data = {
    topic: cleanText(body.topic, 200),
    short_description: cleanText(body.short_description, 700),
    description: cleanText(body.description, 8000),
    organizer_requirements: cleanText(body.organizer_requirements, 3000),
    event_type: body.event_type === 'online' ? 'online' : body.event_type === 'offline' ? 'offline' : '',
    event_date: cleanText(body.event_date, 40),
    place: cleanText(body.place, 250),
    address: cleanText(body.address, 500),
    meeting_url: cleanText(body.meeting_url, 1000),
    order_text: cleanText(body.order_text, 5000)
  };
  const errors = [];
  if (data.topic.length < 4) errors.push('Укажите тему конференции (не менее 4 символов).');
  if (data.short_description.length < 10) errors.push('Добавьте краткое описание.');
  if (data.description.length < 10) errors.push('Добавьте полное описание.');
  if (!data.event_type) errors.push('Выберите онлайн- или офлайн-формат.');
  if (!data.event_date || Number.isNaN(Date.parse(data.event_date))) errors.push('Укажите корректные дату и время.');
  if (!data.place) errors.push('Укажите место проведения или название онлайн-платформы.');
  if (data.meeting_url && !validHttpUrl(data.meeting_url)) errors.push('Дополнительная ссылка должна начинаться с http:// или https://. Основная видеокомната создаётся в LiveKit.');
  if (data.event_type === 'offline' && data.address.length < 5) errors.push('Для офлайн-конференции укажите адрес проведения.');
  return { data, errors };
}
function removeUploadedFile(file) {
  if (file?.path) fs.promises.unlink(file.path).catch(() => {});
}
function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

// Авторизация и создание аккаунта.
app.post('/api/auth/register', authLimiter, (req, res, next) => {
  try {
    const name = cleanText(req.body.name, 120);
    const email = cleanText(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const role = req.body.role === 'student' ? 'student' : req.body.role === 'guest' ? 'guest' : '';
    if (name.length < 2) return res.status(400).json({ error: 'Укажите имя и фамилию.' });
    if (!validEmail(email)) return res.status(400).json({ error: 'Укажите корректный email.' });
    if (password.length < 8 || password.length > 100) return res.status(400).json({ error: 'Пароль должен содержать от 8 до 100 символов.' });
    if (!role) return res.status(400).json({ error: 'Самостоятельная регистрация доступна только для ролей «Студент» и «Гость». Аккаунт преподавателя создаётся администратором.' });
    const result = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)')
      .run(name, email, bcrypt.hashSync(password, 12), role);
    const userId = Number(result.lastInsertRowid);
    const user = db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(userId);
    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.userId = userId;
      req.session.save((saveError) => {
        if (saveError) return next(saveError);
        res.status(201).json({ user: safeUser(user) });
      });
    });
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) return res.status(409).json({ error: 'Аккаунт с таким email уже существует.' });
    next(error);
  }
});

app.post('/api/auth/login', authLimiter, (req, res, next) => {
  try {
    const email = cleanText(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(401).json({ error: 'Неверный email или пароль.' });
    }
    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.userId = user.id;
      req.session.save((saveError) => {
        if (saveError) return next(saveError);
        res.json({ user: safeUser(user) });
      });
    });
  } catch (error) { next(error); }
});

app.post('/api/auth/logout', (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('student_conf_sid', { httpOnly: true, sameSite: 'lax', secure: isProduction });
    res.json({ success: true });
  });
});
app.get('/api/me', (req, res) => res.json({ user: safeUser(req.user) }));

// Общедоступный каталог и подробная страница конференции.
app.get('/api/conferences', (_req, res) => {
  const conferences = db.prepare(`
    SELECT c.id, c.topic, c.short_description, c.description, c.organizer_requirements,
      c.event_type, c.event_date, c.place, c.address, c.meeting_url, c.order_text,
      c.created_at, c.updated_at, u.name AS organizer_name
    FROM conferences c JOIN users u ON u.id = c.created_by
    WHERE c.status = 'published'
    ORDER BY c.event_date ASC
  `).all();
  res.json({ conferences });
});

app.get('/api/conferences/:id', (req, res) => {
  const id = Number(req.params.id);
  const conference = db.prepare(`
    SELECT c.id, c.topic, c.short_description, c.description, c.organizer_requirements,
      c.event_type, c.event_date, c.place, c.address, c.meeting_url, c.order_text,
      c.created_at, c.updated_at, u.name AS organizer_name
    FROM conferences c JOIN users u ON u.id = c.created_by
    WHERE c.id = ? AND c.status = 'published'
  `).get(id);
  if (!conference) return res.status(404).json({ error: 'Конференция не найдена.' });
  const comments = db.prepare(`
    SELECT m.id, m.content, m.created_at, u.name, u.role
    FROM comments m JOIN users u ON u.id = m.user_id
    WHERE m.conference_id = ? ORDER BY m.created_at DESC LIMIT 100
  `).all(id);
  const reviews = db.prepare(`
    SELECT r.id, r.content, r.created_at, u.name
    FROM reviews r JOIN users u ON u.id = r.user_id
    WHERE r.conference_id = ? ORDER BY r.created_at DESC LIMIT 100
  `).all(id);
  const myRegistration = req.user && ['student', 'teacher'].includes(req.user.role)
    ? db.prepare('SELECT id, registration_type, status, full_name, created_at FROM registrations WHERE conference_id = ? AND user_id = ?').get(id, req.user.id) || null
    : null;
  res.json({ conference, comments, reviews, myRegistration });
});

// Гость может оставить запрос на посещение. Это не формальная регистрация слушателя/докладчика.
app.post('/api/conferences/:id/guest-interest', publicFormLimiter, (req, res) => {
  const id = Number(req.params.id);
  if (!getPublishedConference(id)) return res.status(404).json({ error: 'Конференция не найдена.' });
  const fullName = cleanText(req.body.full_name, 150);
  const email = cleanText(req.body.email, 254).toLowerCase();
  if (fullName.length < 2 || !validEmail(email)) return res.status(400).json({ error: 'Укажите корректные ФИО и email.' });
  db.prepare('INSERT INTO guest_interests (conference_id, full_name, email) VALUES (?, ?, ?)').run(id, fullName, email);
  res.status(201).json({ success: true, message: 'Запрос на посещение отправлен организаторам.' });
});

// Формальная регистрация слушателя/докладчика — только для студентов и преподавателей.
app.post('/api/conferences/:id/registrations', requireAuth, requireRole('student', 'teacher'), upload.single('document'), (req, res, next) => {
  try {
    const conferenceId = Number(req.params.id);
    if (!getPublishedConference(conferenceId)) {
      removeUploadedFile(req.file);
      return res.status(404).json({ error: 'Конференция не найдена.' });
    }
    const type = req.body.registration_type;
    const fullName = cleanText(req.body.full_name, 150);
    if (!['attendee', 'speaker'].includes(type)) {
      removeUploadedFile(req.file);
      return res.status(400).json({ error: 'Выберите тип участия.' });
    }
    if (fullName.length < 5) {
      removeUploadedFile(req.file);
      return res.status(400).json({ error: 'Укажите ФИО полностью.' });
    }
    if (type === 'speaker' && !req.file) return res.status(400).json({ error: 'Для заявки докладчика прикрепите файл доклада.' });
    const status = type === 'attendee' ? 'approved' : 'pending';
    // Store only the generated filename, not the absolute path of this computer.
    // This keeps uploaded speaker documents portable when the project is moved.
    const result = db.prepare(`
      INSERT INTO registrations (conference_id, user_id, registration_type, status, full_name, document_path, document_original_name)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(conferenceId, req.user.id, type, status, fullName, req.file ? path.basename(req.file.path) : '', req.file?.originalname || '');
    res.status(201).json({ success: true, registration_id: Number(result.lastInsertRowid), status,
      message: type === 'speaker' ? 'Заявка докладчика отправлена преподавателю на проверку.' : 'Вы зарегистрированы как слушатель.' });
  } catch (error) {
    removeUploadedFile(req.file);
    if (String(error.message).includes('UNIQUE')) return res.status(409).json({ error: 'Вы уже отправили заявку на эту конференцию.' });
    next(error);
  }
});

app.get('/api/my-registrations', requireAuth, (req, res) => {
  const registrations = db.prepare(`
    SELECT r.id, r.registration_type, r.status, r.full_name, r.created_at,
      c.id AS conference_id, c.topic, c.event_date
    FROM registrations r JOIN conferences c ON c.id = r.conference_id
    WHERE r.user_id = ? ORDER BY r.created_at DESC
  `).all(req.user.id);
  res.json({ registrations });
});


// Видеокомната LiveKit: комната привязана к id конференции, а токен выдаётся
// только зарегистрированным пользователям с подходящими правами.
app.post('/api/conferences/:id/livekit-token', requireAuth, requireRole('student', 'teacher'), asyncRoute(async (req, res) => {
  const conferenceId = Number(req.params.id);
  const conference = getPublishedConference(conferenceId);
  if (!conference) return res.status(404).json({ error: 'Конференция не найдена или не опубликована.' });
  if (conference.event_type !== 'online') return res.status(400).json({ error: 'LiveKit доступен только для онлайн-конференций.' });
  if (!livekitConfigured || !livekitRooms) {
    return res.status(503).json({ error: 'LiveKit ещё не настроен. Преподавателю нужно добавить LIVEKIT_URL, LIVEKIT_API_KEY и LIVEKIT_API_SECRET в файл .env.' });
  }
  
  let canPublish = req.user.role === 'teacher';
  let registration = null;
  if (req.user.role === 'student') {
    registration = db.prepare(`
      SELECT registration_type, status FROM registrations
      WHERE conference_id = ? AND user_id = ?
    `).get(conferenceId, req.user.id);
    if (!registration) return res.status(403).json({ error: 'Сначала зарегистрируйтесь на конференцию.' });
    if (registration.status !== 'approved') {
      return res.status(403).json({ error: registration.status === 'pending'
        ? 'Заявка докладчика ещё ожидает утверждения преподавателем.'
        : 'Заявка на выступление отклонена. Обратитесь к преподавателю.' });
    }
    canPublish = registration.registration_type === 'speaker';
  }

  const roomName = `campus-conference-${conferenceId}`;
  try {
    const activeRooms = await livekitRooms.listRooms([roomName]);
    if (!activeRooms.some((room) => room.name === roomName)) {
      try {
        await livekitRooms.createRoom({
          name: roomName,
          emptyTimeout: 10 * 60,
          maxParticipants: livekitMaxParticipants,
          metadata: JSON.stringify({ conferenceId })
        });
      } catch (createError) {
        // Параллельный запрос мог создать эту же комнату между listRooms и createRoom.
        const roomsAfterCreate = await livekitRooms.listRooms([roomName]);
        if (!roomsAfterCreate.some((room) => room.name === roomName)) throw createError;
      }
    }

    const accessToken = new AccessToken(livekitApiKey, livekitApiSecret, {
      identity: `participant-${req.user.id}`,
      name: req.user.name,
      ttl: '2h'
    });
    accessToken.addGrant({
      roomJoin: true,
      room: roomName,
      canSubscribe: true,
      canPublish,
      canPublishData: canPublish,
      roomAdmin: req.user.role === 'teacher'
    });
    const token = await accessToken.toJwt();
    res.json({
      serverUrl: livekitUrl,
      token,
      roomName,
      canPublish,
      participantRole: req.user.role === 'teacher' ? 'teacher' : canPublish ? 'speaker' : 'attendee'
    });
  } catch (error) {
    console.error('LiveKit room/token error:', error);
    res.status(502).json({ error: 'Не удалось подготовить видеокомнату LiveKit. Проверьте адрес сервера и API-ключи.' });
  }
}));

// Обсуждения и текстовые отзывы без балльной оценки.
app.post('/api/conferences/:id/comments', requireAuth, publicFormLimiter, (req, res) => {
  const id = Number(req.params.id);
  const content = cleanText(req.body.content, 2000);
  if (!getPublishedConference(id)) return res.status(404).json({ error: 'Конференция не найдена.' });
  if (content.length < 2) return res.status(400).json({ error: 'Напишите сообщение.' });
  const result = db.prepare('INSERT INTO comments (conference_id, user_id, content) VALUES (?, ?, ?)')
    .run(id, req.user.id, content);
  res.status(201).json({ success: true, id: Number(result.lastInsertRowid) });
});

app.post('/api/conferences/:id/reviews', requireAuth, requireRole('guest'), publicFormLimiter, (req, res) => {
  const id = Number(req.params.id);
  const content = cleanText(req.body.content, 2000);
  if (!getPublishedConference(id)) return res.status(404).json({ error: 'Конференция не найдена.' });
  if (content.length < 10) return res.status(400).json({ error: 'Отзыв должен содержать не менее 10 символов.' });
  db.prepare(`
    INSERT INTO reviews (conference_id, user_id, content) VALUES (?, ?, ?)
    ON CONFLICT(conference_id, user_id) DO UPDATE SET content = excluded.content, created_at = datetime('now')
  `).run(id, req.user.id, content);
  res.status(201).json({ success: true, message: 'Отзыв опубликован. Балльная оценка не используется.' });
});

// Гость или студент может предложить конференцию; публикация остаётся только за преподавателем.
app.post('/api/proposals', requireAuth, requireRole('guest', 'student'), publicFormLimiter, (req, res) => {
  const topic = cleanText(req.body.topic, 200);
  const description = cleanText(req.body.description, 3000);
  const requirements = cleanText(req.body.requirements, 3000);
  if (topic.length < 4 || description.length < 15) {
    return res.status(400).json({ error: 'Заполните тему и краткое описание (не менее 15 символов).' });
  }
  const result = db.prepare('INSERT INTO proposals (topic, description, requirements, submitted_by) VALUES (?, ?, ?, ?)')
    .run(topic, description, requirements, req.user.id);
  res.status(201).json({ success: true, proposal_id: Number(result.lastInsertRowid), message: 'Предложение отправлено преподавателю.' });
});

// Кабинет преподавателя.
app.get('/api/teacher/dashboard', requireAuth, requireRole('teacher'), (_req, res) => {
  const proposals = db.prepare(`
    SELECT p.*, u.name AS author_name, u.email AS author_email, u.role AS author_role
    FROM proposals p JOIN users u ON u.id = p.submitted_by
    WHERE p.status = 'pending' ORDER BY p.created_at ASC
  `).all();
  const conferences = db.prepare(`
    SELECT c.*, u.name AS organizer_name FROM conferences c
    JOIN users u ON u.id = c.created_by ORDER BY c.event_date DESC
  `).all();
  const speakerApplications = db.prepare(`
    SELECT r.id, r.conference_id, r.full_name, r.document_original_name, r.created_at,
      c.topic, u.name AS account_name, u.email AS account_email
    FROM registrations r JOIN conferences c ON c.id = r.conference_id
    JOIN users u ON u.id = r.user_id
    WHERE r.registration_type = 'speaker' AND r.status = 'pending'
    ORDER BY r.created_at ASC
  `).all();
  const guestInterests = db.prepare(`
    SELECT gi.id, gi.full_name, gi.email, gi.created_at, c.topic, c.id AS conference_id
    FROM guest_interests gi JOIN conferences c ON c.id = gi.conference_id
    ORDER BY gi.created_at DESC LIMIT 100
  `).all();
  res.json({ proposals, conferences, speakerApplications, guestInterests });
});

app.post('/api/teacher/proposals/:id/approve', requireAuth, requireRole('teacher'), (req, res) => {
  const proposalId = Number(req.params.id);
  const proposal = db.prepare("SELECT * FROM proposals WHERE id = ? AND status = 'pending'").get(proposalId);
  if (!proposal) return res.status(404).json({ error: 'Предложение не найдено или уже обработано.' });
  const { data, errors } = validateEventPayload({
    ...req.body,
    topic: req.body.topic || proposal.topic,
    short_description: req.body.short_description || proposal.description,
    description: req.body.description || proposal.description,
    organizer_requirements: req.body.organizer_requirements ?? proposal.requirements
  });
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  let conferenceId;

db.exec('BEGIN IMMEDIATE');

try {
    const conferenceResult = db.prepare(`
        INSERT INTO conferences (
            topic, short_description, description,
            organizer_requirements, event_type, event_date,
            place, address, meeting_url, order_text,
            status, created_by
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?)
    `).run(
        data.topic,
        data.short_description,
        data.description,
        data.organizer_requirements,
        data.event_type,
        data.event_date,
        data.place,
        data.address,
        data.meeting_url,
        data.order_text,
        req.user.id
    );

    conferenceId = Number(conferenceResult.lastInsertRowid);

    db.prepare(`
        UPDATE proposals
        SET status = 'approved',
            published_conference_id = ?,
            updated_at = datetime('now')
        WHERE id = ?
    `).run(conferenceId, proposalId);

    db.exec('COMMIT');

} catch (error) {
    try {
        db.exec('ROLLBACK');
    } catch (rollbackError) {
        console.error('Ошибка отката:', rollbackError);
    }

    throw error;
}
  res.status(201).json({ success: true, conference_id: conferenceId, message: 'Конференция утверждена и опубликована.' });
});

app.post('/api/teacher/proposals/:id/reject', requireAuth, requireRole('teacher'), (req, res) => {
  const proposalId = Number(req.params.id);
  const note = cleanText(req.body.note, 1000);
  const result = db.prepare("UPDATE proposals SET status = 'rejected', reviewer_note = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending'")
    .run(note, proposalId);
  if (!result.changes) return res.status(404).json({ error: 'Предложение не найдено или уже обработано.' });
  res.json({ success: true });
});

app.post('/api/teacher/conferences', requireAuth, requireRole('teacher'), (req, res) => {
  const { data, errors } = validateEventPayload(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  const result = db.prepare(`
    INSERT INTO conferences (topic, short_description, description, organizer_requirements,
      event_type, event_date, place, address, meeting_url, order_text, status, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?)
  `).run(data.topic, data.short_description, data.description, data.organizer_requirements,
    data.event_type, data.event_date, data.place, data.address, data.meeting_url, data.order_text, req.user.id);
  res.status(201).json({ success: true, conference_id: Number(result.lastInsertRowid), message: 'Конференция опубликована.' });
});

// Any authenticated teacher/organizer may edit a published or draft conference;
// the permission is role-based and is not restricted to conferences created by that user.
app.patch('/api/teacher/conferences/:id', requireAuth, requireRole('teacher'), (req, res) => {
  const id = Number(req.params.id);
  const { data, errors } = validateEventPayload(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  const result = db.prepare(`
    UPDATE conferences SET topic = ?, short_description = ?, description = ?, organizer_requirements = ?,
      event_type = ?, event_date = ?, place = ?, address = ?, meeting_url = ?, order_text = ?,
      status = 'published', updated_at = datetime('now') WHERE id = ?
  `).run(data.topic, data.short_description, data.description, data.organizer_requirements,
    data.event_type, data.event_date, data.place, data.address, data.meeting_url, data.order_text, id);
  if (!result.changes) return res.status(404).json({ error: 'Конференция не найдена.' });
  res.json({ success: true, message: 'Изменения сохранены.' });
});

app.patch('/api/teacher/registrations/:id', requireAuth, requireRole('teacher'), (req, res) => {
  const id = Number(req.params.id);
  const status = req.body.status;
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Недопустимый статус заявки.' });
  const result = db.prepare(`
    UPDATE registrations SET status = ? WHERE id = ? AND registration_type = 'speaker' AND status = 'pending'
  `).run(status, id);
  if (!result.changes) return res.status(404).json({ error: 'Заявка не найдена или уже рассмотрена.' });
  res.json({ success: true, message: status === 'approved' ? 'Докладчик утверждён.' : 'Заявка отклонена.' });
});

app.get('/api/teacher/registrations/:id/document', requireAuth, requireRole('teacher'), (req, res) => {
  const registration = db.prepare(`
    SELECT document_path, document_original_name FROM registrations
    WHERE id = ? AND registration_type = 'speaker'
  `).get(Number(req.params.id));
  if (!registration?.document_path) {
    return res.status(404).json({ error: 'Файл доклада не найден.' });
  }
  // New records store a filename. For older databases, try the old absolute
  // path first, then fall back to the same filename in the current uploads folder.
  const storedPath = registration.document_path;
  const legacyAbsolutePath = path.isAbsolute(storedPath) ? storedPath : '';
  const portablePath = path.resolve(uploadDir, path.basename(storedPath));
  const documentPath = legacyAbsolutePath && fs.existsSync(legacyAbsolutePath)
    ? legacyAbsolutePath
    : portablePath;
  if (!fs.existsSync(documentPath)) {
    return res.status(404).json({ error: 'Файл доклада не найден. Проверьте папку uploads после переноса проекта.' });
  }
  res.download(documentPath, path.basename(registration.document_original_name || 'doklad'));
});

// Статические файлы. Каталог uploads намеренно не публикуется.
// CSS/JS отдаются без кэширования, чтобы после обновления проекта браузер
// не использовал старую или ранее ошибочно закэшированную версию ресурсов.
app.use((req, res, next) => {
  if (/\.(css|js)$/i.test(req.path)) {
    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
  }
  next();
});
app.get('/styles.css', (_req, res) => {
  res.type('text/css');
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(publicDir, 'styles.css'));
});
app.use(express.static(publicDir, { extensions: ['html'], etag: false, lastModified: false, maxAge: 0 }));
app.get('*', (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) {
    const message = error.code === 'LIMIT_FILE_SIZE' ? `Размер файла превышает ${maxUploadMb} МБ.` : 'Не удалось загрузить файл.';
    return res.status(400).json({ error: message });
  }
  if (error.message?.startsWith('Недопустимый формат файла')) return res.status(400).json({ error: error.message });
  console.error(error);
  res.status(500).json({ error: isProduction ? 'Внутренняя ошибка сервера.' : (error.message || 'Внутренняя ошибка сервера.') });
});

app.listen(PORT, HOST, () => {
  console.log(`Платформа студенческих конференций запущена (внутренний HTTP): http://${HOST}:${PORT}`);
  if (httpsEnabled) console.log(`Публичный HTTPS-адрес: https://${process.env.LAN_IP || 'LAN_IP'}:8443`);
  console.log(`Локальная привязка сервера: ${HOST}:${PORT}`);
  console.log(`Загрузка материалов: до ${maxUploadMb} МБ; каталог uploads закрыт от публичной раздачи.`);
});
