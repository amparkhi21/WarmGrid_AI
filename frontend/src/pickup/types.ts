import type {ResourceType} from '../types/contracts';
export const pickupResources:ResourceType[]=['BLANKET','JACKET','SWEATER','GLOVES','SOCKS','OTHER'];
export type PickupStatus='REQUESTED'|'ACCEPTED'|'VOLUNTEER_ASSIGNED'|'ON_THE_WAY'|'COLLECTED'|'HANDOFF_PENDING'|'RECEIVED_AT_CENTRE'|'INSPECTED'|'COMPLETED'|'CANCELLED'|'REJECTED';
export interface PickupItem {resourceType:ResourceType;quantity:number;condition:'NEW'|'GOOD'|'NEEDS_REVIEW'}
export interface PickupInspection {resourceType:ResourceType;collectedQuantity:number;acceptedQuantity:number;rejectedQuantity:number;rejectionReason:string}
export interface Pickup {
 id:string;reference:string;organizationId:string;donorId:string;donorName:string|null;contactNumber:string|null;address:string|null;city:string;landmark:string|null;instructions:string|null;preferredAt:string;
 status:PickupStatus;version:number;createdAt:string;updatedAt:string;items:PickupItem[];collectionCentreId:string|null;collectionCentreName:string|null;
 volunteerId:string|null;volunteerName:string|null;assignmentAcceptedAt:string|null;collected:{resourceType:ResourceType;quantity:number}[];inspection:PickupInspection[];donationIds:string[];
 history:{action:string;status:PickupStatus;at:string;actorId:string;note:string}[];
 collectionCentre?:{id:string;name:string;address:string|null;city:string|null;area:string}|null;
}
export type PickupOpportunity=Pick<Pickup,'id'|'reference'|'city'|'preferredAt'|'items'|'status'|'version'|'collectionCentreName'|'createdAt'>;
export interface PickupPage {items:Pickup[];opportunities:PickupOpportunity[];pendingCount:number;activeCount:number;generatedAt:string;externalNotificationsEnabled:boolean}
export type PickupAction='accept'|'reject'|'assign'|'claim'|'accept-assignment'|'on-the-way'|'collect'|'handoff'|'receive'|'inspect'|'cancel';
export interface PickupActionBody {version:number;confirmed:true;note:string;collectionCentreId?:string;volunteerId?:string;collected?:{resourceType:ResourceType;quantity:number}[];inspection?:PickupInspection[]}
export const pickupLabel=(value:string)=>value.replaceAll('_',' ').toLowerCase().replace(/^./,s=>s.toUpperCase());
export const pickupClosed=(value:string)=>['COMPLETED','CANCELLED','REJECTED'].includes(value);
export const pickupRoute=(role:string|undefined)=>role==='DONOR'?'/my-pickups':role==='VOLUNTEER'?'/donation-pickups':'/pickups';
export const pickupResourceLabel=(resource:string)=>resource==='OTHER'?'Other winter clothing':pickupLabel(resource);
