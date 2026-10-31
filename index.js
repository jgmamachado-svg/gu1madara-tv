const express = require('express');
const { addonBuilder, getRouter } = require('stremio-addon-sdk');
const db = require('./banco');

const grupos = [
  '↪ Canais - Abertos',
  '↪ Canais - Band',
  '↪ Canais - Filmes e Séries',
  '↪ Canais - Hbo',
  '↪ Canais - Infantis',
  '↪ Canais - Noticias',
  '↪ Canais - Record',
  '↪ Canais - Religiosos',
  '↪ Canais - Sbt',
  '↪ Canais - Telecine',
  '↪ Canais- Variedades',
  '↪ Documentários/Discovery',
  '↪ Globos - Centro Oeste',
  '↪ Globos - Nordeste',
  '↪ Globos - Sudeste',
  '↪ Globos - Sul',
  '↪Globos - Norte',
  '✨ Globos Principais !',
  '⚽↪ AppleTV/BandSports/Dazn',
  '⚽↪ Disney +',
  '⚽↪ Disney+/Cazé TV',
  '⚽↪ Espn',
  '⚽↪ Max/Paramount',
  '⚽↪ Premieres',
  '⚽↪ PrimeVideo/SportyNet/Xsports',
  '⚽↪ SporTV',
  '✨Combate/Nba',
  '✨⚽Jogos do Dia'
];

const PREFIXO = 'gu1madara:';
const POSTER_PADRAO = 'https://placehold.co/300x450/png?text=TV';

function obterId(id) {
  if (typeof id !== 'string' || !id.startsWith(PREFIXO)) {
    return null;
  }

  const numero = Number(id.slice(PREFIXO.length));

  return Number.isSafeInteger(numero) && numero > 0
    ? numero
    : null;
}

function criarMeta(row) {
  const id = PREFIXO + row[0];

  return {
    id,
    type: 'tv',
    name: row[1],
    poster: row[2] || POSTER_PADRAO,
    posterShape: 'landscape'
  };
}

const manifest = {
  id: 'com.gu1madara.tv',
  version: '1.0.0',
  name: 'Gu1MaDara TV',
  logo: 'https://raw.githubusercontent.com/jgmamachado-svg/gu1madara-tv/refs/heads/main/3691b3fb-b337-41f9-9780-513012a5f135.png',
  description: 'Canais de televisão ao vivo.',
  resources: ['catalog', 'meta', 'stream'],
  types: ['tv'],
  catalogs: [
    {
      type: 'tv',
      id: 'canais',
      name: 'TV ao vivo',
      extra: [
        { name: 'search', isRequired: false },
        { name: 'genre', isRequired: false, options: grupos }
      ]
    }
  ],
  idPrefixes: [PREFIXO]
};

const builder = new addonBuilder(manifest);

builder.defineCatalogHandler(async (args) => {
  try {
    const condicoes = [
      `grupo IN (${grupos.map(() => '?').join(',')})`
    ];

    const valores = [...grupos];

    if (args.extra && args.extra.genre) {
      if (!grupos.includes(args.extra.genre)) {
        return { metas: [] };
      }

      condicoes.push('grupo = ?');
      valores.push(args.extra.genre);
    }

    if (args.extra && args.extra.search) {
      condicoes.push('nome LIKE ?');
      valores.push(`%${args.extra.search}%`);
    }

    const skip = Math.max(0, Number(args.extra?.skip) || 0);

    const sql = `
      SELECT id, nome, logo
      FROM canais
      WHERE ${condicoes.join(' AND ')}
      ORDER BY grupo, nome
      LIMIT 100 OFFSET ?
    `;

    valores.push(skip);

    const resultado = await db.execute({
      sql,
      args: valores
    });

    return {
      metas: resultado.rows.map(criarMeta)
    };
  } catch (erro) {
    console.error('Erro no catálogo:', erro.message);
    return { metas: [] };
  }
});

builder.defineMetaHandler(async (args) => {
  try {
    const id = obterId(args.id);

    if (!id) return { meta: null };

    const sql = `
      SELECT id, nome, logo
      FROM canais
      WHERE id = ?
      AND grupo IN (${grupos.map(() => '?').join(',')})
      LIMIT 1
    `;

    const resultado = await db.execute({
      sql,
      args: [id, ...grupos]
    });

    if (!resultado.rows.length) {
      return { meta: null };
    }

    const row = resultado.rows[0];
    const meta = criarMeta(row);

    meta.videos = [
      {
        id: meta.id,
        title: row[1]
      }
    ];

    return { meta };
  } catch (erro) {
    console.error('Erro nos detalhes:', erro.message);
    return { meta: null };
  }
});

builder.defineStreamHandler(async (args) => {
  try {
    const id = obterId(args.id);

    if (!id) return { streams: [] };

    const sql = `
      SELECT url, nome
      FROM canais
      WHERE id = ?
      AND grupo IN (${grupos.map(() => '?').join(',')})
      LIMIT 1
    `;

    const resultado = await db.execute({
      sql,
      args: [id, ...grupos]
    });

    if (!resultado.rows.length) {
      return { streams: [] };
    }

    const row = resultado.rows[0];

    return {
      streams: [
        {
          name: row[1],
          title: row[1],
          url: row[0],
          behaviorHints: {
            notWebReady: true
          }
        }
      ]
    };
  } catch (erro) {
    console.error('Erro ao buscar transmissão:', erro.message);
    return { streams: [] };
  }
});

const app = express();
const PORT = process.env.PORT || 7100;

app.use('/', getRouter(builder.getInterface()));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Gu1MaDara TV ativo na porta ${PORT}`);
});
