import axios from 'axios';
/** Replace with the API Gateway base URL after coordinating routes with Member 2. */
export const api=axios.create({baseURL: (import.meta as ImportMeta & {env:Record<string,string>}).env.VITE_API_BASE_URL || '',timeout:10000,headers:{'Content-Type':'application/json'}});
export const endpoints={shelters:'/shelters',inventory:'/inventory',deliveries:'/deliveries',allocations:'/allocations',recommendations:'/recommendations',donations:'/donations'} as const;
