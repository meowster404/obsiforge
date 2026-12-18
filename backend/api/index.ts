/**
 * Vercel entry point. All routes (/api/health, /api/auth/login, ...) land here and are
 * handled by the shared router in ../src/index.ts. Secrets come from Vercel
 * environment variables (DATABASE_URL, JWT_SECRET).
 */
import worker from '../src/index.js';

export default {
  fetch(req: Request): Promise<Response> {
    return worker.fetch(req, {
      DATABASE_URL: process.env.DATABASE_URL || '',
      JWT_SECRET: process.env.JWT_SECRET || ''
    });
  }
};
