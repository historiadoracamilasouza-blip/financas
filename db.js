/*
 * db.js — armazenamento no celular (IndexedDB) e envio da fila para a planilha.
 * Usado pelo app e pelo service worker (que envia a fila mesmo com o app fechado).
 *
 * Chaves guardadas:
 *   fila       operações ainda não confirmadas pela planilha
 *   snapshot   última cópia dos dados recebida da planilha
 *   conexao    { url, token }
 *   falhas     operações que a planilha recusou
 *   ultimaSync data/hora da última sincronização bem-sucedida
 */

const DB_NOME = 'minhas-financas';
const TAMANHO_LOTE = 40;
let _dbPromessa = null;

function abrirDB() {
  if (!_dbPromessa) {
    _dbPromessa = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NOME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return _dbPromessa;
}

async function kvGet(chave) {
  const db = await abrirDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction('kv').objectStore('kv').get(chave);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function kvSet(chave, valor) {
  const db = await abrirDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(valor, chave);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* Lê e grava na mesma transação, para o app e o service worker
   nunca apagarem lançamentos um do outro. */
async function kvUpdate(chave, fn) {
  const db = await abrirDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    const store = tx.objectStore('kv');
    const req = store.get(chave);
    let novo;
    req.onsuccess = () => { novo = fn(req.result); store.put(novo, chave); };
    tx.oncomplete = () => resolve(novo);
    tx.onerror = () => reject(tx.error);
  });
}

let _envioEmAndamento = null;

/* Envia a fila em lotes. Também serve para "puxar" os dados quando a fila
   está vazia. Lança erro se não houver internet (a fila continua guardada). */
function enviarFila() {
  if (_envioEmAndamento) return _envioEmAndamento;
  _envioEmAndamento = (async () => {
    const conexao = await kvGet('conexao');
    if (!conexao || !conexao.url || !conexao.token) return { ok: false, motivo: 'sem-conexao' };

    for (let rodada = 0; rodada < 25; rodada++) {
      const fila = (await kvGet('fila')) || [];
      const lote = fila.slice(0, TAMANHO_LOTE);

      let resposta;
      try {
        resposta = await fetch(conexao.url, {
          method: 'POST',
          // text/plain evita a checagem extra (CORS) que o Google não aceita
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ token: conexao.token, ops: lote }),
          redirect: 'follow'
        });
      } catch (e) {
        throw new Error('Sem conexão com a internet.');
      }
      if (!resposta.ok) throw new Error('O servidor respondeu com erro ' + resposta.status + '.');

      let json;
      try { json = await resposta.json(); } catch (e) {
        throw new Error('Resposta estranha do servidor. Confira a URL em Ajustes.');
      }
      if (!json.ok) throw new Error(json.erro || 'Erro no servidor.');

      const aplicados = new Set(json.aplicados || []);
      await kvUpdate('fila', f => (f || []).filter(op => !aplicados.has(op.opId)));
      if (json.falhas && json.falhas.length) {
        await kvUpdate('falhas', f => (f || []).concat(json.falhas));
      }
      await kvSet('snapshot', json.dados);
      await kvSet('ultimaSync', new Date().toISOString());

      if (lote.length < TAMANHO_LOTE) break;
    }
    return { ok: true };
  })().finally(() => { _envioEmAndamento = null; });
  return _envioEmAndamento;
}
