# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `2.0.0b` | Yes |
| `< 2.0.0b` | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, report them privately using GitHub Security Advisories:
- https://github.com/meowster404/obsiforge/security/advisories/new

Please include:
- A clear description of the vulnerability and affected files (e.g., `electron/main.cjs`, IPC handlers, or credential encryption)
- Steps to reproduce or a proof-of-concept
- Potential impact

We will acknowledge receipt within 48 hours and work with you to validate and release a fix before public disclosure.

## Contributor Security Rules

- Never commit `.env`, `.pem`, `.key`, database URLs, or API tokens.
- Keep all filesystem operations in `electron/main.cjs` guarded by `sanitizeId` and `resolveSafePath`.
