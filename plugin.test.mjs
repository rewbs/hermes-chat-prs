import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const mocks = {
  '@hermes/plugin-sdk': `export const atom=()=>{}, Codicon={}, Dialog={}, DialogContent={}, DialogDescription={}, DialogTitle={},
    host={state:{connectionId:{get:()=> 'local'},gatewayProfile:{get:()=> 'default'}}}, icons={}, PALETTE_AREA='palette',
    queryClient={fetchQuery: opt=>opt.queryFn()}, useComposerSession=null, useQuery=null, useValue=null`,
  react: 'export const createElement=null,useEffect=null,useState=null'
}
registerHooks({ resolve(name, ctx, next) {
  return mocks[name] ? {url:'data:text/javascript,'+encodeURIComponent(mocks[name]), shortCircuit:true} : next(name,ctx)
} })
const {collect,scan,statuses} = await import('./plugin.js')
const {host} = await import('@hermes/plugin-sdk')
const owner = {connectionId:'local',profile:'default'}
const link = 'https://github.com/abc/xyz/pull/22'
const user = text => ({role:'user',text})
const tool = (output, command, exit_code=0) => ({role:'tool',name:'terminal',args:{command},content:JSON.stringify({output,exit_code})})

test('one PR per repository and number, URL evidence beats shorthand',()=>{
  const refs=collect([user('abc/xyz#22 and other/work#22'),{role:'assistant',text:`[PR](${link}/files#change) ${link.toUpperCase()}?a=b`}])
  assert.deepEqual(refs.map(r=>[r.key,r.explicit]),[['abc/xyz#22',true],['other/work#22',false]])
})
test('ignore unrelated issues, malformed links, search dumps and reasoning',()=>{
  assert.deepEqual(collect([user(`PR #22 github.com/a/b/issues/3 https://evil.github.com/abc/xyz/pull/22 ${link}x github.com/a/../pull/1 github.com/a/b/pull/0`),
    {role:'system',text:link},{role:'assistant',text:'',reasoning:link},tool(`search: ${link}`,'gh search prs'),tool(link,'gh pr create',1)]),[])
  assert.equal(collect([tool(`created\n${link}`,'gh pr create -R abc/xyz'),tool(link+'\n')]).length,1)
})
test('poll only appended rows and replace on a rewind, rejecting a late answer',async()=>{
  let pages=[{rows:[user(link)],reset:true,next_cursor:'a'},{rows:[],next_cursor:'a'}]
  const seen=[]
  host.request=async(method,params)=>{assert.equal(method,'session.transcript');seen.push(params.cursor);return {session_id:'s',...pages.shift()}}
  const controller=new AbortController()
  const first=await scan(owner,'s',null,controller.signal)
  assert.equal(first.refs.length,1)
  pages=[{rows:[user('abc/xyz#23')],reset:true,next_cursor:'b'},{rows:[],next_cursor:'b'}]
  const next=await scan(owner,'s',first,controller.signal)
  assert.deepEqual(next.refs.map(r=>r.number),[23]);assert.deepEqual(seen,[undefined,'a','a','b'])
  const stale=scan(owner,'s',next,controller.signal);controller.abort();await assert.rejects(stale,{name:'AbortError'})
})
test('same session id on a different connection never falls back to local',async()=>{
  const remote={...owner,connectionId:'other'}
  host.profileRoutes=async()=>[owner]
  await assert.rejects(scan(remote,'s',null,new AbortController().signal),/route unavailable/)
  host.profileRoutes=async()=>[remote]
  host.requestProfile=async(route)=>{assert.deepEqual(route,remote);return {session_id:'s',rows:[],reset:true,next_cursor:'a'}}
  assert.deepEqual((await scan(remote,'s',null,new AbortController().signal)).refs,[])
})
test('preview request sends only normalized PR identity and keeps individual failures local',async()=>{
  const paths=[]
  globalThis.window={hermesDesktop:{api:async req=>{
    assert.equal(req.method,'GET'); assert.equal(req.profile,'default');assert.equal(req.connectionId,'local')
    paths.push(req.path);if(req.path.endsWith('23')) throw new Error('offline')
    return {state:'draft',number:22,title:'sample'}
  }}}
  const result=await statuses(owner,collect([user(`Never send message content: ${link}?tracking=1 abc/xyz#23`)]),new AbortController().signal)
  assert.deepEqual(paths,['/api/git/github-pr?owner=abc&repo=xyz&number=22','/api/git/github-pr?owner=abc&repo=xyz&number=23'])
  assert.equal(result['abc/xyz#22'].state,'draft');assert.equal(result['abc/xyz#23'].state,'unknown')
})
