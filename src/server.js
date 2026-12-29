const path = require('node:path');
const fs = require('node:fs/promises');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');
const { Op } = require('sequelize');
const { User, Category, Event, Photo } = require('./db');

const { JWT_SECRET, PORT = 3000 } = process.env;
if (!JWT_SECRET) throw new Error('JWT_SECRET is missing in .env');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const uploadDir = path.join(__dirname, '..', 'uploads');
const types = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

const fail = (status, message) => Object.assign(new Error(message), { status });
const text = (value, field, max) => {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v || v.length > max) throw fail(400, `${field} is required (max ${max} characters)`);
  return v;
};
const id = (value) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw fail(400, 'Invalid id');
  return n;
};

// A token is valid only while its session id is the user's latest one
async function userFromToken(token) {
  try {
    const { sub, sid } = jwt.verify(token, JWT_SECRET);
    const user = await User.findByPk(Number(sub));
    return user && user.sessionId === sid ? user : null;
  } catch {
    return null;
  }
}
async function auth(req, res, next) {
  req.user = await userFromToken((req.headers.authorization || '').replace('Bearer ', ''));
  if (!req.user) throw fail(401, 'Session expired or logged in from another browser');
  next();
}
const admin = (req, res, next) => next(req.user.isAdmin ? undefined : fail(403, 'Admins only'));

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(uploadDir));

const loginLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
});
app.post('/api/login', loginLimit, async (req, res) => {
  const username = text(req.body?.username, 'Username', 50);
  const password = text(req.body?.password, 'Password', 72);
  const user = await User.findOne({ where: { username } });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw fail(401, 'Wrong username or password');
  }
  const sessionId = crypto.randomUUID();
  await user.update({ sessionId });
  io.to(`user:${user.id}`).emit('force_logout');
  io.in(`user:${user.id}`).disconnectSockets();
  const token = jwt.sign({ sub: String(user.id), sid: sessionId }, JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, user: { username: user.username, isAdmin: user.isAdmin } });
});
app.post('/api/logout', auth, async (req, res) => {
  await req.user.update({ sessionId: null });
  res.sendStatus(204);
});

io.use(async (socket, next) => {
  const user = await userFromToken(socket.handshake.auth.token);
  if (!user) return next(new Error('unauthorized'));
  socket.join(`user:${user.id}`);
  next();
});

const publicInclude = ['category', 'photos'];
const include = [...publicInclude, { model: User, as: 'createdBy', attributes: ['id', 'username'] }];
const present = (e, timeZone) => ({
  ...e.toJSON(),
  published: e.publishAt <= new Date(),
  publishAtLocal: new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'long', timeZone }).format(e.publishAt),
  photos: e.photos.map((p) => ({ ...p.toJSON(), url: `/uploads/${p.filename}` })),
});
const zone = (req) => {
  const tz = req.query.tz || req.headers['x-timezone'] || 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    throw fail(400, 'Invalid time zone');
  }
};

app.get('/api/events', auth, async (req, res) => {
  const tz = zone(req);
  const events = await Event.findAll({
    where: { deletedAt: null, publishAt: { [Op.lte]: new Date() } },
    include: publicInclude,
    order: [['publishAt', 'DESC']],
  });
  res.json(events.map((e) => present(e, tz)));
});

app.get('/api/admin/events', auth, admin, async (req, res) => {
  const tz = zone(req);
  const now = new Date();
  const filters = {
    all: { deletedAt: null },
    published: { deletedAt: null, publishAt: { [Op.lte]: now } },
    unpublished: { deletedAt: null, publishAt: { [Op.gt]: now } },
    deleted: { deletedAt: { [Op.ne]: null } },
  };
  const status = req.query.status || 'all';
  if (!Object.hasOwn(filters, status)) throw fail(400, 'Invalid status filter');
  const events = await Event.findAll({ where: filters[status], include, order: [['publishAt', 'DESC']] });
  res.json(events.map((e) => present(e, tz)));
});

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + types[file.mimetype]),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) =>
    cb(types[file.mimetype] ? null : fail(400, 'Only JPG, PNG or WEBP photos'), Boolean(types[file.mimetype])),
});
const removeFiles = (files) =>
  Promise.all(files.map((f) => fs.rm(path.join(uploadDir, f.filename), { force: true })));

app.post('/api/admin/events', auth, admin, upload.array('photos', 10), async (req, res) => {
  const files = req.files || [];
  try {
    const body = req.body || {};
    const title = text(body.title, 'Title', 150);
    const description = text(body.description, 'Description', 2000);
    const categoryId = id(body.categoryId);
    // Require Z or +05:30 style offset so the time is never ambiguous
    const publishAt = new Date(body.publishAt);
    if (!/(Z|[+-]\d{2}:\d{2})$/.test(body.publishAt || '') || Number.isNaN(publishAt.getTime())) {
      throw fail(400, 'publishAt must be ISO 8601 with offset, e.g. 2027-01-01T10:00:00+05:30');
    }
    if (!files.length) throw fail(400, 'Add at least one photo');
    if (!(await Category.findByPk(categoryId))) throw fail(400, 'Category not found');
    const photos = files.map(({ filename, mimetype, size }) => ({ filename, mimeType: mimetype, size }));
    const { id: eventId } = await Event.create(
      { title, description, categoryId, publishAt, createdById: req.user.id, photos },
      { include: ['photos'] },
    );
    const event = await Event.findByPk(eventId, { include });
    res.status(201).json(present(event, zone(req)));
  } catch (error) {
    await removeFiles(files);
    throw error;
  }
});

app.delete('/api/admin/events/:id', auth, admin, async (req, res) => {
  const where = { id: id(req.params.id) };
  const { type } = req.query;
  if (!['soft', 'permanent'].includes(type)) throw fail(400, 'type must be soft or permanent');
  const event = await Event.findOne({ where, include: ['photos'] });
  if (!event) throw fail(404, 'Event not found');
  if (type === 'soft') {
    await event.update({ deletedAt: new Date() });
  } else {
    await Photo.destroy({ where: { eventId: event.id } });
    await event.destroy();
    await removeFiles(event.photos);
  }
  res.sendStatus(204);
});
app.patch('/api/admin/events/:id/restore', auth, admin, async (req, res) => {
  const [count] = await Event.update({ deletedAt: null }, { where: { id: id(req.params.id) } });
  if (!count) throw fail(404, 'Event not found');
  res.sendStatus(204);
});

app.get('/api/categories', auth, async (req, res) => {
  const all = await Category.findAll({ order: [['name', 'ASC']], raw: true });
  const tree = (parentId) =>
    all.filter((c) => c.parentId === parentId).map((c) => ({ ...c, children: tree(c.id) }));
  res.json(tree(null));
});
app.post('/api/admin/categories', auth, admin, async (req, res) => {
  const name = text(req.body?.name, 'Name', 60);
  const parentId = req.body.parentId ? id(req.body.parentId) : null;
  if (parentId && !(await Category.findByPk(parentId))) {
    throw fail(400, 'Parent category not found');
  }
  const siblings = await Category.findAll({ where: { parentId } });
  if (siblings.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
    throw fail(409, 'This category already exists here');
  }
  res.status(201).json(await Category.create({ name, parentId }));
});

// Express needs all four arguments to treat this as an error handler
// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  const status = error.status || (error instanceof multer.MulterError ? 400 : 500);
  if (status === 500) console.error(error);
  res.status(status).json({ error: status === 500 ? 'Something went wrong' : error.message });
});

fs.mkdir(uploadDir, { recursive: true }).then(() =>
  server.listen(PORT, () => console.log(`Running on http://localhost:${PORT}`)),
);
