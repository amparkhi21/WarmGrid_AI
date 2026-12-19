import type {DashboardResponse,Intelligence,ShelterCard,AiRiskCard,Chart} from '../types/contracts';
export const riskColors:Record<string,string>={Critical:'#ef4444',High:'#f97316',Moderate:'#eab308',Low:'#10b981',Unknown:'#94a3b8'};
export const display=(n:number|null|undefined)=>n==null||!Number.isFinite(n)?'Unavailable':n.toLocaleString('en-IN');
export const canReadIntelligence=(role:string|undefined)=>role==='NGO_ADMIN'||role==='SHELTER_MANAGER';
export const pendingDonations=(counts:Record<string,number>)=>typeof counts.pending==='number'&&typeof counts.pledged==='number'?counts.pending+counts.pledged:null;
export function riskFor(s:{id:string},ai?:Intelligence|null):AiRiskCard|undefined{return ai?.risks.find(r=>r.shelterId===s.id)}
export function orderedShelters(rows:ShelterCard[],ai?:Intelligence|null){const positions=new Map(ai?.priorityRanking.map(r=>[r.shelterId,r.position]));return [...rows].sort((a,b)=>positions.size?(positions.get(a.id)??Infinity)-(positions.get(b.id)??Infinity):(shortage(b)??-Infinity)-(shortage(a)??-Infinity))}
export const shortage=(s:ShelterCard)=>s.requirements.find(r=>r.resourceType==='BLANKET')?.netUnmetDemand??null;
export function adminMetrics(data:Extract<DashboardResponse,{role:'NGO_ADMIN'}>,ai?:Intelligence|null){const blanket=data.summary.impact.resources.find(r=>r.resourceType==='BLANKET'),stock=data.summary.inventory.byResource.find(r=>r.resourceType==='BLANKET');return {people:data.summary.shelters.recordedOccupancy??null,demand:blanket?.outstandingDemand??null,available:stock?.totals.available??null,critical:ai?.risks.some(r=>r.riskScore!==null)?ai.risks.filter(r=>r.riskLevel==='Critical'&&r.riskScore!==null).length:null}}
export const chartRows=(chart:Chart)=>chart.labels.map((label,i)=>Object.fromEntries([['label',label],...chart.series.map(s=>[s.name,s.values[i]??null]) ]));
export function qualityMessage(value:string){return value==='COMPLETE_WITHIN_SCOPE'?'Available information is complete for your authorized scope.':value==='UNAVAILABLE'?'Information is currently unavailable.':'Some information is unavailable. Review section details before planning.'}
export function validCoordinates(s:{lat:number;lng:number}){return Number.isFinite(s.lat)&&Number.isFinite(s.lng)&&Math.abs(s.lat)<=90&&Math.abs(s.lng)<=180}

export function riskLabel(r?:{riskScore:number|null;riskLevel?:string|null;classification?:string|null}){if(r?.riskScore==null||!Number.isFinite(r.riskScore))return 'Unknown';const value=r.riskLevel??r.classification;return ({CRITICAL:'Critical',HIGH:'High',MODERATE:'Moderate',LOW:'Low'} as Record<string,string>)[value?.toUpperCase()??'']??'Unknown'}
