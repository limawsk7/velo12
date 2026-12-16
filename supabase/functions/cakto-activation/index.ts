import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const SUPABASE_URL=Deno.env.get("SUPABASE_URL")!,SERVICE_ROLE=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const APP_URL="https://velo-web-production-10c44cdf.up.railway.app/reset-password";
const supabase=createClient(SUPABASE_URL,SERVICE_ROLE,{auth:{persistSession:false}});
const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
 if(req.method!=="POST")return reply({error:"Método não permitido"},405);
 let body:any;try{body=await req.json()}catch{return reply({error:"Solicitação inválida"},400)}
 if(body?.action==="finish"){
  const accessToken=(req.headers.get("Authorization")??"").replace(/^Bearer\s+/i,"").trim();
  if(!accessToken)return reply({error:"Sessão não encontrada."},401);
  const {data:userData,error:userError}=await supabase.auth.getUser(accessToken);
  if(userError||!userData.user)return reply({error:"Sessão inválida."},401);
  const {error}=await supabase.from("payment_orders").update({activation_completed_at:new Date().toISOString()}).eq("provider","cakto").eq("auth_user_id",userData.user.id).eq("activation_allowed",true).is("activation_completed_at",null);
  if(error)return reply({error:"Não foi possível registrar a ativação."},500);
  return reply({success:true,completed:true});
 }
 const email=String(body?.email??"").trim().toLowerCase(),name=String(body?.name??"").trim();
 if(!/^\S+@\S+\.\S+$/.test(email)||name.length<2||name.length>100)return reply({error:"Informe seu nome e um e-mail válido."},400);
 const {data:order,error}=await supabase.from("payment_orders").select("id,plan,amount_cents,expires_at,auth_user_id,activation_allowed,activation_completed_at").eq("provider","cakto").eq("email",email).in("plan",["base","pro","business"]).eq("status","paid").order("created_at",{ascending:false}).limit(1).maybeSingle();
 if(error)return reply({error:"Não foi possível consultar a compra."},500);
 if(!order)return reply({error:"Não encontramos uma compra aprovada com esses dados.",code:"ORDER_NOT_FOUND"},404);
 if(!order.activation_allowed)return reply({error:"Este e-mail já possui uma conta. Entre usando sua senha habitual.",code:"ACCOUNT_ALREADY_EXISTS"},409);
 if(order.activation_completed_at)return reply({error:"Esta conta já foi ativada. Entre com seu e-mail e senha.",code:"ALREADY_ACTIVATED"},409);
 if(order.expires_at && new Date(order.expires_at).getTime() <= Date.now())return reply({error:"O período deste plano terminou. Entre em contato com o suporte para renovar o acesso.",code:"PLAN_EXPIRED"},410);
 if(!order.auth_user_id)return reply({error:"Seu pagamento foi localizado, mas a conta ainda está sendo preparada. Aguarde alguns instantes e tente novamente.",code:"ACCOUNT_PENDING"},409);
 if(!order.activation_allowed)return reply({error:"Este e-mail já possui uma conta. Entre usando sua senha habitual.",code:"ACCOUNT_ALREADY_EXISTS"},409);
 if(order.activation_completed_at)return reply({error:"Esta conta já foi ativada. Entre com seu e-mail e senha.",code:"ALREADY_ACTIVATED"},409);
 await supabase.auth.admin.updateUserById(order.auth_user_id,{user_metadata:{full_name:name,name}});
 const {data:linkData,error:linkError}=await supabase.auth.admin.generateLink({type:"recovery",email,options:{redirectTo:APP_URL}});
 if(linkError||!linkData.properties?.action_link)return reply({error:"Não foi possível gerar o acesso seguro. Tente novamente em instantes."},500);
 return reply({actionLink:linkData.properties.action_link,plan:order.plan,expiresAt:order.expires_at,expiresInMinutes:60});
});