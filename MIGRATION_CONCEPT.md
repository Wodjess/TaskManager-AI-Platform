# Python Migration Concept

## Repository Layout (proposal)

```
python migration/
├── backend/                 # FastAPI service
│   ├── app/
│   │   ├── api/              # Routers (REST/JSON)
│   │   ├── core/             # Settings, config, security
│   │   ├── db/               # SQLAlchemy models, migrations
│   │   ├── services/         # бизнес-логика
│   │   └── main.py           # FastAPI app entrypoint
│   ├── alembic/              # DB migrations
│   ├── tests/
│   ├── pyproject.toml
│   └── README.md
├── frontend/                # Updated frontend
│   ├── src/
│   ├── public/
│   ├── package.json
│   ├── vite.config.ts
│   └── README.md
└── infra/                   # Optional: docker, env, scripts
    ├── docker/
    ├── scripts/
    ├── .env.example
    └── README.md
```

## Supabase Usage (Postgres only)

Supabase is used **only** as a Postgres database. Backend connects via `DATABASE_URL`
and does **not** use `supabase-js` or any Supabase client SDK.

Required environment variables:

```
DATABASE_URL=postgresql+psycopg://<user>:<password>@<host>:<port>/<db>
```

## Frontend ↔ Backend Communication

* **Protocol:** REST/JSON over HTTP.
* **Base URL:** configured by environment variable on frontend (e.g. `VITE_API_BASE_URL`).
* **CORS:** allow the frontend origin(s) only.

Example CORS policy for FastAPI:

```
ALLOWED_ORIGINS=https://app.example.com,https://staging.example.com
```

FastAPI setup (conceptual):

```
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
```
