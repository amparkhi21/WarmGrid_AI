import type {ResourceType} from '../types/contracts';
export const riskResources:ResourceType[]=['BLANKET','JACKET','SWEATER','GLOVES','SOCKS','OTHER'];
type Requirement={resourceType:ResourceType;requiredQuantity:number;availableQuantity:number};
export type RequirementSource={recordedRequirements?:Requirement[];requirements?:Requirement[];missingResourceTypes?:ResourceType[];missingResources?:ResourceType[];needed?:number;received?:number};
export function knownRequirement(s:RequirementSource,resource:ResourceType):Requirement|undefined{
 if(s.missingResourceTypes?.includes(resource)||s.missingResources?.includes(resource))return;
 const explicit=(s.recordedRequirements??s.requirements)?.find(r=>r.resourceType===resource);
 if(explicit)return explicit;
 if(resource==='BLANKET'&&s.needed!=null&&s.received!=null)return {resourceType:resource,requiredQuantity:s.needed,availableQuantity:s.received};
}
export function optionalCount(form:FormData,name:string,label=name){const raw=String(form.get(name)??'').trim();if(raw==='')return undefined;const count=Number(raw);if(!Number.isSafeInteger(count)||count<0)throw Error(label+' must be a whole nonnegative count.');return count}
export function populationInputs(form:FormData,current?:{vulnerablePopulation:number|null;maxCapacity:number|null}){
 const currentOccupancy=optionalCount(form,'currentOccupancy','Current occupancy');
 if(currentOccupancy===undefined)throw Error('Enter the known current occupancy, including zero when confirmed.');
 const maxCapacity=optionalCount(form,'maxCapacity','Maximum capacity'),vulnerablePopulation=optionalCount(form,'vulnerablePopulation','Vulnerable population');
 if(maxCapacity===0||!current&&maxCapacity===undefined)throw Error('Maximum capacity must be a positive whole count.');
 if((vulnerablePopulation??current?.vulnerablePopulation??0)>currentOccupancy)throw Error('Vulnerable population cannot exceed current occupancy.');
 return {currentOccupancy,...(maxCapacity===undefined?{}:{maxCapacity}),...(vulnerablePopulation===undefined?{}:{vulnerablePopulation})};
}
export function resourceInputs(form:FormData,current?:RequirementSource){
 const requirements:Requirement[]=[];
 for(const resourceType of riskResources){
  const requiredQuantity=optionalCount(form,'required_'+resourceType,resourceType+' required quantity');
  const availableQuantity=optionalCount(form,'available_'+resourceType,resourceType+' available quantity');
  const known=current&&knownRequirement(current,resourceType);
  if(requiredQuantity===undefined&&availableQuantity===undefined)continue;
  const required=requiredQuantity??known?.requiredQuantity,available=availableQuantity??known?.availableQuantity;
  if(required===undefined||available===undefined)throw Error('Enter both required and available quantities for '+resourceType+'. Leave both empty if unknown.');
  if(!known||required!==known.requiredQuantity||available!==known.availableQuantity)requirements.push({resourceType,requiredQuantity:required,availableQuantity:available});
 }
 if(!current&&!requirements.some(r=>r.resourceType==='BLANKET'))throw Error('Known blanket required and available quantities are required, including zero when confirmed.');
 return requirements;
}
