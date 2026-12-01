import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { makeOrigin } from './origin.mjs';
import { makeGateway } from './gateway.mjs';

function port(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65535 || [5195, 8830, 8840].includes(value))
    throw new Error('Invalid demo loopback port: ' + name);
  return value;
}
const role = process.argv[2];
if (!['origin', 'gateway'].includes(role)) throw new Error('Usage: node serve.mjs origin|gateway');
const publicOrigin = new URL(process.env.FH_DEMO_PUBLIC_ORIGIN ?? 'https://app.foothold-project.dev');
if (publicOrigin.protocol !== 'https:' || publicOrigin.href !== publicOrigin.origin + '/')
  throw new Error('FH_DEMO_PUBLIC_ORIGIN must contain only an HTTPS origin');
const originPort = port('FH_DEMO_ORIGIN_PORT', 18811);
const gatewayPort = port('FH_DEMO_GATEWAY_PORT', 18810);
if (originPort === gatewayPort) throw new Error('Origin and gateway must use different ports');
const settings = { publicOrigin: publicOrigin.origin, originPort };
let service;
if (role === 'origin') {
  const passwordFile = process.env.FH_DEMO_PASSWORD_FILE;
  if (!passwordFile) throw new Error('FH_DEMO_PASSWORD_FILE must point to the dedicated demo password file');
  const password = (await readFile(passwordFile, 'utf8')).replace(/\r?\n$/, '');
  service = makeOrigin({ ...settings, password });
} else {
  if (!process.env.FH_DEMO_RELEASE_ROOT) throw new Error('FH_DEMO_RELEASE_ROOT is required');
  service = makeGateway({ ...settings, releaseRoot: resolve(process.env.FH_DEMO_RELEASE_ROOT) });
}
service.listen(role === 'origin' ? originPort : gatewayPort, '127.0.0.1');
