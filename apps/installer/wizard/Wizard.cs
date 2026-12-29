// Je pose uniquement les questions du parcours choisi. Les allers-retours
// conservent les réponses et le stock de démonstration demeure indépendant.
using System;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media.Imaging;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using Microsoft.Win32;

namespace Donj.Setup {
    internal partial class Wizard {
        readonly BitmapImage warehouseArt = ImageFrom("warehouse.png"), serverArt = ImageFrom("network.png");
        readonly SetupProfile profile = new SetupProfile();
        bool busy, accepted, finished, launch = true, installed, folderChosen;
        int step;
        int Last { get { return profile.IsServer ? 3 : 2; } }

        public Wizard() {
            using (var stream = Resource("shell.xaml")) window=(Window)XamlReader.Load(stream);
            window.MaxHeight = Math.Max(540,SystemParameters.WorkArea.Height);
            window.MaxWidth = Math.Max(804,SystemParameters.WorkArea.Width);
            Find<Image>("Logo").Source=ImageFrom("donj.png");
            body=Find<StackPanel>("Body");
            next=Find<Button>("Next"); previous=Find<Button>("Previous"); cancel=Find<Button>("Cancel");
            next.Click+=delegate { Advance(); };
            cancel.Click+=delegate { window.Close(); };
            previous.Click+=delegate { if (!busy && step > 0) {step--; Display();} };
            window.PreviewKeyDown+=delegate(object sender, KeyEventArgs e) {
                if (e.Key==Key.Escape && !busy) window.Close();
            };
            window.Closing+=delegate(object sender, System.ComponentModel.CancelEventArgs e) {
                if (busy) e.Cancel=true;
                else if (step > 0 && !finished && !installed)
                    e.Cancel=MessageBox.Show(window,"Quitter sans installer DONJ STOCK PRO ?","Installation",MessageBoxButton.YesNo, MessageBoxImage.Question,MessageBoxResult.No)!=MessageBoxResult.Yes;
            };
            Display();
        }

        public void Run() { new Application().Run(window); }
        void ProgressHeader(string text,int number) {
            Find<TextBlock>("ProgressTitle").Text=text;
            Find<TextBlock>("ProgressCount").Text = finished ? "Terminé" : "Étape " + number + " sur " + (Last+1);
            var track=Find<UniformGrid>("Track"); track.Children.Clear();
            for (int i=0;i<=Last;i++)
                Add(track,new Border { Height=4, CornerRadius=new CornerRadius(2), Margin=new Thickness(i==0?0:3,0,i==Last?0:3,0),
                    Background=Ink(i<number ? "#138269" : "#E4ECE9") });
        }
        void Display() {
            body.Children.Clear(); Error(null);
            previous.Visibility=step>0 ? Visibility.Visible : Visibility.Hidden;
            next.Content=step==Last ? "Installer" : "Continuer   →";
            next.IsEnabled=true;
            if (step==0) Choose();
            else if (step==Last) Review();
            else if (profile.IsClient) ExistingServer();
            else if (step==1) Company();
            else Network();
            Find<ScrollViewer>("Viewport").ScrollToHome();
        }
        void Choose() {
            ProgressHeader("Composants",1);
            Page("Que souhaitez-vous installer ?", "Choisissez le rôle de ce PC. Vous pourrez vérifier vos choix avant l’installation.",
                "DONJ DEV    /    WINDOWS 64 BITS","Votre stock, à portée de main.", profile.IsServer || profile.IsClient);
            Option("\uE977", "Logiciel et serveur", "Installez l’application et sa base sur ce PC.", !profile.IsClient && profile.Mode!="server",
                delegate { if (profile.Mode!="both") profile.Mode="desktop"; Display(); });
            Option("\uE770","Logiciel seul","Reliez ce poste à un serveur DONJ STOCK PRO existant.",profile.IsClient,
                delegate {profile.Mode="client";Display();});
            Option("\uE968","Serveur seul","Hébergez la base et l’interface web pour les autres postes.",profile.Mode=="server",
                delegate {if (!profile.IsServer) profile.Lan=true; profile.Mode="server";Display();});
            if (profile.Mode=="desktop" || profile.Mode=="both") {
                Check("Utiliser le serveur web pour plusieurs utilisateurs",profile.Mode=="both", chosen=>{
                    profile.Mode=chosen?"both":"desktop";profile.Lan=chosen;Display();
                });
                Tip(profile.Mode=="both" ? "Chaque utilisateur se connecte avec son compte. Le partage sur le réseau nécessite un certificat HTTPS." :
                    "Pour essayer seul, gardez cette option décochée. Le logiciel Windows gère la base locale automatiquement.");
            } else Tip(profile.IsClient ? "Aucune base locale ne sera créée. Munissez-vous de l’adresse fournie par le responsable du serveur." :
                "Le serveur fonctionne pendant la session Windows du responsable. Une icône près de l’horloge permet de le gérer.");
        }

        void Company() {
            ProgressHeader("Entreprise",2);
            Page("Préparez votre espace", "Testez le logiciel avec des exemples ou créez votre propre espace.",
                "CONFIGURATION    /    STOCK",profile.IsTrial?"Explorez un entrepôt fictif.":"Commencez avec votre dépôt.",false);
            Option("\uE7B8","Démonstration","Explorez sept palettes fictives et deux types de racks.",profile.IsTrial,
                delegate {profile.Edition="trial";Display();});
            Option("\uE821","Mon entreprise","Démarrez sans palettes. Configurez vos propres emplacements.",!profile.IsTrial,
                delegate {profile.Edition="company";Display();});
            if (profile.IsTrial) {
                Field(body,"Nom affiché pour la démonstration (facultatif)",profile.Company,x=>profile.Company=x);
                Tip("Les changements sont conservés à chaque ouverture. L’espace de démonstration est indépendant de l’édition entreprise.");
                return;
            }
            var fields=Pair(0.61);
            Field(fields[0],"Nom de votre entreprise",profile.Company,x=>profile.Company=x);
            Field(fields[1],"Unité (facultatif)",profile.Unit,x=>profile.Unit=x,false,64);
            Check("Créer mon premier site et sa zone de stockage",profile.CreateSite,v=>{profile.CreateSite=v; Display();});
            if (profile.CreateSite) {
                var site=Pair(0.33); var zone=Pair(0.33);
                Field(site[0],"Code du site",profile.Site,x=>profile.Site=x,false,20);
                Field(site[1],"Nom du site",profile.SiteName,x=>profile.SiteName=x);
                Field(zone[0],"Code de zone",profile.Zone,x=>profile.Zone=x,false,20);
                Field(zone[1],"Nom de la zone",profile.ZoneName,x=>profile.ZoneName=x);
                Add(body,Text("Codes de 1 à 20 lettres ou chiffres. Par exemple, DEPOT1 et RESERVE.",13,"#50655F",false));
            } else Tip("Vous pourrez aussi créer vos sites dans l’application. Les racks et leurs capacités nécessitent les mesures de votre entrepôt.");
        }
        void ExistingServer() {
            ProgressHeader("Connexion",2);
            Page("Où se trouve votre serveur ?", "Saisissez l’adresse complète du serveur. L’assistant contrôle sa disponibilité avant d’installer le poste.",
                "POSTE CLIENT    /    CONNEXION","Une seule base pour l’équipe.",true);
            Field(body,"Adresse du serveur DONJ STOCK PRO",profile.ClientUrl,x=>profile.ClientUrl=x,false,300);
            Tip("Par exemple, https://stock.societe.fr:8450 pour le réseau ou http://127.0.0.1:8450 si le serveur est installé sur ce PC.");
            Tip("Après l’installation, le raccourci ouvrira l’application web dans une fenêtre Edge ou dans votre navigateur habituel. Connectez-vous avec votre compte personnel.");
            next.Content="Tester et continuer   →";
        }
        void Network() {
            ProgressHeader("Serveur",3);
            Page("Configurez le serveur","Créez le compte administrateur et conservez son mot de passe en lieu sûr.",
                "SERVEUR    /    ACCÈS","Gardez la maîtrise des accès.",true);
            var credentials=Pair(.58);
            Field(credentials[0],"Identifiant administrateur",profile.User,x=>profile.User=x,false,64);
            Field(credentials[1],"Port du serveur",profile.Port,x=>profile.Port=x,false,5);
            var pass=Pair(.5);
            Field(pass[0],"Mot de passe (14 caractères min.)",profile.Password,x=>profile.Password=x,true,256);
            Field(pass[1],"Confirmer le mot de passe",profile.Confirm,x=>profile.Confirm=x,true,256);
            Check("Autoriser les postes du réseau interne en HTTPS",profile.Lan,v=>{profile.Lan=v;Display();});
            if (profile.Lan) {
                var pair=Pair(.55);
                Field(pair[0],"Nom DNS de ce serveur",profile.Domain,x=>profile.Domain=x,false,253);
                Field(pair[1],"Mot de passe du certificat",profile.PfxPassword,x=>profile.PfxPassword=x,true,256);
                Secondary("Choisir le certificat .pfx…",delegate {
                    var dialog=new OpenFileDialog { Filter="Certificat serveur (*.pfx)|*.pfx",CheckFileExists=true,Multiselect=false };
                    if(dialog.ShowDialog(window)==true){profile.Pfx=dialog.FileName;Display();}
                });
                if (profile.Pfx.Length!=0) Add(body,Text(Path.GetFileName(profile.Pfx),13,"#11604B",true));
                Tip("Par exemple, stock.societe.fr. Le certificat doit couvrir ce nom et être approuvé par les postes. L’assistant ne modifie pas le pare-feu.");
            } else Tip("Accès limité à ce PC. Activez le réseau interne si d’autres ordinateurs doivent se connecter à ce serveur.");
            Tip("Avant tout usage réel, prévoyez une sauvegarde externe vérifiée.");
        }

        void Review() {
            ProgressHeader("Vérification",Last+1);
            Page("Vérifiez votre installation","Choisissez un nouveau dossier réservé à votre compte Windows.",
                "INSTALLATION    /    RÉCAPITULATIF","Tout est prêt pour commencer.",profile.IsClient || profile.IsServer);
            Summary("Composants",profile.ModeLabel);
            if (!profile.IsClient) {
                Summary("Espace",(profile.IsTrial?"Démonstration":"Entreprise") + (profile.Company.Trim().Length>0?" · "+profile.Company.Trim():""));
                if (!profile.IsTrial && profile.CreateSite)
                    Summary("Site et zone",profile.SiteName+" ("+profile.Site.ToUpperInvariant()+") · "+profile.ZoneName+" ("+profile.Zone.ToUpperInvariant()+")");
                if (!profile.IsTrial && profile.Unit.Trim().Length!=0) Summary("Unité",profile.Unit.Trim());
            }
            if (profile.IsServer || profile.IsClient) Summary("Connexion",profile.Origin);
            if (profile.IsServer) Summary("Administrateur",profile.User.Trim());
            if (!folderChosen) profile.Folder=profile.DefaultFolder();
            var folder=Add(body,new StackPanel { Margin=new Thickness(0,12,0,0) });
            Field(folder,"Dossier de destination",profile.Folder,x=>{profile.Folder=x;folderChosen=true;},false,155);
            Secondary("Choisir un dossier parent…",delegate {
                using (var picker=new System.Windows.Forms.FolderBrowserDialog { Description="Le logiciel créera son propre sous-dossier dans le dossier choisi." })
                    if (picker.ShowDialog()==System.Windows.Forms.DialogResult.OK) {
                        profile.Folder=Path.Combine(picker.SelectedPath,"DONJ-STOCK-PRO-"+Path.GetFileName(profile.DefaultFolder()));
                        folderChosen=true;Display();
                    }
            });
            Check("Créer un raccourci sur le Bureau",profile.Shortcut,x=>profile.Shortcut=x);
            if (profile.IsServer) Check("Démarrer le serveur à l’ouverture de ma session",profile.AutoStart,x=>profile.AutoStart=x);
            Secondary("Lire la licence Donj Dev",ShowLicense);
            Check("J’ai lu et j’accepte la licence de DONJ STOCK PRO.",accepted,x=>{accepted=x;next.IsEnabled=x;});
            next.IsEnabled=accepted;
        }
        void ShowLicense() {
            using(var reader=new StreamReader(Resource("license.txt"))) {
                var dialog = new Window { Owner=window,Title="Licence de DONJ STOCK PRO",Width=720,Height=Math.Min(620,window.ActualHeight),
                    WindowStartupLocation=WindowStartupLocation.CenterOwner };
                dialog.Content=new TextBox {Text=reader.ReadToEnd(), IsReadOnly=true, FontSize=14, Padding=new Thickness(18),TextWrapping=TextWrapping.Wrap,
                    VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled};
                dialog.ShowDialog();
            }
        }
    }
}
