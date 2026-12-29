// Je distingue un échec d'installation d'une indisponibilité au démarrage.
// Une fois les fichiers installés, Réessayer ne réinstalle jamais le stock.
using System;
using System.IO;
using System.Diagnostics;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Threading.Tasks;
using System.Windows.Threading;

namespace Donj.Setup {
    internal partial class Wizard {
        [STAThread]
        public static int Main() {
            try { new Wizard().Run(); return 0; }
            catch (Exception) {
                MessageBox.Show("Impossible d’ouvrir l’assistant. Vérifiez le fichier install.exe et la présence de .NET Framework 4.8 sur ce poste.", "DONJ STOCK PRO", MessageBoxButton.OK,MessageBoxImage.Error);
                return 1;
            }
        }

        // Les boutons sont verrouillés pendant les vérifications, même si
        // l'utilisateur valide plusieurs fois au clavier.
        async void Advance() {
            if (busy) return;
            Error(null);
            if (finished) {
                try {
                    if (launch && profile.Mode!="server") {
                        if (profile.Mode=="desktop")
                            Process.Start(new ProcessStartInfo(Path.Combine(profile.Folder,"DonjStockPro.exe")) { WorkingDirectory=profile.Folder });
                        else Connection.Open(profile.Origin);
                    }
                    window.Close();
                } catch { Error("Utilisez le raccourci du menu Démarrer pour ouvrir l’application."); launch=false; }
                return;
            }
            busy=true;
            previous.IsEnabled=cancel.IsEnabled=next.IsEnabled=body.IsEnabled=false;
            try {
                if (step==Last) {
                    if (!accepted) throw new InvalidOperationException("Veuillez consulter et accepter la licence.");
                    if (!installed) await InstallFiles();
                    if (profile.IsServer) await StartServer();
                    Finished();
                } else {
                    if (step==1) {
                        profile.ValidateProfile();
                        if (profile.IsClient) {
                            next.Content="Connexion…";
                            await Connection.Check(profile.Origin);
                        }
                    } else if (step==2) {
                        next.Content="Vérification…";
                        await Task.Run(delegate {profile.ValidateServer();profile.CheckPort();});
                    }
                    step++; Display();
                }
            } catch(Exception error) {
                if (installed) {
                    body.Children.Clear();
                    Page("Serveur à vérifier","Les programmes sont installés. Corrigez la cause indiquée avant de relancer le serveur.","SERVEUR    /    REPRISE","Vos données restent en place.",true);
                    Summary("Adresse",profile.Origin);
                    Tip("Utilisez Réessayer pour redémarrer les services, ou le raccourci Serveur dans le menu Démarrer après fermeture.");
                    previous.Visibility=Visibility.Hidden; next.Content="Réessayer"; cancel.Content="Fermer";
                } else Display();
                Error(error is InvalidOperationException || error is InvalidDataException ? error.Message :
                    "Impossible de poursuivre. Vérifiez les droits sur le dossier, la place libre et les fichiers choisis. Aucun stock existant ne sera remplacé.");
            } finally {
                busy=false; previous.IsEnabled=cancel.IsEnabled=body.IsEnabled=true;
                next.IsEnabled=step!=Last || accepted;
                next.Visibility=Visibility.Visible; cancel.Visibility=finished ? Visibility.Collapsed : Visibility.Visible;
            }
        }

        async Task InstallFiles() {
            profile.ValidateProfile();
            profile.ValidateDestination();
            Deployment.ValidateFolder(profile.Folder);
            if (profile.IsClient) await Connection.Check(profile.Origin);
            if (profile.IsServer) await Task.Run(delegate {profile.ValidateServer();profile.CheckPort();});
            body.Children.Clear();
            previous.Visibility=next.Visibility=cancel.Visibility=Visibility.Hidden;
            Page("Installation en cours","Laissez cette fenêtre ouverte pendant la préparation de votre poste.","INSTALLATION    /    EN COURS","Préparation de votre espace.",profile.IsServer || profile.IsClient);
            var label=Add(body,Text("Vérification de l’archive…",15,"#1C3C36",true));
            var bar=Add(body,new ProgressBar { Height=9, Minimum=0, Maximum=100, Foreground=Ink("#138269"), Background=Ink("#E0EFEB"), BorderThickness=new Thickness(0),Margin=new Thickness(0,18,0,20) });
            Summary("Composants",profile.ModeLabel);
            Summary("Destination",profile.Folder);
            // Seules les commandes graphiques s'exécutent sur le fil WPF.
            await Task.Run(delegate {
                Deployment.Install(profile.Folder,profile.Mode,profile.Edition,profile.Shortcut,profile.IsServer && profile.AutoStart,
                    directory=>Configuration.Write(directory,profile),
                    (percent,status)=>window.Dispatcher.Invoke((Action)delegate {bar.Value=percent;label.Text=status+"   "+percent+" %";}),false);
            });
            installed=true;
            profile.Confirm=profile.Password=profile.PfxPassword="";
        }
        async Task StartServer() {
            body.Children.Clear();
            next.Visibility=cancel.Visibility=Visibility.Hidden;
            Page("Démarrage du serveur","Le premier démarrage prépare la base puis vérifie la connexion. Il peut prendre quelques minutes.",
                "SERVEUR    /    DÉMARRAGE","Connexion à votre dépôt.",true);
            Add(body,new ProgressBar {IsIndeterminate=true, Height=8,Foreground=Ink("#138269"),Margin=new Thickness(0,12,0,18)});
            Summary("Adresse",profile.Origin);
            var info = new ProcessStartInfo(Path.Combine(profile.Folder,"DonjManager.exe"),"--start") {
                WorkingDirectory=profile.Folder, UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true, StandardOutputEncoding=Encoding.UTF8
            };
            using(var service=Process.Start(info)) {
                var check=service.StandardOutput.ReadLineAsync();
                if (await Task.WhenAny(check,Task.Delay(240000))!=check)
                    throw new InvalidOperationException("La confirmation tarde. Vérifiez l’icône du serveur près de l’horloge.");
                string result=await check;
                if(result!="READY") throw new InvalidOperationException(result!=null && result.StartsWith("ERROR ") ? result.Substring(6) :
                    "Le serveur ne répond pas. Vérifiez l’accès au dossier et la disponibilité du port.");
            }
            await Connection.Check(profile.Origin);
        }

        void Finished() {
            finished=true; body.Children.Clear(); Error(null);
            ProgressHeader("Installation terminée",Last+1);
            previous.Visibility=Visibility.Hidden; cancel.Visibility=Visibility.Collapsed;
            bool serverOnly=profile.Mode=="server";
            Page(serverOnly?"Votre serveur est prêt":"Votre poste est prêt",
                profile.IsServer?"Le service de stock et sa base répondent. Gérez le serveur depuis l’icône près de l’horloge.":
                profile.IsClient?"La connexion au serveur de stock a été vérifiée. Le raccourci est disponible dans le menu Démarrer.":
                "Au premier lancement, DONJ STOCK PRO créera la base locale et appliquera les choix de votre entreprise.",
                "DONJ STOCK PRO    /    INSTALLÉ","Bienvenue dans votre espace.",profile.IsClient || profile.IsServer);
            Summary("Installation",profile.ModeLabel);
            if(profile.IsServer || profile.IsClient) {
                Summary("Adresse",profile.Origin);
                Secondary("Copier l’adresse",delegate {try{Clipboard.SetText(profile.Origin);} catch {Error("Copiez l’adresse affichée ci-dessus.");}});
            }
            Summary("Dossier",profile.Folder);
            if(profile.IsServer) Tip(profile.Lan?"Transmettez l’adresse aux postes autorisés. Vérifiez le pare-feu, la confiance du certificat et les sauvegardes avant usage.":
                "Le serveur est accessible uniquement sur ce PC. Il s’arrête à la fermeture de la session Windows.");
            if (!serverOnly) Check("Ouvrir DONJ STOCK PRO maintenant",true,v=>launch=v);
            else Secondary("Ouvrir dans le navigateur",delegate {try {Connection.Open(profile.Origin);}catch{Error("Ouvrez l’adresse dans votre navigateur.");}});
            next.Content="Terminer";
            Find<ScrollViewer>("Viewport").ScrollToHome();
        }
    }
}
