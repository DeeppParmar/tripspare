import path from 'node:path';
import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname, '..'),
  outputFileTracingIncludes: {
    '/api/\\[\\[\\.\\.\\.route\\]\\]': [
      '../backend/dist/**/*',
      '../backend/node_modules/**/*',
      '../db/migrations/**/*',
      '../docs/openapi.yaml',
    ],
  },
  serverExternalPackages: ['@electric-sql/pglite', 'pg', 'pino', 'yaml', 'express', 'helmet'],
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },
};

export default nextConfig;
