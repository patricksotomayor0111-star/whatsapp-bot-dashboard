const path=require("path"),fs=require("fs"),os=require("os");
// Grupos "solo autorizados" elegidos desde el panel (antes fijo: REPORTES)
// y el resumen del día. Se corre con: node soloAutorizados.prueba.js
const D=fs.mkdtempSync(path.join(os.tmpdir(),"solo-"));process.env.DATA_DIR=D;delete process.env.ANTHROPIC_API_KEY;
const R="./";
const bot=require(R+"bot");const ne=require(R+"numberExceptions");const solo=require(R+"soloAutorizados");const res=require(R+"resumenDia");const sectors=require(R+"sectors");
let f=0;const ok=(c,n)=>{console.log((c?"  ok  ":"  FALLA  ")+n);if(!c)f++;};
const G="120363000000000001@g.us",H="120363000000000002@g.us";
bot.botState.groups.push({id:G,name:"REPORTES BOX DELIVERY"},{id:H,name:"KAFFA COFFEE - BOX DELIVERY"});
ok(solo.es("reportes box delivery "),"REPORTES es solo autorizados por defecto");
ok(!bot.probarFrase("moto porfa",G,"999888777").detecta,"en REPORTES un número cualquiera no activa");
ne.addException(G,"960186738","Pendiente\nNueva frase especial");
ok(bot.probarFrase("Pendiente\nNueva frase especial",G,"960186738").detecta,"la frase nueva del número autorizado sí activa");
ok(bot.probarFrase("moto porfa",H,"999888777").detecta,"KAFFA normal: cualquiera activa");
solo.cambiar("KAFFA COFFEE - BOX DELIVERY",true);
ok(!bot.probarFrase("moto porfa",H,"999888777").detecta,"KAFFA solo autorizados: ya no activa cualquiera");
ok(JSON.parse(fs.readFileSync(path.join(D,"solo-autorizados.json"))).nombres.length===2,"se guarda la lista");
solo.cambiar("KAFFA COFFEE - BOX DELIVERY",false);
ok(bot.probarFrase("moto porfa",H,"999888777").detecta,"al quitarlo vuelve a ser normal");
res.registrar(G,"REPORTES BOX DELIVERY");res.registrar(G,"REPORTES BOX DELIVERY");res.registrar(H,"KAFFA");
sectors.setGroupSector?.(H,"ptb");
const r=res.resumen(null,(id)=>sectors.getGroupSector(id),sectors.SECTOR_DEFS);
ok(r.total===3,"resumen: 3 pedidos hoy");
ok(r.sectores[0].grupos[0].n===2,"resumen: REPORTES con 2 arriba");
ok(r.fechas[0]===r.hoy,"resumen: hoy primero en la lista");
console.log(f?`${f} FALLAS`:"TODO OK");process.exit(f?1:0);
