const $ = (selector) => document.querySelector(selector);
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
// sessionStorage keeps each tab separate
let session = JSON.parse(sessionStorage.getItem('session') || 'null');
let socket;
let timer;

const el = (tag, textContent, props = {}) => Object.assign(document.createElement(tag), { textContent, ...props });
const say = (message = '') => { $('#msg').textContent = message; };
const run = (fn) => async (event) => {
  event?.preventDefault();
  say();
  try { await fn(event); } catch (error) { say(error.message); }
};

async function api(url, options = {}) {
  const headers = { 'X-Timezone': tz, ...(session && { Authorization: `Bearer ${session.token}` }) };
  if (options.json) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.json);
  }
  const res = await fetch(url, { ...options, headers });
  const data = res.status === 204 ? null : await res.json();
  if (res.ok) return data;
  if (res.status === 401 && session) end('You have been logged out. Please log in again.');
  throw new Error(data.error);
}

function end(message) {
  session = null;
  sessionStorage.removeItem('session');
  socket?.disconnect();
  clearInterval(timer);
  show();
  say(message);
}

function show(view = 'events') {
  $('#login').hidden = Boolean(session);
  $('#nav').hidden = !session;
  $('#events').hidden = !session || view !== 'events';
  $('#categories').hidden = !session || view !== 'categories';
  if (!session) return;
  const { isAdmin } = session.user;
  for (const node of [$('#catTab'), $('#eventForm'), $('#filterBox')]) node.hidden = !isAdmin;
}

async function loadEvents() {
  const url = session.user.isAdmin ? `/api/admin/events?status=${$('#filter').value}` : '/api/events';
  const events = await api(url);
  $('#zone').textContent = `Times are shown in ${tz}.`;
  $('#list').replaceChildren(...events.map(card));
  if (!events.length) $('#list').append(el('p', 'No events to show.'));
}

function card(e) {
  const box = el('article');
  box.append(el('h3', e.title), el('p', e.description), el('p', `${e.category.name}, ${e.publishAtLocal}`));
  box.append(...e.photos.map((p) => el('img', '', { src: p.url, alt: e.title })));
  if (!session.user.isAdmin) return box;
  const size = Math.round(e.photos.reduce((sum, p) => sum + p.size, 0) / 1024);
  box.append(el('p', `${e.published ? 'Published' : 'Not published'}. Added by ${e.createdBy.username} (user ${e.createdBy.id}). ${e.photos.length} photo(s), ${size} KB.`));
  if (e.deletedAt) {
    box.append(el('button', 'Restore', { onclick: run(async () => {
      await api(`/api/admin/events/${e.id}/restore`, { method: 'PATCH' });
      await loadEvents();
    }) }), ' ');
  } else {
    box.append(el('button', 'Delete temporarily', { onclick: () => remove(e, 'soft') }), ' ');
  }
  box.append(el('button', 'Delete permanently', { className: 'danger', onclick: () => remove(e, 'permanent') }));
  return box;
}

function remove(e, type) {
  const dialog = $('#confirm');
  $('#question').textContent = `${type === 'soft' ? 'Temporarily' : 'Permanently'} delete "${e.title}"?`;
  dialog.returnValue = '';
  dialog.onclose = run(async () => {
    if (dialog.returnValue !== 'yes') return;
    await api(`/api/admin/events/${e.id}?type=${type}`, { method: 'DELETE' });
    await loadEvents();
  });
  dialog.showModal();
}

async function loadCategories() {
  const tree = await api('/api/categories');
  const options = [];
  const draw = (nodes, depth) => {
    const list = el('ul');
    for (const c of nodes) {
      options.push(new Option(`${'— '.repeat(depth)}${c.name}`, c.id));
      const item = el('li', c.name);
      if (c.children.length) item.append(draw(c.children, depth + 1));
      list.append(item);
    }
    return list;
  };
  $('#tree').replaceChildren(draw(tree, 0));
  $('#eventForm').categoryId.replaceChildren(...options.map((o) => o.cloneNode(true)));
  $('#catForm').parentId.replaceChildren(new Option('Top level', ''), ...options);
}

async function start() {
  show();
  if (!session) return;
  socket = io({ auth: { token: session.token } });
  socket.on('force_logout', () => end('You logged in from another browser, so you are logged out from here.'));
  // Re-check the session if the socket was offline during a new login
  socket.on('connect_error', run(() => api('/api/categories')));
  await Promise.all([loadCategories(), loadEvents()]);
  // Scheduled events appear without a page refresh
  timer = setInterval(run(loadEvents), 30000);
}

$('#login').onsubmit = run(async (event) => {
  session = null;
  session = await api('/api/login', { method: 'POST', json: Object.fromEntries(new FormData(event.target)) });
  sessionStorage.setItem('session', JSON.stringify(session));
  event.target.reset();
  await start();
});
$('#logout').onclick = run(async () => { await api('/api/logout', { method: 'POST' }); end(); });
document.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => show(b.dataset.view); });
$('#filter').onchange = run(loadEvents);
$('#eventForm').onsubmit = run(async ({ target }) => {
  const body = new FormData(target);
  body.set('publishAt', new Date(body.get('publishAt')).toISOString());
  await api('/api/admin/events', { method: 'POST', body });
  target.reset();
  await loadEvents();
});
$('#catForm').onsubmit = run(async ({ target }) => {
  await api('/api/admin/categories', { method: 'POST', json: Object.fromEntries(new FormData(target)) });
  target.reset();
  await loadCategories();
});

run(start)();
