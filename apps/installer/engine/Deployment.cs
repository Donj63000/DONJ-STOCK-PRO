// Je prépare l'installation dans un répertoire neuf et privé. Les programmes
// proviennent tous du ZIP contrôlé, les réglages sont écrits séparément par l'assistant.
// Une erreur ne doit jamais provoquer le remplacement d'un autre poste ou de son stock.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Donj.Setup {
    internal static partial class Deployment {
        // Les empreintes et les destinations sont conservées ensemble pour contrôler
        // aussi les fichiers lors du retrait. Aucun secret de configuration n'y figure.
        sealed class Installation {
            public string Folder, Mode, Edition, Id = Guid.NewGuid().ToString("N");
            public string ReceiptHash;
            public bool RegistrationStarted;
            public bool Sandbox, Desktop, Startup;
            public readonly Dictionary<string, string> Files = new Dictionary<string, string>(Names);
            public readonly Dictionary<string, string> Links = new Dictionary<string, string>(Names);
            public bool Server { get { return Mode == "server" || Mode == "both"; } }
            public string Executable { get { return Path.Combine(Folder, Manager); } }
            public string Manifest { get { return Path.Combine(Folder, Receipt); } }
            public string Key { get { return @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Donj.StockPro." + Id; } }
            public string Title { get { return Mode == "client" ? "DONJ STOCK PRO" : "DONJ STOCK PRO " + (Edition == "trial" ? "Essai" : "Entreprise"); } }
        }

        // Les quatre modes sont fermés pour éviter qu'une simple faute n'installe
        // le serveur sur un poste prévu uniquement pour consulter le stock.
        static void ValidateMode(Installation item) {
            if (!new [] { "desktop", "client", "server", "both" }.Contains(item.Mode) ||
                (item.Edition != "trial" && item.Edition != "company"))
                throw new InvalidOperationException("Type d’installation ou édition non reconnu.");
        }

        static string Hash(Stream stream) {
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        // J'ouvre le fichier réel après avoir contrôlé ses parents, y compris au retrait.
        static string FileHash(string path) {
            if (!ExistsPlain(path, false)) throw new IOException("Un composant est absent.");
            using (var stream = File.OpenRead(path)) return Hash(stream);
        }

        // Les composants métier d'une édition ne doivent jamais être mélangés avec ceux
        // de l'autre. Le client distant n'embarque ni base, ni Node, ni application locale.
        static bool Selected(string group, Installation item) {
            switch (group) {
                case "all": return true;
                case "runtime": return item.Mode != "client";
                case "desktop": return item.Mode == "desktop";
                case "server": return item.Server;
                default: throw new InvalidDataException("Groupe de composants inconnu.");
            }
        }

        // Je dimensionne la copie avant toute extraction. Chaque ligne doit correspondre
        // à un seul objet dont la taille annoncée est identique à celle du ZIP.
        static void SelectFiles(ZipArchive zip, Installation item) {
            var index = zip.GetEntry("manifest-v1.tsv");
            if (index == null || index.Length > 8 * 1024 * 1024 ||
                zip.Entries.Select(e => e.FullName).Distinct(Names).Count() != zip.Entries.Count)
                throw new InvalidDataException("Inventaire de l’archive absent ou ambigu.");
            long required = 0;
            using (var reader = new StreamReader(index.Open(), new UTF8Encoding(false, true))) {
                string line;
                while ((line = reader.ReadLine()) != null) {
                    var cells = line.Split('\t');
                    long length;
                    if (cells.Length != 5 || !new [] { "*", "company", "trial" }.Contains(cells[1]) ||
                        !long.TryParse(cells[2], NumberStyles.None, CultureInfo.InvariantCulture, out length) ||
                        !Regex.IsMatch(cells[3], @"\A[0-9a-f]{64}\z"))
                        throw new InvalidDataException("Inventaire du paquet illisible.");
                    if (!Selected(cells[0], item) || (cells[1] != "*" && cells[1] != item.Edition)) continue;
                    ProgramPath(item.Folder, cells[4]);
                    var entry = zip.GetEntry("objects/" + cells[3]);
                    if (entry == null || entry.Length != length || item.Files.ContainsKey(cells[4]))
                        throw new InvalidDataException("Composant manquant ou en double dans l’archive.");
                    item.Files.Add(cells[4], cells[3]);
                    required = checked(required + length);
                }
            }
            if (!item.Files.ContainsKey(Manager) || !item.Files.ContainsKey("LICENCE-DONJ-STOCK-PRO.txt") ||
                (item.Mode == "client" && item.Files.Count != 2) ||
                (item.Mode == "desktop" && !item.Files.ContainsKey("DonjStockPro.exe")) ||
                (item.Server && (!item.Files.ContainsKey("node.exe") || !item.Files.ContainsKey("server.cjs") ||
                    !item.Files.ContainsKey("LICENSE.node.txt"))) ||
                (item.Mode != "client" && (!item.Files.ContainsKey("resources/api/stock-api.exe") ||
                    !item.Files.ContainsKey("resources/web/index.html") || !item.Files.ContainsKey("resources/postgresql/bin/postgres.exe"))))
                throw new InvalidDataException("Des composants indispensables sont absents du paquet.");
            // Marge pour les métadonnées et le premier démarrage, hors croissance future du stock.
            long reserve = (item.Mode == "client" ? 16L : 512L) * 1024 * 1024;
            if (new DriveInfo(Path.GetPathRoot(item.Folder)).AvailableFreeSpace < checked(required + reserve))
                throw new IOException("Espace disque insuffisant pour l’installation et la première ouverture.");
        }

        // Aucune entrée ZIP n'est extraite directement par son nom. Les octets sont
        // bornés et contrôlés avant la configuration, sans remplacer de fichier existant.
        static void Extract(ZipArchive zip, Installation item, string stage, Action<int, string> progress) {
            byte[] buffer = new byte[81920];
            int count = 0, last = -1;
            foreach (var file in item.Files) {
                string path = ProgramPath(stage, file.Key);
                if (ExistsPlain(path, false)) throw new IOException("Conflit de fichiers dans le dossier temporaire.");
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                var entry = zip.GetEntry("objects/" + file.Value);
                bool created = false;
                try {
                    using (var source = entry.Open())
                    using (var dest = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None)) {
                        created = true;
                        int read;
                        while ((read = source.Read(buffer, 0, buffer.Length)) > 0) {
                            if (dest.Length + read > entry.Length) throw new InvalidDataException("Composant trop volumineux.");
                            dest.Write(buffer, 0, read);
                        }
                        dest.Position = 0;
                        if (dest.Length != entry.Length || Hash(dest) != file.Value)
                            throw new InvalidDataException("Le contrôle d’intégrité d’un composant a échoué.");
                    }
                } catch {
                    // Cet élément temporaire vient d'être créé par ce flux et n'a
                    // encore été présenté ni à l'assistant ni au gestionnaire.
                    if (created && ExistsPlain(path, false)) File.Delete(path);
                    throw;
                }
                int percent = 10 + 70 * ++count / item.Files.Count;
                if (percent != last) progress(last = percent, "Installation des composants vérifiés…");
            }
        }

        // Je n'ouvre le ZIP qu'après comparaison de son empreinte avec celle incorporée
        // lors de la compilation. L'installation devient visible par un renommage local.
        public static void Install(string folder, string mode, string edition, bool desktop, bool startup,
            Action<string> configure, Action<int, string> progress, bool sandbox) {
            ValidateFolder(folder);
            var item = new Installation { Folder = folder, Mode = mode, Edition = edition, Sandbox = sandbox, Desktop = desktop };
            ValidateMode(item);
            item.Startup = startup && item.Server;
            progress = progress ?? delegate { };
            if (configure == null) throw new ArgumentNullException("configure");
            if (!sandbox) CheckLinks(item);
            string stage = null;
            bool posted = false;
            try {
                progress(2, "Vérification du programme d’installation…");
                using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip")) {
                    if (stream == null || !Names.Equals(Hash(stream), Assets.PayloadHash))
                        throw new InvalidDataException("Archive d’installation absente ou altérée. Utilisez l’installateur complet.");
                    stream.Position = 0;
                    using (var zip = new ZipArchive(stream, ZipArchiveMode.Read)) {
                        SelectFiles(zip, item);
                        stage = PrivateDirectory(Path.GetDirectoryName(folder));
                        Extract(zip, item, stage, progress);
                    }
                }
                progress(85, "Préparation des réglages de ce poste…");
                configure(stage);
                ValidateFolder(folder);
                if (!ExistsPlain(stage, true)) throw new IOException("Dossier provisoire introuvable.");
                progress(92, "Validation de l’installation…");
                Directory.Move(stage, folder);
                stage = folder;
                if (!sandbox) CreateLinks(item);
                SaveReceipt(item);
                posted = true;
            } finally {
                // Aucune suppression récursive. Seuls les programmes restés identiques
                // peuvent être retirés. Les réglages et données imprévus restent en place.
                if (!posted && stage != null) Rollback(item, stage);
            }
            progress(100, "Installation terminée.");
        }
    }
}
