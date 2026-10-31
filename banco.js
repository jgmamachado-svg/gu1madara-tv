require('dotenv').config();

const { createClient } = require('@tursodatabase/serverless/compat');

if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
  throw new Error('Configurações do Turso não encontradas no .env');
}

const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN
});

module.exports = db;
