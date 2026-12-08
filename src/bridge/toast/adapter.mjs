import { defineAdapter, providerCapabilities } from '../capabilities.mjs';
import { mapChecks, mapMenu } from './mapping.mjs';

// Toast as a CatalogSource and PosReader. Read-only: there is deliberately no PosRecorder.
export function createToastAdapter(client) {
  return defineAdapter('toast', providerCapabilities.toast, {
    fetchMenu: async () => mapMenu(await client.menus()),
    listChecks: async ({ businessDate, roundsPaymentGuid }) => mapChecks(await client.orders({ businessDate }), { roundsPaymentGuid }),
    readConfig: () => client.restaurantConfig(),
    listOtherPaymentTypes: () => client.otherPaymentTypes(),
  });
}
