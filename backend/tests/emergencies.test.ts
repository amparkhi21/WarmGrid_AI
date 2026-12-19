import {describe,it,expect,vi} from 'vitest';
import {loadEnvironment} from '../src/config/env';
import {createEmergencySchema,emergencyActionSchema} from '../src/validators/emergencies';
import {dispatchEmergencyOutbox,createSNSPublisher,type EmergencyPublisher} from '../src/emergency-worker';
import {SNSClient,PublishCommand} from '@aws-sdk/client-sns';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';

describe('emergency safety defaults and validation',()=>{
  it('disables external notifications by default and never touches AWS or the database',async()=>{
    const config=loadEnvironment({}),send=vi.fn(),publish=vi.fn();
    expect(config.EMERGENCY_NOTIFICATIONS_ENABLED).toBe(false);expect(config.EMERGENCY_SNS_TOPIC_ARN).toBe('');
    const result=await dispatchEmergencyOutbox(config,{send} as unknown as DynamoDBDocumentClient,publish);
    expect(result.disabled).toBe(true);expect(send).not.toHaveBeenCalled();expect(publish).not.toHaveBeenCalled();
  });
  it('requires an explicit FIFO topic when activation is requested',()=>{
    expect(()=>loadEnvironment({EMERGENCY_NOTIFICATIONS_ENABLED:'true'})).toThrow('EMERGENCY_SNS_TOPIC_ARN');
    expect(()=>loadEnvironment({EMERGENCY_NOTIFICATIONS_ENABLED:'true',EMERGENCY_SNS_TOPIC_ARN:'arn:aws:sns:ap-south-1:000000000000:non-fifo'})).toThrow();
  });
  it('refuses a direct provider call while notifications are disabled',async()=>{
    const send=vi.spyOn(SNSClient.prototype,'send').mockResolvedValue({MessageId:'offline-accepted'} as never);
    await expect(createSNSPublisher(loadEnvironment({}))({event:'EMERGENCY_OPENED',emergencyId:'SOS-test',createdAt:new Date().toISOString()},'outbox-id','org-id')).rejects.toThrow('DISABLED');
    expect(send).not.toHaveBeenCalled();
  });
  it('strips extra sensitive fields at the SNS provider boundary and uses stable FIFO identifiers',async()=>{
    const send=vi.spyOn(SNSClient.prototype,'send').mockResolvedValue({MessageId:'offline-accepted'} as never);
    const config=loadEnvironment({EMERGENCY_NOTIFICATIONS_ENABLED:'true',EMERGENCY_SNS_TOPIC_ARN:'arn:aws:sns:ap-south-1:000000000000:offline.fifo'});
    const message={event:'EMERGENCY_OPENED',emergencyId:'SOS-test',createdAt:new Date().toISOString(),description:'must never be sent',latitude:42,requesterName:'private'} as Parameters<EmergencyPublisher>[0];
    expect(await createSNSPublisher(config)(message,'stable-outbox-id','org-id')).toBe('offline-accepted');
    const input=(send.mock.calls[0]![0] as PublishCommand).input;
    expect(Object.keys(JSON.parse(input.Message!)).sort()).toEqual(['createdAt','emergencyId','event']);expect(input.MessageDeduplicationId).toBe('stable-outbox-id');expect(input.MessageGroupId).toBe('org-id');
  });
  it('rejects trusted-field spoofing and unconfirmed or invalid requests',()=>{
    const valid={shelterId:'SH-1',emergencyType:'EXTREME_COLD',peopleAffected:2,additionalBlanketsRequested:0,description:'Fictional emergency description.',confirmed:true};
    expect(createEmergencySchema.safeParse(valid).success).toBe(true);
    for(const extra of [{organizationId:'other'},{requesterId:'other'},{location:{}},{confirmed:false},{peopleAffected:-1},{additionalBlanketsRequested:1.5}])expect(createEmergencySchema.safeParse({...valid,...extra}).success).toBe(false);
    expect(emergencyActionSchema.safeParse({version:0}).success).toBe(false);
  });
});
