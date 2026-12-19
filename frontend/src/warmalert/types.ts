export const assistanceOptions=[['BLANKET','Blankets'],['JACKET','Jackets'],['SWEATER','Sweaters'],['GLOVES','Gloves'],['SOCKS','Socks'],['WARM_CLOTHES','Warm Clothes'],['SHELTER','Shelter'],['OTHER','Other']] as const;
export type Assistance=typeof assistanceOptions[number][0];
export type CitizenStatus='SUBMITTED'|'NGO_ACCEPTED'|'VOLUNTEER_ASSIGNED'|'VERIFICATION'|'VERIFIED'|'UNABLE_TO_LOCATE'|'ASSISTANCE_IN_PROGRESS'|'RESOLVED'|'DUPLICATE'|'INVALID';
export interface ApproximateLocation {lat:number;lng:number}
export interface CitizenSubmission {city:string;area:string;landmark:string;location:ApproximateLocation|null;peopleAffected:number;assistance:Assistance[];urgency:'STANDARD'|'URGENT'|'IMMEDIATE';description:string;privacyAcknowledged:true;locationReviewed:boolean}
export interface PublicProgress {reference:string;status:string;submittedAt:string;updatedAt:string;message:string;timeline:{label:string;at:string|null}[]}
export interface CitizenReceipt extends PublicProgress {trackingCode:string;privateDataExpiresAt:string;privacyNotice:string}
export interface CitizenReport {
 reference:string;organizationId:string;status:CitizenStatus;version:number;createdAt:string;updatedAt:string;privateDataExpiresAt:string;
 city:string;area:string;landmark:string;location:ApproximateLocation|null;peopleAffected:number;assistance:Assistance[];urgency:string;description:string;
 assignedVolunteerId:string|null;assignedVolunteerName:string|null;assignmentAcceptedAt:string|null;verificationReviewedAt:string|null;assistanceProvidedAt:string|null;
 history:{action:string;status:CitizenStatus;at:string;actorId:string|null;note:string}[];
}
export interface CitizenPage {items:CitizenReport[];pendingCount:number;activeCount:number;hasMore:boolean;generatedAt:string;externalNotificationsEnabled:boolean}
export interface ServiceArea {organizationId:string;city:string;areas:string[];location:ApproximateLocation|null;radiusKm:number;enabled:boolean;verifiedAt:string;version:number}
export type CitizenAction='accept'|'assign'|'accept-assignment'|'start-verification'|'confirm-need'|'unable-to-locate'|'review-verification'|'coordinate'|'assistance-provided'|'resolve'|'duplicate'|'invalid';
export const citizenLabel=(value:string)=>value.replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase());
export const isCitizenClosed=(status:string)=>['RESOLVED','DUPLICATE','INVALID'].includes(status);
