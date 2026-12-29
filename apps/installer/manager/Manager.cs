// Le raccourci de l'entreprise ne lance que les composants choisis.
// Le poste client ne possède ni PostgreSQL ni les secrets de l'administrateur.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Diagnostics;
using System.Drawing;

namespace Donj.Setup {
    internal static class Manager {
        const string Title = "DONJ STOCK PRO";
        static readonly string Folder = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
        static bool pipe;

        // Le contrat de démarrage dit explicitement si la base est prête.
        // On ne montre jamais de trace technique brute dans l'assistant.
        static void Send(string response) {
            if (!pipe) return;
            try {
                var bytes = Encoding.UTF8.GetBytes(response + "\n");
                using (var stream = Console.OpenStandardOutput()) { stream.Write(bytes, 0, bytes.Length); stream.Flush(); }
            } catch (IOException) { }
            pipe = false;
        }
        [STAThread]
        static int Main(string[] args) {
            Application.EnableVisualStyles();
            try {
                if (args.Length == 3 && args[0] == "--finish-uninstall") {
                    Deployment.FinishUninstall(args[1], Int32.Parse(args[2]));
                    MessageBox.Show("Désinstallation terminée. Les données, sauvegardes et réglages restent dans le dossier.", Title);
                    return 0;
                }
                if (args.Length == 1 && args[0] == "--uninstall") {
                    if (ServerHost.Running(Folder)) throw new InvalidOperationException("Arrêtez le serveur via son icône près de l’horloge avant de désinstaller.");
                    if (MessageBox.Show("Retirer les programmes et leurs raccourcis ? Les données, les sauvegardes et les réglages seront conservés.", Title, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes)
                        Deployment.Uninstall(Folder, false);
                    return 0;
                }
                pipe = args.Length == 1 && args[0] == "--start";
                var settings = Configuration.Read(Folder);
                string action = args.Length == 1 ? args[0] : (settings.mode == "server" ? "--server" : "--client");
                if (action == "--client" && settings.mode == "desktop") {
                    Process.Start(Path.Combine(Folder,"DonjStockPro.exe")); return 0;
                }
                bool client = action == "--client" && (settings.mode == "both" || settings.mode == "client");
                if (client && (settings.mode == "client" || ServerHost.Running(Folder))) {
                    Connect(settings);
                    return 0;
                }
                if ((!client && !pipe && action != "--server") || (settings.mode != "server" && settings.mode != "both"))
                    throw new InvalidOperationException("Ce composant est absent de cette installation.");
                bool created;
                using (var guard = new Mutex(true, ServerHost.Key(Folder), out created)) {
                    if (!created) {
                        Connection.Check(settings.origin).GetAwaiter().GetResult();
                        if (pipe) Send("READY");
                        else if (client) Connection.Open(settings.origin);
                        else MessageBox.Show("Le serveur est déjà actif.\n" + settings.origin + "\n\nSon menu est accessible près de l’horloge.", Title);
                        return 0;
                    }
                    using (var server = new ServerHost(Folder))
                    using (var control = new Control())
                    using (var menu = new ContextMenuStrip())
                    using (var icon = new NotifyIcon()) {
                        control.CreateControl();
                        var handle = control.Handle;
                        bool active = false;
                        server.Stopped += delegate {
                            if (!control.IsDisposed)
                                control.BeginInvoke((Action)delegate {
                                    if (active) MessageBox.Show("Le serveur s’est arrêté. Vérifiez la base et la connexion avant de reprendre.", Title);
                                    Application.ExitThread();
                                });
                        };
                        icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
                        icon.Text = Title + " • Préparation du serveur";
                        icon.ContextMenuStrip = menu;
                        icon.Visible = true;
                        try {
                            server.Start().GetAwaiter().GetResult();
                            Connection.Check(settings.origin).GetAwaiter().GetResult();
                            active = true;
                            icon.Text = Title + " • Serveur actif";
                            menu.Items.Add(settings.origin).Enabled = false;
                            menu.Items.Add("Ouvrir le stock", null, delegate { Connection.Open(settings.origin); });
                            menu.Items.Add("Copier l’adresse du serveur", null, delegate {
                                try { Clipboard.SetText(settings.origin); }
                                catch { MessageBox.Show(settings.origin, Title); }
                            });
                            menu.Items.Add(new ToolStripSeparator());
                            menu.Items.Add("Arrêter le serveur", null, delegate {
                                if (MessageBox.Show("Les autres postes seront déconnectés. Arrêter le serveur ?", Title, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes)
                                    Application.ExitThread();
                            });
                            icon.DoubleClick += delegate { Connection.Open(settings.origin); };
                            Send("READY");
                            if (client) Connection.Open(settings.origin);
                            else icon.ShowBalloonTip(4500, Title, "Serveur disponible sur " + settings.origin, ToolTipIcon.Info);
                            Application.Run();
                        } finally { active = false; icon.Visible = false; }
                    }
                }
                return 0;
            } catch (Exception ex) {
                string text = ex is InvalidOperationException || ex is InvalidDataException ? ex.Message :
                    "Vérifiez les fichiers de l’installation et les droits du compte Windows d’origine.";
                if (pipe) Send("ERROR " + text);
                else MessageBox.Show(text, Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return 1;
            }
        }

        static void Connect(ManagerSettings settings) {
            while (true) {
                try { Connection.Check(settings.origin).GetAwaiter().GetResult(); break; }
                catch (Exception ex) {
                    if (MessageBox.Show(ex.Message + "\n" + settings.origin + "\n\nSi le serveur vient de démarrer, patientez puis réessayez.", Title, MessageBoxButtons.RetryCancel, MessageBoxIcon.Information) != DialogResult.Retry) return;
                }
            }
            Connection.Open(settings.origin);
        }
    }
}
