// Je traite les chemins avant de créer ou retirer un fichier de l'application.
// Le poste peut déjà contenir un stock, des sauvegardes et des liens vers un autre site.
using System;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.RegularExpressions;

namespace Donj.Setup {
    internal static partial class Deployment {
        const string Manager = "DonjManager.exe";
        const string Receipt = ".donj-installation-v1";
        static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

        // J'interdis les alias Windows, les flux secondaires et les chemins ambigus.
        // Un nom ne doit pouvoir désigner qu'un seul élément sur le disque.
        static void ValidatePart(string part) {
            if (String.IsNullOrWhiteSpace(part) || part.Trim() != part || part.EndsWith(".") ||
                part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || part.Contains("%") ||
                Regex.IsMatch(part, @"^(CON|AUX|PRN|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³]) *(?:\.|$)",
                    RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                throw new InvalidOperationException("Un nom du chemin est interdit ou ambigu sous Windows.");
        }

        // Je limite aussi le dossier pour laisser de la place aux sous-dossiers de PostgreSQL.
        static void LocalPath(string folder) {
            if (String.IsNullOrEmpty(folder) || !Regex.IsMatch(folder, @"^[A-Za-z]:\\.") ||
                folder.Length > 155 || folder.Contains("/") || folder.Contains("~"))
                throw new InvalidOperationException("Choisissez un nouveau dossier local avec un chemin complet de 155 caractères maximum, sans alias.");
            foreach (string part in folder.Substring(3).Split('\\')) ValidatePart(part);
            var drive = new DriveInfo(Path.GetPathRoot(folder));
            if (!Names.Equals(Path.GetFullPath(folder), folder) || drive.DriveType != DriveType.Fixed ||
                !drive.IsReady || !Names.Equals(drive.DriveFormat, "NTFS"))
                throw new InvalidOperationException("Choisissez un disque local fixe NTFS pour protéger les fichiers du compte Windows.");
        }

        // File.Exists masque certains refus d'accès. Seule une vraie absence est
        // acceptée ici. Une jonction ou un lien, même dans un parent, bloque l'opération.
        static bool ExistsPlain(string path, bool directory) {
            string root = Path.GetPathRoot(path);
            if (root == path) return true;
            if (!ExistsPlain(Path.GetDirectoryName(path), true)) return false;
            FileAttributes attrs;
            try { attrs = File.GetAttributes(path); }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
            if ((attrs & FileAttributes.ReparsePoint) != 0 || directory != ((attrs & FileAttributes.Directory) != 0))
                throw new InvalidOperationException("Un lien, une jonction ou un élément incompatible occupe le chemin choisi.");
            return true;
        }

        // Un dossier vide existant peut déjà appartenir à un autre usage.
        // Je refuse aussi d'installer un second logiciel dans une installation connue.
        public static void ValidateFolder(string folder) {
            LocalPath(folder);
            if (ExistsPlain(folder, true))
                throw new InvalidOperationException("Ce dossier existe déjà. Choisissez un nouveau dossier pour conserver l’installation existante.");
            for (string parent = Path.GetDirectoryName(folder); parent != null; parent = Path.GetDirectoryName(parent)) {
                if (File.Exists(Path.Combine(parent, Receipt)) || File.Exists(Path.Combine(parent, Manager)) ||
                    File.Exists(Path.Combine(parent, "DonjStockPro.exe")) || File.Exists(Path.Combine(parent, "PG_VERSION")))
                    throw new InvalidOperationException("Choisissez un emplacement hors de l’installation ou de la base existante.");
            }
        }

        // Les dossiers de travail sont aléatoires et privés dès leur création. Le compte
        // Windows conserve l'accès aux configurations, y compris si le parent est partagé.
        static string PrivateDirectory(string parent) {
            if (!ExistsPlain(parent, true)) Directory.CreateDirectory(parent);
            if (!ExistsPlain(parent, true)) throw new IOException("Dossier parent indisponible.");
            string work = Path.Combine(parent, ".dj-" + Guid.NewGuid().ToString("N").Substring(0, 20));
            if (ExistsPlain(work, true)) throw new IOException("Dossier temporaire occupé.");
            var acl = new DirectorySecurity();
            acl.SetAccessRuleProtection(true, false);
            using (var identity = WindowsIdentity.GetCurrent()) {
                acl.AddAccessRule(new FileSystemAccessRule(identity.User, FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            }
            Directory.CreateDirectory(work, acl);
            if (!ExistsPlain(work, true)) throw new IOException("Dossier temporaire indisponible.");
            return work;
        }

        // Le même contrôle sert à l'extraction et à la désinstallation. Les secrets,
        // dossiers de données et paramètres locaux ne sont jamais des composants à retirer.
        static string ProgramPath(string folder, string name) {
            if (String.IsNullOrEmpty(name) || name.Contains("\\") || name.Contains("~"))
                throw new InvalidDataException("Chemin de composant invalide.");
            foreach (string part in name.Split('/')) ValidatePart(part);
            if (!Regex.IsMatch(name, @"^(?:DonjManager\.exe|DonjStockPro\.exe|LICENCE-DONJ-STOCK-PRO\.txt|README-TRANSPORT\.txt|" +
                    @"node\.exe|LICENSE\.node\.txt|(?:server|config|private|database|gateway|first-run)\.cjs|" +
                    @"LICENSE\.electron\.txt|LICENSES\.chromium\.html|version|vk_swiftshader_icd\.json|" +
                    @"(?:snapshot_blob|v8_context_snapshot)\.bin|icudtl\.dat|vulkan-1\.dll|[a-zA-Z0-9_]+\.(?:dll|pak)|locales/[^/]+\.pak|" +
                    @"resources/(?:app\.asar|default_app\.asar|edition\.txt|decrypt-backup\.cjs|(?:api|web|postgresql)/.+))\z"))
                throw new InvalidDataException("Composant inattendu dans le programme.");
            string full = Path.GetFullPath(Path.Combine(folder, name.Replace('/', '\\')));
            if (!full.StartsWith(folder + "\\", StringComparison.OrdinalIgnoreCase) || full.Length >= 259)
                throw new InvalidDataException("Chemin de composant trop long ou hors du dossier.");
            return full;
        }
    }
}
