// Script instalado na página de vendas:
//   <script src="https://SEU-SERVIDOR/r/t.js?c=CHAVE_DA_CONTA" async></script>
// (sem ?c= os dados vão para o dono do servidor)
// 1. Guarda as UTMs do anúncio (última origem com UTM vence) e os cookies da Meta (_fbc/_fbp).
// 2. Cria um id de visitante e registra a visita no servidor.
// 3. Acrescenta UTMs + sck=<id do visitante> a todo link que sai da página (checkout),
//    para o gateway devolver a origem no webhook da venda.

export function gerarScript(baseUrl: string, chave = "") {
  return `(function(){
  if (window.__rastreio) return; window.__rastreio = true;
  var API = ${JSON.stringify(baseUrl)};
  var CONTA = ${JSON.stringify(chave)};
  var CHAVES = ["utm_source","utm_medium","utm_campaign","utm_content","utm_term"];
  var DIAS = 30;
  function ls(k, v){ try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch(e){} }
  function cookie(n){ var m = document.cookie.match(new RegExp("(?:^|; )" + n + "=([^;]*)")); return m ? decodeURIComponent(m[1]) : ""; }
  function setCookie(n, v){ try { var d = location.hostname.split(".").slice(-2).join("."); document.cookie = n + "=" + encodeURIComponent(v) + ";path=/;max-age=" + (DIAS*86400) + (/\\./.test(d) && !/^\\d+\\.\\d+$/.test(d) ? ";domain=." + d : ""); } catch(e){} }
  function novoId(){ return (Date.now().toString(36) + Math.random().toString(36).slice(2, 10)); }

  var q = new URLSearchParams(location.search);
  var vid = q.get("sck") && /^[a-z0-9]{10,24}$/.test(q.get("sck")) ? q.get("sck") : (cookie("_rt_vid") || ls("_rt_vid") || novoId());
  setCookie("_rt_vid", vid); ls("_rt_vid", vid);

  var salvo = {}; try { salvo = JSON.parse(ls("_rt_utm") || "{}") || {}; } catch(e){}
  var temNova = CHAVES.some(function(k){ return q.get(k); });
  if (temNova) { salvo = {}; CHAVES.forEach(function(k){ if (q.get(k)) salvo[k] = q.get(k); }); salvo.em = Date.now(); }
  if (salvo.em && Date.now() - salvo.em > DIAS*86400000) salvo = {};
  ["fbclid","gclid","ttclid"].forEach(function(k){ if (q.get(k)) salvo[k] = q.get(k); });
  ls("_rt_utm", JSON.stringify(salvo));

  var fbc = cookie("_fbc");
  if (!fbc && q.get("fbclid")) { fbc = "fb.1." + Date.now() + "." + q.get("fbclid"); setCookie("_fbc", fbc); }

  function enviar(tipo, extra){
    var dados = { tipo: tipo, c: CONTA || undefined, vid: vid, pagina: location.href, referrer: document.referrer, fbc: cookie("_fbc") || fbc, fbp: cookie("_fbp") };
    for (var k in salvo) if (k !== "em") dados[k] = salvo[k];
    for (var e in (extra||{})) dados[e] = extra[e];
    var corpo = JSON.stringify(dados);
    try { if (navigator.sendBeacon && navigator.sendBeacon(API + "/r/evento", new Blob([corpo], { type: "text/plain" }))) return; } catch(e){}
    try { fetch(API + "/r/evento", { method: "POST", body: corpo, headers: { "Content-Type": "text/plain" }, keepalive: true, mode: "no-cors" }); } catch(e){}
  }

  function decorar(a){
    try {
      if (!a.href || !/^https?:/.test(a.href)) return;
      var u = new URL(a.href);
      if (u.host === location.host || /(^|\\.)(wa\\.me|whatsapp\\.com|instagram\\.com|facebook\\.com)$/.test(u.hostname)) return;
      CHAVES.forEach(function(k){ if (salvo[k] && !u.searchParams.get(k)) u.searchParams.set(k, salvo[k]); });
      if (!u.searchParams.get("sck")) u.searchParams.set("sck", vid);
      if (u.href !== a.href) a.href = u.href;
    } catch(e){}
  }
  function decorarTudo(){ var l = document.getElementsByTagName("a"); for (var i = 0; i < l.length; i++) decorar(l[i]); }

  document.addEventListener("click", function(ev){
    var a = ev.target && ev.target.closest ? ev.target.closest("a") : null;
    if (!a) return;
    decorar(a);
    try { if (new URL(a.href).host !== location.host) enviar("checkout", { destino: a.href.split("?")[0] }); } catch(e){}
  }, true);

  // API para botões que abrem o checkout por JavaScript: location.href = Rastreio.link(url)
  window.Rastreio = { vid: vid, link: function(url){ var a = document.createElement("a"); a.href = url; decorar(a); return a.href; } };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", decorarTudo); else decorarTudo();
  if (window.MutationObserver) new MutationObserver(decorarTudo).observe(document.documentElement, { childList: true, subtree: true });
  enviar("pagina");
})();`;
}
