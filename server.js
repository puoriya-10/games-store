const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const ADMIN_KEY = process.env.ADMIN_KEY;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const CATALOG = path.join(DATA, 'apps.json');
fs.mkdirSync(UPLOADS, { recursive: true });
if (!fs.existsSync(CATALOG)) fs.writeFileSync(CATALOG, '[]');

const readApps = () => { try { return JSON.parse(fs.readFileSync(CATALOG, 'utf8')); } catch { return []; } };
const send = (res, code, body, type='application/json; charset=utf-8') => { res.writeHead(code, {'content-type':type,'access-control-allow-origin':'*'}); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const safeName = name => path.basename(String(name || 'file')).replace(/[^\w.\-() ]/g, '_').slice(0,120) || 'file';
const mime = ext => ext === '.html' || ext === '.htm' ? 'text/html; charset=utf-8' : 'application/vnd.android.package-archive';

const server = http.createServer((req,res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, {'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'content-type,authorization'}); return res.end(); }
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res,200,{ok:true});
  if (req.method === 'GET' && url.pathname === '/api/apps') {
    const apps = readApps().map(a => ({...a,url:'/download/'+encodeURIComponent(a.id)}));
    return send(res,200,{apps});
  }
  if (req.method === 'GET' && url.pathname.startsWith('/download/')) {
    const id = path.basename(decodeURIComponent(url.pathname.slice('/download/'.length)));
    const app = readApps().find(a => a.id === id);
    if (!app) return send(res,404,{error:'File not found'});
    const file = path.join(UPLOADS, app.file);
    if (!fs.existsSync(file)) return send(res,404,{error:'File missing'});
    res.writeHead(200,{'content-type':mime(path.extname(app.file).toLowerCase()),'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(app.name),'content-length':fs.statSync(file).size});
    return fs.createReadStream(file).pipe(res);
  }
  if (req.method === 'POST' && url.pathname === '/api/upload') {
    if (!ADMIN_KEY || req.headers.authorization !== 'Bearer '+ADMIN_KEY) return send(res,401,{error:'Unauthorized'});
    const name = safeName(url.searchParams.get('name') || 'upload');
    const ext = path.extname(name).toLowerCase();
    if (!['.apk','.html','.htm'].includes(ext)) return send(res,400,{error:'Only APK and HTML files are allowed'});
    const chunks=[]; let total=0; const limit=150*1024*1024;
    req.on('data',chunk=>{total+=chunk.length;if(total>limit){send(res,413,{error:'File too large'});req.destroy();}else chunks.push(chunk);});
    req.on('end',()=>{
      if (!total) return send(res,400,{error:'Empty file'});
      const id=crypto.randomUUID(); const file=id+ext;
      fs.writeFileSync(path.join(UPLOADS,file),Buffer.concat(chunks));
      const apps=readApps();apps.unshift({id,name,file,type:ext.slice(1),size:total, sizeLabel:(total/1024/1024).toFixed(2)+' MB',createdAt:new Date().toISOString()});
      fs.writeFileSync(CATALOG,JSON.stringify(apps,null,2));
      send(res,201,{ok:true,id,name});
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/rubika-webhook') {
    // Placeholder only: wire this to the verified Rubika update/file API before using it.
    return send(res,501,{error:'Rubika file handling is not configured yet'});
  }
  if (req.method === 'GET') {
    const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(PUBLIC, requested);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res,404,'Not found','text/plain; charset=utf-8');
    const ext=path.extname(file).toLowerCase();const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript'};
    res.writeHead(200,{'content-type':types[ext]||'application/octet-stream'});return fs.createReadStream(file).pipe(res);
  }
  send(res,404,{error:'Not found'});
});
server.listen(PORT,()=>console.log('Games Store listening on '+PORT));
