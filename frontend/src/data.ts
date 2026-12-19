export type Risk='Critical'|'High'|'Moderate'|'Low';
export type Shelter={id:string;name:string;area:string;people:number;needed:number;received:number;temp:number;risk:Risk;lat:number;lng:number};
export const shelters: Shelter[]=[
{id:'SH-101',name:'Yamuna Relief Shelter',area:'Yamuna Pushta',people:180,needed:180,received:35,temp:3,risk:'Critical',lat:28.674,lng:77.244},
{id:'SH-102',name:'Kashmere Gate Night Shelter',area:'Kashmere Gate',people:145,needed:145,received:65,temp:4,risk:'Critical',lat:28.668,lng:77.229},
{id:'SH-103',name:'Old Delhi Community Centre',area:'Chandni Chowk',people:120,needed:120,received:60,temp:5,risk:'High',lat:28.656,lng:77.231},
{id:'SH-104',name:'Sarita Vihar Shelter',area:'South East Delhi',people:95,needed:95,received:55,temp:6,risk:'High',lat:28.529,lng:77.287},
{id:'SH-105',name:'Dwarka Community Shelter',area:'Dwarka',people:100,needed:100,received:85,temp:7,risk:'Moderate',lat:28.591,lng:77.046},
{id:'SH-106',name:'Karol Bagh Relief Centre',area:'Karol Bagh',people:80,needed:80,received:80,temp:8,risk:'Low',lat:28.653,lng:77.19}];
export type Delivery={id:string;shelter:string;quantity:number;status:'Pending'|'In transit'|'Delivered';volunteer:string};
export const deliveries:Delivery[]=[{id:'DL-201',shelter:'Yamuna Relief Shelter',quantity:60,status:'Pending',volunteer:'Unassigned'},{id:'DL-202',shelter:'Old Delhi Community Centre',quantity:30,status:'In transit',volunteer:'Ananya Sharma'},{id:'DL-203',shelter:'Karol Bagh Relief Centre',quantity:40,status:'Delivered',volunteer:'Rohan Mehta'}];
export const riskOrder:Record<Risk,number>={Critical:4,High:3,Moderate:2,Low:1};
export const riskColors:Record<Risk,string>={Critical:'#d95445',High:'#e39a43',Moderate:'#d5b746',Low:'#438c73'};
export const weekly=[{day:'Mon',demand:140,delivered:90},{day:'Tue',demand:190,delivered:135},{day:'Wed',demand:160,delivered:120},{day:'Thu',demand:245,delivered:180},{day:'Fri',demand:210,delivered:175},{day:'Sat',demand:280,delivered:210},{day:'Sun',demand:310,delivered:250}];
export const initialStock=250;
export function planAllocation(items:Shelter[],stock:number){let left=stock;return [...items].sort((a,b)=>riskOrder[b.risk]-riskOrder[a.risk]|| (b.needed-b.received)-(a.needed-a.received)).flatMap(s=>{const quantity=Math.min(left,Math.max(0,s.needed-s.received));left-=quantity;return quantity?[{shelter:s,quantity}]:[]})}
