import {useEffect,useState} from 'react';
import {display,riskColors,riskLabel} from './model';
type Issue={code:string;message:string};
export type RiskSummaryData={riskScore:number|null;riskLevel?:string|null;classification?:string|null;provisional:boolean;manualReviewRequired:boolean;calculatedAt:string;dataQuality:string|{state:string;issues:Issue[]};dataQualityIssues?:Issue[];weather?:null|{isStale?:boolean;expiresAt:string;observedAt:string;currentTemperature:number|null;source?:string|null}};
export default function RiskSummary({risk,compact=false,detailsOnly=false}:{risk?:RiskSummaryData;compact?:boolean;detailsOnly?:boolean}){
 const [now,setNow]=useState(Date.now());useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),30000);return()=>clearInterval(timer)},[]);
 const label=riskLabel(risk),weather=risk?.weather,stale=!!weather&&(weather.isStale!==false||!Number.isFinite(Date.parse(weather.expiresAt))||Date.parse(weather.expiresAt)<=now);
 const quality=typeof risk?.dataQuality==='string'?risk.dataQuality:risk?.dataQuality.state,issues=risk?.dataQualityIssues??(typeof risk?.dataQuality==='object'?risk.dataQuality.issues:[])??[];
 return <div className={'wi-risk-summary '+(compact?'compact':'')} aria-label="Risk assessment">
 {!detailsOnly&&<><span className="wi-risk" data-risk-level={label} style={{color:riskColors[label],background:riskColors[label]+'14'}}>{label}</span>{' '}
 <strong data-risk-score>{risk?.riskScore==null||!Number.isFinite(risk.riskScore)?'Risk score unknown':display(risk.riskScore)+' / 100'}</strong></>}
 {risk?<>
 <p>Input quality: {quality?quality.replaceAll('_',' ').toLowerCase():'not supplied'}{risk.provisional?' | Provisional assessment':''}</p>
 <p>{weather?(stale?'Stale weather | manual review required':'Fresh weather'):'Weather unavailable'}{weather&&!compact?' | Observed '+new Date(weather.observedAt).toLocaleString():''}</p>
 {risk.manualReviewRequired&&<p className="wi-warning">Mandatory NGO review required.</p>}
 {!compact&&<><p>Assessed {new Date(risk.calculatedAt).toLocaleString()}. Confidence score not supplied by the backend.</p>
 {issues.length>0&&<ul>{issues.map((issue,i)=><li key={i}>{issue.message} <small>({issue.code})</small></li>)}</ul>}</>}
 </>:<p>Awaiting a valid backend assessment.</p>}
 </div>
}
