import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {AuthContext} from '../auth/types';
import type {Environment} from '../config/env';
import {createDynamoDBDocumentClient} from '../config/dynamodb';
import {CitizenConflict,WarmAlertRepository} from '../repositories/warmalert-repository';
import {type CitizenReport,type CitizenAction,type CitizenActionInput,type CitizenSubmission,type CitizenServiceArea,normalizePlace,terminalCitizenStatus} from '../models/warmalert';
import {AppError} from '../utils/app-error';

export const citizenHash=(value:string)=>createHash('sha256').update(value).digest('hex');
const unavailable=()=>new AppError(404,'RESOURCE_UNAVAILABLE','Request unavailable');
const conflict=()=>new AppError(409,'REPORT_CHANGED','The report changed or the action is unavailable. Refresh and review it.');
export function distanceKm(a:{lat:number;lng:number},b:{lat:number;lng:number}){
  const rad=Math.PI/180,dlat=(b.lat-a.lat)*rad,dlng=(b.lng-a.lng)*rad;
  const h=Math.sin(dlat/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dlng/2)**2;
  return 6371*2*Math.asin(Math.min(1,Math.sqrt(h)));
}
export function eligibleServiceArea(area:CitizenServiceArea,report:Pick<CitizenReport,'city'|'area'|'location'>){
  if(!area.enabled||!area.verifiedBy||normalizePlace(area.city)!==normalizePlace(report.city))return false;
  if(area.areas.length&&!area.areas.some(a=>normalizePlace(a)===normalizePlace(report.area)))return false;
  return !area.location||!report.location||distanceKm(area.location,report.location)<=area.radiusKm;
}
export function publicCitizenStatus(record:CitizenReport){
  const steps=[['Submitted',['SUBMITTED']],['NGO Accepted',['NGO_ACCEPTED']],['Volunteer Assigned',['VOLUNTEER_ASSIGNED']],
    ['Verification',['VERIFICATION','VERIFIED','UNABLE_TO_LOCATE']],['Assistance in Progress',['ASSISTANCE_IN_PROGRESS']],['Resolved',['RESOLVED']]] as const;
  const timeline=steps.map(([label,statuses])=>({label,at:record.history.find(h=>(statuses as readonly string[]).includes(h.status))?.at??null}));
  return{reference:record.reference,status:record.status==='UNABLE_TO_LOCATE'?'VERIFICATION':record.status==='VERIFIED'?'VERIFICATION':
    ['DUPLICATE','INVALID'].includes(record.status)?'CLOSED':record.status,
    submittedAt:record.createdAt,updatedAt:record.updatedAt,timeline,
    message:record.status==='SUBMITTED'?(record.organizationId?'Submitted for NGO review. Assistance is not yet accepted.':'Submitted. Pending an eligible NGO in the reported service area.'):
      record.status==='RESOLVED'?'The NGO has marked this request resolved.':terminalCitizenStatus(record.status)?'This request was closed following NGO review.':'The request is being reviewed or coordinated. Assistance and arrival times are not guaranteed.',
  };
}
export function privateCitizenReport(record:CitizenReport){const{trackingHash,trackingNonce,submissionKeyHash,expiresAtEpoch,assignedVolunteerUserId,routingVersion,...safe}=record;return{...safe,privateDataExpiresAt:new Date(expiresAtEpoch*1000).toISOString()}}
export class WarmAlertService {
  readonly store:WarmAlertRepository;
  constructor(private readonly config:Environment,store?:WarmAlertRepository){this.store=store??new WarmAlertRepository(createDynamoDBDocumentClient(config),config.DYNAMODB_TABLE_NAME)}
  private enabled(){if(!this.config.WARMALERT_ENABLED)throw new AppError(503,'WARMALERT_DISABLED','Community reporting is not enabled')}
  private code(r:CitizenReport){
    // A random 256-bit nonce feeds the keyed generator. This permits safe replay
    // without persisting a recoverable tracking code or a plaintext response.
    return createHmac('sha256',this.config.WARMALERT_TRACKING_SECRET).update('warmalert-v1:'+r.trackingNonce+':'+r.reference+':'+r.submissionKeyHash).digest('base64url');
  }
  private operation(key:string|undefined,scope:string){if(!key||!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key))throw new AppError(400,'IDEMPOTENCY_REQUIRED','A unique Idempotency-Key of 16–128 characters is required');return citizenHash(scope+':'+key)}
  private async match(report:Pick<CitizenReport,'city'|'area'|'location'>){
    const areas=(await this.store.coverages()).filter(a=>eligibleServiceArea(a,report));
    const eligible=[];for(const area of areas){const org=await this.store.repo(area.organizationId,'Organization').get(area.organizationId);if(org?.status==='ACTIVE')eligible.push(area)}
    eligible.sort((a,b)=>{
      if(report.location&&a.location&&b.location)return distanceKm(a.location,report.location)-distanceKm(b.location,report.location)||a.organizationId.localeCompare(b.organizationId);
      if(report.location&&!!a.location!==!!b.location)return a.location?-1:1;return a.organizationId.localeCompare(b.organizationId);
    });return eligible[0]??null;
  }
  async submit(input:CitizenSubmission,key:string|undefined){
    this.enabled();const operation=this.operation(key,'submit'),fingerprint=citizenHash(JSON.stringify({...input,assistance:[...input.assistance].sort()}));
    const replay=async()=>{const previous=await this.store.replay(operation);if(!previous)return;if(previous.fingerprint!==fingerprint)throw new AppError(409,'IDEMPOTENCY_MISMATCH','Use a new submission key for a changed report');const record=await this.store.get(previous.reference);if(!record)throw unavailable();return this.receipt(record)};
    const previous=await replay();if(previous)return previous;
    const duplicate=citizenHash(JSON.stringify([normalizePlace(input.city),normalizePlace(input.area),normalizePlace(input.landmark),input.location??null,[...input.assistance].sort()]));
    if(await this.store.duplicate(duplicate))throw new AppError(409,'SIMILAR_REPORT','A similar recent report has already been received. Use your saved tracking details if you already submitted it.');
    const now=new Date().toISOString(),reference='WA-'+now.slice(0,10).replaceAll('-','')+'-'+randomBytes(6).toString('hex').toUpperCase();
    const matched=await this.match(input as Pick<CitizenReport,'city'|'area'|'location'>);
    const record:CitizenReport={reference,organizationId:matched?.organizationId??null,routingVersion:matched?.version??null,status:'SUBMITTED',version:1,createdAt:now,updatedAt:now,
      expiresAtEpoch:Math.floor(Date.now()/1000)+this.config.WARMALERT_RETENTION_DAYS*86400,
      city:input.city,area:input.area,landmark:input.landmark,location:input.location??null,peopleAffected:input.peopleAffected,assistance:input.assistance,urgency:input.urgency,description:input.description,
      trackingHash:'',trackingNonce:randomBytes(32).toString('base64url'),submissionKeyHash:operation,
      assignedVolunteerId:null,assignedVolunteerUserId:null,assignedVolunteerName:null,assignmentAcceptedAt:null,verificationReviewedAt:null,assistanceProvidedAt:null,
      history:[{action:'SUBMITTED',status:'SUBMITTED',at:now,actorId:null,note:'Citizen report received; situation is unverified.'}],
    };
    record.trackingHash=citizenHash(this.code(record));
    for(let attempt=0;attempt<5;attempt++){
      try{await this.store.create(record,operation,fingerprint,duplicate,this.config.WARMALERT_DUPLICATE_WINDOW_MINUTES*60);return this.receipt(record)}
      catch(e){if(!(e instanceof CitizenConflict))throw e;const saved=await replay();if(saved)return saved;if(await this.store.duplicate(duplicate))throw new AppError(409,'SIMILAR_REPORT','A similar recent report has already been received.');await delay(20*(attempt+1))}
    }throw conflict();
  }
  private receipt(record:CitizenReport){const code=this.code(record);if(citizenHash(code)!==record.trackingHash)throw new AppError(409,'TRACKING_CODE_UNAVAILABLE','The report was received under an earlier tracking configuration. Use the original saved tracking code.');return{...publicCitizenStatus(record),trackingCode:code,privateDataExpiresAt:new Date(record.expiresAtEpoch*1000).toISOString(),privacyNotice:'Save these details privately. Tracking shows status only; it does not disclose the reported location.'}}
  async track(reference:string,code:string){
    this.enabled();const record=/^WA-\d{8}-[A-F0-9]{12}$/.test(reference)?await this.store.get(reference):undefined;
    const actual=Buffer.from(citizenHash(code),'hex'),expected=Buffer.from(record?.trackingHash??citizenHash('unavailable-tracking-code'),'hex');
    if(!timingSafeEqual(actual,expected)||!record)throw new AppError(404,'TRACKING_UNAVAILABLE','Tracking details are invalid or expired');return publicCitizenStatus(record);
  }
  private role(actor:AuthContext){this.enabled();if(!['NGO_ADMIN','VOLUNTEER'].includes(actor.role))throw new AppError(403,'FORBIDDEN','Access denied')}
  private admin(actor:AuthContext){this.role(actor);if(actor.role!=='NGO_ADMIN')throw new AppError(403,'FORBIDDEN','NGO administrator access required')}
  private async authorized(actor:AuthContext,reference:string){
    this.role(actor);const record=await this.store.get(reference);
    if(!record||record.organizationId!==actor.organizationId||actor.role==='VOLUNTEER'&&record.assignedVolunteerUserId!==actor.userId)throw unavailable();
    if(actor.role==='VOLUNTEER'){
      const volunteer=record.assignedVolunteerId?await this.store.repo(actor.organizationId,'Volunteer').get(record.assignedVolunteerId):undefined;
      if(!volunteer||volunteer.userId!==actor.userId||volunteer.status==='INACTIVE')throw unavailable();
    }return record;
  }
  async get(actor:AuthContext,reference:string){return privateCitizenReport(await this.authorized(actor,reference))}
  async list(actor:AuthContext){
    this.role(actor);const result=await this.store.list(actor.role==='NGO_ADMIN'?'GSI1':'GSI2',actor.role==='NGO_ADMIN'?'ORG#'+actor.organizationId+'#TYPE#CitizenReport':'ORG#'+actor.organizationId+'#CITIZEN_VOLUNTEER#'+actor.userId);
    const profiles=actor.role==='VOLUNTEER'?await this.store.repo(actor.organizationId,'Volunteer').all():[];
    const items=result.items.filter(r=>r.organizationId===actor.organizationId&&(actor.role==='NGO_ADMIN'||r.assignedVolunteerUserId===actor.userId&&profiles.some(v=>v.id===r.assignedVolunteerId&&v.userId===actor.userId&&v.status!=='INACTIVE')));
    return{items:items.map(privateCitizenReport),pendingCount:items.filter(r=>r.status==='SUBMITTED').length,activeCount:items.filter(r=>!terminalCitizenStatus(r.status)).length,hasMore:result.hasMore,generatedAt:new Date().toISOString(),externalNotificationsEnabled:false};
  }
  async coverage(actor:AuthContext){this.admin(actor);const area=await this.store.coverage(actor.organizationId);if(!area)return null;const{organizationId,city,areas,location,radiusKm,enabled,verifiedAt,version}=area;return{organizationId,city,areas,location,radiusKm,enabled,verifiedAt,version}}
  async configureCoverage(actor:AuthContext,input:Omit<CitizenServiceArea,'organizationId'|'verifiedBy'|'verifiedAt'|'version'>){
    this.admin(actor);const before=await this.store.coverage(actor.organizationId),area:CitizenServiceArea={...input,organizationId:actor.organizationId,verifiedBy:actor.userId,verifiedAt:new Date().toISOString(),version:(before?.version??0)+1};
    await this.store.saveCoverage(actor,area,before);
    // Registering coverage routes eligible pending requests; it never accepts one.
    const waiting=await this.store.list('GSI1','WARMALERT#UNMATCHED#'+normalizePlace(area.city));let routed=0;
    for(const report of waiting.items){if(report.organizationId||!eligibleServiceArea(area,report))continue;const matched=await this.match(report);if(!matched)continue;try{await this.store.update(report,{...report,organizationId:matched.organizationId,routingVersion:matched.version,version:report.version+1,updatedAt:new Date().toISOString()});routed++}catch(e){if(!(e instanceof CitizenConflict))throw e}}
    return{area:await this.coverage(actor),routed};
  }
  async eligibleVolunteers(actor:AuthContext){
    this.admin(actor);const volunteers=await this.store.repo(actor.organizationId,'Volunteer').all(),users=await this.store.repo(actor.organizationId,'User').all();
    const eligible=volunteers.filter(v=>v.status==='AVAILABLE'&&!v.activeDeliveryId&&!v.custodyDeliveryId&&users.some(u=>u.id===v.userId&&u.status==='ACTIVE'&&['VOLUNTEER','Volunteer'].includes(u.role)));
    const available=await Promise.all(eligible.map(v=>this.store.assignmentAvailable(actor.organizationId,v.userId)));
    return{items:eligible.filter((_v,i)=>available[i]).map(v=>({id:v.id,name:v.name,userId:v.userId}))};
  }
  async act(actor:AuthContext,reference:string,action:CitizenAction,input:CitizenActionInput,key:string|undefined){
    const operation=this.operation(key,actor.organizationId+':'+actor.userId+':'+reference+':'+action),fingerprint=citizenHash(JSON.stringify(input));
    for(let attempt=0;attempt<5;attempt++){
      const before=await this.authorized(actor,reference),replay=await this.store.replay(operation);
      if(replay){if(replay.fingerprint!==fingerprint)throw new AppError(409,'IDEMPOTENCY_MISMATCH','The operation key was already used');return privateCitizenReport(before)}
      if(before.version!==input.version||terminalCitizenStatus(before.status)||before.history.length>=100)throw conflict();
      const after={...before,version:before.version+1,updatedAt:new Date().toISOString(),history:[...before.history]};let volunteerVersion:number|undefined;
      const requireState=(states:CitizenReport['status'][])=>{if(!states.includes(before.status))throw conflict()};
      if(actor.role==='NGO_ADMIN'){
        switch(action){
          case 'accept':requireState(['SUBMITTED']);after.status='NGO_ACCEPTED';break;
          case 'assign':{
            requireState(['NGO_ACCEPTED','VOLUNTEER_ASSIGNED','UNABLE_TO_LOCATE']);
            const volunteer=(await this.store.repo(actor.organizationId,'Volunteer').get(input.volunteerId??'MISSING'));
            const eligible=(await this.eligibleVolunteers(actor)).items.some(v=>v.id===volunteer?.id);
            if(!volunteer||!eligible)throw new AppError(409,'VOLUNTEER_UNAVAILABLE','Choose an active, available volunteer without a delivery in progress');
            after.assignedVolunteerId=volunteer.id;after.assignedVolunteerUserId=volunteer.userId;after.assignedVolunteerName=volunteer.name;after.assignmentAcceptedAt=null;after.verificationReviewedAt=null;after.assistanceProvidedAt=null;after.status='VOLUNTEER_ASSIGNED';volunteerVersion=volunteer.version;break;
          }
          case 'review-verification':requireState(['VERIFIED','UNABLE_TO_LOCATE']);if(input.note.length<10)throw new AppError(400,'REVIEW_REQUIRED','Record a verification review note');after.verificationReviewedAt=after.updatedAt;break;
          case 'coordinate':requireState(['VERIFIED']);if(!before.verificationReviewedAt)throw conflict();after.status='ASSISTANCE_IN_PROGRESS';break;
          case 'resolve':requireState(['ASSISTANCE_IN_PROGRESS']);if(!before.assistanceProvidedAt||input.note.length<10)throw new AppError(409,'ASSISTANCE_CONFIRMATION_REQUIRED','An assigned volunteer must confirm assistance before resolution; add a resolution note');after.status='RESOLVED';break;
          case 'duplicate':case 'invalid':if(input.note.length<10)throw new AppError(400,'REVIEW_REQUIRED','Record a reason for closing this report');after.status=action==='duplicate'?'DUPLICATE':'INVALID';break;
          default:throw new AppError(403,'FORBIDDEN','This action belongs to the assigned volunteer');
        }
      }else{
        switch(action){
          case 'accept-assignment':requireState(['VOLUNTEER_ASSIGNED']);if(before.assignmentAcceptedAt)throw conflict();after.assignmentAcceptedAt=after.updatedAt;break;
          case 'start-verification':requireState(['VOLUNTEER_ASSIGNED']);if(!before.assignmentAcceptedAt)throw conflict();after.status='VERIFICATION';break;
          case 'confirm-need':case 'unable-to-locate':requireState(['VERIFICATION']);if(input.note.length<10)throw new AppError(400,'VERIFICATION_REQUIRED','Record a verification note');after.status=action==='confirm-need'?'VERIFIED':'UNABLE_TO_LOCATE';break;
          case 'assistance-provided':requireState(['ASSISTANCE_IN_PROGRESS']);if(input.note.length<10||before.assistanceProvidedAt)throw conflict();after.assistanceProvidedAt=after.updatedAt;break;
          default:throw new AppError(403,'FORBIDDEN','NGO administrator review required');
        }
      }
      after.history.push({action:action.toUpperCase().replaceAll('-','_'),status:after.status,at:after.updatedAt,actorId:actor.userId,note:input.note});
      try{await this.store.update(before,after,actor,operation,fingerprint,volunteerVersion);return privateCitizenReport(after)}catch(e){if(!(e instanceof CitizenConflict))throw e;await delay(20*(attempt+1))}
    }throw conflict();
  }
}
