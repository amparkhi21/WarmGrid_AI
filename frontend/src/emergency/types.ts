export const emergencyTypes=['EXTREME_COLD','BLANKET_SHORTAGE','SUDDEN_POPULATION_INCREASE','OVERCROWDING','MEDICAL_ASSISTANCE','OTHER'] as const;
export const emergencyStatuses=['OPEN','ACKNOWLEDGED','IN_PROGRESS','RESOLVED','CANCELLED'] as const;
export type EmergencyType=typeof emergencyTypes[number];
export type EmergencyStatus=typeof emergencyStatuses[number];
export interface Emergency {
  id:string;shelterId:string;shelterName:string;requesterId:string;emergencyType:EmergencyType;peopleAffected:number;
  additionalBlanketsRequested:number;description:string;status:EmergencyStatus;version:number;createdAt:string;updatedAt:string;
  location:{area:string;address:string|null;city:string|null;state:string|null;lat:number;lng:number};
  acknowledgedAt:string|null;resolvedAt:string|null;cancelledAt:string|null;assignedAdministratorId:string|null;resolutionDetails:string|null;
  linkedAllocationIds:string[];linkedDeliveryIds:string[];
  reconciliation:{decision:'REPRESENTED_IN_REQUIREMENTS'|'EXCLUDED_PENDING_UPDATE';requirementVersion:number;actorId:string;timestamp:string;note:string}|null;
  externalNotification?:{status:string;attempts:number;updatedAt:string;message:string};
  linkedDeliveries?:{id:string;allocationId:string;status:string;quantity:number;updatedAt:string}[];
}
export interface EmergencyPage {items:Emergency[];totalCount:number;activeCount:number;shelters:{id:string;name:string}[];nextCursor:string|null;generatedAt:string;externalNotificationsEnabled:boolean}
export interface EmergencyHistory {id:string;action:string;fromStatus:EmergencyStatus|null;toStatus:EmergencyStatus;timestamp:string;note:string;version:number}
export interface EmergencyReview {
  emergencyId:string;shelterId:string;requestedAdditionalBlankets:number;physicalShortage:number;confirmedIncomingQuantity:number;currentShortage:number;
  availableStock:{inventoryId:string;collectionCentreId:string;centreName:string;availableQuantity:number;version:number;updatedAt:string}[];
  availableTotal:number;recommendedQuantity:number|null;remainingUnmetNeed:number;requirementVersion:number;reconciled:boolean;sosDemandAdded:number;generatedAt:string;warnings:string[];
  recommendations:{shelterId:string;collectionCentreId:string;quantity:number;canCreateProposal:boolean;explanation?:string}[];
  aiMetadata:Record<string,unknown>|null;
  eligibleAllocations:{id:string;status:string;quantity:number;resourceType:string}[];
}
export const activeSOS=(status:EmergencyStatus)=>status==='OPEN'||status==='ACKNOWLEDGED'||status==='IN_PROGRESS';
export const emergencyLabel=(value:string)=>value.replaceAll('_',' ').toLowerCase().replace(/^./,s=>s.toUpperCase());
