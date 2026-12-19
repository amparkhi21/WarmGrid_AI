import {inventoryId,inventorySchema,type Donation,type Inventory} from '../models/entities';
import {AppError} from '../utils/app-error';

/** Shared accounting for direct donations and inspected doorstep collections. */
export function receivedInventory(organizationId:string,donation:Donation,before:Inventory|undefined,now:string):Inventory{
 if(before&&before.status!=='ACTIVE')throw new AppError(409,'INVENTORY_FROZEN','Inventory is frozen');
 const base=before??{id:inventoryId(donation.collectionCentreId,donation.resourceType),organizationId,collectionCentreId:donation.collectionCentreId,
  resourceType:donation.resourceType,status:'ACTIVE',availableQuantity:0,reservedQuantity:0,inTransitQuantity:0,distributedQuantity:0,receivedQuantity:0,
  createdAt:now,updatedAt:now,version:0,isDemo:donation.isDemo};
 if(!Number.isSafeInteger(base.receivedQuantity+donation.quantity)||!Number.isSafeInteger(base.version+1)||!Number.isSafeInteger(donation.version+1))throw new AppError(409,'QUANTITY_OVERFLOW','Inventory accounting exceeds supported limits');
 return inventorySchema.parse({...base,availableQuantity:base.availableQuantity+donation.quantity,receivedQuantity:base.receivedQuantity+donation.quantity,version:base.version+1,updatedAt:now});
}
