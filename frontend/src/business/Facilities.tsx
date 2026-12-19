import {useState} from 'react';
import {useAuth} from '../auth/AuthApp';
import {useRead} from '../winter/useRead';
import RiskSummary from '../winter/RiskSummary';
import {canReadIntelligence,display} from '../winter/model';
import type * as C from '../types/contracts';
import {ErrorState,SkeletonLoader} from '../components/ApiStates';
import {DataTable,Field,Filters,Heading,Modal,Notice,PageState,RecordInfo,formValues,num,str,useMutation,usePage} from './shared';
import {knownRequirement,populationInputs,resourceInputs,riskResources} from './shelter-inputs';

type Facility=C.Shelter|C.CollectionCentre;
export function ResourceInputs({record,creating=false}:{record?:C.Shelter;creating?:boolean}){
 return <><p>Leave both quantities empty when unknown. Enter 0 only when confirmed. Existing values are preserved when left empty.</p>
 <div className="biz-resource-inputs">{riskResources.map(resource=>{const known=record&&knownRequirement(record,resource);return <div className="biz-resource-row" key={resource}><strong>{resource}</strong>
 <Field label={resource+' required quantity'} name={'required_'+resource} type="number" min={0} step={1} required={creating&&resource==='BLANKET'} value={known?.requiredQuantity??''}/>
 <Field label={resource+' available quantity'} name={'available_'+resource} type="number" min={0} step={1} required={creating&&resource==='BLANKET'} value={known?.availableQuantity??''}/></div>})}</div></>
}
export function FacilityForm({shelter,record,onSave,busy,admin}:{admin:boolean;shelter:boolean;record?:Facility;onSave:(form:FormData,id:string)=>void;busy:boolean}){
 const [id]=useState(()=>record?.id??(shelter?'SH-':'CC-')+crypto.randomUUID()),s=record&&'people'in record?record:undefined;
 return <form onSubmit={e=>onSave(formValues(e),id)}><fieldset disabled={busy}><div className="biz-form-grid">
 <Field label="Name" name="name" value={record?.name}/><Field label="Address" name="address" value={record?.address??''}/><Field label="City" name="city" value={record?.city??''}/><Field label="State" name="state" value={record?.state??''}/><Field label="Area" name="area" value={record?.area}/><Field label="Latitude" name="lat" type="number" value={record?.lat}/><Field label="Longitude" name="lng" type="number" value={record?.lng}/>
 {admin&&<Field label="Status" name="status" value={record?.status??'ACTIVE'}><option>ACTIVE</option><option>INACTIVE</option></Field>}
 {shelter&&<>{admin&&<Field label="Maximum capacity" name="maxCapacity" type="number" required={!record} min={1} step={1} value={s?.maxCapacity??''}/>}
 <Field label="Current occupancy" name="currentOccupancy" type="number" min={0} step={1} value={s?.currentOccupancy??''}/>
 <Field label="Vulnerable population (optional if unknown)" name="vulnerablePopulation" type="number" required={false} min={0} step={1} value={s?.vulnerablePopulation??''}/>
 {admin&&<Field label="Assigned manager user ID" name="assignedManagerId" required={false} value={s?.assignedManagerId??''}/>}</>}</div>
 {shelter&&<p>Vulnerable residents cannot exceed occupancy. Emergency occupancy may exceed capacity; record actual counts.</p>}
 {shelter&&!record&&<><h3>Resource requirements</h3><ResourceInputs creating/></>}
 <button className="primary" type="submit">{busy?'Saving...':'Save '+(shelter?'shelter':'centre')}</button></fieldset></form>
}
export function RequirementsForm({record,onSave,busy}:{record:C.Shelter;onSave:(record:C.Shelter,requirements:C.PatchRequirementsBody['requirements'])=>Promise<boolean>;busy:boolean}){
 const [error,setError]=useState('');
 return <form onSubmit={e=>{const form=formValues(e);setError('');try{const requirements=resourceInputs(form,record);if(!requirements.length)throw Error('Enter a changed quantity before saving requirements.');void onSave(record,requirements)}catch(error){setError(error instanceof Error?error.message:'Review the resource quantities.')}}}>
 <fieldset disabled={busy}><h3>Update resource requirements</h3><ResourceInputs record={record}/>{error&&<p role="alert" className="wi-warning">{error}</p>}
 <p>Record available quantities from verified shelter stock. Physical delivery receipt uses the authorized confirmation workflow.</p><button className="primary">Update requirements</button></fieldset></form>
}
export default function Facilities({shelter=false}:{shelter?:boolean}){
 const {store,user,permissions}=useAuth(),admin=user?.role==='NGO_ADMIN';
 const [search,setSearch]=useState(''),[status,setStatus]=useState(''),[risk,setRisk]=useState(''),[selected,setSelected]=useState<string>(),[edit,setEdit]=useState<Facility|'new'>(),[validation,setValidation]=useState('');
 const mutation=useMutation();
 const page=usePage<Facility>(`facilities:${shelter}:${search}:${status}:${risk}`,async(cursor,signal)=>{
 const query={search:search||undefined,status:(status||undefined) as 'ACTIVE'|'INACTIVE'|undefined,limit:15,cursor};
 if(shelter)return (await store.services.shelters.list({...query,risk:(risk||undefined) as C.RiskLevel|undefined},{signal})).data;
 if(admin)return(await store.services.collectionCentres.list(query,{signal})).data;
 const result=(await store.services.collectionCentres.eligible({limit:100,cursor},{signal})).data;
 return {...result,items:result.items.filter(r=>!search||r.name.toLowerCase().includes(search.toLowerCase())) as Facility[]}});
 const detail=useRead<Facility|undefined>('facility:'+shelter+selected,async signal=>{if(!selected)return undefined;if(shelter)return(await store.services.shelters.get(selected,{signal})).data;if(admin)return(await store.services.collectionCentres.get(selected,{signal})).data;return undefined},!!selected&&(shelter||admin));
 const stock=useRead('centre-stock:'+selected,signal=>store.services.collectionCentres.inventory(selected!,{signal}).then(r=>r.data),!!selected&&!shelter&&admin);
 const shortages=useRead('shortages:'+selected,signal=>store.services.shelters.shortages(selected!,{signal}).then(r=>r.data),!!selected&&shelter);
 const intelligence=useRead('shelter-directory-risk',signal=>store.services.dashboard.intelligence({}, {signal}).then(r=>r.data),shelter&&canReadIntelligence(user?.role));
 const assessment=useRead('shelter-detail-risk:'+selected,signal=>store.services.ai.risk(selected!,{}, {signal}).then(r=>r.data),!!selected&&shelter&&canReadIntelligence(user?.role));
 const refresh=()=>{page.retry();detail.retry();shortages.retry();intelligence.retry();assessment.retry()};
 async function save(form:FormData,id:string){
  setValidation('');try{
   const location={name:str(form,'name'),address:str(form,'address'),city:str(form,'city'),state:str(form,'state'),area:str(form,'area'),lat:num(form,'lat'),lng:num(form,'lng')};
   const current=edit==='new'?undefined:edit,statusFields=admin?{status:str(form,'status') as 'ACTIVE'|'INACTIVE'}:{};
   const population=shelter?populationInputs(form,current as C.Shelter|undefined):undefined;
   const body={...location,...statusFields,...population,...(shelter&&admin?{assignedManagerId:str(form,'assignedManagerId')||null}:{})};
   const requirements=shelter&&!current?resourceInputs(form):undefined;
   const result=await mutation.run('facility:'+id,{...body,requirements,version:current?.version},async(_,signal)=>{
    if(shelter)return current?store.services.shelters.update(id,{...body,version:current.version},{signal}):store.services.shelters.create({...body,id,maxCapacity:population!.maxCapacity!,currentOccupancy:population!.currentOccupancy,requirements:requirements!},{signal});
    return current?store.services.collectionCentres.update(id,{...location,...statusFields,version:current.version},{signal}):store.services.collectionCentres.create({...location,...statusFields,id},{signal});
   });
   if(result){setEdit(undefined);refresh()}
  }catch(error){setValidation(error instanceof Error?error.message:'Review the shelter inputs.')}
 }
 async function saveRequirements(record:C.Shelter,requirements:C.PatchRequirementsBody['requirements']){
  const body={version:record.version,requirements};
  const result=await mutation.run('requirements:'+record.id,body,(_,signal)=>store.services.shelters.updateRequirements(record.id,body,{signal}));
  if(result){if(edit&&edit!=='new'&&edit.id===record.id)setEdit(result.data);refresh();return true}return false;
 }
 const canEdit=admin||permissions.includes('shelters:update:assigned'),s=detail.data&&'people'in detail.data?detail.data:undefined;
 return <><Heading title={shelter?'Shelters':'Collection centres'} description={shelter?'Actual shelter needs and authorized assigned records.':'Collection locations and centre-specific resource accounting.'}>{admin&&<button className="primary" onClick={()=>{setValidation('');setEdit('new')}}>Create {shelter?'shelter':'centre'}</button>}</Heading>
 <Notice mutation={mutation}/><Filters search={search} onSearch={setSearch} status={status} onStatus={admin||shelter?setStatus:undefined} statuses={['ACTIVE','INACTIVE']}/>
 {shelter&&<label className="wi-filters">Stored risk <select value={risk} onChange={e=>setRisk(e.target.value)}><option value="">All risk labels</option>{['Critical','High','Moderate','Low'].map(r=><option key={r}>{r}</option>)}</select></label>}
 <section className="wi-card"><PageState page={page}>{items=><DataTable headers={['Name','Area','Status',...(shelter?['Assessed risk']:[]),'Actions']} rows={items.map(record=>[record.name,record.area,record.status??'Eligible',...(shelter?[<RiskSummary compact risk={intelligence.data?.result.risks.find(r=>r.shelterId===record.id)}/>]:[]),<div className="biz-actions"><button className="secondary" onClick={()=>setSelected(record.id)}>View details</button>{canEdit&&(admin||shelter)&&<button className="secondary" onClick={()=>{setValidation('');setEdit(record)}}>Edit</button>}</div>])}/>}</PageState></section>
 {selected&&<Modal title={shelter?'Shelter details':'Centre details'} onClose={()=>setSelected(undefined)}>
 {detail.error?<ErrorState error={{message:detail.error}} onRetry={detail.retry}/>:detail.data?<><h3>{detail.data.name}</h3><p>{detail.data.address} | {detail.data.area}</p>{s&&<p>Occupancy {display(s.currentOccupancy)} | Capacity {display(s.maxCapacity)} | Vulnerable residents {display(s.vulnerablePopulation)}</p>}<details><summary>Record details</summary><RecordInfo record={detail.data}/></details></>:admin||shelter?<SkeletonLoader/>:<RecordInfo record={page.data?.items.find(r=>r.id===selected)??{}}/>}
 {shelter&&<>{assessment.error?<ErrorState error={{message:assessment.error}} onRetry={assessment.retry}/>:<RiskSummary risk={assessment.data?.result}/>}</>}
 {s&&shortages.data&&<><h3>Current shortages</h3><DataTable headers={['Resource','Required','Available','Incoming','Remaining']} rows={riskResources.map(resource=>{const known=knownRequirement(s,resource),row=shortages.data!.resources.find(r=>r.resourceType===resource);return [resource,known?display(known.requiredQuantity):'Unknown',known?display(known.availableQuantity):'Unknown',display(row?.confirmedIncomingQuantity),known?display(row?.netUnmetDemand):'Unknown']})}/></>}
 {stock.data&&<><h3>Centre inventory</h3><DataTable headers={['Resource','Available','Reserved','In transit','Distributed']} rows={stock.data.resources.map(r=>[r.resourceType,r.availableQuantity,r.reservedQuantity,r.inTransitQuantity,r.distributedQuantity])}/></>}
 {(stock.error||shortages.error)&&<ErrorState error={{message:'Related stock or shortage data could not be loaded.'}} onRetry={()=>{stock.retry();shortages.retry()}}/>}
 {shelter&&canEdit&&s&&<RequirementsForm key={s.id+':'+s.version} record={s} onSave={saveRequirements} busy={mutation.busy}/>}<Notice mutation={mutation}/></Modal>}
 {edit&&<Modal title={(edit==='new'?'Create ':'Edit ')+(shelter?'shelter':'centre')} onClose={()=>{if(!mutation.busy)setEdit(undefined)}}>
 <FacilityForm key={edit==='new'?'new':edit.id+':'+edit.version} shelter={shelter} admin={admin} record={edit==='new'?undefined:edit} onSave={save} busy={mutation.busy}/>
 {validation&&<p role="alert" className="wi-warning">{validation}</p>}
 {shelter&&edit!=='new'&&'people'in edit&&<RequirementsForm key={'requirements:'+edit.version} record={edit} onSave={saveRequirements} busy={mutation.busy}/>}
 <Notice mutation={mutation}/></Modal>}</>
}
