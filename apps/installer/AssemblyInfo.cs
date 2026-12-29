// J’identifie les deux exécutables dans les propriétés Windows.
using System.Reflection;
[assembly: AssemblyCompany("Donj Dev")]
[assembly: AssemblyProduct("DONJ STOCK PRO")]
[assembly: AssemblyVersion("0.1.0.0")]
[assembly: AssemblyFileVersion("0.1.0.0")]
#if MANAGER
[assembly: AssemblyTitle("Gestionnaire DONJ STOCK PRO")]
#else
[assembly: AssemblyTitle("Installation de DONJ STOCK PRO")]
#endif
