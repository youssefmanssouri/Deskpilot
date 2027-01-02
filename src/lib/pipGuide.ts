/**
 * What Pip knows about DeskPilot. The app answers from it without internet, and the online
 * service gets the same text, so both say the same thing. Every pair is [English, French].
 */
import type { NavigableView } from './ipc/types';

type Text = readonly [en: string, fr: string];

export interface GuideTopic {
  id: string;
  question: Text;
  answer: Text;
  steps?: readonly Text[];
  /** Other words people use for it, in both languages. */
  words: string;
  /** The page a button under the answer opens. */
  view?: NavigableView;
}

export const GUIDE: readonly GuideTopic[] = [
  {
    id: 'about',
    question: ['What is DeskPilot?', 'Qu’est-ce que DeskPilot ?'],
    answer: [
      'DeskPilot is a free, open source app for Windows 10 and 11. It finds and opens your apps and files, and shows what your PC is doing: storage, processor, memory, battery and viruses.',
      'DeskPilot est une application gratuite et open source pour Windows 10 et 11. Elle trouve et ouvre vos applications et fichiers, et montre l’état de votre PC : stockage, processeur, mémoire, batterie et virus.',
    ],
    words: 'about purpose do free price cost features sert gratuit prix fonctions',
    view: 'home',
  },
  {
    id: 'launcher',
    question: ['How do I open the quick launcher?', 'Comment ouvrir le lanceur rapide ?'],
    answer: [
      'Press Ctrl+Alt+Space anywhere in Windows, then type. Enter opens the result, Tab shows everything you can do with it, and Esc closes the launcher. If you chose another shortcut, Settings shows it.',
      'Appuyez sur Ctrl+Alt+Espace n’importe où dans Windows, puis tapez. Entrée ouvre le résultat, Tab montre tout ce que vous pouvez en faire et Échap ferme le lanceur. Si vous avez choisi un autre raccourci, les Paramètres l’affichent.',
    ],
    words: 'launcher search bar palette keyboard ctrl alt space lanceur recherche clavier espace',
    view: 'settings',
  },
  {
    id: 'shortcut',
    question: ['How do I change the shortcut?', 'Comment changer le raccourci ?'],
    answer: [
      'If another program already uses your shortcut, DeskPilot picks a free one by itself and tells you.',
      'Si un autre programme utilise déjà votre raccourci, DeskPilot en choisit un libre et vous le dit.',
    ],
    steps: [
      ['Open Settings and find “Quick launcher”.', 'Ouvrez Paramètres, puis « Lanceur rapide ».'],
      ['Next to “Shortcut”, press Change.', 'À côté de « Raccourci », cliquez sur Modifier.'],
      ['Press the new keys: Ctrl, Alt or Win together with another key.', 'Appuyez sur les nouvelles touches : Ctrl, Alt ou Win avec une autre touche.'],
    ],
    words: 'shortcut hotkey keys keyboard change working broken raccourci touches clavier modifier marche',
    view: 'settings',
  },
  {
    id: 'launcher-tools',
    question: ['What can I type in the quick launcher?', 'Que puis-je taper dans le lanceur rapide ?'],
    answer: [
      'Names of apps, files, open windows and Windows settings, and also: 12*8 to calculate, 10 km in miles to convert, timer 10 min, note, screenshot, color, volume 40, left to move a window, :happy for an emoji, or install vlc.',
      'Des noms d’applications, de fichiers, de fenêtres ouvertes et de réglages Windows, mais aussi : 12*8 pour calculer, 10 km in miles pour convertir, timer 10 min, note, screenshot, color, volume 40, left pour déplacer une fenêtre, :happy pour un émoji ou install vlc.',
    ],
    words: 'type calculator convert units timer notes emoji screenshot color volume brightness window layout commands calculatrice convertir minuteur capture couleur luminosite fenetre commandes',
    view: 'settings',
  },
  {
    id: 'find-files',
    question: ['How do I find a file?', 'Comment trouver un fichier ?'],
    answer: [
      'Open the quick launcher and type part of the name. DeskPilot looks in Desktop, Documents, Downloads, Pictures, Music and Videos. It only searches names and never reads what is in your files.',
      'Ouvrez le lanceur rapide et tapez une partie du nom. DeskPilot cherche dans Bureau, Documents, Téléchargements, Images, Musique et Vidéos. Il cherche seulement les noms et ne lit jamais le contenu de vos fichiers.',
    ],
    words: 'file folder document search find missing lost fichier dossier chercher trouver perdu',
  },
  {
    id: 'clipboard',
    question: ['How do I see what I copied before?', 'Comment revoir ce que j’ai copié ?'],
    answer: [
      'Clipboard history is off until you turn it on. It then keeps the last 50 texts and pictures you copied, on this PC only. Type clip in the quick launcher to find them.',
      'L’historique du presse-papiers est désactivé tant que vous ne l’activez pas. Il garde alors vos 50 derniers textes et images copiés, sur ce PC uniquement. Tapez clip dans le lanceur rapide pour les retrouver.',
    ],
    steps: [['Turn on “Clipboard history” in Settings. You can also choose apps it never remembers from.', 'Activez « Historique du presse-papiers » dans Paramètres. Vous pouvez aussi choisir des applications à ne jamais mémoriser.']],
    words: 'clipboard copy copied paste history clip presse papiers copier coller copie historique',
    view: 'settings',
  },
  {
    id: 'workspaces',
    question: ['What is a workspace?', 'Qu’est-ce qu’un espace de travail ?'],
    answer: [
      'One word that opens several apps and folders together. For example, work can open your mail, your browser and your project folder. Apps that are already open are not opened twice.',
      'Un mot qui ouvre plusieurs applications et dossiers à la fois. Par exemple, travail peut ouvrir votre messagerie, votre navigateur et votre dossier de projet. Ce qui est déjà ouvert n’est pas ouvert deux fois.',
    ],
    steps: [
      ['In Settings, find “Workspaces” and choose a word, then the apps and folders.', 'Dans Paramètres, trouvez « Espaces de travail » et choisissez un mot, puis les applications et dossiers.'],
      ['Type that word in the quick launcher.', 'Tapez ce mot dans le lanceur rapide.'],
    ],
    words: 'workspace group several together once espace travail groupe plusieurs ensemble',
    view: 'settings',
  },
  {
    id: 'saved-text',
    question: ['How do I save a text I type often?', 'Comment enregistrer un texte que je tape souvent ?'],
    answer: [
      'Add it under “Saved text” in Settings with a short word, such as mail for your address. Typing that word in the quick launcher pastes the text. “Website shortcuts” works the same way for websites.',
      'Ajoutez-le dans « Textes enregistrés » des Paramètres avec un mot court, par exemple mail pour votre adresse. Ce mot tapé dans le lanceur rapide colle le texte. « Raccourcis de sites » fait de même pour les sites Web.',
    ],
    words: 'snippet saved text template reply website texte enregistre modele reponse site',
    view: 'settings',
  },
  {
    id: 'already-open',
    question: ['How do I see which apps are already open?', 'Comment voir quelles applications sont déjà ouvertes ?'],
    answer: [
      'In Apps, open apps are marked and the filter “Open now” shows only those. When you open one again, DeskPilot asks whether to switch to it or open another window. Under “When an app is already open” in Settings you choose what happens.',
      'Dans Applications, les applications ouvertes sont signalées et un filtre n’affiche qu’elles. Si vous en ouvrez une à nouveau, DeskPilot propose de l’afficher ou d’ouvrir une autre fenêtre. « Quand une application est déjà ouverte », dans Paramètres, règle ce choix.',
    ],
    words: 'already open running twice switch window duplicate deja ouverte ouvertes deux fois fenetre',
    view: 'applications',
  },
  {
    id: 'missing-app',
    question: ['Why is an app missing from the list?', 'Pourquoi une application manque-t-elle dans la liste ?'],
    answer: [
      'DeskPilot lists apps that Windows or the Start menu knows. Press Refresh in Apps after installing something. Check the Hidden filter, and that “Microsoft Store apps” is on in Settings. Portable programs without a Start menu shortcut are not listed.',
      'DeskPilot liste les applications connues de Windows ou du menu Démarrer. Cliquez sur Actualiser dans Applications après une installation. Regardez aussi le filtre des applications masquées, et si « Applications du Microsoft Store » est activé dans Paramètres. Les programmes portables sans raccourci dans le menu Démarrer ne sont pas listés.',
    ],
    words: 'missing app list find refresh hidden store portable manque application liste absente masquee actualiser',
    view: 'applications',
  },
  {
    id: 'listed-only',
    question: ['What do “Missing” and “Listed only” mean?', 'Que veulent dire « Introuvable » et « Répertorié » ?'],
    answer: [
      'Missing means the program file is gone, often after an incomplete uninstall. Listed only means Windows knows it but there is nothing to open, which is normal for drivers, runtimes and updates.',
      'Introuvable : le fichier du programme a disparu, souvent après une désinstallation incomplète. Répertorié : Windows le connaît mais il n’y a rien à ouvrir, ce qui est normal pour les pilotes, composants et mises à jour.',
    ],
    words: 'missing listed only status cannot open driver runtime ouvrir pilote statut impossible',
    view: 'applications',
  },
  {
    id: 'pin',
    question: ['How do I pin an app?', 'Comment épingler une application ?'],
    answer: [
      'Choose the app in Apps and press “Pin to Home”. Up to 12 pinned apps show on Home and first in the quick launcher. There you can also hide the app or give it a short search alias, such as ps.',
      'Choisissez l’application dans Applications et épinglez-la à l’accueil. Jusqu’à 12 applications épinglées s’affichent sur l’accueil et en premier dans le lanceur rapide. Vous pouvez aussi y masquer l’application ou lui donner un alias court, comme ps.',
    ],
    words: 'pin favourite favorite hide alias nickname epingler favori masquer alias surnom',
    view: 'applications',
  },
  {
    id: 'uninstall-app',
    question: ['How do I uninstall an app?', 'Comment désinstaller une application ?'],
    answer: [
      'Choose the app in Apps and press Uninstall. After you confirm, DeskPilot opens that app’s own uninstaller, or the Windows list for Microsoft Store apps. It deletes no files itself.',
      'Choisissez l’application dans Applications et cliquez sur Désinstaller. Après confirmation, DeskPilot ouvre le programme de désinstallation de l’application, ou la liste de Windows pour celles du Microsoft Store. Il ne supprime aucun fichier lui-même.',
    ],
    words: 'uninstall remove delete app desinstaller supprimer enlever application',
    view: 'applications',
  },
  {
    id: 'update-apps',
    question: ['How do I update my apps?', 'Comment mettre à jour mes applications ?'],
    answer: [
      'Apps with a newer version are marked in Apps, and you update them one by one. DeskPilot uses winget from Microsoft for that. Nothing is updated by itself.',
      'Les applications qui ont une version plus récente sont signalées dans Applications, et vous les mettez à jour une par une. DeskPilot utilise winget de Microsoft pour cela. Rien ne se met à jour tout seul.',
    ],
    words: 'update apps newer version upgrade winget jour version recente applications',
    view: 'applications',
  },
  {
    id: 'size',
    question: ['How much space does each app take?', 'Combien de place prend chaque application ?'],
    answer: [
      'Apps shows the size of each app. Click the size column to put the biggest first. When neither Windows nor the app’s folder gives a size, it stays empty.',
      'Applications affiche la taille de chaque application. Cliquez sur la colonne de taille pour voir les plus grosses en premier. Si aucune taille n’est connue, la case reste vide.',
    ],
    words: 'size space big large mb gb app taille place grosse lourde mo go',
    view: 'applications',
  },
  {
    id: 'screen-time',
    question: ['How does screen time work?', 'Comment fonctionne le temps d’écran ?'],
    answer: [
      'It counts how long each app is in front while DeskPilot runs, for the last 7 days. It stays on this PC. Turning it off in Settings also deletes it.',
      'Il compte combien de temps chaque application est au premier plan pendant que DeskPilot tourne, sur 7 jours. Il reste sur ce PC. Le désactiver dans Paramètres l’efface aussi.',
    ],
    words: 'screen time usage hours temps ecran utilisation heures',
    view: 'applications',
  },
  {
    id: 'free-space',
    question: ['How do I free up space?', 'Comment libérer de l’espace ?'],
    answer: [
      'Files shows old downloads, your biggest files, temporary files and the Recycle Bin. Files you choose go to the Recycle Bin, so you can get them back. Temporary files and the Recycle Bin are deleted for good, only after you confirm.',
      'Fichiers montre les vieux téléchargements, vos plus gros fichiers, les fichiers temporaires et la Corbeille. Les fichiers choisis vont à la Corbeille, vous pouvez donc les récupérer. Les fichiers temporaires et la Corbeille sont supprimés définitivement, seulement après confirmation.',
    ],
    words: 'free space clean disk drive full storage temporary recycle bin downloads liberer espace nettoyer disque plein stockage temporaires corbeille telechargements',
    view: 'files',
  },
  {
    id: 'storage-reminder',
    question: ['What is the storage reminder?', 'Qu’est-ce que le rappel de stockage ?'],
    answer: [
      'Windows tells you when a drive has little space left, at most once a day. Under Reminders in Settings you choose 5, 10, 15 or 20 %, or turn it off.',
      'Windows vous prévient quand un disque est presque plein, au plus une fois par jour. Dans Rappels des Paramètres, choisissez 5, 10, 15 ou 20 %, ou désactivez-le.',
    ],
    words: 'storage reminder notification almost full drive rappel stockage notification presque plein',
    view: 'settings',
  },
  {
    id: 'rename',
    question: ['Can I rename or convert many files at once?', 'Puis-je renommer ou convertir plusieurs fichiers ?'],
    answer: [
      'Yes, in Files. You see every new name first, no file is overwritten, and you can undo the last change. Pictures can be converted and resized as new files next to the originals.',
      'Oui, dans Fichiers. Vous voyez d’abord chaque nouveau nom, aucun fichier n’est écrasé et vous pouvez annuler le dernier changement. Les images peuvent être converties et redimensionnées en nouveaux fichiers à côté des originaux.',
    ],
    words: 'rename convert resize pictures images batch many renommer convertir redimensionner images plusieurs lot',
    view: 'files',
  },
  {
    id: 'virus-check',
    question: ['How do I check my PC for viruses?', 'Comment chercher des virus sur mon PC ?'],
    answer: [
      'Open Security and start the quick check, the check of the whole PC, or choose a file or folder. Microsoft Defender, the antivirus of Windows, does the checking. If you use another antivirus, Defender may be off and the page says so.',
      'Ouvrez Sécurité et lancez la vérification rapide, celle de tout le PC, ou choisissez un fichier ou un dossier. C’est Microsoft Defender, l’antivirus de Windows, qui vérifie. Si vous avez un autre antivirus, Defender peut être désactivé et la page l’indique.',
    ],
    words: 'virus malware antivirus scan check safe trojan infected defender analyser scanner infecte securite',
    view: 'security',
  },
  {
    id: 'harmful-file',
    question: ['What do I do with a harmful file?', 'Que faire d’un fichier dangereux ?'],
    answer: [
      'Don’t open it. In Security, press Remove next to it and confirm. Microsoft Defender puts it in quarantine, and if it can’t, DeskPilot checks the file once more and deletes it.',
      'Ne l’ouvrez pas. Dans Sécurité, supprimez-le et confirmez. Microsoft Defender le met en quarantaine ; s’il ne peut pas, DeskPilot vérifie le fichier encore une fois et le supprime.',
    ],
    words: 'harmful dangerous file found remove quarantine threat dangereux fichier trouve supprimer quarantaine menace',
    view: 'security',
  },
  {
    id: 'downloads-check',
    question: ['Are my downloads checked?', 'Mes téléchargements sont-ils vérifiés ?'],
    answer: [
      'Yes, unless you turn it off. Microsoft Defender checks each finished file in your Downloads folder, and you only hear about harmful ones. The switch “Check new downloads” is in Security.',
      'Oui, sauf si vous le désactivez. Microsoft Defender vérifie chaque fichier terminé de votre dossier Téléchargements, et vous n’êtes prévenu que pour les dangereux. Le réglage « Vérifier les nouveaux téléchargements » est dans Sécurité.',
    ],
    words: 'downloads checked automatic new telechargements verifies automatique nouveaux',
    view: 'security',
  },
  {
    id: 'battery',
    question: ['Which app uses my battery the most?', 'Quelle application consomme le plus de batterie ?'],
    answer: [
      'Battery ranks your apps for today and the last 7 days. The numbers are estimates from processor time, counted while DeskPilot runs and the PC is on battery. The page only shows on PCs with a battery.',
      'Batterie classe vos applications pour aujourd’hui et les 7 derniers jours. Ce sont des estimations d’après le temps processeur, comptées quand DeskPilot tourne et que le PC est sur batterie. La page ne s’affiche que sur les PC qui ont une batterie.',
    ],
    words: 'battery power drain laptop energy consumption batterie energie portable consomme vide',
    view: 'battery',
  },
  {
    id: 'battery-reminder',
    question: ['Why does it say an app drains the battery?', 'Pourquoi dit-il qu’une application vide la batterie ?'],
    answer: [
      'You get that reminder when one app used a lot of the battery in half an hour, at most once a day. In a browser it is often a video or many open tabs. You can turn it off under Reminders in Settings.',
      'Ce rappel arrive quand une application a beaucoup consommé en une demi-heure, au plus une fois par jour. Dans un navigateur, c’est souvent une vidéo ou beaucoup d’onglets. Vous pouvez le désactiver dans Rappels des Paramètres.',
    ],
    words: 'battery reminder drains notification warning browser batterie rappel vide notification navigateur',
    view: 'battery',
  },
  {
    id: 'close-unused',
    question: ['Does DeskPilot close my apps by itself?', 'DeskPilot ferme-t-il mes applications tout seul ?'],
    answer: [
      'Only if you turn on “Close unused apps”, which is off at first. It closes apps you have not used for 2, 4 or 8 hours. Windows tells you 10 minutes before and you can keep the app open. Apps that download, play sound, are in a call or run full screen stay open, and so do the apps you choose. Nothing is forced to close.',
      'Seulement si vous activez « Fermer les applications inutilisées », désactivé au départ. Les applications inutilisées depuis 2, 4 ou 8 heures sont fermées. Windows vous prévient 10 minutes avant et vous pouvez garder l’application ouverte. Celles qui téléchargent, jouent du son, sont en appel ou en plein écran restent ouvertes, comme celles que vous choisissez. Rien n’est fermé de force.',
    ],
    words: 'close unused automatically hours kill keep open fermer inutilisees automatiquement heures garder ouverte',
    view: 'settings',
  },
  {
    id: 'slow-pc',
    question: ['Why is my PC slow?', 'Pourquoi mon PC est-il lent ?'],
    answer: [
      'Look in Processes: click CPU or memory to see which program uses the most. Closing that program from its own window often helps. A nearly full drive C: also slows Windows down. DeskPilot only shows processes, it can’t end them.',
      'Regardez dans Processus : cliquez sur processeur ou mémoire pour voir le programme qui consomme le plus. Fermer ce programme depuis sa fenêtre aide souvent. Un disque C: presque plein ralentit aussi Windows. DeskPilot montre seulement les processus, il ne peut pas les arrêter.',
    ],
    words: 'slow lag freeze fast performance cpu memory ram process task lent rame bloque rapide processeur memoire processus tache',
    view: 'processes',
  },
  {
    id: 'system',
    question: ['Where do I see my processor, memory and drives?', 'Où voir mon processeur, ma mémoire et mes disques ?'],
    answer: [
      'In System. It shows processor and memory use, how full each fixed drive is and how long the PC has been on.',
      'Dans Système. La page montre l’utilisation du processeur et de la mémoire, le remplissage de chaque disque fixe et depuis quand le PC est allumé.',
    ],
    words: 'system cpu memory ram drives uptime information systeme processeur memoire disques allume',
    view: 'system',
  },
  {
    id: 'theme',
    question: ['How do I change the theme or the colours?', 'Comment changer le thème ou les couleurs ?'],
    answer: [
      'Under Appearance in Settings. Choose a light or dark theme or the one of Windows, and a Sky for the colours. The glass effect is there too.',
      'Dans Apparence des Paramètres. Choisissez un thème clair, sombre ou celui de Windows, et un Ciel pour les couleurs. L’effet de verre s’y trouve aussi.',
    ],
    words: 'theme dark light mode colour color sky glass look sombre clair couleur ciel verre apparence',
    view: 'settings',
  },
  {
    id: 'language',
    question: ['How do I change the language?', 'Comment changer la langue ?'],
    answer: [
      'Under Appearance in Settings. DeskPilot speaks English and French, or follows Windows.',
      'Dans Apparence des Paramètres. DeskPilot parle anglais et français, ou suit Windows.',
    ],
    words: 'language english french translate arabic langue anglais francais traduire arabe',
    view: 'settings',
  },
  {
    id: 'pip',
    question: ['Who is Pip, and can I turn him off?', 'Qui est Pip, et puis-je le désactiver ?'],
    answer: [
      'Pip is the little pilot who reacts to your PC and answers your questions. Under Appearance in Settings you can turn off Pip on Home, change the outfit, or turn off the opening animation.',
      'Pip est le petit pilote qui réagit à votre PC et répond à vos questions. Dans Apparence des Paramètres, vous pouvez désactiver Pip sur l’accueil, changer sa tenue ou désactiver l’animation d’ouverture.',
    ],
    words: 'pip pilot mascot character outfit opening animation pilote mascotte tenue animation ouverture',
    view: 'settings',
  },
  {
    id: 'startup',
    question: ['How do I start DeskPilot with Windows?', 'Comment démarrer DeskPilot avec Windows ?'],
    answer: [
      'Turn on “Start with Windows” in Settings. DeskPilot then waits next to the clock, so the shortcut and the reminders always work.',
      'Activez « Démarrer avec Windows » dans Paramètres. DeskPilot attend alors près de l’horloge, et le raccourci et les rappels fonctionnent toujours.',
    ],
    words: 'start startup boot automatically login demarrer demarrage automatiquement ouverture session',
    view: 'settings',
  },
  {
    id: 'quit',
    question: ['How do I close DeskPilot completely?', 'Comment fermer complètement DeskPilot ?'],
    answer: [
      'The X button only hides it, so the shortcut keeps working. To stop it, right-click its icon next to the clock and choose Quit DeskPilot.',
      'Le bouton X la cache seulement, pour que le raccourci continue de fonctionner. Pour l’arrêter, faites un clic droit sur son icône près de l’horloge et choisissez de quitter DeskPilot.',
    ],
    words: 'quit exit stop close completely tray background quitter arreter fermer completement arriere plan icone',
  },
  {
    id: 'privacy',
    question: ['Is my data sent anywhere?', 'Mes données sont-elles envoyées quelque part ?'],
    answer: [
      'Your apps, files, history and screen time stay on this PC, and there is no account and no tracking. DeskPilot goes online to look for a new version, for winget when you use it, and for Pip’s online answers if you turn them on. Then only your questions in that chat and, if you allow it, which settings are on are sent.',
      'Vos applications, fichiers, historique et temps d’écran restent sur ce PC, sans compte ni suivi. DeskPilot va sur Internet pour chercher une nouvelle version, pour winget quand vous l’utilisez, et pour les réponses en ligne de Pip si vous les activez. Alors seules vos questions de cette discussion et, si vous l’autorisez, les réglages activés sont envoyés.',
    ],
    words: 'privacy data sent internet online tracking telemetry spy account confidentialite donnees envoyees internet suivi espion compte vie privee',
    view: 'settings',
  },
  {
    id: 'history',
    question: ['How do I delete my history?', 'Comment effacer mon historique ?'],
    answer: [
      'Under Privacy in Settings. Turning off “Remember recent apps”, “Screen time” or “Battery use per app” also deletes what was saved.',
      'Dans Confidentialité des Paramètres. Désactiver « Mémoriser les applications récentes », « Temps d’écran » ou « Batterie par application » efface aussi ce qui était enregistré.',
    ],
    words: 'history recent delete clear forget historique recentes effacer supprimer oublier',
    view: 'settings',
  },
  {
    id: 'update-deskpilot',
    question: ['How do I update DeskPilot?', 'Comment mettre à jour DeskPilot ?'],
    answer: [
      'DeskPilot tells you when a new version is out and installs it when you press “Update now”. To look right away, press “Check now” under Updates in Settings.',
      'DeskPilot vous prévient quand une nouvelle version sort et l’installe quand vous cliquez sur « Mettre à jour ». Pour vérifier tout de suite, cliquez sur « Vérifier » dans Mises à jour des Paramètres.',
    ],
    words: 'update deskpilot new version latest install jour deskpilot nouvelle version derniere installer',
    view: 'settings',
  },
  {
    id: 'smartscreen',
    question: ['Why does Windows warn me about the installer?', 'Pourquoi Windows m’avertit-il sur l’installateur ?'],
    answer: [
      'DeskPilot has no paid signing certificate yet, so Windows does not know the publisher. Only download it from its GitHub page or website. Every release lists a SHA-256 number you can compare with your file.',
      'DeskPilot n’a pas encore de certificat de signature payant, donc Windows ne connaît pas l’éditeur. Téléchargez-le seulement depuis sa page GitHub ou son site. Chaque version donne un numéro SHA-256 à comparer avec votre fichier.',
    ],
    words: 'smartscreen warning unknown publisher installer signed protected avertissement editeur inconnu installateur signe protege',
  },
  {
    id: 'remove-deskpilot',
    question: ['How do I uninstall DeskPilot?', 'Comment désinstaller DeskPilot ?'],
    answer: [
      'In Windows Settings, open Apps, Installed apps, and uninstall DeskPilot. Your settings stay in %APPDATA%\\com.deskpilot.app and %LOCALAPPDATA%\\com.deskpilot.app. Delete those two folders if you want nothing left.',
      'Dans les Paramètres de Windows, ouvrez Applications, Applications installées, puis désinstallez DeskPilot. Vos réglages restent dans %APPDATA%\\com.deskpilot.app et %LOCALAPPDATA%\\com.deskpilot.app. Supprimez ces deux dossiers pour ne rien laisser.',
    ],
    words: 'uninstall remove delete deskpilot leftover desinstaller supprimer enlever deskpilot reste',
  },
  {
    id: 'help',
    question: ['How do I get help or report a problem?', 'Comment obtenir de l’aide ou signaler un problème ?'],
    answer: [
      'Write to manssouriyoussef33@gmail.com, or open an issue at github.com/youssefmanssouri/Deskpilot. Issues are public, so leave out anything private.',
      'Écrivez à manssouriyoussef33@gmail.com ou ouvrez un ticket sur github.com/youssefmanssouri/Deskpilot. Les tickets sont publics, n’y mettez rien de privé.',
    ],
    words: 'help support contact email bug problem issue report aide contact probleme signaler erreur courriel',
  },
];

/** Shown before the first question. */
export const FIRST_QUESTIONS = ['launcher-tools', 'privacy', 'free-space', 'close-unused'] as const;

const COMMON = new Set(
  ('a an the is are was be do does did can could i me my you your it its this that to of in on at for from with and or not what which who how why when where if there have has get ' +
    'le la les l un une des de du d est sont a ai as je j me m mon ma mes tu vous votre vos il elle ce c cette ces se s qu que qui quoi quel quelle comment pourquoi quand ou et si ne n pas pour sur dans avec en au aux y puis peux peut faire fait deskpilot app apps application applications please so very really too tres trop si program programs programme programmes').split(' '),
);

function wordsOf(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** One letter wrong, missing, extra or swapped with the next one. */
function isNear(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const swapped = a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  return swapped || a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

function likeness(asked: string, known: string): number {
  if (asked === known) return 1;
  const [short, long] = asked.length < known.length ? [asked, known] : [known, asked];
  // "notification" and "notifications", "clean" and "cleaning".
  if (short.length >= 4 && long.startsWith(short) && long.length - short.length <= 4) return 0.8;
  return short.length >= 5 && isNear(asked, known) ? 0.6 : 0;
}

const INDEX = GUIDE.map((topic) => ({
  topic,
  title: new Set(topic.question.flatMap(wordsOf)),
  words: new Set([...topic.question.flatMap(wordsOf), ...wordsOf(topic.words)]),
}));

/** The topics that fit a question, best first. Empty when nothing fits well enough. */
export function searchGuide(question: string): GuideTopic[] {
  const all = [...new Set(wordsOf(question))];
  const asked = all.filter((word) => word.length > 1 && !COMMON.has(word));
  if (!asked.length) return all.includes('deskpilot') ? GUIDE.slice(0, 1) : [];
  const scores = INDEX.map(() => 0);
  const understood = INDEX.map(() => 0);
  for (const word of asked) {
    const found = INDEX.map(({ title, words }) => {
      let best = 0;
      for (const known of words) best = Math.max(best, likeness(word, known) * (title.has(known) ? 1.1 : 1));
      return best;
    });
    // A word that fits few topics says more than one that fits many.
    const rarity = Math.log(1 + GUIDE.length / (1 + found.filter(Boolean).length));
    found.forEach((value, i) => {
      scores[i] += value * rarity;
      understood[i] += Math.min(1, value);
    });
  }
  // "Uninstall an app" and "uninstall DeskPilot" differ only in the name, which is a common word.
  if (all.includes('deskpilot'))
    INDEX.forEach(({ topic }, i) => {
      if (scores[i] && / deskpilot/.test(` ${topic.words}`)) scores[i] += 1;
    });
  const best = Math.max(...scores);
  // Half of the question has to be about the topic, or the answer would be a guess.
  if (best < 1.2 || understood[scores.indexOf(best)] < asked.length / 2) return [];
  return INDEX.map(({ topic }, i) => ({ topic, score: scores[i] }))
    .filter(({ score }) => score >= best * 0.6)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ topic }) => topic);
}
