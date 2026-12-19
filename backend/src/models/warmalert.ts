import {z} from 'zod';

export const assistanceTypes=['BLANKET','JACKET','SWEATER','GLOVES','SOCKS','WARM_CLOTHES','SHELTER','OTHER'] as const;
export const citizenStatuses=['SUBMITTED','NGO_ACCEPTED','VOLUNTEER_ASSIGNED','VERIFICATION','VERIFIED','UNABLE_TO_LOCATE','ASSISTANCE_IN_PROGRESS','RESOLVED','DUPLICATE','INVALID'] as const;
export type CitizenStatus=typeof citizenStatuses[number];
export const approximateLocation=z.object({lat:z.number().min(-90).max(90),lng:z.number().min(-180).max(180)}).strict()
  .transform(p=>({lat:Math.round(p.lat*100)/100,lng:Math.round(p.lng*100)/100}));
const place=z.string().trim().min(2).max(100);
export const citizenSubmission=z.object({city:place,area:place,landmark:z.string().trim().min(2).max(200),
  location:approximateLocation.nullable().optional(),peopleAffected:z.number().int().min(1).max(10000),
  assistance:z.array(z.enum(assistanceTypes)).min(1).max(8).refine(a=>new Set(a).size===a.length),
  urgency:z.enum(['STANDARD','URGENT','IMMEDIATE']),description:z.string().trim().max(1000).default(''),
  privacyAcknowledged:z.literal(true),locationReviewed:z.boolean().default(false),
}).strict().superRefine((value,ctx)=>{if(value.location&&!value.locationReviewed)ctx.addIssue({code:'custom',path:['locationReviewed'],message:'Review the approximate location before submitting'})});
export type CitizenSubmission=z.infer<typeof citizenSubmission>;
export const trackingInput=z.object({reference:z.string().trim().toUpperCase().max(40),trackingCode:z.string().trim().max(128)}).strict();
export const serviceAreaInput=z.object({city:place,areas:z.array(place).max(50).default([]),location:approximateLocation.nullable().default(null),
  radiusKm:z.number().min(1).max(150).default(30),enabled:z.boolean().default(true),confirmed:z.literal(true),
}).strict();
export interface CitizenServiceArea {organizationId:string;city:string;areas:string[];location:{lat:number;lng:number}|null;radiusKm:number;
  enabled:boolean;verifiedBy:string;verifiedAt:string;version:number}
export const citizenActionInput=z.object({version:z.number().int().positive(),confirmed:z.literal(true),
  note:z.string().trim().max(1000).default(''),volunteerId:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
}).strict();
export type CitizenActionInput=z.infer<typeof citizenActionInput>;
export type CitizenAction='accept'|'assign'|'accept-assignment'|'start-verification'|'confirm-need'|'unable-to-locate'|'review-verification'|'coordinate'|'assistance-provided'|'resolve'|'duplicate'|'invalid';
export const citizenActions:CitizenAction[]=['accept','assign','accept-assignment','start-verification','confirm-need','unable-to-locate','review-verification','coordinate','assistance-provided','resolve','duplicate','invalid'];
export interface CitizenEvent {action:string;status:CitizenStatus;at:string;actorId:string|null;note:string}
export interface CitizenReport {
  reference:string;organizationId:string|null;routingVersion:number|null;status:CitizenStatus;version:number;createdAt:string;updatedAt:string;expiresAtEpoch:number;
  city:string;area:string;landmark:string;location:{lat:number;lng:number}|null;peopleAffected:number;assistance:typeof assistanceTypes[number][];
  urgency:'STANDARD'|'URGENT'|'IMMEDIATE';description:string;trackingHash:string;trackingNonce:string;submissionKeyHash:string;
  assignedVolunteerId:string|null;assignedVolunteerUserId:string|null;assignedVolunteerName:string|null;
  assignmentAcceptedAt:string|null;verificationReviewedAt:string|null;assistanceProvidedAt:string|null;
  history:CitizenEvent[];
}
export const terminalCitizenStatus=(status:CitizenStatus)=>['RESOLVED','DUPLICATE','INVALID'].includes(status);
export const normalizePlace=(value:string)=>value.normalize('NFKC').trim().toLocaleLowerCase('en-IN').replace(/\s+/g,' ');
