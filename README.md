# TaskManager BM — AI-Powered Team Task Management Platform

> End-to-end task management system with AI code review, GitLab integration, Telegram notifications, and KPI analytics for development teams.

## Overview

A comprehensive platform for managing development team workflows — from task assignment to automated code verification. Built for teams that need real-time visibility into progress, automated quality checks, and smart notifications.

## Architecture

```
┌────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│  React Frontend│────▶│  FastAPI Backend  │────▶│  PostgreSQL     │
│  (Vite + TW)   │     │  (Python)        │     │  Database       │
└────────────────┘     └──────┬───────────┘     └─────────────────┘
                              │
                    ┌─────────┼─────────┐
                    ▼         ▼         ▼
              ┌──────────┐ ┌────────┐ ┌──────────┐
              │ Telegram │ │ GitLab │ │ AI Engine│
              │ Bot      │ │ API    │ │ (LLM)   │
              └──────────┘ └────────┘ └──────────┘
```

## Features

### Task Management
- Workspace-based organization with role hierarchy (Admin / Super-Admin)
- Task creation, assignment, status tracking, and deadlines
- Drag-and-drop Kanban boards

### AI Integration
- **Automated code review** — AI verifies GitLab commits against task requirements
- **Daily work summaries** — AI-generated reports of team progress
- Smart task suggestions

### DevOps Integration
- **GitLab** — automatic branch/commit linking to tasks
- Real-time commit tracking and branch status

### Notifications
- **Telegram Bot** — task updates, deadline reminders, daily digests
- **Twilio** — SMS/call notifications for critical alerts

### Analytics
- KPI dashboard per team member
- Sprint velocity tracking
- Knowledge base for team documentation

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Frontend** | React 18, Vite, Tailwind CSS, TypeScript |
| **Backend** | Python, FastAPI, SQLAlchemy, Pydantic |
| **Database** | PostgreSQL |
| **Auth** | JWT tokens |
| **Scheduling** | APScheduler |
| **Integrations** | Telegram Bot API, Twilio, GitLab API |
| **AI** | LLM-based code analysis |
| **Deployment** | PWA-ready |

## Project Structure

```
├── backend/
│   └── app/
│       ├── api/          — REST API endpoints
│       ├── models/       — SQLAlchemy models
│       ├── services/     — Business logic
│       └── integrations/ — Telegram, GitLab, Twilio
├── src/                  — React frontend
│   ├── components/       — UI components
│   ├── pages/           — Route pages
│   └── hooks/           — Custom React hooks
└── public/              — Static assets
```
