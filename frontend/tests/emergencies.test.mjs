import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEmergencyPoller} from '../src/emergency/poller.ts';
import {createEmergencyService} from '../src/services/emergencies.ts';
import {activeSOS} from '../src/emergency/types.ts';
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const requests=[],data=[],errors=[],timers=new Map();let visible=true,id=0;
  const poller=createEmergencyPoller({isVisible:()=>visible,load:signal=>new Promise((resolve,reject)=>requests.push({signal,resolve,reject})),onData:value=>data.push(value),onError:error=>errors.push(error),
    schedule:(fn,ms)=>{timers.set(++id,{fn,ms});return id},cancel:key=>timers.delete(key)});
  return{poller,requests,data,errors,timers,hide:()=>{visible=false;poller.pause()},show:()=>{visible=true;poller.refresh()}};
}
test('SOS polling is serial and coalesces refreshes during an in-flight request',async()=>{
  const f=fixture();f.poller.start();f.poller.refresh();f.poller.refresh();assert.equal(f.requests.length,1);
  f.requests[0].resolve({activeCount:1});await flush();assert.equal(f.requests.length,2);assert.equal(f.timers.size,0);
  f.requests[1].resolve({activeCount:1});await flush();assert.equal(f.timers.size,1);assert.equal([...f.timers.values()][0].ms,5000);f.poller.stop();
});
test('hidden pages abort polling and focus refreshes immediately without stale data',async()=>{
  const f=fixture();f.poller.start();f.hide();assert.equal(f.requests[0].signal.aborted,true);
  f.requests[0].resolve({privateRecord:'old'});await flush();assert.deepEqual(f.data,[]);assert.equal(f.timers.size,0);
  f.show();assert.equal(f.requests.length,2);f.requests[1].resolve({activeCount:2});await flush();assert.deepEqual(f.data,[{activeCount:2}]);f.poller.stop();
});
test('logout cleanup cancels requests and timers and ignores late completion',async()=>{
  const f=fixture();f.poller.start();f.poller.stop();f.requests[0].resolve({privateRecord:'previous user'});await flush();assert.deepEqual(f.data,[]);assert.equal(f.timers.size,0);assert.equal(f.requests[0].signal.aborted,true);
});
test('polling failures allow retry and never fabricate an empty emergency list',async()=>{
  const f=fixture();f.poller.start();f.requests[0].reject(Error('unavailable'));await flush();assert.equal(f.errors.length,1);assert.deepEqual(f.data,[]);assert.equal(f.timers.size,1);f.show();f.requests[1].resolve({activeCount:1});await flush();assert.equal(f.data[0].activeCount,1);f.poller.stop();
});
test('emergency client forwards exact versions, confirmation and operation keys through existing transport',async()=>{
  const calls=[],client=new Proxy({},{get:(_target,method)=>(...args)=>{calls.push({method,args});return Promise.resolve({data:{}})}});
  const service=createEmergencyService(client);assert.equal(calls.length,0);
  const body={shelterId:'SH-1',emergencyType:'EXTREME_COLD',peopleAffected:20,additionalBlanketsRequested:10,description:'Fictional shelter needs assistance.',confirmed:true};
  await service.create(body,{idempotencyKey:'sos-operation'});await service.transition('SOS-1','acknowledge',{version:1},{idempotencyKey:'ack-operation'});
  await service.reconcile('SOS-1',{version:2,requirementVersion:3,decision:'EXCLUDED_PENDING_UPDATE',note:'Not yet represented in requirements.'},{idempotencyKey:'reconcile-operation'});
  assert.deepEqual(calls[0],{method:'post',args:['/emergencies',body,{idempotencyKey:'sos-operation'}]});
  assert.equal(calls[1].args[0],'/emergencies/SOS-1/acknowledge');assert.deepEqual(calls[1].args[1],{version:1});
  assert.equal(calls[2].args[0],'/emergencies/SOS-1/reconcile-demand');assert.throws(()=>service.get('../another-tenant'));
});
test('resolved and cancelled SOS requests do not count as active emergencies',()=>{
  assert.equal(activeSOS('OPEN'),true);assert.equal(activeSOS('ACKNOWLEDGED'),true);assert.equal(activeSOS('IN_PROGRESS'),true);assert.equal(activeSOS('RESOLVED'),false);assert.equal(activeSOS('CANCELLED'),false);
});
