// Cartão fidelidade digital (web + Carteira do Google). Rodar: npm start
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { criarGoogleWallet } from './google-wallet.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(RAIZ);

const config = JSON.parse(readFileSync(existsSync('config.json') ? 'config.json' : 'config.example.json', 'utf8'));
const loja = config.loja;
const google = criarGoogleWallet(config);
const PORTA = Number(process.env.PORT) || config.porta;

// ---------- "Banco" em arquivo JSON ----------
const ARQ_DB = join('dados', 'cartoes.json');
mkdirSync('dados', { recursive: true });
const db = existsSync(ARQ_DB) ? JSON.parse(readFileSync(ARQ_DB, 'utf8')) : { cartoes: {}, historico: [] };
function salvarDb() {
  writeFileSync(ARQ_DB + '.tmp', JSON.stringify(db, null, 2));
  renameSync(ARQ_DB + '.tmp', ARQ_DB);
}

const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O/1/I para não confundir no balcão
function novoId() {
  let id;
  do id = Array.from({ length: 6 }, () => ALFABETO[randomInt(ALFABETO.length)]).join('');
  while (db.cartoes[id]);
  return id;
}
const soDigitos = (s) => String(s || '').replace(/\D/g, '');

function publico(c) {
  return { id: c.id, nome: c.nome, carimbos: c.carimbos, resgates: c.resgates, meta: loja.meta, premioLiberado: c.carimbos >= loja.meta };
}

function registrar(cartao, acao) {
  db.historico.push({ em: new Date().toISOString(), cartao: cartao.id, acao, carimbos: cartao.carimbos });
  salvarDb();
}

// Sincroniza com o Google em segundo plano: o balcão não espera a API.
function sincronizar(cartao, notificacao) {
  if (!google.ativo) return;
  google
    .atualizar(cartao)
    .then(async (r) => {
      if (r === 'atualizado' && notificacao) await google.notificar(cartao, ...notificacao);
      console.log(`[google] ${cartao.id}: ${r}`);
    })
    .catch((e) => console.error(`[google] ${cartao.id}:`, e.message));
}

// ---------- HTTP ----------
function responder(res, status, corpo, tipo = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': tipo, 'cache-control': 'no-store' });
  res.end(typeof corpo === 'string' ? corpo : JSON.stringify(corpo));
}

async function lerJson(req) {
  let s = '';
  for await (const parte of req) {
    s += parte;
    if (s.length > 10_000) throw new Error('corpo grande demais');
  }
  return s ? JSON.parse(s) : {};
}

function pinOk(req) {
  const a = Buffer.from(String(req.headers['x-pin'] || ''));
  const b = Buffer.from(String(config.pinPainel));
  return a.length === b.length && timingSafeEqual(a, b);
}

function pagina(nome) {
  const html = readFileSync(join('paginas', nome), 'utf8');
  return html
    .replaceAll('{{LOJA}}', esc(loja.nome))
    .replaceAll('{{PROGRAMA}}', esc(loja.programa))
    .replaceAll('{{PREMIO}}', esc(loja.premio))
    .replaceAll('{{META}}', String(loja.meta))
    .replaceAll('{{COR}}', esc(loja.cor));
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function rotear(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  const m = req.method;

  // Páginas
  if (m === 'GET' && p === '/') return responder(res, 200, pagina('cadastro.html'), 'text/html; charset=utf-8');
  if (m === 'GET' && /^\/c\/[A-Z0-9]{6}$/.test(p)) return responder(res, 200, pagina('cartao.html'), 'text/html; charset=utf-8');
  if (m === 'GET' && p === '/painel') return responder(res, 200, pagina('painel.html'), 'text/html; charset=utf-8');
  if (m === 'GET' && p === '/balcao') return responder(res, 200, pagina('balcao.html'), 'text/html; charset=utf-8');

  // API pública
  if (m === 'POST' && p === '/api/cartoes') {
    const { nome, whatsapp } = await lerJson(req);
    const tel = soDigitos(whatsapp);
    const nomeLimpo = String(nome || '').trim().slice(0, 60);
    if (nomeLimpo.length < 2 || tel.length < 10 || tel.length > 13) return responder(res, 400, { erro: 'Informe nome e WhatsApp com DDD.' });
    const existente = Object.values(db.cartoes).find((c) => c.whatsapp === tel);
    if (existente) return responder(res, 200, { id: existente.id, jaExistia: true });
    const cartao = { id: novoId(), nome: nomeLimpo, whatsapp: tel, carimbos: 0, resgates: 0, criadoEm: new Date().toISOString() };
    db.cartoes[cartao.id] = cartao;
    registrar(cartao, 'cadastro');
    return responder(res, 201, { id: cartao.id });
  }

  let r;
  if (m === 'GET' && (r = p.match(/^\/api\/cartoes\/([A-Z0-9]{6})$/))) {
    const c = db.cartoes[r[1]];
    if (!c) return responder(res, 404, { erro: 'Cartão não encontrado.' });
    const origem = `${url.protocol}//${url.host}`;
    return responder(res, 200, { ...publico(c), loja: { nome: loja.nome, premio: loja.premio, cor: loja.cor }, linkGoogle: google.ativo ? google.linkSalvar(c, origem) : null });
  }

  // API do painel (PIN no cabeçalho x-pin)
  if (p.startsWith('/api/painel/')) {
    if (!pinOk(req)) return responder(res, 401, { erro: 'PIN inválido.' });
    const acao = p.slice('/api/painel/'.length);

    if (m === 'GET' && acao === 'resumo') {
      const lista = Object.values(db.cartoes).sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
      const hoje = new Date().toISOString().slice(0, 10);
      return responder(res, 200, {
        google: google.ativo ? 'ativo' : `modo web (${google.motivo})`,
        totais: {
          clientes: lista.length,
          carimbosHoje: db.historico.filter((h) => h.acao === 'carimbo' && h.em.startsWith(hoje)).length,
          premiosResgatados: lista.reduce((s, c) => s + c.resgates, 0),
        },
        cartoes: lista.map((c) => ({ ...publico(c), whatsapp: c.whatsapp })),
      });
    }

    if (m === 'POST' && ['carimbar', 'desfazer', 'resgatar'].includes(acao)) {
      const { codigo } = await lerJson(req);
      const id = String(codigo || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(-6);
      const c = db.cartoes[id];
      if (!c) return responder(res, 404, { erro: `Cartão ${id || '?'} não encontrado.` });

      if (acao === 'carimbar') {
        if (c.carimbos >= loja.meta) return responder(res, 409, { erro: 'Cartão completo: resgate o prêmio antes de carimbar de novo.', cartao: publico(c) });
        c.carimbos++;
        registrar(c, 'carimbo');
        const faltam = loja.meta - c.carimbos;
        sincronizar(c, faltam === 0 ? ['Prêmio liberado! 🎉', `Você completou o cartão. Venha buscar ${loja.premio}.`] : faltam === 2 ? ['Faltam só 2!', `Mais 2 carimbos e você ganha ${loja.premio}.`] : null);
      } else if (acao === 'desfazer') {
        if (c.carimbos === 0) return responder(res, 409, { erro: 'Não há carimbo para desfazer.', cartao: publico(c) });
        c.carimbos--;
        registrar(c, 'desfazer');
        sincronizar(c);
      } else {
        if (c.carimbos < loja.meta) return responder(res, 409, { erro: `Faltam ${loja.meta - c.carimbos} carimbos para o prêmio.`, cartao: publico(c) });
        c.carimbos = 0;
        c.resgates++;
        registrar(c, 'resgate');
        sincronizar(c);
      }
      return responder(res, 200, { cartao: publico(c) });
    }
  }

  responder(res, 404, { erro: 'Não encontrado.' });
}

const servidor = createServer((req, res) =>
  rotear(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) responder(res, 400, { erro: 'Requisição inválida.' });
  }),
);

servidor.listen(PORTA, async () => {
  console.log(`Fidelidade rodando em http://localhost:${PORTA}`);
  console.log(`  cadastro: /   painel: /painel (PIN ${config.pinPainel === '1234' ? '1234 — troque no config.json' : 'definido'})   QR do balcão: /balcao`);
  if (!google.ativo) return console.log(`  Carteira do Google: desligada — ${google.motivo}. Funcionando só com cartão web.`);
  try {
    console.log(`  Carteira do Google: classe ${google.classId} ${await google.garantirClasse()}`);
  } catch (e) {
    console.error('  Carteira do Google: erro ao preparar a classe —', e.message);
  }
});
