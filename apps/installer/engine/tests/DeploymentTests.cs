// Je simule un poste neuf dans un répertoire temporaire, sans inscription Windows
// ni raccourci. Les faux secrets et les fausses sauvegardes doivent rester intacts.
using System;
using System.IO;
using System.Linq;

namespace Donj.Setup {
    public static class DeploymentTests {
        static void Expect(bool condition, string message) {
            if (!condition) throw new Exception(message);
        }

        // Les erreurs de validation doivent être explicites. Une autre panne du
        // moteur ne doit pas transformer un scénario de refus en réussite.
        static void Refused(Action action) {
            try { action(); }
            catch (InvalidOperationException) { return; }
            catch (InvalidDataException) { return; }
            throw new Exception("Le moteur aurait dû refuser cette opération.");
        }

        static void Install(string folder, string mode, string edition, Action<string> configure) {
            Deployment.Install(folder, mode, edition, true, true, configure, null, true);
        }

        // Je passe par les mêmes entrées que l'assistant avec les deux éditions.
        static void Exercise(string folder, string mode, string edition) {
            string[] preserved = { "manager.json", "server.json", "first-run.json", "client.json", "credentials.bin",
                "server.pfx", "server-data/PG_VERSION", "DONJ-STOCK-PRO-company-data/stock.dsp", "sauvegarde.bak" };
            Install(folder, mode, edition, stage => {
                foreach (string name in preserved) {
                    var path = Path.Combine(stage, name);
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    File.WriteAllText(path, "à conserver");
                }
            });
            Func<string,bool> exists = name => File.Exists(Path.Combine(folder, name));
            bool server = mode == "both" || mode == "server";
            Expect(exists("DonjManager.exe") && exists("LICENCE-DONJ-STOCK-PRO.txt"), "Gestionnaire ou licence absents.");
            Expect(exists("DonjStockPro.exe") == (mode == "desktop"), "Mauvaise sélection Electron.");
            Expect(exists("vulkan-1.dll") == (mode == "desktop"), "Bibliothèque graphique absente.");
            if (mode == "desktop") Expect(File.ReadAllText(Path.Combine(folder, "resources/edition.txt")).Trim() == edition,
                "Édition autonome incorrecte.");
            foreach (var name in new [] { "resources/api/stock-api.exe", "resources/postgresql/bin/postgres.exe", "resources/web/index.html" })
                Expect(exists(name) == (mode != "client"), "Ressource inattendue ou manquante " + name);
            foreach (var name in new [] { "node.exe", "LICENSE.node.txt", "server.cjs", "database.cjs", "gateway.cjs", "config.cjs", "private.cjs", "first-run.cjs" })
                Expect(exists(name) == server, "Composant inattendu ou manquant " + name);
            Expect(!Directory.EnumerateFiles(folder, "*.lnk", SearchOption.AllDirectories).Any(), "Raccourci réel inattendu.");
            Refused(() => Install(folder, mode, edition, delegate {}));
            Refused(() => Deployment.ValidateFolder(Path.Combine(folder, "installation-sœur")));
            if (mode == "client") {
                // La détection doit avoir lieu avant de commencer le retrait des autres programmes.
                string path = Path.Combine(folder, "DonjManager.exe");
                var original = File.ReadAllBytes(path);
                File.AppendAllText(path, "autre fichier");
                Refused(() => Deployment.Uninstall(folder, true));
                Expect(exists("LICENCE-DONJ-STOCK-PRO.txt"), "Retrait partiel après altération.");
                File.WriteAllBytes(path, original);
                string manifest = Path.Combine(folder, ".donj-installation-v1");
                string initial = File.ReadAllText(manifest);
                File.WriteAllText(manifest, initial.Replace("DonjManager.exe", "credentials.bin"));
                Refused(() => Deployment.Uninstall(folder, true));
                File.WriteAllText(manifest, initial);
            }
            Deployment.Uninstall(folder, true);
            Expect(!exists("DonjManager.exe") && !exists(".donj-installation-v1"), "Programme encore installé.");
            Expect(Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories).Count() == preserved.Length, "Fichiers résiduels inattendus.");
            foreach (var name in preserved)
                Expect(File.ReadAllText(Path.Combine(folder, name)) == "à conserver", "Donnée perdue " + name);
            Refused(() => Deployment.Uninstall(folder, true));
        }

        // Les chemins ambigus, les répertoires occupés et une interruption pendant
        // la configuration ne doivent ni installer ni supprimer un autre poste.
        public static void Run(string temp) {
            foreach (var bad in new [] { @"..\test", @"\\serveur\public", temp, temp + @"\nouveau\..\autre",
                    temp + @"\CON.txt", temp + @"\nom.", temp + @"\x:flux", temp + @"\%TMP%", temp + @"\jonction\autre" })
                Refused(() => Deployment.ValidateFolder(bad));
            string target = Path.Combine(temp, "poste");
            Refused(() => Install(target, "inconnu", "trial", delegate {}));
            Refused(() => Install(target, "client", "version", delegate {}));
            Refused(() => Install(target, "client", "trial", stage => { throw new InvalidOperationException("Annulation"); }));
            Expect(!Directory.Exists(target), "Publication malgré annulation.");
            Refused(() => Install(target, "client", "trial", stage => {
                Directory.CreateDirectory(target);
                File.WriteAllText(Path.Combine(target, "stock.bak"), "intact");
            }));
            Expect(File.ReadAllText(Path.Combine(target, "stock.bak")) == "intact", "Collision écrasée.");
            foreach (string mode in new [] { "client", "both", "server", "desktop" })
                foreach (string edition in new [] { "trial", "company" })
                    Exercise(Path.Combine(temp, "siège de test", mode + "-" + edition), mode, edition);
        }

        // Pour les archives volontairement endommagées, aucun emplacement final
        // ne doit exister après le refus, même pour le client le plus léger.
        public static void Reject(string temp) {
            string target = Path.Combine(temp, "installation interdite");
            Refused(() => Install(target, "client", "trial", delegate {}));
            Expect(!Directory.Exists(target), "Installation malgré une archive non conforme.");
            Expect(!Directory.EnumerateDirectories(temp, ".dj-*").Any(), "Composant temporaire corrompu laissé sur place.");
        }
    }
}
