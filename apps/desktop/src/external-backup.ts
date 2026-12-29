/**
 * Je chiffre les sauvegardes par flux pour garder une mémoire bornée, même pour un gros stock.
 * L'authentification couvre aussi l'identité de l'installation et l'instant de la prise de vue.
 * Aucun octet n'est remis à PostgreSQL avant vérification intégrale du fichier.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { copyFile, lstat, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

const MAGIC = "DONJBA01";
const HEADER = 64;
const TAG = 16;

/** Une clé absente ou tronquée ne doit jamais provoquer son remplacement silencieux. */
async function readKey(file: string): Promise<Buffer> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size !== 32) throw new Error("Clé externe absente ou invalide.");
  const key = await readFile(file);
  if (key.length !== 32) throw new Error("Clé externe invalide.");
  return key;
}

/** Le support est rouvert après écriture. Je vérifie la même génération et non le simple sommaire du dump. */
async function authenticate(file: string, key: Buffer, installation: string, output?: string, signal?: AbortSignal): Promise<number> {
  const info = await lstat(file);
  if (!info.isFile() || info.size <= HEADER + TAG) throw new Error("Copie chiffrée incomplète.");
  const header = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  const input = await open(file, "r");
  try {
    if ((await input.read(header, 0, HEADER, 0)).bytesRead !== HEADER
      || (await input.read(tag, 0, TAG, info.size - TAG)).bytesRead !== TAG
      || header.toString("ascii", 0, 44) !== MAGIC + installation) throw new Error("Copie étrangère à l'installation.");
  } finally { await input.close(); }
  const cipher = createDecipheriv("aes-256-gcm", key, header.subarray(52), { authTagLength: TAG });
  cipher.setAAD(header);
  cipher.setAuthTag(tag);
  const sink = output ? createWriteStream(output, { flags: "wx", mode: 0o600, flush: true })
    : new Writable({ write(_part, _encoding, done) { done(); } });
  await pipeline(createReadStream(file, { start: HEADER, end: info.size - TAG - 1 }), cipher, sink, { signal });
  return Number(header.readBigUInt64BE(44));
}

/** Je publie seulement après fermeture, synchronisation et relecture authentifiée.
 * La date retenue est celle du début du dump, jamais l'heure de fin d'une copie lente. */
export async function publishEncrypted(source: string, directory: string, keyFile: string, installation: string, taken: number, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const key = await readKey(keyFile);
  const header = Buffer.alloc(HEADER);
  header.write(MAGIC + installation, "ascii");
  header.writeBigUInt64BE(BigInt(taken), 44);
  randomBytes(12).copy(header, 52);
  const cipher = createCipheriv("aes-256-gcm", key, header.subarray(52), { authTagLength: TAG });
  cipher.setAAD(header);
  const file = join(directory, `donj-${installation}-${taken}-${randomUUID()}.dsp`);
  const pending = file + ".partial";
  try {
    const sink = createWriteStream(pending, { flags: "wx", mode: 0o600 });
    sink.write(header);
    await pipeline(createReadStream(source), cipher, sink, { signal });
    const tail = await open(pending, "a");
    try {
      await tail.writeFile(cipher.getAuthTag());
      await tail.sync();
    } finally { await tail.close(); }
    const timestamp = await authenticate(pending, key, installation, undefined, signal);
    if (timestamp !== taken) throw new Error("La génération relue est différente.");
    signal.throwIfAborted();
    await rename(pending, file);
    return file;
  } finally {
    key.fill(0);
    await rm(pending, { force: true });
  }
}

/** La déchiffreuse crée une nouvelle archive locale et refuse tout écrasement.
 * Je ne commence la copie vers une destination neuve qu'après contrôle du dernier octet. */
export async function decryptForRecovery(file: string, keyFile: string, installation: string, destination: string): Promise<number> {
  const pending = destination + "." + randomUUID() + ".partial";
  const key = await readKey(keyFile);
  try {
    const taken = await authenticate(file, key, installation, pending);
    await copyFile(pending, destination, constants.COPYFILE_EXCL);
    return taken;
  } finally {
    key.fill(0);
    await rm(pending, { force: true });
  }
}

/** L'administrateur déchiffre hors du logiciel, sans fournir la clé en clair dans la commande. */
if (require.main === module) {
  const [file, keyFile, installation, destination] = process.argv.slice(2);
  if (!file || !keyFile || !installation || !destination || process.argv.length !== 6) {
    throw new Error("Arguments attendus : archive.dsp fichier-cle identifiant-installation destination.backup");
  }
  decryptForRecovery(file, keyFile, installation, destination)
    .then(taken => process.stdout.write("Archive vérifiée du " + new Date(taken).toISOString() + "\n"))
    .catch(() => { process.stderr.write("Récupération refusée. Contrôlez la clé, l'identité et la destination neuve.\n"); process.exitCode = 1; });
}
