# Event Management Portal

Node.js, Express, Sequelize (ORM), SQLite (relational), Socket.IO. The UI is plain HTML, CSS and JavaScript.

## Run
Needs Node.js 20.6 or later.

    npm install
    cp .env.example .env      # Windows: copy .env.example .env
    npm run setup             # creates the database and demo users
    npm start                 # http://localhost:3000
    npm run lint

Set JWT_SECRET in .env. Demo logins: `admin / Admin@123`, `usera / User@123`.

## APIs
All except login need `Authorization: Bearer <token>`.

| Method | URL | Notes |
|---|---|---|
| POST | /api/login | JSON: username, password. 10 attempts per 15 min per IP |
| POST | /api/logout | |
| GET | /api/events?tz=Asia/Kolkata | Published events only |
| GET | /api/admin/events?status=all, published, unpublished or deleted | With user and media info |
| POST | /api/admin/events | multipart: title, description, categoryId, publishAt (ISO with offset), photos (1 to 10) |
| DELETE | /api/admin/events/:id?type=soft or permanent | |
| PATCH | /api/admin/events/:id/restore | |
| GET | /api/categories | Nested tree |
| POST | /api/admin/categories | JSON: name, parentId (optional) |

Example:

    curl -X POST localhost:3000/api/login -H "Content-Type: application/json" -d '{"username":"admin","password":"Admin@123"}'

## Design notes
- Times are stored in UTC and shown in the viewer's time zone.
- Publishing is a query filter (`publishAt <= now`), so no cron job is needed.
- Single login: each login saves a new session id. Older tokens are rejected and the old browser is told through Socket.IO.

## Test the two-browser scenario
Log in as usera in Safari, then in Chrome. Safari logs out immediately. Repeat in the other order.
