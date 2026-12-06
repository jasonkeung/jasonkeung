import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Data } from '../shared/domain.js';
import { HttpError } from './http-error.js';

export function json(response: ServerResponse, value: unknown, statusCode = 200) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

const objectSchema = z.record(z.string(), z.unknown());

export function object(value: unknown): Data {
  const result = objectSchema.safeParse(value);
  if (!result.success) throw new HttpError(400, 'Expected a JSON object.');
  return result.data;
}

export async function readJson(request: IncomingMessage, maxKiB = 64, optional = false) {
  const chunks: Buffer[] = [];
  let size = 0;
  let oversized = false;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxKiB * 1024) oversized = true;
    if (!oversized) chunks.push(chunk);
  }
  if (oversized) throw new HttpError(413, `Request body exceeds ${maxKiB} KiB.`);
  if (!size && optional) return {};
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
  return value;
}

export async function body(request: IncomingMessage, maxKiB = 64, optional = false) {
  return object(await readJson(request, maxKiB, optional));
}

export function textField(data: Data, key: string, { allowEmpty = false, max = 50000 } = {}) {
  const value = data[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.includes('\0') || value.length > max || (!allowEmpty && !value.trim())) {
    throw new HttpError(400, `Invalid ${key}.`);
  }
  return allowEmpty ? value : value.trim();
}

export function required(data: Data, key: string, max?: number) {
  const value = textField(data, key, { max });
  if (value === undefined) throw new HttpError(400, `${key} is required.`);
  return value;
}

export function choice<T extends string>(data: Data, key: string, values: readonly T[]): T | undefined {
  if (data[key] === undefined) return undefined;
  const value = values.find(option => option === data[key]);
  if (value === undefined) throw new HttpError(400, `Invalid ${key}.`);
  return value;
}

