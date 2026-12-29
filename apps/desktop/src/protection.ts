/**
 * Je distingue la sauvegarde locale de la protection externe demandée par l'entreprise.
 * Seule une copie fraîche, chiffrée et relue donne un nouveau délai au serveur Rust.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { publishEncrypted } from "./external-backup";
import type { EmbeddedPostgres } from "./embedded-postgres";
import type { RuntimePaths } from "./runtime-paths";

const minute = 60_000;
export interface Policy {
  directory: string;
  keyFile: string;
  maxAgeMinutes: number;
  escalateAfterMinutes: number;
  restrictAfterMinutes: number | null;
}

/** Je refuse une faute de frappe dans le profil pour qu'elle ne désactive pas une restriction choisie. */
export function readPolicy(paths: RuntimePaths): Policy | null {
  const file = join(paths.dataDirectory, "protection.json");
  const journal = join(paths.logsDirectory, "protection-policy.jsonl");
  if (!existsSync(file)) {
    if (existsSync(journal)) throw new Error("Protection configurée précédemment. Rétablissez le fichier protection.json.");
    return null;
  }
  let policy: Partial<Policy>;
  try { policy = JSON.parse(readFileSync(file, "utf8")) as Partial<Policy>; }
  catch { throw new Error("Fichier protection.json illisible."); }
  const fields = ["directory", "keyFile", "maxAgeMinutes", "escalateAfterMinutes", "restrictAfterMinutes"];
  if (!policy || typeof policy !== "object" || Object.keys(policy).some(key => !fields.includes(key))
    || typeof policy.directory !== "string" || !isAbsolute(policy.directory)
    || typeof policy.keyFile !== "string" || !isAbsolute(policy.keyFile)) {
    throw new Error("Profil de protection invalide. Indiquez deux chemins absolus, vers le support puis la clé.");
  }
  const { directory, keyFile, maxAgeMinutes = 15, escalateAfterMinutes = maxAgeMinutes, restrictAfterMinutes = null } = policy;
  const valid = (value: number, min: number): boolean => Number.isInteger(value) && value >= min && value <= 1440;
  if (!valid(maxAgeMinutes, 3) || !valid(escalateAfterMinutes, maxAgeMinutes)
    || (restrictAfterMinutes !== null && !valid(restrictAfterMinutes, escalateAfterMinutes))) {
    throw new Error("Délais de protection invalides. Vérifiez le seuil, l'escalade et la restriction.");
  }
  const profile = { directory, keyFile, maxAgeMinutes, escalateAfterMinutes, restrictAfterMinutes };
  // Le journal conserve les seuils et l'empreinte sans exposer de clé ni de chemin réseau.
  const hash = createHash("sha256").update(JSON.stringify(profile)).digest("hex");
  const last = existsSync(journal) ? readFileSync(journal, "utf8").trimEnd().split("\n").at(-1) : null;
  if (!last?.includes(hash)) {
    const record = { at: new Date().toISOString(), hash, maxAgeMinutes, escalateAfterMinutes, restrictAfterMinutes };
    appendFileSync(journal, JSON.stringify(record) + "\n", { mode: 0o600, flush: true });
  }
  return profile;
}

/** Je vérifie les chemins réels pour qu'une jonction ne range pas la clé au milieu des copies. */
function inside(parent: string, file: string): boolean {
  const part = relative(parent, file);
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

/** Les compteurs vivent dans le processus principal. Après relance, une nouvelle preuve est exigée. */
export class Protection {
  private readonly startedAt = Date.now();
  private verified: number | null = null;
  private failed = false;

  constructor(
    private readonly profile: Policy | null,
    private readonly paths: RuntimePaths,
    private readonly installation: string,
  ) {}

  get cadence(): number {
    return Math.min(5, Math.floor((this.profile?.maxAgeMinutes ?? 15) / 3)) * minute;
  }

  /** Un profil restrictif démarre fermé jusqu'à la première preuve de cette session. */
  get deadline(): number | null {
    const limit = this.profile?.restrictAfterMinutes;
    return limit ? (this.verified === null ? 0 : this.verified + limit * minute) : null;
  }

  /** La copie externe est prioritaire. Une panne de sa destination ne doit pas supprimer le secours local. */
  async check(pg: EmbeddedPostgres, port: number, signal: AbortSignal, notify: (deadline: number) => void): Promise<void> {
    let externalError = false;
    const profile = this.profile;
    if (profile) {
      try {
        const [directory, keyFile, root] = await Promise.all([
          realpath(profile.directory), realpath(profile.keyFile), realpath(this.paths.applicationDirectory),
        ]);
        if (!(await stat(directory)).isDirectory() || inside(root, directory) || inside(directory, root)
          || inside(directory, keyFile) || inside(root, keyFile)) throw new Error("Clé et destinations insuffisamment séparées.");
        const taken = Date.now();
        await pg.withFreshBackup(port, signal, async source => {
          await publishEncrypted(source, directory, keyFile, this.installation, taken, signal);
        });
        if (taken > Date.now()) throw new Error("Horloge locale modifiée.");
        if (profile.restrictAfterMinutes !== null) notify(taken + profile.restrictAfterMinutes * minute);
        this.verified = taken;
        this.failed = false;
      } catch {
        signal.throwIfAborted();
        this.failed = true;
        externalError = true;
      }
    }
    await pg.createDailyBackup(port, signal);
    if (externalError) throw new Error("Copie externe non vérifiée. Contrôlez le support, son espace libre et la clé séparée.");
  }

  /** L'âge continue d'avancer si une copie reste bloquée. La consultation reste possible. */
  status(now = Date.now()): { level: string; label: string } {
    if (!this.profile) return { level: "disabled", label: "Copie externe non configurée • objectif 15 min • voir le guide" };
    const seen = this.verified;
    const reference = seen ?? this.startedAt;
    const age = reference > now ? Infinity : (now - reference) / minute;
    const last = seen === null ? "aucune copie externe vérifiée depuis l’ouverture"
      : `copie externe du ${new Date(seen).toLocaleString("fr-FR")} • ${Math.floor(age)} min`;
    if (this.deadline !== null && now >= this.deadline) return { level: "restricted", label: `Écritures limitées • ${last} • contacter le responsable` };
    if (age >= this.profile.escalateAfterMinutes) return { level: "critical", label: `Retard • ${last} • contacter le responsable` };
    if (seen === null && !this.failed) return { level: "pending", label: "Première copie externe en cours de vérification" };
    if (this.failed || age >= this.profile.maxAgeMinutes) return { level: "warning", label: `Contrôler le support • ${last}` };
    return { level: "ok", label: last };
  }
}
