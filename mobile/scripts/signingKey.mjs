import { execFileSync } from "child_process";
import { randomBytes } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";

export const REPO_DIR = fileURLToPath(new URL("../../", import.meta.url));
export const SIGNING_DIR_ENV_VAR = "OVERSEER_SIGNING_DIR";
const KEYSTORE_NAME = "release.p12";
const PROPERTIES_NAME = "signing.properties";
const KEY_ALIAS = "overseer-mobile";
const PASSWORD_ENV_VAR = "OVERSEER_NEW_KEY_PASSWORD";
const PASSWORD_BYTES = 32;
const VALIDITY_DAYS = "36500";
const OWNER_ONLY_DIR_MODE = 0o700;
const OWNER_ONLY_FILE_MODE = 0o600;

export function signingDir() {
  return process.env[SIGNING_DIR_ENV_VAR] || path.join(os.homedir(), ".overseer-mobile");
}

export function javaTool(name) {
  return process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", name) : name;
}

function isInside(directory, parentDir) {
  const relative = path.relative(parentDir, directory);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function createSigningKey(directory) {
  const keyDir = path.resolve(directory);
  if (isInside(keyDir, path.resolve(REPO_DIR))) {
    throw new Error("The signing key must stay outside the repo. Pick another folder.");
  }
  const keystoreFile = path.join(keyDir, KEYSTORE_NAME);
  const propertiesFile = path.join(keyDir, PROPERTIES_NAME);
  if ([keystoreFile, propertiesFile].some((file) => fs.existsSync(file))) {
    throw new Error("There is a signing key already, and it was left alone. A phone takes updates only from the key its app was signed with.");
  }
  fs.mkdirSync(keyDir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  const password = randomBytes(PASSWORD_BYTES).toString("base64url");
  // Saved first, so no key can exist without its password.
  fs.writeFileSync(propertiesFile, `storeFile=${KEYSTORE_NAME}\nkeyAlias=${KEY_ALIAS}\npassword=${password}\n`, { mode: OWNER_ONLY_FILE_MODE, flag: "wx" });
  const keyArguments = ["-genkeypair", "-keystore", keystoreFile, "-storetype", "PKCS12", "-alias", KEY_ALIAS, "-keyalg", "RSA", "-keysize", "4096"];
  const ownerArguments = ["-validity", VALIDITY_DAYS, "-dname", "CN=Overseer Mobile", "-storepass:env", PASSWORD_ENV_VAR];
  try {
    execFileSync(javaTool("keytool"), [...keyArguments, ...ownerArguments], { env: { ...process.env, [PASSWORD_ENV_VAR]: password }, stdio: "ignore" });
  } catch {
    fs.rmSync(propertiesFile, { force: true });
    fs.rmSync(keystoreFile, { force: true });
    throw new Error("keytool could not make the key. Set JAVA_HOME to a JDK 17.");
  }
  fs.chmodSync(keystoreFile, OWNER_ONLY_FILE_MODE);
  return keystoreFile;
}
