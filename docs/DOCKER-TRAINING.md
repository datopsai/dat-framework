# Docker Training Guide for Fresh Graduates

**Last Updated:** February 5, 2026
**Audience:** Fresh college graduates joining the engineering team
**Prerequisites:** Basic Linux command line knowledge

---

## Table of Contents

1. [What is Docker?](#1-what-is-docker)
2. [Why Docker? The Problem It Solves](#2-why-docker-the-problem-it-solves)
3. [Core Concepts](#3-core-concepts)
4. [Docker Architecture](#4-docker-architecture)
5. [Essential Commands](#5-essential-commands)
6. [Dockerfile Deep Dive](#6-dockerfile-deep-dive)
7. [Docker Compose](#7-docker-compose)
8. [Networking in Docker](#8-networking-in-docker)
9. [Volumes & Data Persistence](#9-volumes--data-persistence)
10. [Best Practices](#10-best-practices)
11. [DAT Platform Docker Setup](#11-dat-platform-docker-setup)
12. [Troubleshooting](#12-troubleshooting)
13. [Hands-On Exercises](#13-hands-on-exercises)

---

## 1. What is Docker?

Docker is a **containerization platform** that packages applications and their dependencies into lightweight, portable units called **containers**.

### Simple Analogy

Think of shipping containers:
- Before shipping containers, goods were loaded individually onto ships — fragile, slow, inconsistent
- Shipping containers standardized transport — pack once, ship anywhere
- Docker does the same for software — package once, run anywhere

```
┌─────────────────────────────────────────────────────────────────┐
│                     TRADITIONAL DEPLOYMENT                       │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Developer's Machine          Production Server                 │
│   ┌──────────────────┐        ┌──────────────────┐              │
│   │ Node.js v18.1    │   →    │ Node.js v16.0    │  ❌ FAILS    │
│   │ Python 3.11      │        │ Python 3.9       │              │
│   │ PostgreSQL 15    │        │ PostgreSQL 13    │              │
│   │ Ubuntu 22.04     │        │ CentOS 7         │              │
│   └──────────────────┘        └──────────────────┘              │
│                                                                  │
│   "But it works on my machine!" 😫                               │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│                      DOCKER DEPLOYMENT                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Developer's Machine          Production Server                 │
│   ┌──────────────────┐        ┌──────────────────┐              │
│   │   ┌──────────┐   │   →    │   ┌──────────┐   │  ✅ WORKS   │
│   │   │ Container│   │        │   │ Container│   │              │
│   │   │ (exact   │   │        │   │ (exact   │   │              │
│   │   │  same)   │   │        │   │  same)   │   │              │
│   │   └──────────┘   │        │   └──────────┘   │              │
│   │      Docker      │        │      Docker      │              │
│   └──────────────────┘        └──────────────────┘              │
│                                                                  │
│   Same container = Same behavior everywhere 🎉                   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 2. Why Docker? The Problem It Solves

### Problems Before Docker

| Problem | Description |
|---------|-------------|
| **Dependency Hell** | App needs Python 3.11, but server has 3.9 |
| **Environment Drift** | Dev, staging, prod have different configs |
| **Slow Onboarding** | New developer spends days setting up environment |
| **Resource Waste** | Each VM needs full OS (gigabytes of overhead) |
| **Inconsistent Deployments** | "It works on my machine" syndrome |

### How Docker Solves Them

| Solution | Description |
|----------|-------------|
| **Isolation** | Each container has its own dependencies |
| **Consistency** | Same container runs identically everywhere |
| **Fast Setup** | `docker-compose up` and you're running |
| **Lightweight** | Containers share OS kernel (megabytes, not gigabytes) |
| **Reproducibility** | Dockerfile = exact recipe for environment |

---

## 3. Core Concepts

### 3.1 Image

An **image** is a read-only template containing:
- Application code
- Runtime (Node.js, Python, Java, etc.)
- Libraries and dependencies
- Environment variables
- Configuration files

```
Image = Blueprint/Recipe
Container = Running instance of that blueprint
```

**Analogy:** Image is like a class in OOP, Container is like an object/instance.

```python
# OOP Analogy
class Car:          # ← This is like a Docker IMAGE
    pass

my_car = Car()      # ← This is like a Docker CONTAINER
your_car = Car()    # ← Another CONTAINER from same IMAGE
```

### 3.2 Container

A **container** is a running instance of an image:
- Isolated process with its own filesystem
- Has its own network interface
- Can be started, stopped, deleted
- Ephemeral by default (data lost when deleted)

```
┌─────────────────────────────────────────────────────────────┐
│                         HOST MACHINE                         │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐          │
│  │ Container 1 │  │ Container 2 │  │ Container 3 │          │
│  │             │  │             │  │             │          │
│  │  Node.js    │  │  PostgreSQL │  │   Redis     │          │
│  │  App        │  │  Database   │  │   Cache     │          │
│  │             │  │             │  │             │          │
│  └─────────────┘  └─────────────┘  └─────────────┘          │
│         │                │                │                  │
│         └────────────────┼────────────────┘                  │
│                          │                                   │
│                 ┌────────┴────────┐                          │
│                 │  Docker Engine  │                          │
│                 └────────┬────────┘                          │
│                          │                                   │
│                 ┌────────┴────────┐                          │
│                 │   Host Kernel   │                          │
│                 └─────────────────┘                          │
│                                                              │
└─────────────────────────────────────────────────────────────┘
```

### 3.3 Dockerfile

A **Dockerfile** is a text file with instructions to build an image:

```dockerfile
# Example Dockerfile
FROM node:18-alpine          # Start from base image
WORKDIR /app                 # Set working directory
COPY package*.json ./        # Copy dependency files
RUN npm install              # Install dependencies
COPY . .                     # Copy application code
EXPOSE 3000                  # Document the port
CMD ["node", "server.js"]    # Command to run
```

### 3.4 Registry

A **registry** is a storage for Docker images:
- **Docker Hub** — Public registry (hub.docker.com)
- **AWS ECR** — Amazon's private registry
- **GCP GCR** — Google's private registry
- **Self-hosted** — Your own private registry

```
┌──────────────┐     docker push     ┌──────────────┐
│  Your        │ ──────────────────► │   Docker     │
│  Machine     │                     │   Registry   │
│              │ ◄────────────────── │   (Hub/ECR)  │
└──────────────┘     docker pull     └──────────────┘
```

### 3.5 Docker Compose

**Docker Compose** manages multi-container applications:
- Define all services in one `docker-compose.yml` file
- Start everything with one command
- Handle networking between containers automatically

---

## 4. Docker Architecture

### 4.1 Components

```
┌─────────────────────────────────────────────────────────────────┐
│                      DOCKER ARCHITECTURE                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   CLIENT                    DOCKER HOST                          │
│   ┌─────────────┐          ┌─────────────────────────────────┐  │
│   │             │          │                                  │  │
│   │  docker     │  REST    │  ┌───────────────────────────┐  │  │
│   │  CLI        │  API     │  │      Docker Daemon        │  │  │
│   │             │ ───────► │  │      (dockerd)            │  │  │
│   │  - build    │          │  │                           │  │  │
│   │  - run      │          │  │  Manages:                 │  │  │
│   │  - pull     │          │  │  • Containers             │  │  │
│   │  - push     │          │  │  • Images                 │  │  │
│   │             │          │  │  • Networks               │  │  │
│   └─────────────┘          │  │  • Volumes                │  │  │
│                            │  └───────────────────────────┘  │  │
│                            │                                  │  │
│                            │  ┌─────────┐ ┌─────────┐        │  │
│                            │  │Container│ │Container│ ...    │  │
│                            │  └─────────┘ └─────────┘        │  │
│                            └─────────────────────────────────┘  │
│                                                                  │
│   REGISTRY                                                       │
│   ┌─────────────┐                                               │
│   │ Docker Hub  │  ◄─── docker pull / docker push               │
│   │ ECR / GCR   │                                               │
│   └─────────────┘                                               │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 4.2 Container vs Virtual Machine

```
┌─────────────────────────────────────────────────────────────────┐
│              VIRTUAL MACHINES vs CONTAINERS                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   VIRTUAL MACHINES                    CONTAINERS                 │
│                                                                  │
│   ┌─────┐ ┌─────┐ ┌─────┐           ┌─────┐ ┌─────┐ ┌─────┐    │
│   │App A│ │App B│ │App C│           │App A│ │App B│ │App C│    │
│   ├─────┤ ├─────┤ ├─────┤           ├─────┤ ├─────┤ ├─────┤    │
│   │Bins │ │Bins │ │Bins │           │Bins │ │Bins │ │Bins │    │
│   │Libs │ │Libs │ │Libs │           │Libs │ │Libs │ │Libs │    │
│   ├─────┤ ├─────┤ ├─────┤           └──┬──┘ └──┬──┘ └──┬──┘    │
│   │Guest│ │Guest│ │Guest│              │       │       │        │
│   │ OS  │ │ OS  │ │ OS  │              └───────┼───────┘        │
│   └──┬──┘ └──┬──┘ └──┬──┘                      │                │
│      │       │       │               ┌─────────┴─────────┐      │
│      └───────┼───────┘               │   Docker Engine   │      │
│              │                       └─────────┬─────────┘      │
│   ┌──────────┴──────────┐                      │                │
│   │     Hypervisor      │           ┌──────────┴──────────┐     │
│   └──────────┬──────────┘           │      Host OS        │     │
│              │                      └──────────┬──────────┘     │
│   ┌──────────┴──────────┐                      │                │
│   │      Host OS        │           ┌──────────┴──────────┐     │
│   └──────────┬──────────┘           │    Infrastructure   │     │
│              │                      └─────────────────────┘     │
│   ┌──────────┴──────────┐                                       │
│   │    Infrastructure   │           ✅ Lightweight (MBs)        │
│   └─────────────────────┘           ✅ Fast startup (seconds)   │
│                                     ✅ Shared kernel            │
│   ❌ Heavy (GBs)                                                │
│   ❌ Slow startup (minutes)                                     │
│   ❌ Full OS per VM                                             │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

| Aspect | Virtual Machine | Container |
|--------|-----------------|-----------|
| **Size** | Gigabytes | Megabytes |
| **Startup** | Minutes | Seconds |
| **OS** | Full OS per VM | Shared kernel |
| **Isolation** | Hardware-level | Process-level |
| **Performance** | ~5-10% overhead | Near-native |
| **Use Case** | Different OS needs | Microservices |

---

## 5. Essential Commands

### 5.1 Image Commands

```bash
# List all images on your machine
docker images

# Pull an image from registry
docker pull nginx:latest
docker pull postgres:15

# Build an image from Dockerfile
docker build -t myapp:1.0 .
docker build -t myapp:1.0 -f Dockerfile.prod .

# Remove an image
docker rmi nginx:latest

# Remove all unused images
docker image prune -a
```

### 5.2 Container Commands

```bash
# Run a container
docker run nginx                     # Basic run
docker run -d nginx                  # Detached (background)
docker run -d -p 8080:80 nginx       # Map port 8080 to container's 80
docker run -d --name web nginx       # Give it a name
docker run -it ubuntu bash           # Interactive terminal

# List containers
docker ps                            # Running containers
docker ps -a                         # All containers (including stopped)

# Stop/Start/Restart
docker stop <container_id>
docker start <container_id>
docker restart <container_id>

# Remove a container
docker rm <container_id>
docker rm -f <container_id>          # Force remove running container

# View logs
docker logs <container_id>
docker logs -f <container_id>        # Follow (like tail -f)
docker logs --tail 100 <container_id> # Last 100 lines

# Execute command inside running container
docker exec -it <container_id> bash
docker exec -it <container_id> sh    # For Alpine-based images

# Inspect container details
docker inspect <container_id>

# View resource usage
docker stats
```

### 5.3 Cleanup Commands

```bash
# Remove all stopped containers
docker container prune

# Remove all unused images
docker image prune -a

# Remove all unused volumes
docker volume prune

# Remove all unused networks
docker network prune

# Nuclear option: Remove everything unused
docker system prune -a --volumes
```

### 5.4 Command Cheat Sheet

```
┌─────────────────────────────────────────────────────────────────┐
│                    DOCKER COMMAND CHEAT SHEET                    │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  IMAGES                           CONTAINERS                     │
│  ────────                         ──────────                     │
│  docker images                    docker ps                      │
│  docker pull <image>              docker run <image>             │
│  docker build -t <name> .         docker stop <id>               │
│  docker rmi <image>               docker rm <id>                 │
│                                   docker logs <id>               │
│                                   docker exec -it <id> bash      │
│                                                                  │
│  DOCKER COMPOSE                   CLEANUP                        │
│  ──────────────                   ───────                        │
│  docker-compose up                docker system prune            │
│  docker-compose up -d             docker container prune         │
│  docker-compose down              docker image prune -a          │
│  docker-compose logs              docker volume prune            │
│  docker-compose restart                                          │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 6. Dockerfile Deep Dive

### 6.1 Dockerfile Instructions

| Instruction | Purpose | Example |
|-------------|---------|---------|
| `FROM` | Base image | `FROM node:18-alpine` |
| `WORKDIR` | Set working directory | `WORKDIR /app` |
| `COPY` | Copy files from host | `COPY . .` |
| `ADD` | Copy + extract archives | `ADD app.tar.gz /app` |
| `RUN` | Execute command (build time) | `RUN npm install` |
| `CMD` | Default command (run time) | `CMD ["node", "app.js"]` |
| `ENTRYPOINT` | Fixed command | `ENTRYPOINT ["python"]` |
| `ENV` | Set environment variable | `ENV NODE_ENV=production` |
| `EXPOSE` | Document port | `EXPOSE 3000` |
| `VOLUME` | Create mount point | `VOLUME /data` |
| `ARG` | Build-time variable | `ARG VERSION=1.0` |
| `USER` | Set user | `USER node` |

### 6.2 Example: Node.js Application

```dockerfile
# ============================================
# Stage 1: Build
# ============================================
FROM node:18-alpine AS builder

# Set working directory
WORKDIR /app

# Copy package files first (for better caching)
COPY package*.json ./

# Install dependencies
RUN npm ci --only=production

# Copy source code
COPY . .

# Build the application
RUN npm run build

# ============================================
# Stage 2: Production
# ============================================
FROM node:18-alpine AS production

# Create non-root user for security
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

# Set working directory
WORKDIR /app

# Copy only necessary files from builder
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./

# Set environment
ENV NODE_ENV=production

# Use non-root user
USER appuser

# Expose port
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# Start command
CMD ["node", "dist/server.js"]
```

### 6.3 Example: Python Application

```dockerfile
FROM python:3.11-slim

# Prevent Python from writing .pyc files
ENV PYTHONDONTWRITEBYTECODE=1
# Prevent Python from buffering stdout/stderr
ENV PYTHONUNBUFFERED=1

WORKDIR /app

# Install system dependencies
RUN apt-get update && apt-get install -y \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application
COPY . .

# Create non-root user
RUN useradd -m appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 8000

CMD ["gunicorn", "--bind", "0.0.0.0:8000", "app:app"]
```

### 6.4 Multi-Stage Builds

Multi-stage builds create smaller, more secure images:

```dockerfile
# Stage 1: Build (includes dev dependencies)
FROM golang:1.21 AS builder
WORKDIR /app
COPY . .
RUN go build -o myapp

# Stage 2: Production (minimal image)
FROM alpine:3.18
COPY --from=builder /app/myapp /usr/local/bin/
CMD ["myapp"]
```

**Result:**
- Build stage: ~1GB (includes Go compiler)
- Production stage: ~15MB (just the binary)

---

## 7. Docker Compose

### 7.1 What is Docker Compose?

Docker Compose is a tool for defining and running multi-container applications.

**Without Compose:**
```bash
docker network create myapp
docker run -d --name db --network myapp postgres:15
docker run -d --name redis --network myapp redis:7
docker run -d --name app --network myapp -p 3000:3000 myapp:latest
```

**With Compose:**
```bash
docker-compose up -d
```

### 7.2 docker-compose.yml Structure

```yaml
version: '3.8'  # Compose file version (optional in newer versions)

services:       # Define your containers
  app:
    ...
  database:
    ...
  cache:
    ...

networks:       # Define custom networks
  frontend:
  backend:

volumes:        # Define persistent storage
  db-data:
  cache-data:
```

### 7.3 Complete Example

```yaml
version: '3.8'

services:
  # Application Service
  app:
    build:
      context: .
      dockerfile: Dockerfile
    image: myapp:latest
    container_name: myapp
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
      - DATABASE_URL=postgres://user:pass@db:5432/mydb
      - REDIS_URL=redis://cache:6379
    depends_on:
      db:
        condition: service_healthy
      cache:
        condition: service_started
    networks:
      - frontend
      - backend
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3000/health"]
      interval: 30s
      timeout: 10s
      retries: 3

  # Database Service
  db:
    image: postgres:15-alpine
    container_name: myapp-db
    environment:
      POSTGRES_USER: user
      POSTGRES_PASSWORD: pass
      POSTGRES_DB: mydb
    volumes:
      - db-data:/var/lib/postgresql/data
      - ./init.sql:/docker-entrypoint-initdb.d/init.sql
    networks:
      - backend
    restart: unless-stopped
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U user -d mydb"]
      interval: 10s
      timeout: 5s
      retries: 5

  # Cache Service
  cache:
    image: redis:7-alpine
    container_name: myapp-cache
    command: redis-server --appendonly yes
    volumes:
      - cache-data:/data
    networks:
      - backend
    restart: unless-stopped

  # Nginx Reverse Proxy
  nginx:
    image: nginx:alpine
    container_name: myapp-nginx
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
      - ./certs:/etc/nginx/certs:ro
    depends_on:
      - app
    networks:
      - frontend
    restart: unless-stopped

networks:
  frontend:
    driver: bridge
  backend:
    driver: bridge
    internal: true  # No external access

volumes:
  db-data:
  cache-data:
```

### 7.4 Docker Compose Commands

```bash
# Start all services
docker-compose up              # Foreground (see logs)
docker-compose up -d           # Detached (background)

# Stop all services
docker-compose down            # Stop and remove containers
docker-compose down -v         # Also remove volumes
docker-compose down --rmi all  # Also remove images

# Restart services
docker-compose restart         # Restart all
docker-compose restart app     # Restart specific service

# View logs
docker-compose logs            # All services
docker-compose logs -f app     # Follow specific service
docker-compose logs --tail 100 # Last 100 lines

# Execute command in service
docker-compose exec app bash
docker-compose exec db psql -U user mydb

# Scale services
docker-compose up -d --scale app=3

# Rebuild images
docker-compose build
docker-compose up -d --build   # Rebuild and start

# View status
docker-compose ps
```

---

## 8. Networking in Docker

### 8.1 Network Types

| Type | Description | Use Case |
|------|-------------|----------|
| **bridge** | Default. Isolated network on host | Single-host containers |
| **host** | Uses host's network directly | Performance-critical apps |
| **none** | No networking | Security-isolated containers |
| **overlay** | Spans multiple Docker hosts | Docker Swarm / Kubernetes |

### 8.2 Bridge Network (Default)

```
┌─────────────────────────────────────────────────────────────────┐
│                         HOST MACHINE                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │                  Bridge Network (docker0)                │   │
│   │                    172.17.0.0/16                         │   │
│   │  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐      │   │
│   │  │  Container  │  │  Container  │  │  Container  │      │   │
│   │  │  172.17.0.2 │  │  172.17.0.3 │  │  172.17.0.4 │      │   │
│   │  └─────────────┘  └─────────────┘  └─────────────┘      │   │
│   │         │                │                │              │   │
│   │         └────────────────┼────────────────┘              │   │
│   │                          │                               │   │
│   └──────────────────────────┼───────────────────────────────┘   │
│                              │                                   │
│                              │ NAT                               │
│                              ▼                                   │
│                    ┌─────────────────┐                           │
│                    │   Host Network  │                           │
│                    │   192.168.1.x   │                           │
│                    └─────────────────┘                           │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 8.3 Custom Networks

```bash
# Create a network
docker network create mynetwork
docker network create --driver bridge --subnet 10.0.0.0/24 mynetwork

# List networks
docker network ls

# Connect container to network
docker run -d --network mynetwork --name app myapp
docker network connect mynetwork existing_container

# Disconnect from network
docker network disconnect mynetwork container_name

# Inspect network
docker network inspect mynetwork

# Remove network
docker network rm mynetwork
```

### 8.4 Container Communication

**Within Same Network:**
```yaml
# docker-compose.yml
services:
  app:
    networks:
      - backend
    environment:
      # Use service name as hostname
      - DATABASE_URL=postgres://db:5432/mydb  # 'db' is the service name
      - REDIS_URL=redis://cache:6379          # 'cache' is the service name

  db:
    networks:
      - backend

  cache:
    networks:
      - backend

networks:
  backend:
```

**DNS Resolution:**
- Docker provides automatic DNS
- Service name → Container IP
- `db` resolves to `172.17.0.3` (example)

---

## 9. Volumes & Data Persistence

### 9.1 The Problem

Containers are **ephemeral** — when deleted, all data inside is lost.

```bash
# Data is lost when container is removed
docker run -d postgres
docker rm -f postgres  # All database data gone!
```

### 9.2 Volume Types

```
┌─────────────────────────────────────────────────────────────────┐
│                       DOCKER VOLUMES                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  1. NAMED VOLUMES (Recommended)                                  │
│     Managed by Docker, stored in /var/lib/docker/volumes/       │
│                                                                  │
│     docker volume create mydata                                  │
│     docker run -v mydata:/app/data myapp                        │
│                                                                  │
│  2. BIND MOUNTS                                                  │
│     Map host directory to container                              │
│                                                                  │
│     docker run -v /host/path:/container/path myapp              │
│     docker run -v $(pwd):/app myapp  # Current directory        │
│                                                                  │
│  3. TMPFS MOUNTS                                                 │
│     Stored in host memory only (not persisted)                  │
│                                                                  │
│     docker run --tmpfs /app/temp myapp                          │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 9.3 Volume Commands

```bash
# Create a volume
docker volume create mydata

# List volumes
docker volume ls

# Inspect volume
docker volume inspect mydata

# Remove volume
docker volume rm mydata

# Remove all unused volumes
docker volume prune
```

### 9.4 Using Volumes

**Command Line:**
```bash
# Named volume
docker run -v mydata:/var/lib/postgresql/data postgres

# Bind mount
docker run -v /home/user/data:/app/data myapp

# Read-only bind mount
docker run -v /home/user/config:/app/config:ro myapp
```

**Docker Compose:**
```yaml
services:
  db:
    image: postgres:15
    volumes:
      # Named volume
      - db-data:/var/lib/postgresql/data
      # Bind mount for init scripts
      - ./init.sql:/docker-entrypoint-initdb.d/init.sql:ro

  app:
    build: .
    volumes:
      # Bind mount for development (hot reload)
      - ./src:/app/src
      # Named volume for node_modules (don't overwrite)
      - node_modules:/app/node_modules

volumes:
  db-data:      # Named volume (Docker manages location)
  node_modules: # Named volume
```

### 9.5 Backup & Restore

```bash
# Backup a volume
docker run --rm -v mydata:/data -v $(pwd):/backup alpine \
  tar czf /backup/mydata-backup.tar.gz -C /data .

# Restore a volume
docker run --rm -v mydata:/data -v $(pwd):/backup alpine \
  tar xzf /backup/mydata-backup.tar.gz -C /data
```

---

## 10. Best Practices

### 10.1 Dockerfile Best Practices

```dockerfile
# ❌ BAD
FROM ubuntu:latest
RUN apt-get update
RUN apt-get install -y python3
RUN apt-get install -y pip
COPY . .
RUN pip install -r requirements.txt

# ✅ GOOD
FROM python:3.11-slim                    # Use specific, minimal base

WORKDIR /app                             # Set working directory

RUN apt-get update && apt-get install -y \  # Combine RUN commands
    gcc \
    && rm -rf /var/lib/apt/lists/*       # Clean up in same layer

COPY requirements.txt .                   # Copy dependencies first
RUN pip install --no-cache-dir -r requirements.txt  # Install (cached)

COPY . .                                  # Copy code last (changes most)

RUN useradd -m appuser                   # Don't run as root
USER appuser

CMD ["python", "app.py"]
```

### 10.2 Layer Caching

Docker caches layers. Order instructions from least to most frequently changing:

```dockerfile
# ✅ Optimal layer order
FROM node:18-alpine           # 1. Base (rarely changes)
WORKDIR /app                  # 2. Setup (rarely changes)
COPY package*.json ./         # 3. Dependencies (changes sometimes)
RUN npm ci                    # 4. Install (cached if package.json same)
COPY . .                      # 5. Code (changes most often)
```

### 10.3 Security Best Practices

| Practice | Example |
|----------|---------|
| Use specific image tags | `node:18.17.0-alpine` not `node:latest` |
| Run as non-root | `USER appuser` |
| Use minimal base images | `alpine`, `slim`, `distroless` |
| Don't store secrets in images | Use environment variables or secrets |
| Scan images for vulnerabilities | `docker scout`, `trivy`, `snyk` |
| Use multi-stage builds | Keep build tools out of production |

### 10.4 .dockerignore

Like `.gitignore` but for Docker builds:

```
# .dockerignore
node_modules
npm-debug.log
.git
.gitignore
.env
.env.*
Dockerfile
docker-compose*.yml
README.md
docs/
tests/
coverage/
.nyc_output
*.log
```

---

## 11. DAT Platform Docker Setup

### 11.1 Our Services

The DAT platform runs these containerized services:

```
┌─────────────────────────────────────────────────────────────────┐
│                    DAT PLATFORM CONTAINERS                       │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  CORE SERVICES                                                   │
│  ├── dat-identity-service      (Agent identity management)       │
│  ├── dat-authorization-service (Permission checks)               │
│  ├── dat-reputation-service    (Trust score calculation)         │
│  ├── dat-audit-storage-service (Immutable audit logs)            │
│  ├── dat-binding-service       (DID binding)                     │
│  ├── dat-gateway-service       (API gateway)                     │
│  ├── dat-graphql-service       (GraphQL API)                     │
│  ├── dat-monitoring-service    (Health monitoring)               │
│  └── dat-anomaly-detection     (ML anomaly detection)            │
│                                                                  │
│  INFRASTRUCTURE                                                  │
│  ├── dat-postgres              (Primary database)                │
│  ├── dat-timescaledb           (Time-series data)                │
│  ├── dat-redis                 (Caching)                         │
│  ├── dat-minio                 (Object storage)                  │
│  └── dat-opa                   (Policy engine)                   │
│                                                                  │
│  MONITORING                                                      │
│  ├── dat-prometheus            (Metrics collection)              │
│  └── dat-grafana               (Dashboards)                      │
│                                                                  │
│  WEB                                                             │
│  └── dat-nginx                 (Reverse proxy + static files)    │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 11.2 Common Commands for DAT Platform

```bash
# Start all services
docker-compose up -d

# View all running containers
docker-compose ps

# View logs for a specific service
docker-compose logs -f dat-identity-service

# Restart a service after code changes
docker-compose restart dat-identity-service

# Restart nginx (for website changes)
docker-compose restart nginx

# Stop all services
docker-compose down

# Full rebuild
docker-compose down && docker-compose up -d --build

# Access a container shell
docker-compose exec dat-postgres psql -U postgres
docker-compose exec dat-redis redis-cli
```

### 11.3 Debugging Tips

```bash
# Check if service is running
docker-compose ps dat-identity-service

# View recent logs
docker-compose logs --tail 50 dat-identity-service

# Check container health
docker inspect --format='{{.State.Health.Status}}' dat-identity-service

# View resource usage
docker stats

# Access container for debugging
docker-compose exec dat-identity-service sh
```

---

## 12. Troubleshooting

### 12.1 Common Issues

| Issue | Cause | Solution |
|-------|-------|----------|
| Port already in use | Another process using port | `lsof -i :3000` then kill or change port |
| Container exits immediately | CMD fails or missing | Check `docker logs <id>` |
| Cannot connect to service | Wrong network or port | Verify network and exposed ports |
| Image build fails | Missing dependency | Check Dockerfile and logs |
| Permission denied | Volume mount permissions | Check file ownership, use named volumes |
| Out of disk space | Too many images/volumes | `docker system prune -a --volumes` |

### 12.2 Debugging Commands

```bash
# See why container stopped
docker logs <container_id>
docker inspect <container_id> | grep -A 10 "State"

# Check container processes
docker top <container_id>

# View container filesystem
docker exec -it <container_id> ls -la /app

# Check network connectivity
docker exec -it <container_id> ping other_container
docker exec -it <container_id> wget -qO- http://other_container:3000/health

# Inspect everything
docker inspect <container_id>
docker network inspect <network_name>
docker volume inspect <volume_name>
```

### 12.3 Common Errors

**Error: "port is already allocated"**
```bash
# Find what's using the port
lsof -i :3000
# or
netstat -tulpn | grep 3000

# Kill the process or change your port mapping
docker run -p 3001:3000 myapp  # Use different host port
```

**Error: "no space left on device"**
```bash
# Check Docker disk usage
docker system df

# Clean up
docker system prune -a --volumes
```

**Error: "cannot connect to Docker daemon"**
```bash
# Check if Docker is running
sudo systemctl status docker

# Start Docker
sudo systemctl start docker

# Add user to docker group (to run without sudo)
sudo usermod -aG docker $USER
# Then logout and login again
```

---

## 13. Hands-On Exercises

### Exercise 1: Run Your First Container

```bash
# 1. Pull and run nginx
docker run -d -p 8080:80 --name myweb nginx

# 2. Open browser to http://localhost:8080

# 3. View logs
docker logs myweb

# 4. Stop and remove
docker stop myweb
docker rm myweb
```

### Exercise 2: Build a Custom Image

```bash
# 1. Create a directory
mkdir myapp && cd myapp

# 2. Create a simple Node.js app
cat > app.js << 'EOF'
const http = require('http');
const server = http.createServer((req, res) => {
  res.writeHead(200, {'Content-Type': 'text/plain'});
  res.end('Hello from Docker!\n');
});
server.listen(3000, () => console.log('Server running on port 3000'));
EOF

# 3. Create Dockerfile
cat > Dockerfile << 'EOF'
FROM node:18-alpine
WORKDIR /app
COPY app.js .
EXPOSE 3000
CMD ["node", "app.js"]
EOF

# 4. Build the image
docker build -t myapp:1.0 .

# 5. Run it
docker run -d -p 3000:3000 --name myapp myapp:1.0

# 6. Test it
curl http://localhost:3000

# 7. Cleanup
docker stop myapp && docker rm myapp
```

### Exercise 3: Docker Compose Multi-Service

```bash
# 1. Create docker-compose.yml
cat > docker-compose.yml << 'EOF'
version: '3.8'
services:
  web:
    image: nginx:alpine
    ports:
      - "8080:80"
    volumes:
      - ./html:/usr/share/nginx/html:ro
    depends_on:
      - api

  api:
    image: hashicorp/http-echo
    command: ["-text", "Hello from API"]
    ports:
      - "5678:5678"
EOF

# 2. Create HTML file
mkdir html
echo "<h1>Hello from Nginx!</h1><p>API is at port 5678</p>" > html/index.html

# 3. Start services
docker-compose up -d

# 4. Test
curl http://localhost:8080
curl http://localhost:5678

# 5. View logs
docker-compose logs

# 6. Cleanup
docker-compose down
```

### Exercise 4: Data Persistence

```bash
# 1. Create a named volume
docker volume create mydata

# 2. Run PostgreSQL with volume
docker run -d \
  --name mydb \
  -e POSTGRES_PASSWORD=secret \
  -v mydata:/var/lib/postgresql/data \
  postgres:15

# 3. Create some data
docker exec -it mydb psql -U postgres -c "CREATE TABLE test (id serial, name text);"
docker exec -it mydb psql -U postgres -c "INSERT INTO test (name) VALUES ('Docker is cool');"
docker exec -it mydb psql -U postgres -c "SELECT * FROM test;"

# 4. Remove the container
docker stop mydb && docker rm mydb

# 5. Start a new container with same volume
docker run -d \
  --name mydb2 \
  -e POSTGRES_PASSWORD=secret \
  -v mydata:/var/lib/postgresql/data \
  postgres:15

# 6. Verify data persisted
sleep 5  # Wait for PostgreSQL to start
docker exec -it mydb2 psql -U postgres -c "SELECT * FROM test;"
# Data is still there!

# 7. Cleanup
docker stop mydb2 && docker rm mydb2
docker volume rm mydata
```

---

## Quick Reference Card

```
┌─────────────────────────────────────────────────────────────────┐
│                    DOCKER QUICK REFERENCE                        │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  BUILD & RUN                                                     │
│  docker build -t name:tag .         Build image                  │
│  docker run -d -p 8080:80 name      Run detached with port map  │
│  docker run -it name bash           Interactive shell            │
│                                                                  │
│  MANAGE CONTAINERS                                               │
│  docker ps                          List running                 │
│  docker ps -a                       List all                     │
│  docker stop/start/restart <id>     Control container            │
│  docker rm <id>                     Remove container             │
│  docker logs -f <id>                Follow logs                  │
│  docker exec -it <id> bash          Shell into container         │
│                                                                  │
│  MANAGE IMAGES                                                   │
│  docker images                      List images                  │
│  docker pull name:tag               Download image               │
│  docker rmi <id>                    Remove image                 │
│                                                                  │
│  DOCKER COMPOSE                                                  │
│  docker-compose up -d               Start all services           │
│  docker-compose down                Stop all services            │
│  docker-compose logs -f             Follow all logs              │
│  docker-compose restart <service>   Restart one service          │
│                                                                  │
│  CLEANUP                                                         │
│  docker system prune -a             Remove unused everything     │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## Additional Resources

- **Official Documentation:** https://docs.docker.com/
- **Docker Hub:** https://hub.docker.com/
- **Play with Docker:** https://labs.play-with-docker.com/ (free online playground)
- **Docker Compose Documentation:** https://docs.docker.com/compose/

---

*Document maintained by DatOps Engineering Team*
