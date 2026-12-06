// Contract: https://api.dropi.cl/integrations/documentation
const API = 'https://api.dropi.cl/integrations';
const PACK = '47c8d57c-283e-4d87-922a-df8c3322f3cc';
const normalize = (v) => String(v??'').normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase();
const clean = (v) => typeof v==='string' ? v.trim() : '';
const positive = (x) => Number.isSafeInteger(x) && x>0;
const fail = (code) => { throw new Error(code); };

export function dropiConfig(env=process.env){
  if(env.VERCEL_ENV!=='production'||env.DROPI_DISPATCH_ENABLED!=='true'||
     env.DROPI_CHILE_COD_VERIFIED!=='true') return null;
  const key=clean(env.DROPI_INTEGRATION_KEY), ownerId=Number(env.DROPI_CHILE_OWNER_ID);
  return key&&positive(ownerId)?{key,ownerId}:null;
}
export function pilotOrder(o) {
  if(o?.estado!=='confirmado'||o.metodo_pago!=='contra_entrega') fail('not_confirmed');
  const city=normalize(o.comuna), address=clean(o.direccion), name=clean(o.nombre);
  if(normalize(o.region)!=='coquimbo'||!['la serena','coquimbo'].includes(city)) fail('outside_pilot');
  if(name.length<2 || address.length<5 || !/^569\d{8}$/.test(o.telefono||'')) fail('invalid_customer');
  const line=o.pedido_items?.length===1?o.pedido_items[0]:null;
  if(!line||line.producto_id!==PACK||line.cantidad!==1||
     line.precio_unitario!==24990||line.subtotal!==24990||o.total!==24990) fail('unmapped_cart');
  return {city,name,address,phone:o.telefono,reference:clean(o.referencia),id:o.id};
}
export function resolveCity(departments,city) {
  if(!Array.isArray(departments)) fail('invalid_locations');
  const matches=departments.filter(d=>['coquimbo','region de coquimbo'].includes(normalize(d?.name)))
    .flatMap(d=>Array.isArray(d.cities)?d.cities:[])
    .filter(c=>normalize(c?.name)===city&&positive(c.id));
  if(matches.length!==1) fail('city_unresolved');
  return matches[0].id;
}
export function chileClient({key,ownerId}, fetcher=fetch){
  async function call(path,{method='GET',body}={}){
    const r=await fetcher(API+path,{
      method, redirect:'error', signal:AbortSignal.timeout(4500),
      headers:{accept:'application/json','dropi-integration-key':key,...(body?{'content-type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})
    });
    if(!r.ok)fail('dropi_http_'+r.status);
    return r.json();
  }
  return {
    async prepare(order){
      const [account,locations]=await Promise.all([
        call('/whoiam',{method:'POST'}),call('/department/all/with-cities')
      ]);
      if(account?.id!==ownerId) fail('dropi_account_mismatch');
      const city=resolveCity(locations,order.city);
      return {
        client_name:order.name, client_phone:order.phone, client_address:order.address,
        city_id:city, products:[{product_id:169407,quantity:2,price:12495}],
        payment_method:'CONTRAENTREGA',
        ...(order.reference?{additional_info:order.reference}:{}),
        observations:'Referencia Dropnova '+order.id
      };
    },
    async create(body){
      const result=await call('/orders/myorders',{method:'POST',body});
      if(result?.isSuccess!==true||!positive(result.order_id)) fail('unclear_order_response');
      return String(result.order_id);
    },
    async guide(orderId){
      if(!positive(Number(orderId))) fail('invalid_dropi_order');
      const account=await call('/whoiam',{method:'POST'});
      if(account?.id!==ownerId) fail('dropi_account_mismatch');
      const result=await call('/orders/myorders/'+encodeURIComponent(orderId));
      if(result?.id!==Number(orderId)) fail('unexpected_dropi_order');
      const guide=clean(result.guide_number);
      return /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(guide)?guide:null;
    }
  };
}

export async function dispatchConfirmed({order,repo,client}){
  const previous=await repo.get(order.id);
  if(previous) return previous;
  let body;
  try{body=await client.prepare(pilotOrder(order));}
  catch(e){
    const code=['not_confirmed','outside_pilot','invalid_customer','unmapped_cart','city_unresolved',
      'dropi_account_mismatch','invalid_locations'].includes(e.message)?e.message:'preflight_failed';
    return {state:'blocked',reason:code};
  }
  if(!await repo.claim(order.id)) return await repo.get(order.id)||{state:'blocked',reason:'not_confirmed'};
  let dropi_order_id;
  try{dropi_order_id=await client.create(body);}
  catch{
    const state={state:'review',reason:'delivery_uncertain'};
    await repo.finish(order.id,state);
    return state;
  }
  const state={state:'accepted',dropi_order_id};
  await repo.finish(order.id,state);
  return state;
}

export function dropiRepo(c){
  return {
    async get(id){
      const {data,error}=await c.from('dropi_dispatches').select('state,dropi_order_id,guide,reason,updated_at').eq('pedido_id',id).maybeSingle();
      if(error) throw error;return data;
    },
    async claim(id){
      const {data,error}=await c.rpc('claim_dropi_dispatch',{p_order:id});
      if(error) throw error;return data===true;
    },
    async finish(id,state){
      const {data,error}=await c.from('dropi_dispatches').update({...state,updated_at:new Date().toISOString()})
        .eq('pedido_id',id).eq('state','sending').select('pedido_id').maybeSingle();
      if(error||!data) throw new Error('dropi_record_unresolved');
    },
    async syncGuide(id,dispatch,client){
      if(!dispatch||dispatch.state!=='accepted'||dispatch.guide||!(Date.parse(dispatch.updated_at)<Date.now()-300000))return dispatch;
      // Acquire a refresh slot first to rate-limit parallel panel views.
      const {data,error}=await c.from('dropi_dispatches').update({updated_at:new Date().toISOString()})
        .eq('pedido_id',id).eq('updated_at',dispatch.updated_at).select('pedido_id').maybeSingle();
      if(error||!data)return dispatch;
      try{
        const guide=await client.guide(dispatch.dropi_order_id);
        if(!guide)return dispatch;
        const {error:e}=await c.from('dropi_dispatches').update({guide}).eq('pedido_id',id);
        return e?dispatch:{...dispatch,guide};
      }catch{return dispatch;}
    }
  };
}
