import test from 'node:test';
import assert from 'node:assert/strict';
import {dropiConfig,pilotOrder,resolveCity,chileClient,dispatchConfirmed} from '../lib/dropi-chile.js';
const cfg={key:'test-only',ownerId:12};
const order={id:'15aa00cf-c344-4d55-96bd-90c0fd49181d',nombre:'Persona Simulada',telefono:'56900000000',direccion:'Avenida Ficticia 123',comuna:'La Serena',region:'Coquimbo',estado:'confirmado',metodo_pago:'contra_entrega',total:24990,pedido_items:[{producto_id:'47c8d57c-283e-4d87-922a-df8c3322f3cc',precio_unitario:24990,subtotal:24990,cantidad:1}]};
const locations=[{name:'Región de Coquimbo',cities:[{id:99,name:'La Serena'}]}];
const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
function memory(){
 let record=null;
 return {get:async()=>record,claim:async()=>{if(record)return false;record={state:'sending'};return true},finish:async(_,v)=>{record=v}};
}
test('disabled by default, including in Preview and without confirmed COD contract',()=>{
 const env={VERCEL_ENV:'production',DROPI_DISPATCH_ENABLED:'true',DROPI_CHILE_COD_VERIFIED:'true',DROPI_INTEGRATION_KEY:'test-only',DROPI_CHILE_OWNER_ID:'12'};
 assert.equal(dropiConfig({}),null);
 assert.equal(dropiConfig({...env,VERCEL_ENV:'preview'}),null);
 assert.equal(dropiConfig({...env,DROPI_CHILE_COD_VERIFIED:'false'}),null);
 assert.equal(dropiConfig({...env,DROPI_INTEGRATION_KEY:''}),null);
 assert.deepEqual(dropiConfig(env),cfg);
});
test('rejects unconfirmed, uncovered, incorrectly priced and unmapped orders before any Dropi calls',async()=>{
 let prepared=0;
 for (const edit of [{estado:'pendiente'},{comuna:'Santiago'},{total:24989},{pedido_items:[{...order.pedido_items[0],producto_id:'otro'}]}]){
  const r=await dispatchConfirmed({order:{...order,...edit},repo:memory(),client:{prepare:async()=>prepared++}});
  assert.equal(r.state,'blocked');
 }
 assert.equal(prepared,0);
});
test('resolves only an exact city in the matching department and rejects duplicates',()=>{
 assert.equal(resolveCity(locations,'la serena'),99);
 assert.throws(()=>resolveCity([...locations,...locations],'la serena'),/city_unresolved/);
 assert.throws(()=>resolveCity([{...locations[0],name:'Otra región'}],'la serena'),/city_unresolved/);
});
test('uses the official Chile URLs, sends two units for one pack and returns order ID before guide',async()=>{
 const seen=[];
 const fetcher=async(url,opt)=>{
  seen.push([url,opt]);assert.equal(opt.headers['dropi-integration-key'],'test-only');
  assert.equal(opt.redirect,'error');assert.ok(url.startsWith('https://api.dropi.cl/integrations/'));
  if(url.endsWith('/whoiam')) return json({id:12});
  if(url.endsWith('/department/all/with-cities')) return json(locations);
  if(url.endsWith('/myorders/8')) return json({id:8,guide_number:'MOCK-GUIA-99'});
  assert.equal(opt.method,'POST');
  const body=JSON.parse(opt.body);
  assert.equal(body.city_id,99);assert.equal(body.payment_method,'CONTRAENTREGA');
  assert.deepEqual(body.products,[{product_id:169407,quantity:2,price:12495}]);
  assert.equal(body.products[0].quantity*body.products[0].price,24990);
  return json({isSuccess:true,order_id:8});
 };
 const client=chileClient(cfg,fetcher);
 const result=await dispatchConfirmed({order,repo:memory(),client});
 assert.deepEqual(result,{state:'accepted',dropi_order_id:'8'});
 assert.equal(await client.guide('8'),'MOCK-GUIA-99');
 assert.equal(seen.filter(([url])=>url.endsWith('/orders/myorders')).length,1);
});
test('wrong account blocks the POST; no data is sent to Dropi during preflight',async()=>{
 const client=chileClient(cfg,async(url,opt)=>{
  assert.equal(opt.body,undefined);
  if(url.endsWith('/whoiam'))return json({id:123});
  assert.ok(url.endsWith('/with-cities'));return json(locations);
 });
 const result=await dispatchConfirmed({order,repo:memory(),client});
 assert.deepEqual(result,{state:'blocked',reason:'dropi_account_mismatch'});
});
test('two concurrent confirmations send one POST, while future clicks reuse the result',async()=>{
 const repo=memory();let attempts=0;
 const client={prepare:async()=>({}),create:async()=>{attempts++;return '42'}};
 const options={order,repo,client};
 await Promise.all([dispatchConfirmed(options),dispatchConfirmed(options)]);
 assert.equal((await dispatchConfirmed(options)).dropi_order_id,'42');assert.equal(attempts,1);
});
test('timeout, rejection or unexpected responses are held for reconciliation, never retried',async()=>{
 for(const response of [null,json({},500),json({isSuccess:true})]){
  const repo=memory();let posts=0;
  const client=chileClient(cfg,async(url)=>{
   if(url.endsWith('/whoiam'))return json({id:12});
   if(url.endsWith('/with-cities'))return json(locations);
   posts++;if(response)return response;throw new Error('timeout');
  });
  const o={order,repo,client};
  assert.equal((await dispatchConfirmed(o)).state,'review');
  assert.equal((await dispatchConfirmed(o)).state,'review');assert.equal(posts,1);
 }
});
