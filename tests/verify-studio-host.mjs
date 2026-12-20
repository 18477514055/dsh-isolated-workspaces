import assert from 'node:assert/strict'
const root = '/dsh-isolated-workspaces'
export async function checkStudio(origin,cookie,existing) {
  const post = async (key,body) => {
    const res = await fetch(origin+root+'/studio/'+key,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)})
    const data = await res.json()
    assert.ok(res.ok && data.ok,key+' / '+body.action+': '+data.error)
    return data
  }
  const health = await (await fetch(origin+root+'/health',{headers:{cookie}})).json()
  assert.equal(health.studio.active,true)
  assert.deepEqual(health.failures,[])
  assert.equal((await fetch(origin+root+'/studio/presets.mjs')).status,401)
  const forged = await fetch(origin+root+'/studio/presets',{method:'POST',headers:{cookie,origin:'https://invalid.example','content-type':'application/json'},body:'{}'})
  assert.equal(forged.status,403)
  const roster=await post('presets',{action:'list'})
  assert.ok(roster.canPublish && roster.bases.includes('standard'),JSON.stringify(roster))
  let id=existing
  if (!id) {
    const recipe={name:'Workspace E2E',base:'standard',groups:{'builtin:shell':'off'},prompt:'Disposable test recipe.'}
    const p=await post('presets',{action:'preview',recipe})
    assert.ok(p.tools.length && p.token)
    const result=await post('presets',{action:'publish',recipe,token:p.token,revision:p.revision})
    assert.equal(result.registered,true);id=result.id
    assert.equal(result.gateErrors,0)
  } else assert.ok(roster.entries.some(row=>row.id===id && row.registered),'Missing restored native preset')
  const catalog=await (await fetch(origin+root+'/preset-swap/state',{headers:{cookie}})).json()
  assert.ok(catalog.presets?.some(row=>row.id===id),JSON.stringify(Object.keys(catalog)))
  console.log('Studio: native preset '+(existing?'restored':'published')+' and visible in Host selector')
  assert.deepEqual(health.studio.failures,{})
  for (const mod of ['presets','flows','knowledge','dashboard']) {
    const res=await fetch(origin+root+'/studio/'+mod+'.mjs',{headers:{cookie}})
    assert.ok(res.ok && /javascript/.test(res.headers.get('content-type')),mod)
    await post(mod,{action:'list'})
  }
  console.log('Studio: all authenticated panels and list actions PASS')
  if (!existing) {
    const toggle = async studioDisabled => {
      const result=await fetch(origin+root+'/space-settings',{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({patch:{studioDisabled}})})
      const data=await result.json();assert.ok(data.ok);return data
    }
    assert.equal((await toggle(['flows'])).needsReload,true)
    assert.equal((await fetch(origin+root+'/studio/flows.mjs',{headers:{cookie}})).status,403)
    await post('knowledge',{action:'list'})
    assert.equal((await toggle([])).needsReload,false)
    await post('flows',{action:'list'})
    console.log('Studio: individual disable, unrelated module and restore PASS')
  }
  return id
}
