import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {gzipSync} from 'node:zlib'
import assert from 'node:assert/strict'

// 从待测仓库加载锁定的 TypeScript。统计范围由目录与迁移清单共同决定。
const [repo,out,...moved] = process.argv.slice(2)
assert.ok(repo && out,'node measure-code.mjs <repo> <new.json> [additional-relative-path...]')
const root = path.resolve(repo)
const requireAtRepo=createRequire(path.join(root,'package.json'))
const ts = requireAtRepo('typescript')
const read = p => fs.readFileSync(path.join(root,p))
const hash = buf => createHash('sha256').update(buf).digest('hex')
const files = dir => fs.readdirSync(path.join(root,dir),{recursive:true,withFileTypes:true}).filter(d=>d.isFile()).map(d=>path.relative(root,path.join(d.parentPath,d.name)).split(path.sep).join('/')).sort()
const srcList = files('src').filter(f=>/\.[cm]?[jt]sx?$/.test(f) && !f.endsWith('.d.ts'))
const extra = moved.map(d=>d.replace(/\\/g,'/').replace(/\/+$/,''))
for (const f of extra) assert.ok(srcList.some(n=>n===f || n.startsWith(f+'/')),'附加范围内无源码 '+f)
function measure(f) {
  const data=read(f)
  const src=data.toString('utf8')
  const ast=ts.createSourceFile(f,src,ts.ScriptTarget.Latest,true)
  assert.equal(ast.parseDiagnostics.length,0,'解析失败 '+f)
  const lines=new Set()
  let tokens=0
  function visit(n) {
    if (n.kind===ts.SyntaxKind.EndOfFileToken) return
    if (n.kind<=ts.SyntaxKind.LastToken) {
      const start=n.getStart(ast)
      const raw=src.slice(start,n.end)
      if (!raw.trim()) return
      tokens++
      const line=ast.getLineAndCharacterOfPosition(start).line
      raw.split(/\r\n?|\n|\u2028|\u2029/).forEach((row,i)=>{if(row.trim())lines.add(line+i)})
    } else n.getChildren(ast).forEach(visit)
  }
  visit(ast)
  const core= f==='src/App.tsx' || f.startsWith('src/engine/') || extra.some(x=>f===x || f.startsWith(x+'/'))
  return {f,core,sloc:lines.size,tokens,sha256:hash(data)}
}
const sources=srcList.map(measure)
const summary=(list,keys)=>Object.fromEntries(keys.map(k=>[k,list.reduce((n,row)=>n+row[k],0)]))
const core=summary(sources.filter(s=>s.core),['sloc','tokens'])
const src=summary(sources,['sloc','tokens'])
const manifest=JSON.parse(read('dist/.vite/manifest.json'))
assert.equal(manifest['index.html'].isEntry,true)
const deps=new Set(), seen=new Set()
function include(name){
  if(seen.has(name))return
  seen.add(name)
  const d=manifest[name]
  assert.ok(d,'清单缺少静态依赖 '+name)
  deps.add(d.file)
  for (const f of d.css || [])deps.add(f)
  for (const child of d.imports || [])include(child)
}
include('index.html')
const bundles=files('dist/assets').filter(f=>/\.(?:m?js|css)$/.test(f)).map(f=>{
  const b=read(f)
  const name=f.slice('dist/'.length)
  return {name,entry:deps.has(name),bytes:b.length,gzip:gzipSync(b,{level:9}).length,sha256:hash(b)}
})
for(const f of deps)assert.ok(bundles.some(b=>b.name===f),'产物缺失 '+f)
const entry=summary(bundles.filter(b=>b.entry),['bytes','gzip'])
const all=summary(bundles,['bytes','gzip'])
// 基线生产页依赖这些工具样式。缺失时，先排除外层忽略规则导致的扫描缺失。
const css = bundles.filter(b=>b.entry && b.name.endsWith('.css')).map(b=>read('dist/'+b.name).toString('utf8')).join('\n')
for (const name of ['.w-full{','.h-full{','.fixed{']) assert.ok(css.includes(name),'入口 CSS 缺少 '+name+'，请先确认样式扫描及实际画布尺寸')
const totals={core,src,entry,all}
const result={tool:'LangCore-1.1',node:process.version,typescript:ts.version,zlib:process.versions.zlib,lockSha256:hash(read('package-lock.json')),extendedScope:extra,totals,bundles,sources}
fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
console.log(totals,'coreFiles',sources.filter(s=>s.core).length,'allFiles',sources.length)
console.table(sources.filter(s=>s.core).sort((a,b)=>b.sloc-a.sloc).slice(0,6).map(({f,sloc,tokens})=>({f,sloc,tokens})))
