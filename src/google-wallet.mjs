// Integração com a API da Carteira do Google (cartão fidelidade / loyalty).
// Sem dependências: assina os JWT (RS256) com node:crypto.
import { createSign } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';

const API = 'https://walletobjects.googleapis.com/walletobjects/v1';
const ESCOPO = 'https://www.googleapis.com/auth/wallet_object.issuer';

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

function assinarJwt(claims, chavePrivada) {
  const cabecalho = b64url({ alg: 'RS256', typ: 'JWT' });
  const corpo = b64url(claims);
  const assinatura = createSign('RSA-SHA256').update(`${cabecalho}.${corpo}`).sign(chavePrivada).toString('base64url');
  return `${cabecalho}.${corpo}.${assinatura}`;
}

export function criarGoogleWallet(config) {
  const g = config.google || {};
  if (!g.issuerId || !g.arquivoChave || !existsSync(g.arquivoChave)) {
    return { ativo: false, motivo: !g.issuerId ? 'issuerId vazio no config.json' : `chave não encontrada (${g.arquivoChave})` };
  }
  const chave = JSON.parse(readFileSync(g.arquivoChave, 'utf8'));
  const loja = config.loja;
  const classId = `${g.issuerId}.${g.classeSufixo || 'fidelidade_v1'}`;
  const objetoId = (cartaoId) => `${g.issuerId}.cartao_${cartaoId}`;

  let token = null;
  let tokenExpira = 0;
  async function accessToken() {
    const agora = Math.floor(Date.now() / 1000);
    if (token && agora < tokenExpira - 60) return token;
    const assertion = assinarJwt(
      { iss: chave.client_email, scope: ESCOPO, aud: 'https://oauth2.googleapis.com/token', iat: agora, exp: agora + 3600 },
      chave.private_key,
    );
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`OAuth Google: ${JSON.stringify(j)}`);
    token = j.access_token;
    tokenExpira = agora + j.expires_in;
    return token;
  }

  async function api(metodo, caminho, corpo) {
    const r = await fetch(API + caminho, {
      method: metodo,
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await r.text();
    return { status: r.status, ok: r.ok, corpo: texto ? JSON.parse(texto) : null };
  }

  function classe() {
    return {
      id: classId,
      issuerName: loja.nome,
      programName: loja.programa,
      programLogo: { sourceUri: { uri: loja.logoUrl }, contentDescription: { defaultValue: { language: 'pt-BR', value: loja.nome } } },
      hexBackgroundColor: loja.cor,
      reviewStatus: 'UNDER_REVIEW',
      localizedIssuerName: { defaultValue: { language: 'pt-BR', value: loja.nome } },
    };
  }

  function objeto(cartao) {
    const completo = cartao.carimbos >= loja.meta;
    return {
      id: objetoId(cartao.id),
      classId,
      state: 'ACTIVE',
      accountId: cartao.id,
      accountName: cartao.nome,
      barcode: { type: 'QR_CODE', value: cartao.id, alternateText: cartao.id },
      loyaltyPoints: { label: 'Carimbos', balance: { string: `${cartao.carimbos}/${loja.meta}` } },
      secondaryLoyaltyPoints: { label: 'Prêmios usados', balance: { int: cartao.resgates } },
      textModulesData: [
        {
          id: 'premio',
          header: completo ? 'PRÊMIO LIBERADO 🎉' : 'Prêmio',
          body: completo ? `Mostre este cartão no balcão e ganhe ${loja.premio}.` : `Junte ${loja.meta} carimbos e ganhe ${loja.premio}.`,
        },
      ],
    };
  }

  return {
    ativo: true,
    classId,

    // Cria (ou atualiza) a classe do programa. Rodar ao subir o servidor.
    async garantirClasse() {
      const r = await api('POST', '/loyaltyClass', classe());
      if (r.ok) return 'criada';
      if (r.status === 409) {
        const p = await api('PATCH', `/loyaltyClass/${classId}`, classe());
        if (!p.ok) throw new Error(`Atualizar classe: ${JSON.stringify(p.corpo)}`);
        return 'atualizada';
      }
      throw new Error(`Criar classe: ${JSON.stringify(r.corpo)}`);
    },

    // Link "Adicionar à Carteira do Google" (JWT assinado com o objeto embutido).
    linkSalvar(cartao, origem) {
      const jwt = assinarJwt(
        {
          iss: chave.client_email,
          aud: 'google',
          typ: 'savetowallet',
          iat: Math.floor(Date.now() / 1000),
          origins: origem ? [origem] : [],
          payload: { loyaltyObjects: [objeto(cartao)] },
        },
        chave.private_key,
      );
      return `https://pay.google.com/gp/v/save/${jwt}`;
    },

    // Atualiza o cartão no celular do cliente. 404 = o cliente ainda não salvou: ignora.
    async atualizar(cartao) {
      const r = await api('PATCH', `/loyaltyObject/${objetoId(cartao.id)}`, objeto(cartao));
      if (r.status === 404) return 'nao-salvo';
      if (!r.ok) throw new Error(`Atualizar cartão: ${JSON.stringify(r.corpo)}`);
      return 'atualizado';
    },

    // Mensagem com notificação no celular (o Google limita a quantidade por dia).
    async notificar(cartao, titulo, texto) {
      const r = await api('POST', `/loyaltyObject/${objetoId(cartao.id)}/addMessage`, {
        message: { id: `m${Date.now()}`, header: titulo, body: texto, messageType: 'TEXT_AND_NOTIFY' },
      });
      return r.ok ? 'notificado' : `falhou (${r.status})`;
    },
  };
}
