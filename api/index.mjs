import { waitUntil } from '@vercel/functions';
import { createPgDb } from '../lib/db.mjs';
import { createApp } from '../lib/app.mjs';

let handler = null;

function getHandler() {
  if (!handler) {
    const db = createPgDb(process.env.DATABASE_URL);
    handler = createApp({ db, env: process.env, waitUntil });
  }
  return handler;
}

export default async function vercelHandler(req, res) {
  return getHandler()(req, res);
}
