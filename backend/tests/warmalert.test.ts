import {describe,it,expect} from 'vitest';
import {citizenSubmission,normalizePlace,type CitizenServiceArea,type CitizenReport} from '../src/models/warmalert';
import {distanceKm,eligibleServiceArea,publicCitizenStatus} from '../src/services/warmalert-service';
import {loadEnvironment} from '../src/config/env';
const area:CitizenServiceArea={organizationId:'NGO-1',city:'Delhi',areas:['North Delhi'],location:{lat:28.67,lng:77.24},radiusKm:15,enabled:true,verifiedBy:'ADMIN',verifiedAt:new Date().toISOString(),version:1};
describe('WarmAlert validation, matching and public disclosure',()=>{
 it('rounds user-approved coordinates and rejects unreviewed or injected identity fields',()=>{
  const body={city:'Delhi',area:'North Delhi',landmark:'Public station',peopleAffected:2,assistance:['BLANKET'],urgency:'URGENT',privacyAcknowledged:true,location:{lat:28.67423,lng:77.24465},locationReviewed:true};
  expect(citizenSubmission.parse(body).location).toEqual({lat:28.67,lng:77.24});
  for(const patch of [{organizationId:'OTHER'},{assignedVolunteerId:'SOMEONE'},{locationReviewed:false},{peopleAffected:0},{assistance:[]},{assistance:['BLANKET','BLANKET']}])expect(citizenSubmission.safeParse({...body,...patch}).success).toBe(false);
 });
 it('requires a persistent tracking secret when enabled and bounds private retention',()=>{
  expect(()=>loadEnvironment({WARMALERT_ENABLED:'true'})).toThrow('WARMALERT_TRACKING_SECRET');
  expect(()=>loadEnvironment({WARMALERT_RETENTION_DAYS:'0'})).toThrow('WARMALERT_RETENTION_DAYS');
 });
 it('matches only confirmed active service areas and uses distance when both points exist',()=>{
  expect(normalizePlace('  North   Delhi ')).toBe('north delhi');
  expect(eligibleServiceArea(area,{city:' DELHI ',area:'North Delhi',location:{lat:28.68,lng:77.25}})).toBe(true);
  expect(eligibleServiceArea(area,{city:'Mumbai',area:'North Delhi',location:null})).toBe(false);
  expect(eligibleServiceArea(area,{city:'Delhi',area:'Elsewhere',location:null})).toBe(false);
  expect(eligibleServiceArea(area,{city:'Delhi',area:'North Delhi',location:{lat:19.07,lng:72.87}})).toBe(false);
  expect(eligibleServiceArea({...area,verifiedBy:''},{city:'Delhi',area:'North Delhi',location:null})).toBe(false);
  expect(distanceKm(area.location!,area.location!)).toBe(0);
 });
 it('public tracking explicitly selects safe fields and does not mislabel an unmatched report as accepted',()=>{
  const record={reference:'WA-20261219-123456789ABC',organizationId:null,status:'SUBMITTED',createdAt:'2026-12-19T00:00:00Z',updatedAt:'2026-12-19T00:00:00Z',
   city:'PRIVATE_CITY',landmark:'PRIVATE_LANDMARK',trackingHash:'PRIVATE_HASH',description:'PRIVATE_DESCRIPTION',assignedVolunteerName:'PRIVATE_VOLUNTEER',history:[{status:'SUBMITTED',at:'2026-12-19T00:00:00Z',note:'PRIVATE_NOTE'}]} as unknown as CitizenReport;
  const safe=publicCitizenStatus(record),serialized=JSON.stringify(safe);
  expect(serialized).not.toContain('PRIVATE_');expect(safe.message).toContain('Pending an eligible NGO');expect(safe.timeline[1]!.at).toBeNull();
 });
});
