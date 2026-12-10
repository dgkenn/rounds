// Demo pages send no push notifications: the in-app last-call banner stands in. Same exports as src/push.mjs.
export const isPushEndpoint = () => false;
export const isPushKeys = () => false;
export const createVapidKeys = () => { throw new Error('Push is not available in the demo.'); };
export const sendWebPush = async () => 0;
