# Fidelidade Wallet

Cartão fidelidade digital para comércio local: o cliente lê um QR code no balcão, se cadastra com nome e WhatsApp e recebe um cartão de carimbos que fica num link e, opcionalmente, na **Carteira do Google**, atualizando sozinho a cada visita.

Feito em **Node.js puro, sem nenhuma dependência**.

<p align="center">
  <img src="docs/cadastro.png" alt="Tela de cadastro do cliente" width="240">
  <img src="docs/cartao.png" alt="Cartão do cliente com carimbos e QR code" width="240">
</p>
<p align="center">
  <img src="docs/painel.png" alt="Painel do balcão com totais e lista de clientes" width="500">
</p>

## Como funciona

1. A loja imprime a placa com o QR code (`/balcao`) e deixa no balcão.
2. O cliente lê o QR, informa nome e WhatsApp e recebe o cartão (`/c/CÓDIGO`).
3. A cada visita, o atendente dá +1 carimbo no painel (`/painel`), digitando o código ou lendo o QR com a câmera.
4. Ao completar a meta, o prêmio é liberado e o atendente registra a entrega.
5. Com a Carteira do Google ativa, o cartão no celular do cliente é atualizado e ele recebe uma notificação quando faltam 2 carimbos e quando completa.

## Destaques técnicos

- **Zero dependências:** servidor HTTP com `node:http` e roteamento próprio.
- **Integração com a Google Wallet API** sem SDK: os JWT (RS256) são assinados direto com `node:crypto`, tanto para o OAuth da conta de serviço quanto para o link "Adicionar à Carteira".
- **Cache do access token** com renovação antes de expirar.
- **Sincronização assíncrona:** o balcão responde na hora e a atualização na Carteira do Google roda em segundo plano.
- **Painel protegido por PIN**, comparado com `timingSafeEqual` para evitar ataque de tempo.
- **Gravação atômica** dos dados (arquivo temporário + `rename`), com histórico de cada carimbo.
- **Códigos sem caracteres ambíguos** (sem 0/O e 1/I), fáceis de ditar no balcão.
- **Leitura de QR pela câmera** com a `BarcodeDetector` API do navegador, sem biblioteca.
- **Saída escapada** em todo HTML gerado no servidor e `textContent` no cliente, contra XSS.

## Rodando localmente

Requer Node.js 20 ou mais novo.

```bash
cp config.example.json config.json   # nome da loja, cor, prêmio, meta e PIN
npm start                            # http://localhost:8790
```

Para desenvolvimento com recarga automática: `npm run dev`. A porta pode ser trocada com `PORT=3000 npm start`.

| Rota      | Para quê                                                        |
|-----------|-----------------------------------------------------------------|
| `/`       | Cadastro do cliente (para onde o QR do balcão aponta)           |
| `/c/CODE` | Cartão do cliente: carimbos, QR e botão da Carteira do Google   |
| `/painel` | Balcão: +1 carimbo, desfazer, entregar prêmio (PIN padrão `1234`) |
| `/balcao` | Placa com QR code para imprimir                                 |

Sem a Carteira do Google configurada, tudo funciona com o cartão web.

## Estrutura

```
├── src/
│   ├── server.mjs          # servidor HTTP, rotas, API e "banco" em JSON
│   └── google-wallet.mjs   # integração com a Google Wallet API (JWT, OAuth, classe e objetos)
├── paginas/                # HTML de cada tela (cadastro, cartão, painel, balcão)
├── docs/                   # imagens do README
├── config.example.json     # modelo de configuração
└── dados/                  # criado ao rodar; fica fora do git
```

## Ligando a Carteira do Google (grátis)

1. **Google Cloud:** criar um projeto, ativar a **Google Wallet API**, criar uma **conta de serviço** e gerar uma chave JSON. Salvar na raiz como `chave-google.json`.
2. **Pay & Wallet Console** (pay.google.com/business/console): criar o perfil de emissor e copiar o **Issuer ID**.
3. No console, em *Usuários*, adicionar o e-mail da conta de serviço como **Desenvolvedor**.
4. Colocar o Issuer ID em `config.json` → `google.issuerId` e reiniciar. O servidor cria a classe do programa sozinho ao subir.
5. **Modo demo:** até o Google aprovar a conta, só os usuários de teste cadastrados no console conseguem salvar o cartão. Para liberar ao público, peça **acesso de publicação** no console (pode levar dias).

`logoUrl` precisa ser uma imagem pública em https, porque o Google baixa a imagem.

> `config.json`, `chave-google.json` e `dados/` estão no `.gitignore`: credenciais e dados de clientes nunca vão para o repositório.

## Testando no celular

- Na mesma rede Wi-Fi, abra `http://IP-DO-PC:8790`. Cadastro e cartão funcionam.
- A câmera do painel só abre em **https** ou `localhost`. Em http, digite o código.
- O botão "Adicionar à Carteira do Google" funciona mesmo rodando local, porque o link vai direto para o Google.

## Limitações conhecidas e próximos passos

Este é um protótipo. Para produção, os próximos passos seriam:

- [ ] **Confirmar o WhatsApp por código:** hoje, quem digita o número de alguém já cadastrado abre o cartão dessa pessoa.
- [ ] **Trocar o JSON por um banco de verdade** (SQLite ou Postgres) e suportar várias lojas.
- [ ] **Apple Wallet:** exige conta Apple Developer (US$ 99/ano). No iPhone, hoje o cliente usa o cartão web.
- [ ] **Testes automatizados** das regras de carimbo e resgate.
