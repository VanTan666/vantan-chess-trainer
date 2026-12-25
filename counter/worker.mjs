import { DurableObject } from 'cloudflare:workers';
import { initialise, record, snapshot, moscowDay } from './store.mjs';

const SITE = 'https://vantan666.github.io';
const JSON_HEADERS = {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'};
function cors(origin) {
  return origin === SITE ? {'access-control-allow-origin': SITE, vary: 'Origin'} : {vary:'Origin'};
}
function response(data, status, origin) {
  return new Response(JSON.stringify(data), {status, headers: {...JSON_HEADERS, ...cors(origin)}});
}

async function tokenBody(request) {
  if (!/^text\/plain(?:;|$)/i.test(request.headers.get('content-type') || '')) return null;
  if (Number(request.headers.get('content-length')) > 32 || !request.body) return null;
  const reader = request.body.getReader();
  let bytes = 0, token = '';
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if(done)break;
      bytes += value.byteLength;
      if(bytes>32) {await reader.cancel();return null;}
      token += new TextDecoder().decode(value);
    }
  } finally {reader.releaseLock();}
  return /^[a-f0-9]{32}$/.test(token) ? token : null;
}

export class VisitorCounter extends DurableObject {
  async fetch(request) {
    const day = moscowDay();
    let hash;
    if (request.method === 'POST') {
      const token = await tokenBody(request);
      if (!token) return response({error:'invalid_visit'},400,null);
      const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode('vantan-trainer-visitor-v1:' + token));
      hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('');
    }
    const sql = this.ctx.storage.sql;
    const data = this.ctx.storage.transactionSync(() => {
      initialise(sql, day);
      if (hash) record(sql, day, hash);
      return snapshot(sql, day);
    });
    return response(data,200,null);
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin');
    if (new URL(request.url).pathname !== '/visitors') return response({error:'not_found'},404,origin);
    if (origin && origin !== SITE) return response({error:'forbidden'},403,origin);
    if (request.method === 'OPTIONS') {
      if(origin!==SITE) return response({error:'forbidden'},403,origin);
      return new Response(null,{status:204,headers:{...cors(origin),'access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'Content-Type','access-control-max-age':'600','cache-control':'no-store'}});
    }
    if (!['GET','POST'].includes(request.method)) return response({error:'method'},405,origin);
    if (request.method === 'POST' && origin !== SITE) return response({error:'forbidden'},403,origin);
    // Browser-level privacy signal; a counting request with GPC or DNT is read-only.
    const readOnly = request.headers.get('sec-gpc') === '1' || request.headers.get('dnt') === '1';
    try {
      const counter = env.VISITOR_COUNTER.get(env.VISITOR_COUNTER.idFromName('trainer'));
      const internal = readOnly && request.method === 'POST' ? new Request(request.url, {method:'GET'}) : request;
      const result = await counter.fetch(internal);
      const payload = await result.json();
      return response(payload,result.status,origin);
    } catch {
      return response({error:'unavailable'},503,origin);
    }
  }
};
