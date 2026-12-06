import {db,only,json,fail,requireAdmin} from '../../lib/common.js';

export default async function handler(req,res){
 if(!only(req,res,'GET')||!await requireAdmin(req,res))return;
 try{
  const {data,error}=await db().from('pedidos')
   .select('id,created_at,pedido_items!inner(pedido_id)')
   .order('created_at',{ascending:false}).order('id',{ascending:false})
   .limit(1).limit(1,{referencedTable:'pedido_items'}).maybeSingle();
  if(error)throw error;
  return json(res,200,{latest:data?{id:data.id,time:data.created_at}:null});
 }catch(e){return fail(res,e)}
}
