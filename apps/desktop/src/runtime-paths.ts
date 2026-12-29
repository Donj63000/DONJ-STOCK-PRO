/**
 * Ce fichier centralise tous les chemins du logiciel Windows transportable.
 * Je garde les donnees a cote de l’exécutable pour qu'un dossier ferme puisse etre copie
 * sur un autre PC sans melanger le stock avec les fichiers internes d'Electron.
 */
import type { Edition } from "./runtime-config";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface RuntimePathInput {
  isPackaged: boolean;
  edition?: Edition;
  executablePath: string;
  resourcesPath: string;
  desktopProjectDirectory: string;
}

export interface RuntimePaths {
  applicationDirectory: string;
  resourcesDirectory: string;
  dataDirectory: string;
  postgresBinDirectory: string;
  postgresDataDirectory: string;
  apiDirectory: string;
  webDirectory: string;
  edition: Edition;
  logsDirectory: string;
  backupsDirectory: string;
  runtimeConfigPath: string;
}

/** Un paquet sans édition lisible n'ouvre aucune installation. */
export function readEdition(resources: string): Edition {
  const value = readFileSync(join(resources, "edition.txt"), "utf8").trim();
  if (value !== "company" && value !== "trial") throw new Error("Édition Windows invalide.");
  return value;
}

/** Chaque édition garde son profil, ses intentions de mouvements et sa base, même sur un poste commun. */
export function resolveRuntimePaths(input: RuntimePathInput): RuntimePaths {
  const applicationDirectory = input.isPackaged
    ? dirname(resolve(input.executablePath))
    : resolve(input.desktopProjectDirectory);
  const resourcesDirectory = input.isPackaged
    ? resolve(input.resourcesPath)
    : join(applicationDirectory, ".runtime");
  const edition = input.edition ?? "company";
  const dataDirectory = join(applicationDirectory, `${input.isPackaged ? "" : "."}DONJ-STOCK-PRO-${edition}-data`);
  const apiDirectory = join(resourcesDirectory, "api");

  return {
    applicationDirectory,
    resourcesDirectory,
    dataDirectory,
    postgresBinDirectory: join(resourcesDirectory, "postgresql", "bin"),
    postgresDataDirectory: join(dataDirectory, "postgres-data-v18"),
    apiDirectory,
    webDirectory: join(resourcesDirectory, "web"),
    edition,
    logsDirectory: join(dataDirectory, "logs"),
    backupsDirectory: join(dataDirectory, "backups"),
    runtimeConfigPath: join(dataDirectory, "runtime-config.json"),
  };
}
