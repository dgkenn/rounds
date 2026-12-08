import { SquareSandboxClient } from './square.mjs';
const { SQUARE_SANDBOX_ACCESS_TOKEN: accessToken, SQUARE_SANDBOX_LOCATION_ID: locationId, SQUARE_SANDBOX_MERCHANT_ID: merchantId } = process.env;
if (!accessToken || !locationId || !merchantId) {
  console.error('Square sandbox setup is incomplete. Set the three SQUARE_SANDBOX_* values listed in .env.example. This check never charges a card.');
  process.exitCode = 1;
} else {
  try {
    const location = await new SquareSandboxClient({ accessToken, locationId, merchantId }).verifyLocation();
    console.log(JSON.stringify({ sandboxLocationVerified: true, location, paymentLifecycleVerified: false, posHardwareVerified: false }, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
