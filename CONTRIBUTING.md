# Contributing to DAT Framework

Thank you for your interest in contributing to DAT Framework! This document provides guidelines for contributing.

## Getting Started

1. Fork the repository
2. Clone your fork: `git clone https://github.com/your-username/dat-framework.git`
3. Create a branch: `git checkout -b feature/your-feature`
4. Make your changes
5. Submit a pull request

## Development Setup

```bash
# Install dependencies
npm install

# Start all services
docker compose up -d

# Type-check a service
cd src/services/<name> && npx tsc --noEmit

# Run tests
npx vitest
```

## Code Style

- TypeScript with strict mode
- Express 5 patterns (async error handling)
- Prisma 7 with PrismaPg driver adapter
- Zod for request validation
- Named route exports (e.g., `export { router as agentRoutes }`)

## Service Structure

Each service follows this layout:
```
src/services/<name>/
├── src/index.ts           # Express app setup
├── src/lib/prisma.ts      # PrismaClient singleton
├── src/lib/auth.ts        # Auth middleware (DI factories)
├── src/routes/            # Express routers
├── src/services/          # Business logic
├── prisma/schema.prisma   # Database schema
└── Dockerfile             # Multi-stage build
```

## Pull Request Guidelines

- Keep PRs focused on a single change
- Include tests for new functionality
- Update relevant documentation
- Ensure `npx tsc --noEmit` passes for affected services
- Follow existing patterns in the codebase

## Reporting Issues

- Use GitHub Issues for bug reports and feature requests
- Include reproduction steps for bugs
- Check existing issues before creating a new one

## License

By contributing, you agree that your contributions will be licensed under the Apache License 2.0.
