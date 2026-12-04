import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

type ExpressHandler = (req: unknown, res: unknown, next: (e?: unknown) => void) => void;
let cachedApp: ExpressHandler | null = null;

function resolveBackendAppPath(): string {
  const candidates = [
    path.resolve(process.cwd(), '..', 'backend', 'dist', 'app.js'),
    path.resolve(process.cwd(), 'backend', 'dist', 'app.js'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Unable to locate backend/dist/app.js from ${process.cwd()}`);
}

async function getExpressApp(): Promise<ExpressHandler> {
  if (!cachedApp) {
    const appFile = resolveBackendAppPath();
    const mod = await import(/* webpackIgnore: true */ pathToFileURL(appFile).href);
    cachedApp = mod.createApp() as ExpressHandler;
  }
  return cachedApp;
}

async function invokeExpress(app: ExpressHandler, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const fullPath = `${url.pathname}${url.search}`;
  const rawBody =
    request.method === 'GET' || request.method === 'HEAD' ? undefined : Buffer.from(await request.arrayBuffer());

  return new Promise<Response>((resolve, reject) => {
    const reqStream = Readable.from(rawBody && rawBody.length > 0 ? [rawBody] : []) as Readable & {
      url: string;
      originalUrl: string;
      method: string;
      headers: Record<string, string>;
      socket: { remoteAddress: string };
      connection: { remoteAddress: string };
      ip: string;
    };

    const headersObj: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headersObj[key.toLowerCase()] = value;
    });
    if (rawBody && !headersObj['content-length']) {
      headersObj['content-length'] = String(rawBody.length);
    }
    reqStream.url = fullPath;
    reqStream.originalUrl = fullPath;
    reqStream.method = request.method;
    reqStream.headers = headersObj;
    reqStream.socket = { remoteAddress: headersObj['x-forwarded-for'] ?? '127.0.0.1' };
    reqStream.connection = reqStream.socket;
    reqStream.ip = reqStream.socket.remoteAddress;

    const resHeaders = new Map<string, string | string[]>();
    const chunks: Buffer[] = [];
    const resEmitter = new EventEmitter() as EventEmitter & {
      statusCode: number;
      statusMessage: string;
      headersSent: boolean;
      locals: Record<string, unknown>;
      setHeader: (name: string, val: string | string[]) => void;
      getHeader: (name: string) => string | string[] | undefined;
      getHeaders: () => Record<string, string | string[]>;
      hasHeader: (name: string) => boolean;
      removeHeader: (name: string) => void;
      writeHead: (code: number, headers?: Record<string, string | string[]>) => unknown;
      write: (chunk: Buffer | string) => boolean;
      end: (chunk?: Buffer | string) => void;
    };

    resEmitter.statusCode = 200;
    resEmitter.statusMessage = 'OK';
    resEmitter.headersSent = false;
    resEmitter.locals = {};

    resEmitter.setHeader = (name, val) => {
      resHeaders.set(name.toLowerCase(), val);
    };
    resEmitter.getHeader = (name) => resHeaders.get(name.toLowerCase());
    resEmitter.getHeaders = () => Object.fromEntries(resHeaders.entries());
    resEmitter.hasHeader = (name) => resHeaders.has(name.toLowerCase());
    resEmitter.removeHeader = (name) => {
      resHeaders.delete(name.toLowerCase());
    };
    resEmitter.writeHead = (code, headers) => {
      resEmitter.statusCode = code;
      if (headers) {
        for (const [k, v] of Object.entries(headers)) resHeaders.set(k.toLowerCase(), v);
      }
      resEmitter.headersSent = true;
      return resEmitter;
    };
    resEmitter.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };
    resEmitter.end = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      resEmitter.headersSent = true;
      resEmitter.emit('finish');

      const outHeaders = new Headers();
      for (const [k, v] of resHeaders.entries()) {
        if (Array.isArray(v)) {
          for (const item of v) outHeaders.append(k, item);
        } else {
          outHeaders.set(k, String(v));
        }
      }
      resolve(
        new Response(Buffer.concat(chunks), {
          status: resEmitter.statusCode,
          headers: outHeaders,
        })
      );
    };

    app(reqStream, resEmitter, (err) => {
      if (err) reject(err);
    });
  });
}

async function handle(request: Request): Promise<Response> {
  const backendUrl = process.env.BACKEND_URL;
  if (backendUrl) {
    const url = new URL(request.url);
    const target = `${backendUrl.replace(/\/$/, '')}${url.pathname}${url.search}`;
    const headers = new Headers(request.headers);
    headers.delete('host');
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
    const proxied = await fetch(target, { method: request.method, headers, body });
    return new Response(proxied.body, { status: proxied.status, headers: proxied.headers });
  }

  const app = await getExpressApp();
  return invokeExpress(app, request);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
