// Je retire seulement les programmes inventoriés à l'installation et inchangés.
// Je n'explore jamais le contenu des bases, journaux, réglages ou sauvegardes.
// Un fichier ajouté par l'entreprise reste en place, même au milieu des programmes.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

namespace Donj.Setup {
    internal static partial class Deployment {
        // Je valide l'empreinte du même flux que celui que je lis. Le dossier,
        // le compte et le mode de test doivent correspondre à l'installation d'origine.
        static Installation LoadReceipt(string folder, bool sandbox) {
            LocalPath(folder);
            string receipt = Path.Combine(folder, Receipt);
            if (!ExistsPlain(receipt, false)) throw new InvalidOperationException("Ce dossier n’est pas une installation reconnue.");
            using (var stream = File.OpenRead(receipt)) {
                if (stream.Length > 8 * 1024 * 1024) throw new InvalidDataException("Inventaire trop volumineux.");
                string digest = Hash(stream);
                stream.Position = 0;
                using (var reader = new StreamReader(stream, new UTF8Encoding(false, true))) {
                    var header = (reader.ReadLine() ?? "").Split('\t');
                    if (header.Length != 8 || header[0] != "DONJ1" || !Regex.IsMatch(header[1], @"\A[a-f0-9]{32}\z") ||
                        !Names.Equals(header[2], folder) || header[5] != (sandbox ? "test" : "windows"))
                        throw new InvalidDataException("Inventaire incompatible avec ce dossier ou ce mode d’installation.");
                    var item = new Installation { Id = header[1], Folder = folder, Mode = header[3], Edition = header[4],
                        Sandbox = sandbox, Desktop = header[6] == "1", Startup = header[7] == "1" };
                    ValidateMode(item);
                    if (!sandbox) CheckRegistration(item, digest);
                    var links = new HashSet<string>(Launchers(item).Select(link => link.Path), Names);
                    string line;
                    while ((line = reader.ReadLine()) != null) {
                        var cells = line.Split('\t');
                        if (cells.Length != 3 || !Regex.IsMatch(cells[1], @"\A[a-f0-9]{64}\z"))
                            throw new InvalidDataException("Inventaire incomplet.");
                        if (cells[0] == "F") {
                            ProgramPath(folder, cells[2]);
                            item.Files.Add(cells[2], cells[1]);
                        } else if (cells[0] == "L" && links.Remove(cells[2])) item.Links.Add(cells[2], cells[1]);
                        else throw new InvalidDataException("Raccourci ou composant non reconnu.");
                    }
                    if (links.Count > 0 || !item.Files.ContainsKey(Manager) || !item.Files.ContainsKey("LICENCE-DONJ-STOCK-PRO.txt"))
                        throw new InvalidDataException("Inventaire d’installation incomplet.");
                    return item;
                }
            }
        }

        // Je refuse l'opération avant son premier retrait si une application utilise
        // encore ses fichiers ou si l'un des programmes a changé depuis la copie.
        static void CheckPrograms(Installation item) {
            foreach (var file in item.Files) {
                var path = ProgramPath(item.Folder, file.Key);
                if (!ExistsPlain(path, false)) continue;
                try {
                    using (var stream = File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) {
                        if (Hash(stream) != file.Value)
                            throw new InvalidOperationException("Un programme a été modifié. Vérifiez le dossier avant de désinstaller.");
                    }
                } catch (IOException) {
                    throw new IOException("Un programme est ouvert ou inaccessible. Fermez le logiciel et le serveur avant de réessayer.");
                }
            }
        }

        // Le contrôle final de chaque empreinte préserve aussi les raccourcis que
        // l'utilisateur aurait remplacés à son initiative depuis l'installation.
        static void RemoveMatching(string path, string expected) {
            if (ExistsPlain(path, false) && FileHash(path) == expected) File.Delete(path);
        }

        // Seuls les parents vides des fichiers contrôlés sont retirés. Une suppression
        // récursive risquerait de toucher les données de l'utilisateur.
        static void RemovePrograms(Installation item, string folder) {
            var parents = new HashSet<string>(Names);
            foreach (var file in item.Files.OrderBy(f => Names.Equals(f.Key, Manager))) {
                string path = ProgramPath(folder, file.Key);
                RemoveMatching(path, file.Value);
                for (string parent = Path.GetDirectoryName(path); !Names.Equals(parent, folder); parent = Path.GetDirectoryName(parent))
                    parents.Add(parent);
            }
            foreach (string parent in parents.OrderByDescending(p => p.Length)) RemoveEmpty(parent);
            foreach (var link in item.Links) RemoveMatching(link.Key, link.Value);
        }

        static void RemoveEmpty(string folder) {
            if (ExistsPlain(folder, true) && !Directory.EnumerateFileSystemEntries(folder).Any())
                Directory.Delete(folder, false);
        }

        // Le retour arrière ne couvre que ce qui a été copié ici. Une erreur de
        // nettoyage ne doit pas masquer le premier diagnostic à l'utilisateur.
        static void Rollback(Installation item, string stage) {
            try {
                if (!item.Sandbox && item.RegistrationStarted) {
                    using (var key = Registry.CurrentUser.OpenSubKey(item.Key)) {
                        if (key != null && Names.Equals(key.GetValue("InstallLocation") as string, item.Folder))
                            Registry.CurrentUser.DeleteSubKey(item.Key, false);
                    }
                }
                if (item.ReceiptHash != null) RemoveMatching(item.Manifest, item.ReceiptHash);
                RemovePrograms(item, stage);
                RemoveEmpty(stage);
            } catch (IOException) { }
              catch (UnauthorizedAccessException) { }
              catch (InvalidOperationException) { }
        }

        static void Withdraw(Installation item) {
            CheckPrograms(item);
            RemovePrograms(item, item.Folder);
            if (!item.Sandbox) Registry.CurrentUser.DeleteSubKey(item.Key, false);
            File.Delete(item.Manifest);
            RemoveEmpty(item.Folder);
        }

        // Le gestionnaire en cours est verrouillé par Windows. Je confie la dernière
        // étape à une copie privée et contrôlée qui attend notre fermeture. Le mode
        // de recette n'exécute rien et n'ouvre aucune clé du registre.
        public static void Uninstall(string folder, bool sandbox) {
            var item = LoadReceipt(folder, sandbox);
            if (sandbox) { Withdraw(item); return; }
            if (!Names.Equals(Assembly.GetExecutingAssembly().Location, item.Executable) ||
                FileHash(item.Executable) != item.Files[Manager])
                throw new InvalidOperationException("Lancez le retrait depuis l’installation d’origine.");
            string work = PrivateDirectory(Path.GetTempPath().TrimEnd('\\'));
            string helper = Path.Combine(work, Manager);
            File.Copy(item.Executable, helper, false);
            if (FileHash(helper) != item.Files[Manager]) throw new InvalidDataException("Copie du gestionnaire incomplète.");
            string signal = Guid.NewGuid().ToString("N");
            using (var ready = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\Donj.Remove." + signal))
            using (var parent = Process.GetCurrentProcess()) {
                var command = new ProcessStartInfo(helper, "--finish-uninstall \"" + folder + "\" " + parent.Id) {
                    UseShellExecute = false, WorkingDirectory = work
                };
                command.EnvironmentVariables["DONJ_REMOVE_REQUEST"] = signal;
                using (var child = Process.Start(command)) {
                    if (!ready.WaitOne(TimeSpan.FromSeconds(30)))
                        throw new InvalidOperationException("Le gestionnaire de désinstallation n’a pas confirmé le retrait.");
                }
            }
        }

        // Un appel manuel avec un chemin et un numéro de processus ne suffit pas.
        // Je vérifie à nouveau le compte, l'exécutable d'origine et la demande active.
        public static void FinishUninstall(string folder, int pid) {
            string signal = Environment.GetEnvironmentVariable("DONJ_REMOVE_REQUEST") ?? "";
            if (!Regex.IsMatch(signal, @"\A[a-f0-9]{32}\z"))
                throw new InvalidOperationException("Demande de désinstallation absente.");
            var item = LoadReceipt(folder, false);
            using (var parent = Process.GetProcessById(pid))
            using (var ready = EventWaitHandle.OpenExisting(@"Local\Donj.Remove." + signal)) {
                if (!Names.Equals(parent.MainModule.FileName, item.Executable) ||
                    FileHash(item.Executable) != item.Files[Manager] ||
                    FileHash(Assembly.GetExecutingAssembly().Location) != item.Files[Manager])
                    throw new InvalidOperationException("Gestionnaire non reconnu pour cette installation.");
                ready.Set();
                if (!parent.WaitForExit(30000)) throw new IOException("Le gestionnaire d’origine est encore ouvert.");
            }
            Withdraw(LoadReceipt(folder, false));
        }
    }
}
