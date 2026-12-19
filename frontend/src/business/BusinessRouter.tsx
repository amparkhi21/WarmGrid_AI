import {lazy,Suspense} from 'react';
import {useAuth} from '../auth/AuthApp';
import {LoadingState} from '../components/ApiStates';
const Facilities=lazy(()=>import('./Facilities'));
const Allocations=lazy(()=>import('./Allocations'));
const Donations=lazy(()=>import('./StockDonations').then(m=>({default:m.Donations})));
const Inventory=lazy(()=>import('./StockDonations').then(m=>({default:m.Inventory})));
const Volunteers=lazy(()=>import('./Volunteers'));
const History=lazy(()=>import('./Volunteers').then(m=>({default:m.PersonalHistory})));
const Deliveries=lazy(()=>import('./Deliveries'));
const Simulations=lazy(()=>import('./Simulations'));
export const businessPaths=['/shelters','/collection-centres','/inventory','/donations','/allocation','/volunteers','/deliveries','/opportunities','/availability','/simulations'];
export default function BusinessRouter({path}:{path:string}){const {user}=useAuth();return <Suspense fallback={<LoadingState/>}>{path==='/shelters'?<Facilities shelter/>:path==='/collection-centres'?<Facilities/>:path==='/inventory'?<Inventory/>:path==='/donations'?<Donations/>:path==='/allocation'?<Allocations/>:path==='/volunteers'?<Volunteers/>:path==='/deliveries'?<Deliveries/>:path==='/opportunities'?<Deliveries available/>:path==='/availability'?<Volunteers self/>:path==='/history'&&user?.role==='VOLUNTEER'?<History/>:<Simulations/>}</Suspense>}
