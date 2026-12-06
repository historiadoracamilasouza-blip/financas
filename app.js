'use strict';

/* ================================================================== */
/* Constantes                                                          */
/* ================================================================== */

// Mesmos identificadores do servidor (Code.gs), para não duplicar.
const CATEGORIAS_PADRAO = [
  ['cat-moradia', 'Moradia', 'despesa'],
  ['cat-mercado', 'Mercado', 'despesa'],
  ['cat-alimentacao', 'Alimentação fora', 'despesa'],
  ['cat-transporte', 'Transporte', 'despesa'],
  ['cat-saude', 'Saúde', 'despesa'],
  ['cat-educacao', 'Educação', 'despesa'],
  ['cat-livros', 'Livros', 'despesa'],
  ['cat-lazer', 'Lazer', 'despesa'],
  ['cat-assinaturas', 'Assinaturas', 'despesa'],
  ['cat-cuidados', 'Roupas e cuidados', 'despesa'],
  ['cat-outros-d', 'Outros gastos', 'despesa'],
  ['cat-salario', 'Salário', 'receita'],
  ['cat-aulas', 'Aulas', 'receita'],
  ['cat-extras', 'Trabalhos extras', 'receita'],
  ['cat-outros-r', 'Outras receitas', 'receita']
].map(([id, nome, tipo]) => ({ id, nome, tipo, orcamento: 0 }));

const FORMAS = ['Pix', 'Débito', 'Dinheiro', 'Boleto', 'Cartão de crédito'];
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
               'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const TABELAS_DE_DADOS = ['Lancamentos', 'Categorias', 'Cartoes', 'ContasFixas', 'Config'];

/* ================================================================== */
/* Utilitários                                                         */
/* ================================================================== */

const pad = n => String(n).padStart(2, '0');
function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const mesDe = iso => String(iso).slice(0, 7);
function addMes(ym, n) {
  let [a, m] = ym.split('-').map(Number);
  m += n;
  a += Math.floor((m - 1) / 12);
  m = (((m - 1) % 12) + 12) % 12 + 1;
  return `${a}-${pad(m)}`;
}
function nomeMes(ym, curto) {
  const [a, m] = ym.split('-').map(Number);
  return curto ? `${MESES[m - 1].slice(0, 3)}/${String(a).slice(2)}` : `${MESES[m - 1]} de ${a}`;
}
function dataCurta(iso) {
  const [, m, d] = String(iso || '').split('-');
  return d ? `${d}/${m}` : '';
}
const brl = v => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = v => `${Math.round(v * 100)}%`;

/* Aceita "1.234,56", "1234,56" e "1234.56". */
function num(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  const s = String(v ?? '').trim().replace(/\s|R\$/g, '');
  if (!s) return 0;
  if (s.includes(',')) return Number(s.replace(/\./g, '').replace(',', '.')) || 0;
  return Number(s) || 0;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const novoId = () => (crypto.randomUUID ? crypto.randomUUID()
  : Date.now().toString(36) + Math.random().toString(36).slice(2));
const soma = (lista, f = x => x.valor) => lista.reduce((s, x) => s + num(f(x)), 0);

/* ================================================================== */
/* Estado                                                              */
/* ================================================================== */

const estado = {
  aba: 'inicio',
  mes: mesDe(hojeISO()),
  snapshot: null,
  fila: [],
  falhas: [],
  conexao: null,
  ultimaSync: null,
  sincronizando: false,
  erro: null,
  rascunho: null,
  sim: { valor: '', modo: 'avista', parcelas: '3', valorEh: 'parcela', forma: 'Pix' }
};

async function recarregar() {
  const chaves = ['snapshot', 'fila', 'falhas', 'conexao', 'ultimaSync'];
  const [snapshot, fila, falhas, conexao, ultimaSync] = await Promise.all(chaves.map(kvGet));
  Object.assign(estado, {
    snapshot: snapshot || null,
    fila: fila || [],
    falhas: falhas || [],
    conexao: conexao || null,
    ultimaSync: ultimaSync || null
  });
}

/* ================================================================== */
/* Dados: cópia da planilha + o que ainda está na fila                 */
/* ================================================================== */

const chaveDe = tabela => (tabela === 'Config' ? 'chave' : 'id');

function aplicarOp(db, op) {
  const t = op.tabela, k = chaveDe(t);
  if (op.tipo === 'upsert') {
    const i = db[t].findIndex(r => String(r[k]) === String(op.registro[k]));
    if (i >= 0) db[t][i] = { ...db[t][i], ...op.registro };
    else db[t].push({ ...op.registro });
  } else if (op.tipo === 'adicionar') {
    op.registros.forEach(r => { if (!db[t].some(x => x[k] === r[k])) db[t].push({ ...r }); });
  } else if (op.tipo === 'remover') {
    db[t] = db[t].filter(r => String(r[k]) !== String(op.id));
  } else if (op.tipo === 'removerGrupo') {
    db.Lancamentos = db.Lancamentos.filter(r => r.grupoId !== op.grupoId);
  }
}

function dados() {
  const base = estado.snapshot ||
    { Lancamentos: [], Categorias: CATEGORIAS_PADRAO, Cartoes: [], ContasFixas: [], Config: [] };
  const db = {};
  TABELAS_DE_DADOS.forEach(t => { db[t] = (base[t] || []).map(r => ({ ...r })); });
  estado.fila.forEach(op => aplicarOp(db, op));
  return db;
}

function idsNaFila() {
  const ids = new Set();
  estado.fila.forEach(op => {
    if (op.tipo === 'adicionar') op.registros.forEach(r => ids.add(r.id));
    if (op.tipo === 'upsert' && op.registro.id) ids.add(op.registro.id);
  });
  return ids;
}

/* ================================================================== */
/* Fila e sincronização                                                */
/* ================================================================== */

async function enfileirar(ops) {
  const agora = new Date().toISOString();
  const novas = ops.map(o => ({ ...o, opId: novoId(), em: agora }));
  await kvUpdate('fila', f => (f || []).concat(novas));
  estado.fila = estado.fila.concat(novas);
  render();
  pedirSyncEmSegundoPlano();
  sincronizar();
}

async function sincronizar() {
  if (!estado.conexao || !estado.conexao.url) { renderStatus(); return; }
  estado.sincronizando = true;
  renderStatus();
  try {
    await enviarFila();
    estado.erro = null;
  } catch (e) {
    estado.erro = e.message;
    pedirSyncEmSegundoPlano();
  } finally {
    estado.sincronizando = false;
    await recarregar();
    renderSeguro();
  }
}

/* Pede ao Android para enviar a fila assim que a internet voltar,
   mesmo que o app esteja fechado (Background Sync do Chrome). */
async function pedirSyncEmSegundoPlano() {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.ready;
    if ('sync' in reg) await reg.sync.register('enviar-fila');
  } catch (e) { /* sem suporte: o app envia quando for aberto */ }
}

/* ================================================================== */
/* Cálculos                                                            */
/* ================================================================== */

function config(db) {
  const c = {};
  db.Config.forEach(r => { c[r.chave] = r.valor; });
  return {
    rendaMensal: num(c.rendaMensal),
    reservaPct: c.reservaPct === undefined || c.reservaPct === '' ? 10 : num(c.reservaPct)
  };
}

/* Em que mês a compra no cartão pesa no bolso (mês do vencimento da fatura). */
function competenciaCartao(dataCompra, cartao) {
  const [a, m, d] = dataCompra.split('-').map(Number);
  let ym = `${a}-${pad(m)}`;
  const fechamento = num(cartao.fechamento), vencimento = num(cartao.vencimento);
  if (d >= fechamento) ym = addMes(ym, 1);          // fatura deste mês já fechou
  if (vencimento <= fechamento) ym = addMes(ym, 1); // vence no mês seguinte ao fechamento
  return ym;
}

function resumoMes(db, m) {
  const lanc = db.Lancamentos.filter(l => l.competencia === m);
  const desp = lanc.filter(l => l.tipo === 'despesa');
  const fixasPagasL = desp.filter(l => l.contaFixaId);
  const parceladosL = desp.filter(l => !l.contaFixaId && num(l.totalParcelas) > 1);
  const ativas = db.ContasFixas.filter(f => f.ativa !== 'nao');
  const pendentes = ativas.filter(f => !fixasPagasL.some(p => p.contaFixaId === f.id));
  const despesas = soma(desp);
  return {
    lanc,
    receitas: soma(lanc.filter(l => l.tipo === 'receita')),
    despesas,
    fixasPagas: soma(fixasPagasL),
    fixasPendentes: soma(pendentes),
    parcelados: soma(parceladosL),
    variaveis: despesas - soma(fixasPagasL) - soma(parceladosL)
  };
}

const orcamentoDiaADia = db => soma(db.Categorias.filter(c => c.tipo === 'despesa'), c => c.orcamento);

/* Média dos gastos do dia a dia nos 3 meses anteriores que têm lançamentos. */
function mediaDiaADia(db, m) {
  const atual = mesDe(hojeISO());
  const ref = m > atual ? atual : m;
  const vals = [1, 2, 3].map(i => resumoMes(db, addMes(ref, -i))).filter(r => r.lanc.length).map(r => r.variaveis);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
}

/* Quanto sobra no mês depois de tudo que já está comprometido.
   Para não ser otimista demais, os gastos do dia a dia usam o maior valor entre:
   orçamento das categorias, média dos últimos meses e o que já foi gasto no mês. */
function previsaoMes(db, m) {
  const cfg = config(db);
  const r = resumoMes(db, m);
  const renda = Math.max(cfg.rendaMensal, r.receitas);
  const diaADia = Math.max(orcamentoDiaADia(db), mediaDiaADia(db, m), r.variaveis);
  const fixas = r.fixasPagas + r.fixasPendentes;
  const reserva = renda * cfg.reservaPct / 100;
  return { renda, fixas, parcelados: r.parcelados, diaADia, reserva,
           folga: renda - fixas - r.parcelados - diaADia - reserva };
}

function cartaoDaForma(db, forma) {
  return String(forma).startsWith('cartao:') ? db.Cartoes.find(c => 'cartao:' + c.id === forma) : null;
}

function simular(db, s) {
  const parcelado = s.modo === 'parcelado';
  const n = parcelado ? Math.min(72, Math.max(2, parseInt(s.parcelas, 10) || 2)) : 1;
  const valor = num(s.valor);
  const parcela = parcelado && s.valorEh === 'total' ? valor / n : valor;
  const cartao = cartaoDaForma(db, s.forma);
  const base = cartao ? competenciaCartao(hojeISO(), cartao) : mesDe(hojeISO());
  const meses = [];
  for (let i = 0; i < n; i++) {
    const m = addMes(base, i);
    const p = previsaoMes(db, m);
    meses.push({ m, p, antes: p.folga, depois: p.folga - parcela, uso: p.folga > 0 ? parcela / p.folga : Infinity });
  }
  const ruins = meses.filter(x => x.depois < 0);
  const apertados = meses.filter(x => x.depois >= 0 && x.uso > 0.5);
  let limite = null;
  if (cartao && num(cartao.limite) > 0) {
    const emAberto = soma(db.Lancamentos.filter(l => l.cartaoId === cartao.id && l.competencia >= base));
    limite = { disponivel: num(cartao.limite) - emAberto, nome: cartao.nome };
  }
  return {
    n, parcela, total: parcela * n, base, meses, ruins, apertados, limite,
    menorFolga: Math.min(...meses.map(x => x.antes)),
    veredito: ruins.length ? 'nao' : apertados.length ? 'atencao' : 'sim'
  };
}

/* ================================================================== */
/* Telas                                                               */
/* ================================================================== */

function render() {
  const db = dados();
  renderStatus();
  document.querySelectorAll('.abas button').forEach(b => b.classList.toggle('ativa', b.dataset.aba === estado.aba));
  const telas = { inicio: telaInicio, extrato: telaExtrato, lancar: telaLancar, simular: telaSimular, ajustes: telaAjustes };
  document.getElementById('conteudo').innerHTML = telas[estado.aba](db);
  if (estado.aba === 'simular') atualizarSimulacao();
}

/* Não redesenha a tela enquanto a pessoa está digitando. */
function renderSeguro() {
  const a = document.activeElement;
  if (a && a.closest && a.closest('#conteudo') && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) renderStatus();
  else render();
}

function renderStatus() {
  const el = document.getElementById('status');
  const n = estado.fila.length;
  let txt, cls;
  if (!estado.conexao || !estado.conexao.url) { txt = 'Configurar'; cls = 'alerta'; }
  else if (estado.sincronizando) { txt = 'Enviando…'; cls = 'neutro'; }
  else if (n) { txt = `${n} na fila`; cls = 'fila'; }
  else if (estado.erro) { txt = 'Sem conexão'; cls = 'alerta'; }
  else { txt = 'Em dia'; cls = 'ok'; }
  el.textContent = txt;
  el.className = 'status ' + cls;
  el.title = estado.erro || (estado.ultimaSync
    ? 'Última sincronização: ' + new Date(estado.ultimaSync).toLocaleString('pt-BR') : '');
}

function seletorMes() {
  return `<div class="mes">
    <button data-acao="mes" data-delta="-1" aria-label="Mês anterior">‹</button>
    <strong>${nomeMes(estado.mes)}</strong>
    <button data-acao="mes" data-delta="1" aria-label="Próximo mês">›</button>
  </div>`;
}

function kpis(r) {
  const saldo = r.receitas - r.despesas;
  return `<div class="grade3">
    <div class="kpi"><span>Receitas</span><b class="pos">${brl(r.receitas)}</b></div>
    <div class="kpi"><span>Despesas</span><b class="neg">${brl(r.despesas)}</b></div>
    <div class="kpi"><span>Saldo</span><b class="${saldo < 0 ? 'neg' : ''}">${brl(saldo)}</b></div>
  </div>`;
}

function tabelaPrevisao(p) {
  return `<table class="conta">
    <tr><td>Renda prevista</td><td>${brl(p.renda)}</td></tr>
    <tr><td>− Contas fixas</td><td>${brl(p.fixas)}</td></tr>
    <tr><td>− Parcelas já assumidas</td><td>${brl(p.parcelados)}</td></tr>
    <tr><td>− Gastos do dia a dia</td><td>${brl(p.diaADia)}</td></tr>
    <tr><td>− Reserva de segurança</td><td>${brl(p.reserva)}</td></tr>
    <tr class="total"><td>= Folga</td><td>${brl(p.folga)}</td></tr>
  </table>`;
}

function telaInicio(db) {
  const m = estado.mes, r = resumoMes(db, m), p = previsaoMes(db, m);
  let h = seletorMes();

  if (!estado.conexao || !estado.conexao.url) {
    h += `<section class="cartao aviso-cartao">
      <b>Falta conectar à sua planilha.</b>
      <p>Você já pode lançar: tudo fica guardado no celular e é enviado quando a conexão estiver configurada.</p>
      <button class="secundario" data-acao="aba" data-aba="ajustes">Configurar agora</button>
    </section>`;
  }

  h += kpis(r);

  h += `<section class="cartao">
    <h2>Folga prevista no mês</h2>
    <p class="grande ${p.folga < 0 ? 'neg' : 'pos'}">${brl(p.folga)}</p>
    <p class="sutil">O que sobra para gastos extras depois de contas fixas, parcelas, gastos do dia a dia e reserva.</p>
    <details><summary>Ver a conta</summary>${tabelaPrevisao(p)}</details>
  </section>`;

  const ativas = db.ContasFixas.filter(f => f.ativa !== 'nao').sort((a, b) => num(a.vencimento) - num(b.vencimento));
  h += `<section class="cartao"><h2>Contas fixas</h2>`;
  if (!ativas.length) {
    h += `<p class="sutil">Nenhuma conta fixa cadastrada. <a href="#" data-acao="aba" data-aba="ajustes">Cadastrar em Ajustes</a>.</p>`;
  } else {
    h += '<ul class="lista">' + ativas.map(f => {
      const pago = r.lanc.find(l => l.contaFixaId === f.id);
      return `<li>
        <button class="check ${pago ? 'feito' : ''}" data-acao="pagarFixa" data-id="${esc(f.id)}"
          aria-label="${pago ? 'Desmarcar pagamento de' : 'Marcar como paga:'} ${esc(f.nome)}">${pago ? '✓' : ''}</button>
        <div class="cresce"><b>${esc(f.nome)}</b><small>vence dia ${esc(f.vencimento)}${pago ? ' · paga' : ''}</small></div>
        <span>${brl(pago ? pago.valor : f.valor)}</span>
      </li>`;
    }).join('') + '</ul>';
    h += `<p class="sutil">Falta pagar: <b>${brl(r.fixasPendentes)}</b></p>`;
  }
  h += '</section>';

  if (db.Cartoes.length) {
    h += `<section class="cartao"><h2>Faturas que vencem no mês</h2><ul class="lista">` + db.Cartoes.map(c => {
      const fatura = soma(r.lanc.filter(l => l.cartaoId === c.id));
      return `<li><div class="cresce"><b>${esc(c.nome)}</b><small>fecha dia ${esc(c.fechamento)} · vence dia ${esc(c.vencimento)}</small></div>
        <span>${brl(fatura)}</span></li>`;
    }).join('') + '</ul></section>';
  }

  const cats = db.Categorias.filter(c => c.tipo === 'despesa' && num(c.orcamento) > 0);
  h += `<section class="cartao"><h2>Orçamento por categoria</h2>`;
  if (!cats.length) {
    h += `<p class="sutil">Defina limites mensais por categoria em Ajustes para acompanhar aqui.</p>`;
  } else {
    h += cats.map(c => {
      const gasto = soma(r.lanc.filter(l => l.tipo === 'despesa' && l.categoria === c.nome && !l.contaFixaId));
      const uso = gasto / num(c.orcamento);
      return `<div class="barra-item">
        <div class="linha"><span>${esc(c.nome)}</span><span>${brl(gasto)} de ${brl(c.orcamento)}</span></div>
        <div class="barra"><i class="${uso > 1 ? 'estourou' : uso > 0.8 ? 'quase' : ''}" style="width:${Math.min(100, uso * 100).toFixed(0)}%"></i></div>
      </div>`;
    }).join('');
  }
  h += '</section>';
  return h;
}

function telaExtrato(db) {
  const r = resumoMes(db, estado.mes);
  const naFila = idsNaFila();
  const lista = r.lanc.slice().sort((a, b) =>
    String(b.data).localeCompare(String(a.data)) || String(b.criadoEm).localeCompare(String(a.criadoEm)));
  let h = seletorMes() + kpis(r);
  if (!lista.length) return h + `<p class="vazio">Nenhum lançamento neste mês.</p>`;
  h += '<ul class="lista extrato cartao">' + lista.map(l => {
    const parcela = num(l.totalParcelas) > 1 ? ` · ${l.parcela}/${l.totalParcelas}` : '';
    const compra = l.cartaoId && mesDe(l.data) !== l.competencia ? `compra ${dataCurta(l.data)}` : dataCurta(l.data);
    return `<li>
      <div class="cresce"><b>${esc(l.descricao || l.categoria)}</b>
        <small>${compra} · ${esc(l.categoria)} · ${esc(l.forma)}${parcela}${naFila.has(l.id) ? ' · <span class="fila-tag">aguardando envio</span>' : ''}</small></div>
      <span class="${l.tipo === 'receita' ? 'pos' : 'neg'}">${l.tipo === 'receita' ? '+' : '−'}${brl(l.valor)}</span>
      <button class="icone" data-acao="apagar" data-id="${esc(l.id)}" aria-label="Apagar lançamento">×</button>
    </li>`;
  }).join('') + '</ul>';
  return h;
}

function rascunhoNovo(anterior) {
  return {
    tipo: anterior ? anterior.tipo : 'despesa', valor: '', data: hojeISO(), descricao: '',
    categoria: anterior ? anterior.categoria : '', forma: anterior ? anterior.forma : 'Pix',
    parcelas: '1', valorEh: 'total'
  };
}

function opcoesForma(db) {
  return FORMAS.filter(f => f !== 'Cartão de crédito' || !db.Cartoes.length).map(f => [f, f])
    .concat(db.Cartoes.map(c => ['cartao:' + c.id, 'Cartão ' + c.nome]));
}

function dicaLancamento(db, r) {
  if (r.tipo !== 'despesa') return '';
  const n = parseInt(r.parcelas, 10) || 1;
  const cartao = cartaoDaForma(db, r.forma);
  const data = r.data || hojeISO();
  const base = cartao ? competenciaCartao(data, cartao) : mesDe(data);
  let t = cartao ? `Entra na fatura que vence em ${nomeMes(base)}.` : '';
  if (n > 1) {
    const v = num(r.valor);
    const parcela = r.valorEh === 'parcela' ? v : v / n;
    t += ` ${n}× de ${brl(parcela)}, de ${nomeMes(base, true)} a ${nomeMes(addMes(base, n - 1), true)}.`;
  }
  return t.trim();
}

function telaLancar(db) {
  const r = estado.rascunho || (estado.rascunho = rascunhoNovo());
  const despesa = r.tipo === 'despesa';
  const cats = db.Categorias.filter(c => c.tipo === r.tipo);
  if (!cats.some(c => c.nome === r.categoria)) r.categoria = cats[0] ? cats[0].nome : '';
  const formas = opcoesForma(db);
  if (!formas.some(([v]) => v === r.forma)) r.forma = 'Pix';
  const n = parseInt(r.parcelas, 10) || 1;

  return `<form data-form="lancamento" class="cartao formulario" autocomplete="off">
    <div class="segmentado">
      <label><input type="radio" name="tipo" value="despesa" ${despesa ? 'checked' : ''}><span>Despesa</span></label>
      <label><input type="radio" name="tipo" value="receita" ${!despesa ? 'checked' : ''}><span>Receita</span></label>
    </div>
    <label>Valor (R$)<input name="valor" inputmode="decimal" placeholder="0,00" value="${esc(r.valor)}" required></label>
    <label>Descrição<input name="descricao" placeholder="${despesa ? 'Ex.: mercado da semana' : 'Ex.: salário de dezembro'}" value="${esc(r.descricao)}"></label>
    <label>Categoria<select name="categoria">${cats.map(c =>
      `<option ${c.nome === r.categoria ? 'selected' : ''}>${esc(c.nome)}</option>`).join('')}</select></label>
    <label>Data<input type="date" name="data" value="${esc(r.data)}" required></label>
    ${despesa ? `
      <label>Forma de pagamento<select name="forma">${formas.map(([v, t]) =>
        `<option value="${esc(v)}" ${v === r.forma ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
      <label>Parcelas<input name="parcelas" type="number" min="1" max="72" inputmode="numeric" value="${esc(r.parcelas)}"></label>
      ${n > 1 ? `<div class="segmentado pequeno">
        <label><input type="radio" name="valorEh" value="total" ${r.valorEh === 'total' ? 'checked' : ''}><span>Valor é o total</span></label>
        <label><input type="radio" name="valorEh" value="parcela" ${r.valorEh === 'parcela' ? 'checked' : ''}><span>Valor é a parcela</span></label>
      </div>` : ''}` : ''}
    <p class="sutil" id="dica-lancamento">${esc(dicaLancamento(db, r))}</p>
    <button class="primario" type="submit">Salvar lançamento</button>
  </form>`;
}

function salvarLancamento(db) {
  const r = estado.rascunho;
  const valor = num(r.valor);
  if (!(valor > 0)) return aviso('Informe um valor maior que zero.');
  if (!r.data) return aviso('Informe a data.');
  const despesa = r.tipo === 'despesa';
  const n = despesa ? Math.min(72, Math.max(1, parseInt(r.parcelas, 10) || 1)) : 1;
  const cartao = despesa ? cartaoDaForma(db, r.forma) : null;
  const base = cartao ? competenciaCartao(r.data, cartao) : mesDe(r.data);

  // Divide em centavos para as parcelas somarem exatamente o total.
  const totalCent = n > 1 && r.valorEh === 'parcela' ? Math.round(valor * 100) * n : Math.round(valor * 100);
  const parcelaCent = Math.floor(totalCent / n);
  const resto = totalCent - parcelaCent * n;
  const grupoId = n > 1 ? novoId() : '';
  const agora = new Date().toISOString();

  const registros = [];
  for (let i = 0; i < n; i++) {
    registros.push({
      id: novoId(), tipo: r.tipo, valor: (parcelaCent + (i === 0 ? resto : 0)) / 100,
      data: r.data, competencia: addMes(base, i), categoria: r.categoria,
      descricao: r.descricao.trim(),
      forma: despesa ? (cartao ? 'Cartão de crédito' : r.forma) : '',
      cartaoId: cartao ? cartao.id : '', grupoId, parcela: i + 1, totalParcelas: n,
      contaFixaId: '', criadoEm: agora
    });
  }
  estado.rascunho = rascunhoNovo(r);
  enfileirar([{ tipo: 'adicionar', tabela: 'Lancamentos', registros }]);
  aviso(n > 1 ? `Compra salva em ${n} parcelas.` : 'Lançamento salvo.');
}

function telaSimular(db) {
  const s = estado.sim;
  const formas = [['Pix', 'Pix, débito ou dinheiro'], ['Boleto', 'Boleto ou carnê']]
    .concat(db.Cartoes.map(c => ['cartao:' + c.id, 'Cartão ' + c.nome]));
  if (!formas.some(([v]) => v === s.forma)) s.forma = 'Pix';
  return `<section class="cartao formulario" data-form-sim>
    <h2>Posso assumir este gasto?</h2>
    <p class="sutil">Digite o valor e veja se cabe no seu orçamento, mês a mês.</p>
    <div class="segmentado">
      <label><input type="radio" name="modo" value="avista" ${s.modo === 'avista' ? 'checked' : ''}><span>À vista</span></label>
      <label><input type="radio" name="modo" value="parcelado" ${s.modo === 'parcelado' ? 'checked' : ''}><span>Parcelado</span></label>
    </div>
    <label>Valor (R$)<input name="valor" inputmode="decimal" placeholder="0,00" value="${esc(s.valor)}"></label>
    <div id="sim-parcelado" ${s.modo !== 'parcelado' ? 'hidden' : ''}>
      <label>Número de parcelas<input name="parcelas" type="number" min="2" max="72" inputmode="numeric" value="${esc(s.parcelas)}"></label>
      <div class="segmentado pequeno">
        <label><input type="radio" name="valorEh" value="parcela" ${s.valorEh === 'parcela' ? 'checked' : ''}><span>Valor é a parcela</span></label>
        <label><input type="radio" name="valorEh" value="total" ${s.valorEh === 'total' ? 'checked' : ''}><span>Valor é o total</span></label>
      </div>
    </div>
    <label>Como vai pagar<select name="forma">${formas.map(([v, t]) =>
      `<option value="${esc(v)}" ${v === s.forma ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
  </section>
  <div id="sim-resultado"></div>`;
}

function listaMeses(itens) {
  const nomes = itens.map(x => nomeMes(x.m, true));
  return nomes.length > 5 ? nomes.slice(0, 5).join(', ') + ` e mais ${nomes.length - 5}` : nomes.join(', ');
}

function atualizarSimulacao() {
  const el = document.getElementById('sim-resultado');
  if (!el) return;
  const db = dados(), s = estado.sim;
  if (!(num(s.valor) > 0)) { el.innerHTML = ''; return; }
  const res = simular(db, s);
  const cfg = config(db);
  const maxUso = Math.max(...res.meses.map(x => x.uso));

  const titulos = { sim: 'Pode assumir', atencao: 'Cabe, mas aperta', nao: 'Não cabe agora' };
  let texto;
  if (res.veredito === 'sim') {
    texto = `${res.n > 1 ? `As ${res.n} parcelas de ${brl(res.parcela)}` : `O gasto de ${brl(res.parcela)}`} usam no máximo ${pct(maxUso)} da sua folga em cada mês.`;
  } else if (res.veredito === 'atencao') {
    texto = `Cabe, mas usa mais da metade da folga em ${listaMeses(res.apertados)}. Sobra pouco para imprevistos.`;
  } else {
    texto = `Faltaria dinheiro em ${listaMeses(res.ruins)}.`;
    if (res.menorFolga > 0) texto += ` Para caber, a parcela teria que ser de até ${brl(res.menorFolga)}.`;
    else texto += ' Esses meses já não têm folga, mesmo sem essa compra.';
  }

  let h = `<section class="cartao veredito ${res.veredito}">
    <h2>${titulos[res.veredito]}</h2>
    <p>${texto}</p>
    ${res.n > 1 ? `<p class="sutil">Total: ${brl(res.total)} em ${res.n}× de ${brl(res.parcela)}, de ${nomeMes(res.base, true)} a ${nomeMes(addMes(res.base, res.n - 1), true)}.</p>` : ''}
  </section>`;

  if (res.limite && res.limite.disponivel < res.total) {
    h += `<p class="nota">Atenção: o limite livre do cartão ${esc(res.limite.nome)} é de ${brl(res.limite.disponivel)}, menor que o total da compra.</p>`;
  }
  if (!cfg.rendaMensal) {
    h += `<p class="nota">Cadastre sua renda mensal em Ajustes para uma simulação mais precisa. Por enquanto uso só as receitas já lançadas.</p>`;
  }

  h += `<section class="cartao"><h2>Mês a mês</h2><table class="meses">
    <tr><th>Mês</th><th>Folga hoje</th><th>Depois</th></tr>
    ${res.meses.map(x => `<tr class="${x.depois < 0 ? 'ruim' : x.uso > 0.5 ? 'apertado' : ''}">
      <td>${nomeMes(x.m, true)}</td><td>${brl(x.antes)}</td><td>${brl(x.depois)}</td></tr>`).join('')}
  </table>
  <details><summary>Como a folga de ${nomeMes(res.base, true)} é calculada</summary>${tabelaPrevisao(res.meses[0].p)}</details>
  </section>
  <button class="secundario largo" data-acao="registrarSimulacao">Registrar esta compra</button>`;
  el.innerHTML = h;
}

function telaAjustes(db) {
  const cfg = config(db);
  const c = estado.conexao || {};
  const catsDesp = db.Categorias.filter(x => x.tipo === 'despesa');
  const catsRec = db.Categorias.filter(x => x.tipo === 'receita');

  let h = `<section class="cartao">
    <h2>Conexão com a planilha</h2>
    <form data-form="conexao" class="formulario" autocomplete="off">
      <label>URL do App da Web<input name="url" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(c.url)}" required></label>
      <label>Chave secreta<input name="token" value="${esc(c.token)}" autocapitalize="off" spellcheck="false" required></label>
      <button class="primario" type="submit">Salvar e sincronizar</button>
    </form>
    <p class="sutil">
      ${estado.fila.length ? `<b>${estado.fila.length}</b> operação(ões) aguardando envio.<br>` : 'Nada aguardando envio.<br>'}
      ${estado.ultimaSync ? 'Última sincronização: ' + new Date(estado.ultimaSync).toLocaleString('pt-BR') : 'Ainda não sincronizou.'}
      ${estado.erro ? `<br><span class="neg">${esc(estado.erro)}</span>` : ''}
    </p>
    <button class="secundario" data-acao="sincronizar">Sincronizar agora</button>
  </section>`;

  if (estado.falhas.length) {
    h += `<section class="cartao aviso-cartao"><h2>A planilha recusou ${estado.falhas.length} operação(ões)</h2>
      <ul class="lista">${estado.falhas.map(f => `<li><div class="cresce"><b>${esc(f.tipo)} ${esc(f.tabela)}</b><small>${esc(f.erro)}</small></div></li>`).join('')}</ul>
      <button class="secundario" data-acao="limparFalhas">Entendi, limpar aviso</button></section>`;
  }

  h += `<section class="cartao">
    <h2>Planejamento</h2>
    <form data-form="planejamento" class="formulario">
      <label>Renda mensal prevista (R$)<input name="rendaMensal" inputmode="decimal" value="${cfg.rendaMensal ? esc(String(cfg.rendaMensal).replace('.', ',')) : ''}" placeholder="0,00"></label>
      <label>Reserva de segurança (% da renda)<input name="reservaPct" inputmode="decimal" value="${esc(String(cfg.reservaPct).replace('.', ','))}"></label>
      <button class="primario" type="submit">Salvar</button>
    </form>
    <p class="sutil">A reserva é a parte da renda que o simulador nunca considera livre (para imprevistos e poupança).</p>
  </section>`;

  h += `<section class="cartao">
    <h2>Orçamento do dia a dia</h2>
    <p class="sutil">Limite mensal por categoria para gastos variáveis. Deixe em branco nas categorias de contas fixas, que já entram pelo cadastro abaixo.</p>
    <ul class="lista">${catsDesp.map(x => `<li>
      <div class="cresce"><b>${esc(x.nome)}</b></div>
      <input class="orc" data-orc="${esc(x.id)}" inputmode="decimal" placeholder="sem limite" aria-label="Orçamento de ${esc(x.nome)}"
        value="${num(x.orcamento) ? esc(String(num(x.orcamento)).replace('.', ',')) : ''}">
      <button class="icone" data-acao="removerCategoria" data-id="${esc(x.id)}" aria-label="Remover ${esc(x.nome)}">×</button>
    </li>`).join('')}</ul>
    <p class="sutil">Total do dia a dia: <b>${brl(orcamentoDiaADia(db))}</b></p>
    <h3>Categorias de receita</h3>
    <ul class="lista">${catsRec.map(x => `<li><div class="cresce">${esc(x.nome)}</div>
      <button class="icone" data-acao="removerCategoria" data-id="${esc(x.id)}" aria-label="Remover ${esc(x.nome)}">×</button></li>`).join('')}</ul>
    <form data-form="categoria" class="formulario em-linha">
      <input name="nome" placeholder="Nova categoria" required>
      <select name="tipo"><option value="despesa">Despesa</option><option value="receita">Receita</option></select>
      <button class="secundario" type="submit">Adicionar</button>
    </form>
  </section>`;

  h += `<section class="cartao">
    <h2>Cartões de crédito</h2>
    ${db.Cartoes.length ? `<ul class="lista">${db.Cartoes.map(x => `<li>
      <div class="cresce"><b>${esc(x.nome)}</b><small>fecha dia ${esc(x.fechamento)} · vence dia ${esc(x.vencimento)}${num(x.limite) ? ' · limite ' + brl(x.limite) : ''}</small></div>
      <button class="icone" data-acao="removerCartao" data-id="${esc(x.id)}" aria-label="Remover ${esc(x.nome)}">×</button>
    </li>`).join('')}</ul>` : '<p class="sutil">Nenhum cartão cadastrado.</p>'}
    <form data-form="cartao" class="formulario">
      <label>Nome<input name="nome" placeholder="Ex.: Nubank" required></label>
      <div class="dupla">
        <label>Dia do fechamento<input name="fechamento" type="number" min="1" max="31" inputmode="numeric" required></label>
        <label>Dia do vencimento<input name="vencimento" type="number" min="1" max="31" inputmode="numeric" required></label>
      </div>
      <label>Limite (opcional)<input name="limite" inputmode="decimal" placeholder="0,00"></label>
      <button class="secundario" type="submit">Adicionar cartão</button>
    </form>
  </section>`;

  h += `<section class="cartao">
    <h2>Contas fixas</h2>
    ${db.ContasFixas.length ? `<ul class="lista">${db.ContasFixas.map(x => `<li class="${x.ativa === 'nao' ? 'inativa' : ''}">
      <div class="cresce"><b>${esc(x.nome)}</b><small>${brl(x.valor)} · vence dia ${esc(x.vencimento)} · ${esc(x.categoria)}${x.ativa === 'nao' ? ' · pausada' : ''}</small></div>
      <button class="mini" data-acao="editarFixa" data-id="${esc(x.id)}">Valor</button>
      <button class="mini" data-acao="alternarFixa" data-id="${esc(x.id)}">${x.ativa === 'nao' ? 'Retomar' : 'Pausar'}</button>
      <button class="icone" data-acao="removerFixa" data-id="${esc(x.id)}" aria-label="Remover ${esc(x.nome)}">×</button>
    </li>`).join('')}</ul>` : '<p class="sutil">Nenhuma conta fixa cadastrada.</p>'}
    <form data-form="fixa" class="formulario">
      <label>Nome<input name="nome" placeholder="Ex.: Aluguel" required></label>
      <div class="dupla">
        <label>Valor (R$)<input name="valor" inputmode="decimal" placeholder="0,00" required></label>
        <label>Vence dia<input name="vencimento" type="number" min="1" max="31" inputmode="numeric" required></label>
      </div>
      <label>Categoria<select name="categoria">${catsDesp.map(x => `<option>${esc(x.nome)}</option>`).join('')}</select></label>
      <button class="secundario" type="submit">Adicionar conta fixa</button>
    </form>
  </section>
  <p class="rodape">Os dados oficiais ficam na sua planilha do Google. O celular guarda uma cópia para funcionar sem internet.</p>`;
  return h;
}

/* ================================================================== */
/* Ações                                                               */
/* ================================================================== */

let _avisoTimer = null;
function aviso(msg) {
  const el = document.getElementById('aviso');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(_avisoTimer);
  _avisoTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

async function alternarPagamento(db, id) {
  const m = estado.mes;
  const fixa = db.ContasFixas.find(x => x.id === id);
  const pago = db.Lancamentos.find(l => l.contaFixaId === id && l.competencia === m);
  if (pago) {
    if (!confirm(`Desmarcar "${pago.descricao}" como paga em ${nomeMes(m)}?`)) return;
    return enfileirar([{ tipo: 'remover', tabela: 'Lancamentos', id: pago.id }]);
  }
  if (!fixa) return;
  const resp = prompt(`Valor pago de "${fixa.nome}" (R$):`, num(fixa.valor).toFixed(2).replace('.', ','));
  if (resp === null) return;
  const valor = num(resp);
  if (!(valor > 0)) return aviso('Valor inválido.');
  const data = m === mesDe(hojeISO()) ? hojeISO() : `${m}-${pad(Math.min(28, num(fixa.vencimento) || 1))}`;
  enfileirar([{ tipo: 'adicionar', tabela: 'Lancamentos', registros: [{
    id: novoId(), tipo: 'despesa', valor, data, competencia: m, categoria: fixa.categoria,
    descricao: fixa.nome, forma: 'Conta fixa', cartaoId: '', grupoId: '', parcela: 1, totalParcelas: 1,
    contaFixaId: fixa.id, criadoEm: new Date().toISOString()
  }] }]);
}

function apagarLancamento(db, id) {
  const l = db.Lancamentos.find(x => x.id === id);
  if (!l) return;
  const nome = l.descricao || l.categoria;
  if (l.grupoId && num(l.totalParcelas) > 1) {
    if (!confirm(`Apagar a compra "${nome}" inteira, com todas as ${l.totalParcelas} parcelas?`)) return;
    enfileirar([{ tipo: 'removerGrupo', grupoId: l.grupoId }]);
  } else {
    if (!confirm(`Apagar "${nome}" (${brl(l.valor)})?`)) return;
    enfileirar([{ tipo: 'remover', tabela: 'Lancamentos', id }]);
  }
}

async function tratarAcao(acao, el) {
  const db = dados();
  const id = el.dataset.id;
  switch (acao) {
    case 'aba':
      estado.aba = el.dataset.aba; render(); window.scrollTo(0, 0); break;
    case 'mes':
      estado.mes = addMes(estado.mes, Number(el.dataset.delta)); render(); break;
    case 'sincronizar':
      if (!estado.conexao || !estado.conexao.url) { estado.aba = 'ajustes'; render(); break; }
      await sincronizar();
      aviso(estado.erro ? estado.erro + ' Os dados continuam guardados no celular.'
        : estado.fila.length ? 'Ainda há itens na fila.' : 'Tudo sincronizado.');
      break;
    case 'pagarFixa': alternarPagamento(db, id); break;
    case 'apagar': apagarLancamento(db, id); break;
    case 'removerCategoria': {
      const cat = db.Categorias.find(x => x.id === id);
      if (cat && confirm(`Remover a categoria "${cat.nome}"? Os lançamentos antigos continuam com esse nome.`)) {
        enfileirar([{ tipo: 'remover', tabela: 'Categorias', id }]);
      }
      break;
    }
    case 'removerCartao': {
      const cartao = db.Cartoes.find(x => x.id === id);
      if (cartao && confirm(`Remover o cartão "${cartao.nome}"? As compras já lançadas continuam na planilha.`)) {
        enfileirar([{ tipo: 'remover', tabela: 'Cartoes', id }]);
      }
      break;
    }
    case 'removerFixa': {
      const fixa = db.ContasFixas.find(x => x.id === id);
      if (fixa && confirm(`Remover a conta fixa "${fixa.nome}"? Se ela só vai parar por um tempo, prefira "Pausar".`)) {
        enfileirar([{ tipo: 'remover', tabela: 'ContasFixas', id }]);
      }
      break;
    }
    case 'alternarFixa': {
      const fixa = db.ContasFixas.find(x => x.id === id);
      if (fixa) enfileirar([{ tipo: 'upsert', tabela: 'ContasFixas', registro: { ...fixa, ativa: fixa.ativa === 'nao' ? 'sim' : 'nao' } }]);
      break;
    }
    case 'editarFixa': {
      const fixa = db.ContasFixas.find(x => x.id === id);
      if (!fixa) break;
      const resp = prompt(`Novo valor de "${fixa.nome}" (R$):`, num(fixa.valor).toFixed(2).replace('.', ','));
      if (resp === null) break;
      if (!(num(resp) > 0)) { aviso('Valor inválido.'); break; }
      enfileirar([{ tipo: 'upsert', tabela: 'ContasFixas', registro: { ...fixa, valor: num(resp) } }]);
      break;
    }
    case 'limparFalhas':
      await kvSet('falhas', []); estado.falhas = []; render(); break;
    case 'registrarSimulacao': {
      const s = estado.sim;
      const parcelado = s.modo === 'parcelado';
      estado.rascunho = {
        ...rascunhoNovo(), tipo: 'despesa', valor: s.valor,
        forma: s.forma === 'Boleto' ? 'Boleto' : s.forma === 'Pix' ? 'Pix' : s.forma,
        parcelas: parcelado ? String(s.parcelas) : '1', valorEh: parcelado ? s.valorEh : 'total'
      };
      estado.aba = 'lancar';
      render();
      window.scrollTo(0, 0);
      aviso('Confira os dados, escolha a categoria e salve.');
      break;
    }
  }
}

async function tratarFormulario(nome, d) {
  const db = dados();
  switch (nome) {
    case 'lancamento':
      salvarLancamento(db); break;
    case 'conexao': {
      const url = String(d.url).trim(), token = String(d.token).trim();
      if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
        return aviso('A URL deve começar com https://script.google.com/ e terminar em /exec.');
      }
      estado.conexao = { url, token };
      await kvSet('conexao', estado.conexao);
      await sincronizar();
      aviso(estado.erro ? 'Não consegui conectar: ' + estado.erro : 'Conectado! Dados sincronizados.');
      render();
      break;
    }
    case 'planejamento':
      enfileirar([
        { tipo: 'upsert', tabela: 'Config', registro: { chave: 'rendaMensal', valor: String(num(d.rendaMensal)) } },
        { tipo: 'upsert', tabela: 'Config', registro: { chave: 'reservaPct', valor: String(num(d.reservaPct)) } }
      ]);
      aviso('Planejamento salvo.');
      break;
    case 'categoria': {
      const nomeCat = String(d.nome).trim();
      if (!nomeCat) return;
      if (db.Categorias.some(c => c.nome.toLowerCase() === nomeCat.toLowerCase() && c.tipo === d.tipo)) {
        return aviso('Essa categoria já existe.');
      }
      enfileirar([{ tipo: 'adicionar', tabela: 'Categorias', registros: [{ id: novoId(), nome: nomeCat, tipo: d.tipo, orcamento: 0 }] }]);
      break;
    }
    case 'cartao': {
      const f = parseInt(d.fechamento, 10), v = parseInt(d.vencimento, 10);
      if (!(f >= 1 && f <= 31 && v >= 1 && v <= 31)) return aviso('Os dias precisam estar entre 1 e 31.');
      enfileirar([{ tipo: 'adicionar', tabela: 'Cartoes', registros: [{
        id: novoId(), nome: String(d.nome).trim(), fechamento: f, vencimento: v, limite: num(d.limite) }] }]);
      aviso('Cartão adicionado.');
      break;
    }
    case 'fixa': {
      const v = parseInt(d.vencimento, 10);
      if (!(num(d.valor) > 0)) return aviso('Informe o valor.');
      if (!(v >= 1 && v <= 31)) return aviso('O dia do vencimento precisa estar entre 1 e 31.');
      enfileirar([{ tipo: 'adicionar', tabela: 'ContasFixas', registros: [{
        id: novoId(), nome: String(d.nome).trim(), valor: num(d.valor), vencimento: v,
        categoria: d.categoria, ativa: 'sim' }] }]);
      aviso('Conta fixa adicionada.');
      break;
    }
  }
}

/* ================================================================== */
/* Eventos                                                             */
/* ================================================================== */

document.addEventListener('click', e => {
  const nav = e.target.closest('.abas button[data-aba]');
  if (nav) { estado.aba = nav.dataset.aba; render(); window.scrollTo(0, 0); return; }
  const el = e.target.closest('[data-acao]');
  if (!el) return;
  e.preventDefault();
  tratarAcao(el.dataset.acao, el);
});

document.addEventListener('submit', e => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  tratarFormulario(form.dataset.form, Object.fromEntries(new FormData(form)));
});

document.addEventListener('input', e => {
  const t = e.target;
  if (!t.name) return;
  if (t.closest('form[data-form="lancamento"]')) {
    estado.rascunho[t.name] = t.value;
    const dica = document.getElementById('dica-lancamento');
    if (dica) dica.textContent = dicaLancamento(dados(), estado.rascunho);
  }
  if (t.closest('[data-form-sim]')) {
    estado.sim[t.name] = t.value;
    document.getElementById('sim-parcelado').hidden = estado.sim.modo !== 'parcelado';
    atualizarSimulacao();
  }
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.closest('form[data-form="lancamento"]') && (t.name === 'tipo' || t.name === 'parcelas')) {
    estado.rascunho[t.name] = t.value;
    render();
  }
  if (t.matches('[data-orc]')) {
    const cat = dados().Categorias.find(c => c.id === t.dataset.orc);
    if (cat) enfileirar([{ tipo: 'upsert', tabela: 'Categorias', registro: { ...cat, orcamento: num(t.value) } }]);
  }
});

/* ================================================================== */
/* Início                                                              */
/* ================================================================== */

async function iniciar() {
  try {
    await recarregar();
  } catch (e) {
    aviso('Não consegui abrir o armazenamento do celular: ' + e.message);
  }
  render();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', async e => {
      if (e.data === 'sincronizado') { await recarregar(); renderSeguro(); }
    });
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  window.addEventListener('online', sincronizar);
  window.addEventListener('offline', () => { estado.erro = 'Sem conexão com a internet.'; renderStatus(); });
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    await recarregar();
    renderSeguro();
    sincronizar();
  });
  setInterval(() => { if (estado.fila.length && navigator.onLine) sincronizar(); }, 30000);

  sincronizar();
}

iniciar();
