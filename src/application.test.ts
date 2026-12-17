import { expect, test } from 'vitest'
import { canReadApplications, submit } from '../cloudbase/functions/applications.js'
import type { Application } from './application.js'
import { sample } from './sample.js'

test('one receipt per request',async()=>{
  const rows = new Map<string, Application>()
  const insert = async (data:Application) => {
    const created = !rows.has(data.request_id)
    if(created) rows.set(data.request_id,data)
    return {created,original:rows.get(data.request_id)!}
  }
  expect(await submit(sample,insert,'demo')).toEqual({status:201,request_id:sample.request_id})
  expect((await submit(sample,insert,'demo')).status).toBe(200)
  expect((await submit({...sample,name:'Other'},insert,'demo')).status).toBe(409)
  expect(rows.size).toBe(1)
})
test.each([{email:'invalid'},{consent:false},{accounts:[]},{works:['http://example.org']},
  {accounts:[{...sample.accounts[0],followers:-1}]}])('reject invalid input %o',async change=>{
  expect(await submit({...sample,...change},async()=>{throw Error('unexpected insert')},'demo')).toEqual({status:422})
})
test('only active authorized staff',()=>{
  const valid = {enabled:true,expiresAtMs:Date.now()+60000,roles:['applications.read']}
  expect(canReadApplications(valid)).toBe(true)
  for(const user of [null,{...valid,enabled:false},{...valid,expiresAtMs:0},{...valid,roles:[]}])
    expect(canReadApplications(user)).toBe(false)
})
