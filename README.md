# orga-cli

`orga`, la ligne de commande d'orga, une todo list pour smartphone et ordinateur. Elle permet de lire ses tâches et d'en créer depuis un terminal, ou de laisser un agent le faire.

Elle demande Node.js 22 ou plus, et marche sur Mac et Linux. Windows n'est pas vérifié.

## Installer

```sh
npm install --global github:sebastienpalanicaouden/orga-cli
```

La même commande la met à jour. Pour la lancer sans l'installer, plus lentement :

```sh
npx --yes github:sebastienpalanicaouden/orga-cli status
```

Ne lancez jamais `npx orga` : sur npm, ce nom est celui du programme de quelqu'un d'autre.

## Connecter un ordinateur

```sh
orga login https://orga.exemple.fr
```

La commande affiche un code et ouvre une page d'orga dans votre navigateur. Vérifiez que la page montre le même code, puis autorisez l'accès. Le code est valable 10 minutes : passé ce délai, ou si vous refusez l'accès, la commande s'arrête sans connecter l'ordinateur. Vous pouvez aussi ouvrir l'adresse affichée sur un autre appareil, par exemple si vous travaillez en SSH.

L'adresse est retenue : ensuite, `orga login` suffit. Elle doit commencer par `https://`, sauf sur `localhost`.

L'accès permet de lire vos tâches et d'en créer, jamais de toucher à votre compte ni à votre mot de passe. Tous les agents de l'ordinateur le partagent.

`orga status` dit à quelle adresse et avec quel compte l'ordinateur est connecté. Si orga ne répond pas, elle montre la connexion que l'ordinateur a retenue. Sur un ordinateur déjà connecté, `orga login` la rappelle aussi, sans rien changer.

## Déconnecter un ordinateur

```sh
orga logout
```

La commande retire l'accès auprès d'orga, puis l'efface de l'ordinateur. Si orga ne répond pas, elle le dit et l'accès reste : relancez-la plus tard. Lancez-la aussi avant de changer de compte ou d'adresse. L'adresse reste retenue : `orga login` suffit pour revenir, et `orga login <adresse>` la remplace.

Changer de mot de passe dans orga retire l'accès de tous vos ordinateurs. La commande suivante le dit, et `orga login` les reconnecte.

## Créer une tâche

```sh
orga task add "Demander un devis"
```

La commande crée une seule tâche et affiche son identifiant, comme « O-5 créée. ». La tâche apparaît aussitôt dans vos listes ouvertes. Les guillemets sont facultatifs, mais sans eux votre terminal interprète des caractères comme `$` ou `*`.

Sans argument, le texte vient de l'entrée standard, ce qui convient à plusieurs lignes et à un agent. Avec des apostrophes autour du mot de fin, le terminal n'y interprète rien :

```sh
orga task add <<'FIN_DE_LA_TACHE'
Préparer la réunion :
- réserver la salle
FIN_DE_LA_TACHE
```

Un texte a 500 caractères au plus, sans compter les espaces et les lignes vides autour. S'il est vide ou trop long, la commande le refuse et ne crée rien.

## Préparer un dossier pour un agent

```sh
orga init
```

La commande écrit dans le dossier courant une section « orga », le mode d'emploi de l'agent : quand lire vos tâches, quand en créer, et quand ne rien faire. Elle va dans `AGENTS.md`, créé au besoin, et aussi dans `CLAUDE.md` s'il existe sans importer `AGENTS.md`. Le dossier n'est rattaché à rien : votre liste est la même partout.

Vous pouvez partager ces fichiers avec des collègues : sur un ordinateur sans `orga`, la section demande à l'agent de ne rien installer ni proposer tant que son utilisateur ne parle pas d'orga.

Relancez la commande pour mettre la section à jour : elle remplace ce qui est entre ses deux commentaires, et laisse le reste du fichier tel quel. Quand la section du dossier est plus ancienne que la CLI, les autres commandes le signalent.

## Lire ses tâches

```sh
orga task list
orga task load O-2
```

`orga task list` affiche toutes vos tâches, la plus récente d'abord, chacune avec son identifiant, sa date et son texte entier. `orga task load` n'en affiche qu'une, d'après son identifiant : `O-2` ou `o-2`.

Les dates sont à l'heure de l'ordinateur. Les caractères de contrôle d'un texte, qui pourraient commander le terminal, ne sont pas affichés, sauf les retours à la ligne et les tabulations.

## Où est gardée la connexion

L'adresse d'orga, votre email et le nom de l'ordinateur sont dans `~/.config/orga/`. Le secret de l'accès est dans le Trousseau sur Mac et, ailleurs, dans ce même dossier, dans un fichier que vous seul pouvez lire. Il n'est jamais affiché. Si le Trousseau est verrouillé ou refuse sa lecture, la commande le dit et s'arrête sans rien changer : déverrouillez-le, puis relancez-la.

La variable `ORGA_CONFIG_DIR` désigne un autre dossier, qui contient alors toute la connexion, secret compris : c'est une connexion à part, sans le Trousseau.

## Dans un script

Un résultat va sur la sortie standard, avec le code de sortie 0. Un refus ou une panne va sur la sortie d'erreur, avec le code 1. L'avertissement sur une section ancienne va aussi sur la sortie d'erreur, sans changer le code.

Quand orga ne répond pas, la commande fait trois essais, puis s'arrête et le dit. Ces essais ne créent jamais deux fois la même tâche. Pendant l'attente d'une autorisation, `orga login` continue au contraire d'essayer jusqu'à la fin du code. Aucune redirection n'est suivie : donnez à `orga login` l'adresse exacte d'orga.

## Licence

[MIT](LICENSE)
