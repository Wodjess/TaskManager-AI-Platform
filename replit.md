# SwiftTask

## Overview
SwiftTask is a task management application with user authentication and AI-powered features, built with React, Vite, and TypeScript frontend and Python FastAPI backend. The application features a login/registration system, task management, AI code verification, and Telegram bot integration.

## Project Structure
- `src/` - Frontend source code directory
  - `components/` - React components including UI components
  - `App.tsx` - Main application entry point
- `public/` - Static assets
- `backend/` - Backend server code (FastAPI + Python)
  - `app/telegram/` - Telegram bot integration module
  - `app/api/v1/routers/` - API endpoints
  - `app/services/` - Business logic services
- `Documentation/` - Project documentation

## Tech Stack
- **Frontend**: React 18 + TypeScript + Vite
- **Backend**: Python FastAPI + SQLAlchemy
- **Database**: PostgreSQL (external)
- **Styling**: Tailwind CSS with shadcn/ui components
- **State Management**: TanStack React Query
- **Routing**: React Router DOM
- **Forms**: React Hook Form with Zod validation
- **Charts**: Recharts
- **Date Handling**: date-fns
- **Telegram**: python-telegram-bot

## Running the Project
The application runs on port 5000 with `npm run dev`.

## Telegram Bot Integration
The Telegram bot (`backend/app/telegram/`) provides:
- User authentication via login/password
- **For Admins**: Full Creation Space functionality (create tasks, search docs, web search)
- **For Executors**: AI assistant with tools (search docs, web search, search my tasks) + notifications

### Required Environment Variable
- `TELEGRAM_BOT_TOKEN` - Telegram Bot API token

### Database Migration
Run SQL script `backend/migrations/001_create_telegram_users.sql` on your PostgreSQL database.
Run SQL script `backend/migrations/002_create_whatsapp_users.sql` on your PostgreSQL database for WhatsApp bot support.
Run SQL script `backend/migrations/003_create_task_completion_estimation_tables.sql` before enabling task completion time estimation v2.

## Recent Changes
- 2026-02-03: Fixed critical commit attribution bug (improved solution)
  - Commits were incorrectly attributed to wrong employees due to GitLab API limitation
  - GitLab API returns `author_name` and `author_email`, NOT `author_username` in commit responses
  - Solution: Use existing `auth_credentials.email` instead of adding new field
  - If `gitlab_username` contains @, it's treated as email and used directly
  - Otherwise, fallback to email from `auth_credentials` table
  - Updated `_matches_author` in: edge_estimate_commit_hours, edge_estimate_task_completion
  - Updated `_match_commit_to_profile` in: edge_summarize_daily_work
  - No database migration needed - uses existing email field
- 2026-02-03: Added Telegram bot integration
  - Bot with login/password authentication
  - Admin mode: Creation Space with AI tools
  - Executor mode: AI assistant + task notifications
  - Auto-notifications when tasks are assigned
- 2026-02-02: Migrated from Lovable to Replit environment
  - Updated Vite config to use port 5000 and allow all hosts
  - Installed dependencies with npm

## User Preferences
- Application language: Russian
