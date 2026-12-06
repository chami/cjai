# cjai

- `backend/` — Node.js + TypeScript + NestJS API (port 8081, Swagger at `/api/docs`)
- `frontend/` — React + Vite + TypeScript (port 5173, proxies `/api` to the backend)

## Getting started

```bash
npm run install:all
# copy backend/.env.sample -> backend/.env and frontend/.env.sample -> frontend/.env
npm run dev:backend    # terminal 1
npm run dev:frontend   # terminal 2
```

Other scripts: `npm run build`, `npm run lint`, `npm test`.
