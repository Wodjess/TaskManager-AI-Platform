# SwiftTask

An AI-assisted task manager for software teams. SwiftTask links tasks to GitLab and GitHub activity, notifies the team through Telegram, WhatsApp and web push, and uses LLMs to review commits against their tasks, estimate hours, write daily team summaries and answer questions about the project documentation.

> **Archived portfolio project.** SwiftTask was deployed as a hosted instance (dev.swifttask.ru), which is now offline. The repository is kept as a reference and is no longer maintained.

## What SwiftTask is

- **Workspaces and roles.** A super admin creates workspaces and invites admins and executors (email invitations). API endpoints check that the caller belongs to the workspace.
- **Tasks linked to code.** Tasks are tied to GitLab or GitHub repositories, branches and commits. Push webhooks record commits as they arrive.
- **Team analytics.** Workspace KPI settings (working hours, salary visibility), a monthly safety score per employee, AI time estimates and daily summaries.
- **Notifications.** A Telegram bot, a WhatsApp bot (Twilio), web push for the installable PWA, and email invitations.
- **Two front ends.** The main web app and a separate mobile web app (`mobile.html`).
- The user interface and the LLM prompts are in Russian.

The project started as a Lovable prototype on Supabase Edge Functions. It was then moved to a self-hosted FastAPI and PostgreSQL backend (the plan is in [`PyMigration.md`](PyMigration.md)), which is why many routers are named `edge_*.py`, and later developed further on Replit.

## AI features

Each endpoint has a description with example requests and responses in [`Documentation/`](Documentation) (one `.txt` file per endpoint, in Russian).

### Commit review against the task

`POST /api/v1/edge/start-verification` creates a background job. The backend loads the commit's changed files from GitLab or GitHub, sends them with the task description to the configured model, and stores a JSON verdict (`passed`, `confidence`, `feedback`, `issues`) in `verification_jobs` and in the task history. `check-verification` polls the job, `continue-verification-chat` lets the developer discuss the verdict with the model, and `verify-code-with-ai` runs a synchronous check that also takes earlier checks of the task into account.

### Task and commit hour estimates

- `estimate-task-hours` estimates the hours a task needs from its description.
- `estimate-commit-hours` collects each workspace member's commits for a day, asks the model how much work they represent, and creates or updates tasks with the result. The `auto-time-scheduler` job runs it every night for every active workspace.
- Commit times come from server-side push timestamps recorded by the Git webhook (`git_push_events`), not from the commit author date, which a developer can set freely.

### Daily team summaries

`summarize-daily-work` gathers the day's commits of every workspace member together with their diffs, has the model write a short summary per person, and caches the result in `daily_summaries`. The `daily-summary-scheduler` job runs it every evening.

### Documentation RAG

- **Indexing.** `index-documentation` reads every `.txt` file from the workspace's `Documentation` repository on GitLab or GitHub, splits long files into chunks, embeds them with OpenAI `text-embedding-3-large` (1536 dimensions) and upserts them into the `documentation_embeddings` table, which stores the vectors in a pgvector column. Each row is keyed by file path (with a `#chunk-N` suffix) and file SHA: unchanged files are skipped and chunks of deleted files are removed.
- **Writing.** An AI writer (`update-documentation`, `process-documentation-queue`, `full-project-documentation`) scans the workspace repositories for changes, queues the affected files, has an LLM write or update the documentation files in the `Documentation` repository, and re-indexes the documentation once the queue is processed.
- **Answering.** `documentation-chat` answers questions from the indexed chunks and is instructed to cite the source files. The first FastAPI version expanded the question with an extra LLM call and combined embedding search with keyword matching (as described in `Documentation/edge_documentation_chat.txt`). The current version streams the answer and lets the model call a `search_documentation` tool (pgvector cosine similarity) as many times as it needs.

### Telegram assistant with tools

Users sign in to the bot with their SwiftTask email and password (`/login`).

- **Admins** get an agent with the tools of the web app's "Creation Space", 16 in total: find employees and their tasks, read an employee's commits, list repositories and files, read files and search code, search the documentation and completed tasks, search the web, create, read and update tasks, save notes to memory, view a user's uploaded files and close problem reports.
- **Executors** get an assistant that can search their own tasks, the documentation and the web, and report a problem to an admin.
- Voice messages are transcribed with OpenAI `gpt-4o-mini-transcribe`, and the bot sends task notifications such as new assignments.

A WhatsApp bot built on Twilio (`backend/app/twilio`) follows the same structure.

### Model and provider per workspace and action

Every AI action has an action key (18 in total, for example `code_verification`, `daily_summary`, `documentation_chat` and `creation_space`). Workspace admins choose the provider, model and API endpoint for each action (`ai_model_settings`, `POST /api/v1/changeModel`). Supported providers are OpenAI, DeepSeek, Anthropic and Google Gemini, with the models `gpt-5-mini`, `gpt-5.1-codex-max`, `deepseek-chat`, `deepseek-reasoner`, `claude-sonnet-4-5`, `claude-opus-4-5`, `gemini-3-pro-preview` and `gemini-3-flash-preview`. Provider keys are stored per workspace in `workspace_secrets`, and token usage is logged to `token_usage_logs`.

## Architecture

```mermaid
flowchart LR
    subgraph clients["Clients"]
        web["Web app and mobile PWA<br/>React, Vite"]
        tg["Telegram users"]
        wa["WhatsApp users"]
    end

    subgraph backend["FastAPI backend"]
        api["REST API /api/v1"]
        bots["Telegram bot (long polling)<br/>Twilio WhatsApp webhook"]
        jobs["APScheduler jobs"]
        ai["AI client<br/>model per workspace and action"]
    end

    db[("PostgreSQL 16<br/>pgvector, pgcrypto")]
    llm["LLM APIs<br/>OpenAI, DeepSeek,<br/>Anthropic, Google"]
    git["GitLab and GitHub"]

    web -->|JWT| api
    tg --> bots
    wa --> bots
    jobs -->|x-cron-secret| api
    api --> ai
    bots --> ai
    ai --> llm
    api --> db
    bots --> db
    api -->|REST API| git
    git -->|push webhooks| api
```

- The React single-page app and the mobile web app call the REST API with JWT access and refresh tokens.
- The Telegram bot runs inside the backend process; WhatsApp messages arrive through a Twilio webhook.
- APScheduler runs inside the backend and calls the scheduler endpoints with a shared `x-cron-secret` (commit hours at 23:00, daily summaries at 23:30, the documentation writer at 02:00 Moscow time, and an hourly work reminder).
- Every LLM call goes through one AI client that looks up the model, provider and key configured for the workspace and action.
- Outgoing notifications use the Telegram Bot API, Twilio, Web Push (VAPID) and SMTP.

## Tech stack

| Area | Technologies |
| --- | --- |
| Frontend | React 18, TypeScript, Vite 5 (SWC), Tailwind CSS, shadcn/ui on Radix UI, TanStack Query, React Router, React Hook Form with Zod, Recharts, React Flow (`@xyflow/react`), react-markdown |
| Backend | Python 3.11, FastAPI, Uvicorn, SQLAlchemy 2 (async) with asyncpg, Pydantic 2 and pydantic-settings, PyJWT, passlib with bcrypt, httpx, APScheduler, pypdf, python-docx and openpyxl for uploaded files |
| Database | PostgreSQL 16 with the pgvector and pgcrypto extensions |
| AI | OpenAI, DeepSeek, Anthropic and Google Gemini APIs; OpenAI embeddings and speech-to-text |
| Integrations | GitLab and GitHub REST APIs and webhooks, python-telegram-bot, Twilio (WhatsApp), Web Push (pywebpush), SMTP |
| Tooling | ESLint, Docker, GitHub Actions |

## Repository layout

| Path | Contents |
| --- | --- |
| `src/` | React frontend: `pages/`, `components/`, `hooks/`, the API client in `integrations/api/`, and the mobile app in `mobile/` |
| `public/` | Static assets, the PWA manifest and the service worker for web push |
| `index.html`, `mobile.html` | Entry points of the web app and the mobile app |
| `backend/app/main.py` | FastAPI app, startup tasks, Telegram bot and scheduler start-up |
| `backend/app/api/v1/routers/` | REST endpoints; `edge_*.py` are the ports of the former Supabase Edge Functions |
| `backend/app/core/` | Settings, JWT and password hashing, request dependencies |
| `backend/app/db/models/`, `backend/app/schemas/` | SQLAlchemy models and Pydantic schemas |
| `backend/app/services/` | AI client and per-action model defaults, Git providers and webhook setup, notifications, invitations |
| `backend/app/telegram/`, `backend/app/twilio/` | Telegram and WhatsApp bots |
| `backend/app/scheduler.py` | APScheduler jobs |
| `backend/migrations/` | Standalone SQL migrations |
| `SQL design/` | `source/schema.sql`, the seed and incremental SQL scripts, plus schema design notes and a runbook |
| `Documentation/` | One description per API endpoint (Russian) |
| `scripts/setup_postgres.sh` | Starts a local PostgreSQL with pgvector and applies the schema and seed |
| `docker-compose.yml`, `backend/Dockerfile`, `Dockerfile.frontend`, `run.sh`, `start.sh` | Container setup used on the former dev server |
| `.github/workflows/main.yml` | Former SSH deploy workflow, now manual-only |
| `PyMigration.md` | Plan for moving from Supabase Edge Functions to FastAPI, with the function to router mapping (Russian) |
| `db_schema_blueprint.md` | Database schema blueprint |
| `task_manager_pd_registry.xlsx` | Register of the personal data each feature processes and why (Russian) |
| `.env.example` | Every environment variable the code reads, with placeholders |

## Running locally

You need Docker, Python 3.11, Node.js 20 and npm. All configuration lives in one `.env` file in the repository root: the backend, Vite and `docker-compose.yml` read it directly, and `scripts/setup_postgres.sh` takes its passwords from the exported environment.

1. **Configure.** Copy the template and set at least `POSTGRES_PASSWORD`, `SUPER_ADMIN_PASSWORD` and `JWT_SECRET_KEY`. Use the same password in `DATABASE_URL` as in `POSTGRES_PASSWORD`.

   ```bash
   cp .env.example .env
   ```

2. **Start PostgreSQL.** The script starts a `pgvector/pgvector:pg16` container named `bm-postgres` on port 5432 and, on a fresh volume, applies `SQL design/source/schema.sql`, the super admin seed and `backend/migrations/003_create_task_completion_estimation_tables.sql`. The seed creates the super admin account listed in `SQL design/source/02-seed-super-admin.sql`; change the email there first if you want your own.

   ```bash
   set -a; source .env; set +a
   ./scripts/setup_postgres.sh
   ```

   Then apply the incremental scripts, which add tables the backend needs at startup (they are safe to re-run: `IF NOT EXISTS` and `OR REPLACE`):

   ```bash
   for f in "SQL design/source/"0[3-9]*.sql "SQL design/source/"1*.sql backend/migrations/002_create_whatsapp_users.sql; do
     docker exec -i bm-postgres psql -U bmuser -d bmdb < "$f"
   done
   ```

3. **Start the backend** on http://localhost:8000 (health check at `/health`, API schema at `/openapi.json` and `/redoc`):

   ```bash
   python3.11 -m venv .venv
   source .venv/bin/activate
   pip install -r backend/requirements.txt
   cd backend
   uvicorn app.main:app --reload --port 8000
   ```

4. **Start the frontend** on http://localhost:5000 (the mobile app is at `/mobile.html`). If npm reports peer dependency conflicts, add `--legacy-peer-deps`, as `Dockerfile.frontend` does.

   ```bash
   npm install
   npm run dev
   ```

   Sign in as the seeded super admin with your `SUPER_ADMIN_PASSWORD`.

5. **Optional integrations.**
   - **LLM features:** add provider keys (`OPENAI_KEY`, `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY`) and a Git token (`GITLAB_TOKEN` or `GITHUB_TOKEN`) as workspace secrets in the super admin panel. Embeddings and voice transcription use the OpenAI key; `OPENAI_KEY` in `.env` works as a fallback.
   - **Scheduled jobs:** set `CRON_SECRET`.
   - **Bots:** set `TELEGRAM_BOT_TOKEN` for Telegram and the `TWILIO_*` variables for WhatsApp.
   - **Web push:** generate a VAPID key pair in `backend/` (both files are git-ignored):

     ```bash
     openssl ecparam -name prime256v1 -genkey -noout -out backend/private_key.pem
     openssl ec -in backend/private_key.pem -pubout -out backend/public_key.pem
     ```

   - **Invitation emails:** set the `SMTP_*` variables.

**Known gap:** the `git_push_events` table, used by the Git webhook and the commit hour estimates, has no SQL script in this repository. Its definition is in `backend/app/db/models/git_push_event.py`.

## License

MIT, see [LICENSE](LICENSE).
