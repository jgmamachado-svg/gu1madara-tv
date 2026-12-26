// Gu1MaDara TV ao vivo — mesmo padrão de Filmes/Séries (26/12/2026):
// 3 servidores (GREEN, ATMOS, INFINITY), bases compactas sem credenciais
// em dados-local/<servidor>-canais.json ([id, nome, grupo, logo]),
// link pessoal /p/<codigo>/manifest.json por categoria:
//  Comum: só INFINITY do cliente. Plus: só ATMOS/GREEN do cliente
//  (login de grupo dividido). Prime: grupo primeiro + benefícios dos
//  demais (login compartilhado do Render). Elite Prime: login próprio
//  nos 3 servidores. Sem /p/: link geral com as fontes compartilhadas
//  das variáveis M3U_URL (GREEN), M3U_URL_ATMOS e M3U_URL_INFINITY.
// O código do link pessoal é codificação, não segredo: não compartilhar.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { addonBuilder, getRouter } = require('stremio-addon-sdk');

const PREFIXO = 'gu1madara-tv:';
const PORT = process.env.PORT || 7100;
const POSTER_PADRAO = 'https://placehold.co/300x450/png?text=TV';
const PASTA = path.join(__dirname, 'dados-local');

const SERVIDORES = {
  GREEN: { arquivo: 'green-canais.json', env: 'M3U_URL', protocol: 'http:', host: '0734.online:80' },
  ATMOS: { arquivo: 'atmos-canais.json', env: 'M3U_URL_ATMOS', protocol: 'https:', host: 'guecdn.online' },
  INFINITY: { arquivo: 'infinity-canais.json', env: 'M3U_URL_INFINITY', protocol: 'http:', host: '222infinity.com.br' }
};
const ORDEM = { ATMOS: 0, GREEN: 1, INFINITY: 2 };

function credenciaisDe(env) {
  try {
    const lista = new URL(process.env[env] || '');
    const username = lista.searchParams.get('username');
    const password = lista.searchParams.get('password');
    if (!username || !password) return null;
    const protocol = (lista.protocol === 'https:' && lista.port === '80') ? 'http:' : lista.protocol;
    return { protocol, host: lista.host, username, password };
  } catch { return null; }
}
for (const nome of Object.keys(SERVIDORES)) SERVIDORES[nome].cred = credenciaisDe(SERVIDORES[nome].env);

// ---- Link pessoal por categoria (igual Filmes/Séries) ----
const { AsyncLocalStorage } = require('node:async_hooks');
const contextoPessoal = new AsyncLocalStorage();
const NOMES = Object.keys(SERVIDORES);
function credencialValida(login, senha) {
  return !!login && !!senha && login.length <= 200 && senha.length <= 200;
}
function decodificarPessoal(codigo) {
  try {
    if (!/^[A-Za-z0-9_-]{8,4096}$/.test(String(codigo || ''))) return null;
    const dados = JSON.parse(Buffer.from(String(codigo), 'base64url').toString('utf8'));
    if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return null;
    let tierBruto = dados.tier === undefined || dados.tier === null || dados.tier === ''
      ? '' : String(dados.tier).toLowerCase().replace(/[\s_]+/g, '-');
    if (tierBruto === 'eliteprime') tierBruto = 'elite-prime';
    if (dados.logins && typeof dados.logins === 'object' && !Array.isArray(dados.logins)) {
      if (tierBruto && tierBruto !== 'elite-prime' && tierBruto !== 'prime') return null;
      const logins = {};
      for (const servidor of NOMES) {
        const entrada = dados.logins[servidor] || dados.logins[servidor.toLowerCase()];
        if (!entrada) return null;
        const login = String(Array.isArray(entrada) ? (entrada[0] ?? '')
          : (entrada.u ?? entrada.login ?? entrada.username ?? ''));
        const senha = String(Array.isArray(entrada) ? (entrada[1] ?? '')
          : (entrada.p ?? entrada.senha ?? entrada.password ?? ''));
        if (!credencialValida(login, senha)) return null;
        logins[servidor] = { login, senha };
      }
      const principalBruto = String(dados.s || '').toUpperCase();
      const servidor = NOMES.includes(principalBruto) ? principalBruto : 'ATMOS';
      return { servidor, login: logins[servidor].login, senha: logins[servidor].senha,
        tier: 'elite-prime', logins, web: dados.web === 1 || dados.web === true || dados.web === '1',
        cid: Number(dados.cid) || null };
    }
    if (Number(dados.v) === 2 || tierBruto === 'elite-prime') return null;
    const servidor = String(dados.s || '').toUpperCase();
    const login = String(dados.u || ''); const senha = String(dados.p || '');
    if (!NOMES.includes(servidor)) return null;
    if (!credencialValida(login, senha)) return null;
    let tier;
    if (!tierBruto || tierBruto === 'prime') tier = 'prime';
    else if (tierBruto === 'comum' || tierBruto === 'plus') tier = tierBruto;
    else return null;
    return { servidor, login, senha, tier, logins: { [servidor]: { login, senha } },
      web: dados.web === 1 || dados.web === true || dados.web === '1', cid: Number(dados.cid) || null };
  } catch { return null; }
}
function configPessoal() { return contextoPessoal.getStore() || null; }
function loginProprio(nomeFonte) {
  const cfg = configPessoal();
  if (!cfg) return null;
  if (cfg.logins && cfg.logins[nomeFonte]) return cfg.logins[nomeFonte];
  return cfg.servidor === nomeFonte ? { login: cfg.login, senha: cfg.senha } : null;
}
function ehSoFonte() { const cfg = configPessoal(); return !!(cfg && (cfg.tier === 'comum' || cfg.tier === 'plus')); }
// ---- Máscara web (piloto removível, 26/12/2026) ----
// Só link pessoal com web:1 (o app Addons gera só para Karol e vini
// #2 no piloto). Stream sai pelo próprio addon (HTTPS + CORS), que
// busca no servidor de origem e repassa (Range p/ filme/série,
// reescrita de segmentos p/ HLS ao vivo). Resolve http/CORS do
// navegador; NÃO converte codec (HEVC/AC3/mkv/ts continuam sem tocar
// na web). Remover = gerar link sem web:1 (proxy responde 404).
// URL do proxy é assinada com chave derivada das variáveis do Render
// (valor nunca exposto): sem assinatura válida não busca nada, então
// não vira proxy aberto.
const cryptoMascara = require('node:crypto');
const httpMascara = require('node:http');
const httpsMascara = require('node:https');
function chaveMascara() {
  const segredo = [process.env.M3U_URL, process.env.M3U_URL_ATMOS, process.env.M3U_URL_INFINITY]
    .filter(Boolean).join('|');
  return segredo ? cryptoMascara.createHash('sha256').update(segredo).digest() : null;
}
function assinarMascara(alvo) {
  const chave = chaveMascara();
  if (!chave) return '';
  return cryptoMascara.createHmac('sha256', chave).update(String(alvo)).digest('base64url').slice(0, 32);
}
function urlMascarada(urlOriginal) {
  const cfg = configPessoal();
  if (!cfg || !cfg.web || !cfg.codigo || !cfg.origem || !urlOriginal) return urlOriginal;
  let nome = 'video.mp4';
  try { nome = decodeURIComponent(new URL(urlOriginal).pathname.split('/').pop() || nome); } catch {}
  nome = nome.replace(/[^\w.\-]+/g, '_').slice(-80) || 'video.mp4';
  const u = Buffer.from(String(urlOriginal), 'utf8').toString('base64url');
  return cfg.origem + '/p/' + cfg.codigo + '/proxy/' + encodeURIComponent(nome) +
    '?u=' + u + '&s=' + assinarMascara(urlOriginal);
}
function urlProxyAssinada(cfg, alvo) {
  let nome = 'segmento.ts';
  try { nome = decodeURIComponent(new URL(alvo).pathname.split('/').pop() || nome); } catch {}
  nome = nome.replace(/[^\w.\-]+/g, '_').slice(-80) || 'segmento.ts';
  const u = Buffer.from(String(alvo), 'utf8').toString('base64url');
  return cfg.origem + '/p/' + cfg.codigo + '/proxy/' + encodeURIComponent(nome) +
    '?u=' + u + '&s=' + assinarMascara(alvo);
}
function reescreverM3u8(texto, urlFinal, cfg) {
  return texto.split(/\r?\n/).map(linha => {
    const limpa = linha.trim();
    if (!limpa) return linha;
    if (limpa.startsWith('#')) {
      return linha.replace(/URI="([^"]+)"/g, (_m, uri) => {
        try { return 'URI="' + urlProxyAssinada(cfg, new URL(uri, urlFinal).href) + '"'; }
        catch { return _m; }
      });
    }
    try { return urlProxyAssinada(cfg, new URL(limpa, urlFinal).href); } catch { return linha; }
  }).join('\n');
}
function servirMascara(req, res, cfg, resto) {
  let alvo = '';
  try {
    const consulta = new URLSearchParams(String(resto).split('?')[1] || '');
    alvo = Buffer.from(String(consulta.get('u') || ''), 'base64url').toString('utf8');
    const assinatura = String(consulta.get('s') || '');
    const esperada = assinarMascara(alvo);
    const ok = esperada && assinatura.length === esperada.length &&
      cryptoMascara.timingSafeEqual(Buffer.from(assinatura), Buffer.from(esperada));
    const url = new URL(alvo);
    if (!ok || !/^https?:$/.test(url.protocol)) throw new Error('assinatura inválida');
  } catch { return res.status(404).json({ err: 'máscara web inválida' }); }
  const buscar = (urlAtual, redirecionamentos) => {
    const lib = urlAtual.startsWith('https:') ? httpsMascara : httpMascara;
    const cabecalhos = { 'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0', Accept: '*/*' };
    if (req.headers.range) cabecalhos.Range = req.headers.range;
    const pedido = lib.get(urlAtual, { headers: cabecalhos }, resposta => {
      const status = resposta.statusCode || 502;
      if ([301, 302, 303, 307, 308].includes(status) && resposta.headers.location && redirecionamentos < 5) {
        resposta.resume();
        let proxima;
        try { proxima = new URL(resposta.headers.location, urlAtual).href; } catch { proxima = ''; }
        if (proxima) return buscar(proxima, redirecionamentos + 1);
      }
      const tipo = String(resposta.headers['content-type'] || '');
      const ehM3u8 = /mpegurl/i.test(tipo) || /\.m3u8(\?|$)/i.test(urlAtual);
      if (ehM3u8 && status >= 200 && status < 300) {
        const partes = []; let total = 0;
        resposta.on('data', parte => { total += parte.length; if (total <= 8 * 1024 * 1024) partes.push(parte); });
        resposta.on('end', () => {
          if (res.headersSent) return;
          res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' });
          res.end(req.method === 'HEAD' ? undefined
            : reescreverM3u8(Buffer.concat(partes).toString('utf8'), urlAtual, cfg));
        });
        resposta.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
        return;
      }
      const saida = {};
      for (const nome of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
        if (resposta.headers[nome]) saida[nome] = resposta.headers[nome];
      }
      if (!saida['accept-ranges']) saida['accept-ranges'] = 'bytes';
      res.writeHead(status, saida);
      if (req.method === 'HEAD') { resposta.resume(); return res.end(); }
      resposta.pipe(res);
      resposta.on('error', () => res.destroy());
    });
    pedido.setTimeout(30000, () => pedido.destroy(new Error('tempo esgotado')));
    pedido.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('origem indisponível'); });
    req.on('close', () => pedido.destroy());
  };
  buscar(alvo, 0);
}


// ---- Base mesclada de canais ----
function normalizar(valor) {
  return String(valor || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
const canais = [];
const porChave = new Map();
const contagemFontes = {};
const gruposSet = new Set();
for (const nome of NOMES) {
  const arquivo = path.join(PASTA, SERVIDORES[nome].arquivo);
  let dados = [];
  try { dados = JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { dados = []; }
  if (!Array.isArray(dados)) dados = [];
  contagemFontes[nome] = dados.length;
  for (const [id, nomeCanal, grupo, logo] of dados) {
    if (!id || !nomeCanal) continue;
    const chave = normalizar(nomeCanal);
    let canal = porChave.get(chave);
    if (!canal) {
      canal = { id: 'c' + canais.length, nome: nomeCanal, logo: logo || '', grupos: [], fontes: [] };
      porChave.set(chave, canal);
      canais.push(canal);
    }
    if (!canal.logo && logo) canal.logo = logo;
    if (grupo && !canal.grupos.some(g => g.grupo === grupo && g.fonte === nome)) {
      canal.grupos.push({ grupo, fonte: nome });
      gruposSet.add(grupo);
    }
    if (!canal.fontes.some(f => f[0] === nome && f[1] === String(id))) {
      canal.fontes.push([nome, String(id), nomeCanal === canal.nome ? '' : nomeCanal, logo || '']);
    }
  }
}
const GRUPOS = [...gruposSet].sort((a, b) => a.localeCompare(b, 'pt-BR'));
const GRUPOS_POR_SERVIDOR = {};
for (const nome of NOMES) {
  const set = new Set();
  for (const canal of canais) for (const g of canal.grupos) if (g.fonte === nome) set.add(g.grupo);
  GRUPOS_POR_SERVIDOR[nome] = [...set].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}
function catalogoServidor(nome) {
  return { type: 'tv', id: 'canais-' + nome.toLowerCase(), name: 'TV ao vivo • ' + nome,
    extra: [{ name: 'search', isRequired: false },
      { name: 'genre', isRequired: false, options: GRUPOS_POR_SERVIDOR[nome] },
      { name: 'skip', isRequired: false }] };
}
const porId = new Map(canais.map(c => [c.id, c]));
console.log('Canais mesclados:', canais.length, contagemFontes, 'grupos:', GRUPOS.length);

function fontesVisiveis(canal) {
  // Só fonte jogável: Prime/geral sem variáveis M3U_URL* no Render não
  // gera URL de benefício, então canal só GREEN/INFINITY não aparece
  // como se tocasse (26/12: só ATMOS reproduzia). Com as variáveis
  // coladas, os benefícios voltam sozinhos ao catálogo.
  const jogaveis = canal.fontes.filter(f => credParaFonte(f[0]));
  if (!ehSoFonte()) return jogaveis;
  const cfg = configPessoal();
  return jogaveis.filter(f => f[0] === cfg.servidor);
}
function ordenarFontes(fontes) {
  const cfg = configPessoal();
  if (!cfg) return [...fontes].sort((a, b) => (ORDEM[a[0]] ?? 9) - (ORDEM[b[0]] ?? 9));
  if (cfg.tier === 'elite-prime') {
    return [...fontes].sort((a, b) => (ORDEM[a[0]] ?? 9) - (ORDEM[b[0]] ?? 9));
  }
  return [...fontes].sort((a, b) => (b[0] === cfg.servidor) - (a[0] === cfg.servidor));
}
function credParaFonte(nomeFonte) {
  const servidor = SERVIDORES[nomeFonte];
  const proprio = loginProprio(nomeFonte);
  if (proprio) {
    return { protocol: servidor.protocol,
      host: (servidor.cred && servidor.cred.host) || servidor.host,
      username: proprio.login, password: proprio.senha };
  }
  // Benefício compartilhado (Prime) e link geral: login do Render.
  return servidor.cred;
}
function urlStream(nomeFonte, id) {
  const cred = credParaFonte(nomeFonte);
  if (!cred) return null;
  return cred.protocol + '//' + cred.host + '/live/' +
    encodeURIComponent(cred.username) + '/' +
    encodeURIComponent(cred.password) + '/' + id + '.m3u8';
}
// Variantes de formato por servidor (26/12: ATMOS https .m3u8 toca;
// GREEN/INFINITY em http .m3u8 não tocavam no TUVORA/Nuvio).
// GREEN aceita TLS no host, então https .m3u8 primeiro; INFINITY não
// aceita https, vai .ts (formato ao vivo clássico do Xtream) e depois
// .m3u8. José testa e a que tocar vira a única depois.
function variantesStream(nomeFonte, id) {
  const cred = credParaFonte(nomeFonte);
  if (!cred) return [];
  const caminho = '/live/' + encodeURIComponent(cred.username) + '/' +
    encodeURIComponent(cred.password) + '/' + id;
  const hostname = String(cred.host).split(':')[0];
  const variantes = [];
  if (nomeFonte === 'GREEN') {
    variantes.push({ rotulo: 'HLS seguro', ext: 'm3u8', url: 'https://' + hostname + caminho + '.m3u8' });
    variantes.push({ rotulo: 'TS', ext: 'ts', url: 'http://' + cred.host + caminho + '.ts' });
    variantes.push({ rotulo: 'HLS', ext: 'm3u8', url: 'http://' + cred.host + caminho + '.m3u8' });
  } else if (nomeFonte === 'INFINITY') {
    variantes.push({ rotulo: 'TS', ext: 'ts', url: 'http://' + cred.host + caminho + '.ts' });
    variantes.push({ rotulo: 'HLS', ext: 'm3u8', url: 'http://' + cred.host + caminho + '.m3u8' });
  } else {
    variantes.push({ rotulo: 'HLS', ext: 'm3u8', url: urlStream(nomeFonte, id) });
  }
  return variantes.filter((v, i) => variantes.findIndex(o => o.url === v.url) === i);
}

const manifest = {
  id: 'com.gu1madara.tv',
  version: '2.1.0',
  name: 'Gu1MaDara TV',
  logo: 'https://raw.githubusercontent.com/jgmamachado-svg/gu1madara-tv/refs/heads/main/3691b3fb-b337-41f9-9780-513012a5f135.png',
  description: 'Canais de televisão ao vivo Gu1MaDara, nos servidores GREEN, ATMOS e INFINITY.',
  resources: ['catalog', 'meta', 'stream'],
  types: ['tv'],
  catalogs: [catalogoServidor('ATMOS'), catalogoServidor('GREEN'), catalogoServidor('INFINITY')],
  idPrefixes: [PREFIXO],
  behaviorHints: { configurable: false, configurationRequired: false }
};

function criarMeta(canal) {
  const fontePropria = ehSoFonte() ? fontesVisiveis(canal)[0] : null;
  return {
    id: PREFIXO + canal.id,
    type: 'tv',
    name: (fontePropria && fontePropria[2]) || canal.nome,
    poster: (fontePropria && fontePropria[3]) || canal.logo || POSTER_PADRAO,
    posterShape: 'landscape',
    genres: [...new Set(canal.grupos
      .filter(g => !ehSoFonte() || g.fonte === configPessoal().servidor)
      .map(g => g.grupo))]
  };
}

const builder = new addonBuilder(manifest);

builder.defineCatalogHandler(async (args) => {
  try {
    const extra = args.extra || {};
    const busca = extra.search ? normalizar(extra.search).replace(/ /g, '') : '';
    const skip = Math.max(0, Number(extra.skip) || 0);
    const servidorCatalogo = String(args.id || '').replace('canais-', '').toUpperCase();
    const lista = [];
    for (const canal of canais) {
      if (!fontesVisiveis(canal).some(f => f[0] === servidorCatalogo)) continue;
      if (extra.genre) {
        const ok = canal.grupos.some(g => g.grupo === extra.genre && g.fonte === servidorCatalogo &&
          (!ehSoFonte() || g.fonte === configPessoal().servidor));
        if (!ok) continue;
      }
      if (busca && !normalizar(canal.nome).replace(/ /g, '').includes(busca) &&
          !canal.fontes.some(f => f[2] && normalizar(f[2]).replace(/ /g, '').includes(busca))) continue;
      lista.push(canal);
    }
    lista.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    return { metas: lista.slice(skip, skip + 100).map(criarMeta) };
  } catch (erro) {
    console.error('Erro no catálogo:', erro.message);
    return { metas: [] };
  }
});

builder.defineMetaHandler(async (args) => {
  try {
    if (!String(args.id || '').startsWith(PREFIXO)) return { meta: null };
    const canal = porId.get(String(args.id).slice(PREFIXO.length));
    if (!canal || !fontesVisiveis(canal).length) return { meta: null };
    const meta = criarMeta(canal);
    meta.videos = [{ id: meta.id, title: meta.name }];
    return { meta };
  } catch (erro) {
    console.error('Erro nos detalhes:', erro.message);
    return { meta: null };
  }
});

builder.defineStreamHandler(async (args) => {
  try {
    if (!String(args.id || '').startsWith(PREFIXO)) return { streams: [] };
    const canal = porId.get(String(args.id).slice(PREFIXO.length));
    if (!canal) return { streams: [] };
    const streams = [];
    for (const fonte of ordenarFontes(fontesVisiveis(canal))) {
      const rotulo = fonte[0] + (loginProprio(fonte[0]) ? ' • sua fonte' : '');
      for (const variante of variantesStream(fonte[0], fonte[1])) {
        streams.push({
          name: 'Gu1MaDara TV',
          title: rotulo + ' • ' + variante.rotulo + ((configPessoal() || {}).web ? ' • Web' : '') + '\n' + (fonte[2] || canal.nome),
          url: urlMascarada(variante.url),
          behaviorHints: { notWebReady: false, filename: (fonte[2] || canal.nome) + '.' + variante.ext }
        });
      }
    }
    return { streams };
  } catch (erro) {
    console.error('Erro ao buscar transmissão:', erro.message);
    return { streams: [] };
  }
});

const app = express();
// CORS em tudo (inclusive /p/.../manifest.json): Nuvio web bloqueia sem.
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.set('Access-Control-Allow-Headers', '*');
  res.set('Access-Control-Expose-Headers', '*');
  res.set('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok', addon: 'Gu1MaDara TV', versao: manifest.version,
    totalCanais: canais.length, fontes: contagemFontes, grupos: GRUPOS.length,
    compartilhado: Object.fromEntries(NOMES.map(n => [n, !!SERVIDORES[n].cred])),
    modosPessoais: ['comum', 'plus', 'prime', 'elite-prime'], mascaraWeb: 'piloto-link-web:1',
    definicaoCategorias: 'comum=so-INFINITY-do-cliente, plus=so-ATMOS/GREEN-do-cliente-sem-bonus, prime=grupo+beneficios, elite-prime=3-logins-proprios-sem-bonus, legado/prime-antigo=prime, plus/comum-antigos=so-fonte',
    memoriaMB: Math.round(process.memoryUsage().rss / 1048576)
  });
});

app.use((req, res, next) => {
  const m = req.url.match(/^\/p\/([A-Za-z0-9_-]+)(\/.*)?$/);
  if (!m) return next();
  const cfg = decodificarPessoal(m[1]);
  if (!cfg) return res.status(404).json({ err: 'link pessoal inválido' });
  cfg.codigo = m[1];
  cfg.origem = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim() +
    '://' + String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const resto = m[2] || '/manifest.json';
  if (resto.startsWith('/proxy/') || resto.startsWith('/proxy?')) {
    if (!cfg.web) return res.status(404).json({ err: 'máscara web desligada' });
    return servirMascara(req, res, cfg, resto);
  }
  if (resto === '/manifest.json' || resto.startsWith('/manifest.json?')) {
    const rotuloTier = cfg.tier === 'comum' ? 'Comum'
      : cfg.tier === 'plus' ? 'Plus'
      : cfg.tier === 'elite-prime' ? 'Elite Prime' : 'Prime';
    const servidoresCatalogo = cfg.tier === 'comum' || cfg.tier === 'plus' ? [cfg.servidor] : ['ATMOS', 'GREEN', 'INFINITY'];
    return res.json({ ...manifest, catalogs: servidoresCatalogo.map(catalogoServidor), id: manifest.id + '.pessoal', name: manifest.name + ' • ' + rotuloTier + (cfg.web ? ' • Web' : ''),
      description: cfg.tier === 'elite-prime'
        ? 'Canais ao vivo Gu1MaDara Elite Prime: fontes próprias ATMOS, GREEN e INFINITY, com seus logins nos três servidores, sem bônus compartilhado.'
        : cfg.tier === 'prime'
          ? manifest.description + ' Fonte ' + cfg.servidor + ' primeiro, com seu login, e as demais como benefícios.'
          : 'Canais ao vivo Gu1MaDara ' + rotuloTier + ': somente a fonte ' + cfg.servidor + ', com seu login.' });
  }
  req.url = resto;
  contextoPessoal.run(cfg, () => next());
});
app.use('/', getRouter(builder.getInterface()));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Gu1MaDara TV v${manifest.version} ativo na porta ${PORT}`);
});
