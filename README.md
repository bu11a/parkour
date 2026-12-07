# Мастер паркура 2D

2D-паркур в браузере: регистрация и вход по никнейму, смена ника, рекорды на сервере и таблица лидеров по каждой трассе.

## Структура

```
public/            игра (index.html, style.css, game.js) — статика
api/index.js       функция Vercel, принимает все запросы /api/*
lib/api.js         логика API: вход, регистрация, ник, рекорды, лидеры
lib/store.js       хранилище: Upstash Redis (Vercel) или data/db.json (локально)
server.js          локальный сервер для разработки (на Vercel не используется)
vercel.json        настройки Vercel
```

## Деплой на Vercel

1. Залей эти файлы в корень репозитория: `vercel.json`, `api`, `lib` и `public` должны лежать прямо в корне.
2. В Vercel импортируй репозиторий. В **Settings → Build and Deployment**: Framework Preset — `Other`, Root Directory — пусто, Build Command и Output Directory — не трогать (их задаёт `vercel.json`).
3. Подключи базу: проект → вкладка **Storage** → **Create Database** → **Upstash for Redis** (бесплатный план) → подключи к проекту. Vercel сам добавит переменные `KV_REST_API_URL` и `KV_REST_API_TOKEN`.
4. **Deployments → Redeploy**, чтобы функция увидела новые переменные.

Без базы игра всё равно откроется в режиме гостя и покажет «База не подключена».

Если базу Upstash создаёшь отдельно на upstash.com, добавь в **Settings → Environment Variables** переменные `UPSTASH_REDIS_REST_URL` и `UPSTASH_REDIS_REST_TOKEN` со страницы базы (раздел REST API).

## Локальный запуск

Нужен Node.js 18+, `npm install` не нужен:

```
node server.js
```

Открой http://localhost:3000. Данные хранятся в `data/db.json`.
Чтобы локально работать с той же базой, что на Vercel, задай переменные `KV_REST_API_URL` и `KV_REST_API_TOKEN` перед запуском.

## API

| Метод | Путь | Что делает |
|---|---|---|
| GET  | /api/me | текущий игрок или `null` |
| POST | /api/register | `{nick, password}` — регистрация и вход |
| POST | /api/login | `{nick, password}` — вход |
| POST | /api/logout | выход |
| POST | /api/nick | `{nick}` — сменить никнейм |
| POST | /api/score | `{level, time}` — сохранить результат (лучший остаётся) |
| GET  | /api/leaderboard?level=N | топ-10 трассы и твоё место |

Ник: 3–16 символов (буквы, цифры, `_`, `-`), уникален без учёта регистра. Пароль: от 6 символов.

## Безопасность

- Пароли хранятся только как хэш scrypt с солью.
- Сессия — случайный токен в cookie `HttpOnly; SameSite=Lax; Secure`, в базе лежит только его SHA-256, срок 30 дней.
- POST-запросы принимают только JSON — защита от подделки запросов с чужих сайтов.
- Ограничение попыток входа/регистрации с одного IP.
- Время забега присылает браузер, поэтому его можно подделать. Для честной таблицы нужна проверка забега на сервере.
# parkour
