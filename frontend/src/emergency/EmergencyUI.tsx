import CitizenCentre from '../warmalert/CitizenCentre';
import {useWarmAlerts} from '../warmalert/context';
import {lazy,Suspense,useEffect,useState,type FormEvent} from 'react';
import {Link,useNavigate,useSearchParams} from 'react-router-dom';
import {Siren,ShieldAlert,CheckCircle2,Clock,MapPin,Package,ArrowRight,RefreshCw} from 'lucide-react';
import {useAuth} from '../auth/AuthApp';
import {useEmergencies} from './context';
import {useRead} from '../winter/useRead';
import {Modal as BusinessModal,collectPages,useMutation} from '../business/shared';
import {ErrorState,LoadingState,EmptyState} from '../components/ApiStates';
import {activeSOS,emergencyLabel,emergencyTypes,emergencyStatuses,type Emergency,type EmergencyType,type EmergencyPage,type EmergencyHistory} from './types';
const EmergencyMap=lazy(()=>import('./EmergencyMap'));
function Modal(props:Parameters<typeof BusinessModal>[0]){return <BusinessModal {...props} className="emergency-dialog"/>}

const stamp=(value:string|null|undefined)=>value?new Date(value).toLocaleString():'Not yet recorded';
function refreshEmergencies(){window.dispatchEvent(new Event('warmgrid-emergency-updated'))}
export function EmergencyStatusBadge({status}:{status:Emergency['status']}){return <span className={'emergency-status '+status.toLowerCase()}>{emergencyLabel(status)}</span>}
export function EmergencyHeader(){
  const{user,permissions}=useAuth(),emergencies=useEmergencies();
  if(!user||(!permissions.includes('emergencies:manage')&&!permissions.includes('emergencies:create:assigned')))return null;
  return <div className="emergency-header-controls">{user.role==='SHELTER_MANAGER'?<button type="button" className="emergency-sos" onClick={emergencies.openSOS}><Siren size={17}/><span>Emergency SOS</span></button>:<Link className="wi-icon-button emergency-header-link" to="/emergencies" title="Emergency Centre" aria-label={'Emergency Centre, '+(emergencies.data?.activeCount??'unknown')+' active SOS requests'}><Siren size={20}/>{!!emergencies.data?.activeCount&&<b>{emergencies.data.activeCount>99?'99+':emergencies.data.activeCount}</b>}</Link>}</div>;
}
export function EmergencyBanner(){
  const{user}=useAuth(),{data,error,refresh}=useEmergencies();if(!data?.activeCount&&!error)return null;
  return <aside className="emergency-banner" aria-label="Emergency SOS updates"><Siren size={24}/><div><strong>{data?.activeCount??'Unknown'} active {user?.role==='SHELTER_MANAGER'?'shelter SOS requests':'Emergency SOS requests'}</strong><p>{error||'Review urgent needs and coordinate a response. Requests do not automatically reserve or dispatch resources.'}</p></div>{error&&<button className="secondary" onClick={refresh}>Retry</button>}<Link to="/emergencies">Open Emergency Centre <ArrowRight size={15}/></Link></aside>;
}
export function EmergencyOverlay(){const{showSOS,closeSOS}=useEmergencies();return showSOS?<EmergencyForm onClose={closeSOS}/>:null}
function EmergencyForm({onClose}:{onClose:()=>void}){
  const{store}=useAuth(),navigate=useNavigate(),{data,refresh}=useEmergencies(),mutation=useMutation();
  const shelters=useRead('sos-assigned-shelters',signal=>collectPages(cursor=>store.services.shelters.list({limit:100,cursor},{signal}).then(r=>r.data)));
  const[shelterId,setShelterId]=useState(''),[type,setType]=useState<EmergencyType>('EXTREME_COLD'),[people,setPeople]=useState(''),[blankets,setBlankets]=useState(''),[description,setDescription]=useState('');
  const[confirming,setConfirming]=useState(false),[checked,setChecked]=useState(false),[formError,setFormError]=useState(''),[created]=useState(()=>new Date().toISOString());
  useEffect(()=>{if(!shelterId&&shelters.data?.length)setShelterId(shelters.data[0].id)},[shelters.data,shelterId]);
  const shelter=shelters.data?.find(s=>s.id===shelterId),duplicate=data?.items.find(e=>e.shelterId===shelterId&&e.emergencyType===type&&activeSOS(e.status));
  const body={shelterId,emergencyType:type,peopleAffected:Number(people),additionalBlanketsRequested:Number(blankets),description:description.trim(),confirmed:true as const};
  async function submit(event:FormEvent){
    event.preventDefault();setFormError('');
    if(!shelter||!Number.isInteger(body.peopleAffected)||body.peopleAffected<1||body.peopleAffected>1000000||!Number.isInteger(body.additionalBlanketsRequested)||blankets===''||body.additionalBlanketsRequested<0||body.additionalBlanketsRequested>1000000||body.description.length<10||body.description.length>2000||(type==='BLANKET_SHORTAGE'&&body.additionalBlanketsRequested===0)){setFormError('Check the shelter, whole-number quantities and description (10–2000 characters).');return}
    if(!confirming){setConfirming(true);return}
    if(!checked)return;
    const saved=await mutation.run('create-emergency',body,(idempotencyKey,signal)=>store.services.emergencies.create(body,{idempotencyKey,signal}).then(r=>r.data));
    if(saved){refreshEmergencies();refresh();onClose();navigate('/emergencies?request='+saved.id)}
  }
  return <Modal title={confirming?'Confirm Emergency SOS':'Emergency SOS'} onClose={onClose}>
    <p className="emergency-service-notice" role="note"><ShieldAlert size={20}/><span>This system notifies your NGO. It does not contact or replace emergency services. For immediate danger or a medical emergency, contact local emergency services immediately.</span></p>
    {shelters.error?<ErrorState error={{message:shelters.error}} onRetry={shelters.retry}/>:!shelters.data?<LoadingState label="Loading your authorized shelters"/>:!shelters.data.length?<EmptyState title="No assigned shelters">An administrator must assign your shelter before you can send an SOS.</EmptyState>:<form onSubmit={submit}>
      {confirming?<><dl className="emergency-facts"><div><dt>Shelter</dt><dd>{shelter?.name}</dd></div><div><dt>Location</dt><dd>{shelter?.address??shelter?.area}</dd></div><div><dt>Emergency</dt><dd>{emergencyLabel(type)}</dd></div><div><dt>People affected</dt><dd>{people}</dd></div><div><dt>Additional blankets requested</dt><dd>{blankets}</dd></div><div><dt>Draft created</dt><dd>{stamp(created)}</dd></div></dl><p className="emergency-description">{description.trim()}</p><label className="emergency-confirm"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)} required/> I confirm this request is accurate and should be sent to the NGO. It will not change shelter requirements or dispatch resources automatically.</label></>:<>
        {shelters.data.length>1&&<label className="biz-field">Assigned shelter<select value={shelterId} onChange={e=>setShelterId(e.target.value)} required>{shelters.data.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
        <label className="biz-field">Shelter name<input value={shelter?.name??''} readOnly/></label>
        <label className="biz-field">Shelter location<input value={[shelter?.address??shelter?.area,shelter?.city,shelter?.state].filter(Boolean).join(', ')} readOnly/></label>
        <label className="biz-field">Emergency type<select value={type} onChange={e=>setType(e.target.value as EmergencyType)}>{emergencyTypes.map(t=><option key={t} value={t}>{emergencyLabel(t)}</option>)}</select></label>
        <div className="biz-form-grid"><label className="biz-field">Number of people affected<input name="peopleAffected" type="number" min="1" max="1000000" step="1" required value={people} onChange={e=>setPeople(e.target.value)}/></label><label className="biz-field">Additional blankets required<input name="additionalBlanketsRequested" type="number" min={type==='BLANKET_SHORTAGE'?1:0} max="1000000" step="1" required value={blankets} onChange={e=>setBlankets(e.target.value)}/></label></div>
        <label className="biz-field">Emergency description<textarea name="description" required minLength={10} maxLength={2000} rows={4} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Describe the urgent situation and support needed. Avoid unnecessary personal or medical details."/></label>
        <p className="wi-caption">Draft timestamp: {stamp(created)}. The server records the official submission time.</p>
      </>}
      {duplicate&&<p className="emergency-inline-warning">An active SOS of this type already exists. <Link to={'/emergencies?request='+duplicate.id} onClick={onClose}>Track the existing request</Link>.</p>}
      {(formError||mutation.error)&&<p role="alert" className="emergency-inline-warning">{formError||mutation.error}</p>}
      <div className="emergency-actions">{confirming&&<button type="button" className="secondary" disabled={mutation.busy} onClick={()=>{setConfirming(false);setChecked(false)}}>Back to edit</button>}<button className="emergency-sos" disabled={!shelter||!!duplicate||mutation.busy||(confirming&&!checked)}><Siren size={17}/>{mutation.busy?'Saving SOS…':confirming?'Send Emergency SOS':'Review SOS request'}</button></div>
    </form>}
  </Modal>;
}

function AllocationReview({emergency,onSaved,onClose}:{emergency:Emergency;onSaved:(record:Emergency)=>void;onClose:()=>void}){
  const{store}=useAuth(),mutation=useMutation();
  const review=useRead('emergency-review:'+emergency.id+':'+emergency.version,signal=>store.services.emergencies.review(emergency.id,{signal}).then(r=>r.data));
  const[decision,setDecision]=useState<'REPRESENTED_IN_REQUIREMENTS'|'EXCLUDED_PENDING_UPDATE'>('EXCLUDED_PENDING_UPDATE'),[note,setNote]=useState(''),[allocationId,setAllocationId]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  async function reconcile(event:FormEvent){event.preventDefault();if(!review.data||!confirmed)return;const body={version:emergency.version,requirementVersion:review.data.requirementVersion,decision,note:note.trim()};const result=await mutation.run('reconcile:'+emergency.id,body,(idempotencyKey,signal)=>store.services.emergencies.reconcile(emergency.id,body,{idempotencyKey,signal}).then(r=>r.data));if(result){refreshEmergencies();onSaved(result);onClose()}}
  async function link(event:FormEvent){event.preventDefault();const body={version:emergency.version,allocationId};const result=await mutation.run('link-emergency:'+emergency.id,body,(idempotencyKey,signal)=>store.services.emergencies.link(emergency.id,body,{idempotencyKey,signal}).then(r=>r.data));if(result){refreshEmergencies();onSaved(result);onClose()}}
  return <Modal title="Review Emergency Allocation" onClose={onClose}>
    {review.error?<ErrorState error={{message:review.error}} onRetry={review.retry}/>:!review.data?<LoadingState label="Reading recorded demand and available stock"/>:<>
      <p className="emergency-inline-warning">An SOS never changes authoritative shelter requirements. Its requested quantity is shown separately and is not added a second time to recorded shortages.</p>
      <dl className="emergency-review-metrics">{[['SOS additional blankets requested',review.data.requestedAdditionalBlankets],['Physical blanket shortage',review.data.physicalShortage],['Confirmed incoming supplies',review.data.confirmedIncomingQuantity],['Recorded remaining shortage',review.data.currentShortage],['Available collection centre stock',review.data.availableTotal],['AI recommended allocation',review.data.recommendedQuantity??'Unavailable'],['Remaining recorded unmet need',review.data.remainingUnmetNeed]].map(([label,value])=><div key={String(label)}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <h3>Available collection centre stock</h3><div className="wi-table"><table><thead><tr><th>Centre</th><th>Available blankets</th><th>Record updated</th></tr></thead><tbody>{review.data.availableStock.map(s=><tr key={s.inventoryId}><td>{s.centreName}</td><td>{s.availableQuantity}</td><td>{stamp(s.updatedAt)}</td></tr>)}</tbody></table></div>{!review.data.availableStock.length&&<p>No verified available blanket inventory.</p>}
      {review.data.recommendations.map((line,i)=><p key={i}>{line.quantity} blankets from {line.collectionCentreId}. {line.canCreateProposal?'Eligible for proposal review in the existing AI workflow.':'Planning only; proposal conversion is unavailable.'}</p>)}
      <details><summary>Data quality and freshness</summary><p>Operational snapshot read at {stamp(review.data.generatedAt)}. Several records are read separately; refresh before making an allocation decision.</p>{review.data.warnings.map(w=><p className="wi-caption" key={w}>{w}</p>)}{review.data.aiMetadata&&<p className="wi-caption">The existing AI workflow revalidates its recommendation reference, expiry, data versions and canCreateProposal eligibility before conversion.</p>}</details>
      <form onSubmit={reconcile} className="emergency-reconciliation"><h3>Explicit demand reconciliation</h3><label className="biz-field">Review decision<select value={decision} onChange={e=>setDecision(e.target.value as typeof decision)}><option value="EXCLUDED_PENDING_UPDATE">Additional demand remains excluded pending requirements review</option><option value="REPRESENTED_IN_REQUIREMENTS">I verified this request is represented in current requirements</option></select></label><label className="biz-field">Reconciliation note<textarea required minLength={10} maxLength={1000} value={note} onChange={e=>setNote(e.target.value)} rows={3}/></label><label className="emergency-confirm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} required/> I reviewed the current requirements and confirmed incoming supplies. This decision does not change quantities.</label><button className="secondary" disabled={mutation.busy||!confirmed}>Record reconciliation</button></form>
      <div className="emergency-actions"><Link className="secondary" to="/shelters">Review shelter requirements</Link><Link className="primary" to="/ai">Open protected AI allocation workflow <ArrowRight size={15}/></Link></div>
      <p className="wi-caption">If additional demand is not yet recorded, explicitly update the shelter requirements first, then refresh and reconcile this request. All proposals still require existing human approval and stock checks.</p>
      {!!review.data.eligibleAllocations.length&&<form className="emergency-reconciliation" onSubmit={link}><h3>Link an existing allocation for tracking</h3><label className="biz-field">Same-shelter allocation<select required value={allocationId} onChange={e=>setAllocationId(e.target.value)}><option value="">Choose an allocation</option>{review.data.eligibleAllocations.map(a=><option key={a.id} value={a.id}>{a.id} · {a.quantity} {a.resourceType.toLowerCase()} · {emergencyLabel(a.status)}</option>)}</select></label><button className="secondary" disabled={!allocationId||mutation.busy}>Link allocation reference</button><p className="wi-caption">Linking a reference does not approve, reserve or dispatch supplies.</p></form>}
      {mutation.error&&<p role="alert" className="emergency-inline-warning">{mutation.error}</p>}
    </>}
  </Modal>;
}

function EmergencyDetails({id,version,onClose}:{id:string;version:number;onClose:()=>void}){
  const{store,user}=useAuth(),updates=useEmergencies(),mutation=useMutation();
  const[record,setRecord]=useState<Emergency|null>(null),[history,setHistory]=useState<EmergencyHistory[]>([]),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
  const[historyError,setHistoryError]=useState('');
  const[review,setReview]=useState(false),[action,setAction]=useState<'acknowledge'|'in-progress'|'resolve'|'cancel'|null>(null),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false);
  const retry=()=>setRefresh(n=>n+1);
  useEffect(()=>{let alive=true;const controller=new AbortController();void store.services.emergencies.get(id,{signal:controller.signal}).then(r=>{if(alive){setRecord(current=>!current||r.data.version>=current.version?r.data:current);setError('')}}).catch(()=>{if(alive)setError('Emergency details could not refresh. The displayed record may be out of date.')});return()=>{alive=false;controller.abort()}},[id,updates.data?.generatedAt,refresh,store]);
  useEffect(()=>{let alive=true;const controller=new AbortController();void store.services.emergencies.history(id,{signal:controller.signal}).then(r=>{if(alive){setHistory(r.data.items);setHistoryError('')}}).catch(()=>{if(alive)setHistoryError('Emergency history could not refresh. Previously displayed events may be out of date.')});return()=>{alive=false;controller.abort()}},[id,version,record?.version,refresh,store]);
  async function act(event:FormEvent){event.preventDefault();if(!record||!action||!confirmed)return;const body={version:record.version,reason:reason.trim()};const result=await mutation.run('emergency-'+id+'-'+action,body,(idempotencyKey,signal)=>store.services.emergencies.transition(id,action,body,{idempotencyKey,signal}).then(r=>r.data));if(result){setRecord(result);setAction(null);setReason('');setConfirmed(false);refreshEmergencies();updates.refresh();retry()}}
  if(review&&record)return <AllocationReview emergency={record} onSaved={saved=>{setRecord(saved);retry()}} onClose={()=>setReview(false)}/>;
  return <Modal title="Emergency SOS details" onClose={onClose}>
    {error&&<ErrorState error={{message:error}} onRetry={retry}/>} {!record?<LoadingState label="Loading authorized emergency details"/>:<>
      <div className="emergency-detail-heading"><div><h3>{record.shelterName}</h3><p className="wi-caption">{record.id}</p></div><EmergencyStatusBadge status={record.status}/></div>
      <p><MapPin size={15}/> {[record.location.address??record.location.area,record.location.city,record.location.state].filter(Boolean).join(', ')}</p>
      <dl className="emergency-facts"><div><dt>Emergency type</dt><dd>{emergencyLabel(record.emergencyType)}</dd></div><div><dt>People affected</dt><dd>{record.peopleAffected}</dd></div><div><dt>Additional blankets requested</dt><dd>{record.additionalBlanketsRequested}</dd></div><div><dt>Submitted</dt><dd>{stamp(record.createdAt)}</dd></div><div><dt>Admin acknowledgement</dt><dd>{stamp(record.acknowledgedAt)}</dd></div><div><dt>Resolved</dt><dd>{stamp(record.resolvedAt)}</dd></div></dl>
      <p className="emergency-description">{record.description}</p>
      <Suspense fallback={<LoadingState label="Loading shelter map"/>}><EmergencyMap emergency={record}/></Suspense>
      <h3>Notification status</h3><p>SOS saved. Available to the NGO through authenticated in-app updates.</p><p className="wi-caption">External notification: {emergencyLabel(record.externalNotification?.status??'Refreshing')}. {record.externalNotification?.message??'External status is refreshing.'} {record.externalNotification&&'Attempts: '+record.externalNotification.attempts+'.'}</p>
      <h3>Linked relief</h3>{!record.linkedAllocationIds.length?<p>No allocation has been linked. SOS submission does not allocate stock.</p>:record.linkedAllocationIds.map(a=><p key={a}>Allocation: {a}</p>)}{record.linkedDeliveries?.map(d=><p key={d.id}>Delivery {d.id}: {emergencyLabel(d.status)} · {d.quantity} units · updated {stamp(d.updatedAt)}</p>)}{record.linkedAllocationIds.length>0&&!record.linkedDeliveries?.length&&<p>Linked allocations do not yet have a recorded delivery.</p>}
      {record.reconciliation&&<p className="wi-caption">Demand reconciliation: {emergencyLabel(record.reconciliation.decision)} · {stamp(record.reconciliation.timestamp)}. {record.reconciliation.note}</p>}
      {record.resolutionDetails&&<div className="emergency-resolution"><CheckCircle2 size={19}/><p>{record.resolutionDetails}</p></div>}
      {activeSOS(record.status)&&<div className="emergency-actions">{user?.role==='NGO_ADMIN'&&<>
        {record.status==='OPEN'&&<button className="primary" onClick={()=>{setAction('acknowledge');setConfirmed(false)}}>Acknowledge</button>}
        {record.status==='ACKNOWLEDGED'&&<button className="primary" onClick={()=>{setAction('in-progress');setConfirmed(false)}}>Mark in progress</button>}
        {record.status!=='OPEN'&&<button className="secondary" onClick={()=>{setAction('resolve');setConfirmed(false)}}>Resolve emergency</button>}
        <button className="secondary" onClick={()=>setReview(true)}><Package size={16}/>Review allocation plan</button>
      </>}{(user?.role==='NGO_ADMIN'||record.status==='OPEN')&&<button className="secondary" onClick={()=>{setAction('cancel');setConfirmed(false)}}>Cancel request</button>}</div>}
      {action&&<form className="emergency-action-confirm" onSubmit={act}><h3>Confirm: {emergencyLabel(action.replaceAll('-','_'))}</h3><label className="biz-field">{action==='resolve'?'Resolution details':'Decision note'}<textarea rows={3} required={action==='resolve'||action==='cancel'} minLength={action==='resolve'||action==='cancel'?10:0} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label><label className="emergency-confirm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} required/> I confirm this status change for the displayed emergency.</label><div className="emergency-actions"><button className="primary" disabled={mutation.busy||!confirmed}>{mutation.busy?'Saving…':'Confirm status change'}</button><button type="button" className="secondary" disabled={mutation.busy} onClick={()=>setAction(null)}>Back</button></div>{mutation.error&&<p className="emergency-inline-warning" role="alert">{mutation.error}</p>}</form>}
      <h3>Emergency activity timeline</h3>{historyError&&<ErrorState error={{message:historyError}} onRetry={retry}/>}<ol className="emergency-timeline">{history.map(h=><li key={h.id}><Clock size={15}/><div><strong>{emergencyLabel(h.action.replaceAll('-','_'))}</strong><small>{stamp(h.timestamp)} · {emergencyLabel(h.toStatus)}</small><p>{h.note}</p></div></li>)}</ol><button className="secondary" onClick={retry}><RefreshCw size={14}/>Refresh details</button>
    </>}
  </Modal>;
}

function useEmergencyDirectory(status:string,shelterId:string,cursor:string|undefined,tick:string|undefined){
  const{store,user}=useAuth(),[revision,setRevision]=useState(0);
  const key=JSON.stringify([user?.id,status,shelterId,cursor]);
  const[state,setState]=useState<{key:string;data?:EmergencyPage;error?:string}>({key:''});
  useEffect(()=>{
    let alive=true;const controller=new AbortController();
    setState(previous=>previous.key===key?previous:{key});
    void store.services.emergencies.list({limit:25,...(status?{status}:{}),...(shelterId?{shelterId}:{}),cursor},{signal:controller.signal}).then(r=>{if(alive)setState({key,data:r.data})}).catch(()=>{if(alive)setState(previous=>({...previous,error:'Emergency directory could not refresh. Displayed records may be out of date.'}))});
    return()=>{alive=false;controller.abort()};
  },[key,tick,revision,store]);
  return{...(state.key===key?state:{}),retry:()=>setRevision(n=>n+1)};
}
function ShelterEmergencyCentre(){
  const{store,user}=useAuth(),updates=useEmergencies(),[search]=useSearchParams();
  const[status,setStatus]=useState(''),[shelterId,setShelterId]=useState(''),[cursor,setCursor]=useState<string|undefined>(),[selected,setSelected]=useState<string|null>(null);
  const page=useEmergencyDirectory(status,shelterId,cursor,updates.data?.generatedAt);
  const data=page.data??(!status&&!shelterId&&!cursor?updates.data:null);
  useEffect(()=>{const id=search.get('request');if(id&&/^[A-Za-z0-9_-]{1,128}$/.test(id))setSelected(id)},[search]);
  const selectedVersion=updates.data?.items.find(e=>e.id===selected)?.version??data?.items.find(e=>e.id===selected)?.version??0;
  return <><div className="wi-page-title"><div><span className="wi-eyebrow">Urgent relief coordination</span><h1>Emergency Centre</h1><p>{user?.role==='SHELTER_MANAGER'?'Track SOS requests for your assigned shelters.':'Review authorized shelter emergencies and coordinate an NGO response.'}</p></div>{user?.role==='SHELTER_MANAGER'&&<button className="emergency-sos" onClick={updates.openSOS}><Siren size={18}/>Emergency SOS</button>}</div>
    <p className="emergency-service-notice"><ShieldAlert size={19}/><span>This platform contacts the NGO and does not replace emergency services. For immediate danger or medical emergencies, contact local emergency services.</span></p>
    <div className="emergency-counter"><Siren size={24}/><strong>{updates.data?.activeCount??'—'}</strong><span>active SOS requests</span><small>Updates every 5 seconds while visible{updates.data?' · checked '+stamp(updates.data.generatedAt):''}</small><button className="secondary" onClick={()=>{updates.refresh();page.retry()}}><RefreshCw size={14}/>Refresh</button></div>
    {updates.error&&<ErrorState error={{message:updates.error}} onRetry={updates.refresh}/>}
    <div className="wi-filters"><label>Status <select value={status} onChange={e=>setStatus(e.target.value)}><option value="">All statuses</option>{emergencyStatuses.map(s=><option key={s} value={s}>{emergencyLabel(s)}</option>)}</select></label><label>Shelter <select value={shelterId} onChange={e=>setShelterId(e.target.value)}><option value="">All authorized shelters</option>{updates.data?.shelters.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label></div>
    {page.error?<ErrorState error={{message:page.error}} onRetry={page.retry}/>:!data?<LoadingState label="Loading authorized SOS requests"/>:!data.items.length?<EmptyState title="No emergency requests">SOS requests in your authorized scope will appear here.</EmptyState>:<div className="emergency-list">{data.items.map(e=><article className="emergency-card" key={e.id}><div className="emergency-card-top"><span className="emergency-severity"><Siren size={14}/>{e.emergencyType==='MEDICAL_ASSISTANCE'||e.emergencyType==='EXTREME_COLD'?'Urgent':'High priority'}</span><EmergencyStatusBadge status={e.status}/></div><h2>{e.shelterName}</h2><p>{emergencyLabel(e.emergencyType)}</p><p className="wi-caption"><MapPin size={13}/>{e.location.area}</p><dl><div><dt>People affected</dt><dd>{e.peopleAffected}</dd></div><div><dt>Additional blankets requested</dt><dd>{e.additionalBlanketsRequested}</dd></div></dl><small>{e.id}</small><small>Submitted {stamp(e.createdAt)}</small><button className="secondary" onClick={()=>setSelected(e.id)}>View SOS details <ArrowRight size={15}/></button></article>)}</div>}
    <div className="wi-pagination"><button className="secondary" disabled={!cursor} onClick={()=>setCursor(undefined)}>First page</button><span>{data?.totalCount??0} authorized requests</span><button className="secondary" disabled={!data?.nextCursor} onClick={()=>setCursor(data?.nextCursor??undefined)}>Next page</button></div>
    {selected&&<EmergencyDetails key={selected} id={selected} version={selectedVersion} onClose={()=>setSelected(null)}/>}
  </>;
}

export default function EmergencyCentre(){const{user}=useAuth(),[search]=useSearchParams(),{data}=useWarmAlerts();if(user?.role!=='NGO_ADMIN')return <ShelterEmergencyCentre/>;const citizens=search.get('tab')==='citizens';return <><nav className="wa-emergency-tabs" aria-label="Emergency Centre sections"><Link to="/emergencies" aria-current={!citizens?'page':undefined}>Shelter SOS</Link><Link to="/emergencies?tab=citizens" aria-current={citizens?'page':undefined}>Citizen Reports{data?' ('+data.pendingCount+')':''}</Link></nav>{citizens?<CitizenCentre/>:<ShelterEmergencyCentre/>}</>}
