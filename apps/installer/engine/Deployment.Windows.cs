// Je rends le logiciel accessible au compte qui l'a installé. Je n'élève pas ses
// droits et je ne modifie ni le menu d'un autre compte ni les réglages de la machine.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace Donj.Setup {
    internal static partial class Deployment {
        // Je définis les emplacements autorisés dans le code. Le manifeste ne peut
        // donc pas nous demander de supprimer un raccourci quelconque lors du retrait.
        sealed class Link {
            internal string Path, Target, Args, Description;
        }

        static Link Launch(Installation item, Environment.SpecialFolder location, string args) {
            var directory = Environment.GetFolderPath(location);
            if (String.IsNullOrEmpty(directory) || !ExistsPlain(directory, true))
                throw new IOException("Un dossier de raccourcis Windows est inaccessible.");
            string suffix = args == "--server" ? " Serveur" : (args == "--client" ? " Client" : "");
            string name = item.Title + suffix;
            return new Link { Path = Path.Combine(directory, name + ".lnk"), Description = name, Args = args,
                Target = args == "" ? Path.Combine(item.Folder, "DonjStockPro.exe") : item.Executable };
        }

        // Les postes mixtes ont deux entrées distinctes. Seul le serveur peut
        // être démarré à l'ouverture de session, sur demande de l'utilisateur.
        static IEnumerable<Link> Launchers(Installation item) {
            if (item.Sandbox) yield break;
            string primary = item.Mode == "desktop" ? "" : item.Mode == "server" ? "--server" : "--client";
            yield return Launch(item, Environment.SpecialFolder.Programs, primary);
            if (item.Mode == "both") yield return Launch(item, Environment.SpecialFolder.Programs, "--server");
            if (item.Desktop) yield return Launch(item, Environment.SpecialFolder.DesktopDirectory, primary);
            if (item.Startup) yield return Launch(item, Environment.SpecialFolder.Startup, "--server");
        }

        // Je ne remplace jamais un raccourci préexistant même s'il porte le nom de notre application.
        static void CheckLinks(Installation item) {
            var names = new HashSet<string>(Names);
            foreach (var link in Launchers(item)) {
                if (!names.Add(link.Path) || ExistsPlain(link.Path, false))
                    throw new InvalidOperationException("Un raccourci du même nom existe déjà. Vérifiez vos installations Windows.");
            }
        }

        // Je crée chaque raccourci avec un nom provisoire. Le renommage final
        // refuse une collision apparue entre le contrôle et l'enregistrement.
        static void CreateLinks(Installation item) {
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            try {
                foreach (var link in Launchers(item)) {
                    string temporary = Path.Combine(Path.GetDirectoryName(link.Path), ".dj-" + item.Id + ".lnk");
                    if (ExistsPlain(temporary, false)) throw new IOException("Fichier de raccourci occupé.");
                    dynamic shortcut = shell.CreateShortcut(temporary);
                    try {
                        shortcut.TargetPath = link.Target;
                        shortcut.Arguments = link.Args;
                        shortcut.WorkingDirectory = item.Folder;
                        shortcut.Description = link.Description;
                        shortcut.IconLocation = item.Executable + ",0";
                        shortcut.Save();
                    } finally { Marshal.FinalReleaseComObject(shortcut); }
                    string hash = FileHash(temporary);
                    try {
                        File.Move(temporary, link.Path);
                        item.Links.Add(link.Path, hash);
                    } catch {
                        if (ExistsPlain(temporary, false) && FileHash(temporary) == hash) File.Delete(temporary);
                        throw;
                    }
                }
            } finally { Marshal.FinalReleaseComObject(shell); }
        }

        // L'empreinte hors du dossier rattache l'inventaire au compte de l'utilisateur.
        // La clé aléatoire évite les collisions entre les éditions et les rôles du poste.
        static void SaveReceipt(Installation item) {
            using (var stream = new FileStream(item.Manifest, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var writer = new StreamWriter(stream, new UTF8Encoding(false))) {
                writer.WriteLine(String.Join("\t", "DONJ1", item.Id, item.Folder, item.Mode, item.Edition,
                    item.Sandbox ? "test" : "windows", item.Desktop ? "1" : "0", item.Startup ? "1" : "0"));
                foreach (var file in item.Files) writer.WriteLine("F\t" + file.Value + "\t" + file.Key);
                foreach (var link in item.Links) writer.WriteLine("L\t" + link.Value + "\t" + link.Key);
            }
            item.ReceiptHash = FileHash(item.Manifest);
            if (item.Sandbox) return;
            using (var existing = Registry.CurrentUser.OpenSubKey(item.Key)) {
                if (existing != null) throw new InvalidOperationException("Cette installation est déjà enregistrée.");
            }
            using (var key = Registry.CurrentUser.CreateSubKey(item.Key)) {
                key.SetValue("InstallLocation", item.Folder);
                item.RegistrationStarted = true;
                key.SetValue("ManifestSHA256", item.ReceiptHash);
                key.SetValue("UninstallString", "\"" + item.Executable + "\" --uninstall");
                key.SetValue("DisplayIcon", "\"" + item.Executable + "\",0");
                key.SetValue("Publisher", "Donj Dev");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                long bytes = item.Files.Keys.Sum(name => new FileInfo(ProgramPath(item.Folder, name)).Length);
                key.SetValue("EstimatedSize", checked((int)((bytes + 1023) / 1024)), RegistryValueKind.DWord);
                string role = item.Mode == "both" ? "Client et serveur" : item.Mode == "server" ? "Serveur" :
                    item.Mode == "client" ? "Client" : "Autonome";
                key.SetValue("DisplayName", item.Title + " (" + role + ")");
            }
        }

        // Je relis l'inscription du compte avant le retrait. Une copie déplacée,
        // un manifeste remplacé ou un autre compte Windows ne sont jamais acceptés.
        static void CheckRegistration(Installation item, string hash) {
            using (var key = Registry.CurrentUser.OpenSubKey(item.Key)) {
                if (key == null || !Names.Equals(key.GetValue("InstallLocation") as string, item.Folder) ||
                    key.GetValue("ManifestSHA256") as string != hash ||
                    key.GetValue("UninstallString") as string != "\"" + item.Executable + "\" --uninstall")
                    throw new InvalidOperationException("Installation non reconnue pour ce compte Windows. Aucun retrait autorisé.");
            }
        }
    }
}
