require('dotenv').config();

const express = require('express');
const cookie = require('cookie');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');

const secret = process.env.JWT_SECRET;

const app = express();
const db = new PrismaClient();
const port = Number(process.env.PORT || 3000);
const sessionTime = 8 * 60 * 60 * 1000;
const cookieOptions = { httpOnly: true, sameSite: 'lax', path: '/' };
const publicPages = ['/', '/login', '/register'];

app.set('view engine', 'pug');
app.use(express.urlencoded({ extended: false }));

app.locals.formatDate = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'Europe/Moscow'
}).format;

// проверяем токен из куки и ищем действующую сессию в базе
async function checkSession(req, res, next) {
  const token = cookie.parse(req.headers.cookie || '').session;

  if (token) {
    let claims;
    try {
      claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch {
      res.clearCookie('session', cookieOptions);
    }

    if (claims) {
      req.session = await db.session.findFirst({
        where: {
          id: claims.jti,
          userId: Number(claims.sub),
          expiresAt: { gt: new Date() }
        },
        include: { user: true }
      });

      if (req.session) {
        res.locals.user = req.session.user;
      } else {
        res.clearCookie('session', cookieOptions);
      }
    }
  }

  const publicPage = publicPages.includes(req.path);
  if (!req.session && !publicPage) return res.redirect('/');
  if (req.session && publicPage) return res.redirect('/chat/global');
  next();
}

app.use(checkSession);

// создаём запись в базе и отправляем JWT в куки
async function startSession(userId, res) {
  const id = randomUUID();
  await db.session.create({
    data: { id, userId, expiresAt: new Date(Date.now() + sessionTime) }
  });

  const token = jwt.sign({}, secret, {
    subject: String(userId),
    jwtid: id,
    expiresIn: sessionTime / 1000
  });

  res.cookie('session', token, { ...cookieOptions, maxAge: sessionTime });
  res.redirect(303, '/chat/global');
}

function field(req, name) {
  const value = req.body?.[name];
  return typeof value === 'string' ? value : '';
}

function readAccount(req) {
  return {
    nickname: field(req, 'nickname').trim(),
    login: field(req, 'login').trim().toLowerCase()
  };
}

function validAccount({ nickname, login }) {
  return nickname.length >= 2 && nickname.length <= 40 &&
    /^[a-z0-9_.-]{3,32}$/.test(login);
}

function validPassword(password) {
  return password.length >= 8 &&
    Buffer.byteLength(password, 'utf8') <= 72 &&
    !password.includes('\0');
}

function formError(res, page, status, error, values) {
  return res.status(status).render(page, { error, values });
}

app.get('/', (req, res) => res.render('home'));
app.get('/register', (req, res) => res.render('register'));
app.get('/login', (req, res) => res.render('login'));

app.post('/register', async (req, res) => {
  const values = readAccount(req);
  const password = field(req, 'password');

  if (!validAccount(values) || !validPassword(password)) {
    return formError(res, 'register', 400, 'проверь ник, логин и пароль', values);
  }

  let user;
  try {
    user = await db.user.create({
      data: { ...values, passwordHash: await bcrypt.hash(password, 10) }
    });
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    return formError(res, 'register', 409, 'ник или логин уже занят', values);
  }

  await startSession(user.id, res);
});

app.post('/login', async (req, res) => {
  const { login } = readAccount(req);
  const password = field(req, 'password');
  const user = await db.user.findUnique({ where: { login } });

  if (!user || !validPassword(password) || !await bcrypt.compare(password, user.passwordHash)) {
    return formError(res, 'login', 401, 'неверный логин или пароль', { login });
  }

  await startSession(user.id, res);
});

app.get('/profile', (req, res) => {
  res.render('profile', { saved: req.query.saved === '1' });
});

app.post('/profile', async (req, res) => {
  const values = readAccount(req);
  const password = field(req, 'password');
  const { userId, id } = req.session;

  if (!validAccount(values) || (password && !validPassword(password))) {
    return formError(res, 'profile', 400, 'проверь данные в форме', values);
  }

  const data = { ...values };

  if (password) {
    const currentPassword = field(req, 'currentPassword');
    if (!validPassword(currentPassword) ||
        !await bcrypt.compare(currentPassword, req.session.user.passwordHash)) {
      return formError(res, 'profile', 400, 'пароль неверный', values);
    }
    data.passwordHash = await bcrypt.hash(password, 10);
  }

  const changes = [db.user.update({ where: { id: userId }, data })];

  // при смене пароля завершаем остальные сессии этого пользователя
  if (password) {
    changes.push(db.session.deleteMany({ where: { userId, id: { not: id } } }));
  }

  try {
    await db.$transaction(changes);
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    return formError(res, 'profile', 409, 'ник или логин уже занят', values);
  }

  res.redirect(303, '/profile?saved=1');
});

app.post('/logout', async (req, res) => {
  await db.session.deleteMany({ where: { id: req.session.id } });
  res.clearCookie('session', cookieOptions);
  res.redirect(303, '/');
});

async function updateActivity(req, res, next) {
  await db.session.updateMany({
    where: { id: req.session.id },
    data: { lastSeenAt: new Date() }
  });
  next();
}

app.post('/activity', updateActivity, (req, res) => res.sendStatus(204));

async function loadPartner(req, res, next) {
  const id = Number(req.params.user_id);

  if (/^[1-9][0-9]*$/.test(req.params.user_id) && id <= 2147483647 &&
      id !== req.session.userId) {
    req.partner = await db.user.findUnique({ where: { id } });
  }

  if (!req.partner) {
    return res.status(404).render('error', { title: 'собеседник не найден' });
  }
  next();
}

async function chatData(req) {
  const userId = req.session.userId;
  const partner = req.partner;
  let where = { recipientId: null };
  let online = [];

  if (partner) {
    // в личном чате нужны сообщения в обе стороны
    where = {
      OR: [
        { senderId: userId, recipientId: partner.id },
        { senderId: partner.id, recipientId: userId }
      ]
    };
  } else {
    // в общем чате показываем активных за последнюю минуту
    online = await db.user.findMany({
      where: {
        sessions: {
          some: {
            expiresAt: { gt: new Date() },
            lastSeenAt: { gte: new Date(Date.now() - 60_000) }
          }
        }
      },
      orderBy: { nickname: 'asc' }
    });
  }

  const messages = await db.message.findMany({
    where,
    orderBy: { id: 'asc' },
    include: { sender: { select: { nickname: true } } }
  });

  return { partner, online, messages };
}

async function showChat(req, res) {
  res.render('chat', { ...await chatData(req), chatPath: req.path });
}

async function showUpdates(req, res) {
  res.render('chat-content', await chatData(req));
}

async function sendMessage(req, res) {
  const body = field(req, 'message').trim();

  if (!body || body.length > 1000) {
    return res.status(400).render('error', {
      title: 'введи от 1 до 1000 символов',
      back: req.path
    });
  }

  await db.message.create({
    data: {
      body,
      senderId: req.session.userId,
      recipientId: req.partner?.id ?? null
    }
  });

  res.redirect(303, req.path);
}

app.get('/chat/global', updateActivity, showChat);
app.get('/chat/global/updates', updateActivity, showUpdates);
app.post('/chat/global', updateActivity, sendMessage);

app.get('/chat/private/:user_id', loadPartner, updateActivity, showChat);
app.get('/chat/private/:user_id/updates', loadPartner, updateActivity, showUpdates);
app.post('/chat/private/:user_id', loadPartner, updateActivity, sendMessage);

app.use((req, res) => {
  res.status(404).render('error', { title: 'страница не найдена' });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  if (error.status >= 400 && error.status < 500) {
    return res.status(error.status).render('error', { title: 'некорректный запрос' });
  }

  console.error(error);
  res.status(500).render('error', { title: 'ошибка сервера' });
});

app.listen(port, '127.0.0.1', () => {
  console.log('http://localhost:' + port);
});