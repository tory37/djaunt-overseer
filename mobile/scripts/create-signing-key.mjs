// Makes the key that signs the app, once: node mobile/scripts/create-signing-key.mjs
// OVERSEER_SIGNING_DIR moves it from the default, ~/.overseer-mobile.
import { createSigningKey, signingDir } from "./signingKey.mjs";

try {
  console.log(`The signing key is ${createSigningKey(signingDir())}.`);
  console.log("Back up that folder. Without it, no later build can update the app on your phone.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
